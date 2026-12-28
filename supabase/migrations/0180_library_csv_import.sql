-- 0180: CSV import into the Product Libraries (A3b-2).
--
-- Platform staff upload a CSV (chemicals, biologicals, manufacturers or
-- suppliers). The server parses and validates it, then stages it here: one
-- input_imports row for the file and one input_import_groups row per product
-- or directory record, with its row numbers, its errors, its exact or possible
-- duplicates and, for valid rows, the cleaned data. Staff review the preview
-- and choose which valid rows to import; input_import_commit then creates them
-- in one transaction through the existing writers (0179):
--
--   - products become new DRAFTS only, through input_product_save_draft; they
--     are never published here, and nothing existing is ever updated, so a
--     published product or an existing draft can't be overwritten;
--   - manufacturers and suppliers are created through input_directory_save;
--   - a row with errors or an exact duplicate can't be imported; a possible
--     duplicate only with an explicit confirmation;
--   - a staged import is committed at most once, within 24 hours of its
--     preview; repeating it is refused, and the same file can be recognised
--     by its SHA-256.
--
-- The import row and its groups are the import history: file name, hash,
-- size, who previewed and who imported, when, the results, the records
-- created and, for each accepted possible duplicate, the importer's reason.
-- After commit or cancellation they can't change. The original file is kept
-- in the private input-library-imports bucket (imports/<sha256>.csv): no
-- storage policy opens it, the server hands out short-lived links to
-- platform staff only, and a guard refuses deleting, overwriting or moving a
-- file an import names. No price, cost or organization data is staged; the
-- server refuses such columns, and files with formula-like cells.
--
-- Like 0179: RLS on, no policies; service_role may only SELECT; the only
-- writers are the SECURITY DEFINER functions below. Library history gains an
-- 'import' entry type.
--
-- Rollback (only if nothing was imported yet): drop the storage trigger
-- input_import_files_guard, the four functions, the two tables and the
-- bucket, and restore the events check without 'import'.

begin;

-- ── tables ───────────────────────────────────────────────────────────────────
create table if not exists public.input_imports (
  id               uuid primary key default gen_random_uuid(),
  kind             text not null check (kind in ('chemicals', 'biologicals', 'manufacturers', 'suppliers')),
  status           text not null default 'previewed' check (status in ('previewed', 'committed', 'cancelled')),
  file_name        text not null check (char_length(btrim(file_name)) between 1 and 200),
  file_sha256      text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  file_size_bytes  integer not null check (file_size_bytes between 1 and 2097152),
  file_storage_path text not null,
  row_count        integer not null check (row_count between 0 and 2000),
  summary          jsonb not null default '{}',
  result           jsonb,
  created_by       uuid not null,
  created_aal      text not null check (created_aal in ('aal1', 'aal2')),
  created_at       timestamptz not null default now(),
  committed_by     uuid,
  committed_aal    text check (committed_aal in ('aal1', 'aal2')),
  committed_at     timestamptz,
  cancelled_by     uuid,
  cancelled_at     timestamptz,
  constraint input_imports_file_path check (file_storage_path = 'imports/' || file_sha256 || '.csv'),
  constraint input_imports_committed_together check ((status = 'committed') = (committed_at is not null and committed_by is not null and result is not null)),
  constraint input_imports_cancelled_together check ((status = 'cancelled') = (cancelled_at is not null and cancelled_by is not null))
);
create index if not exists input_imports_created_idx on public.input_imports (created_at desc);
create index if not exists input_imports_sha_idx on public.input_imports (file_sha256);

create table if not exists public.input_import_groups (
  id           uuid primary key default gen_random_uuid(),
  import_id    uuid not null references public.input_imports(id) on delete restrict,
  key          text not null check (char_length(key) between 1 and 100),
  position     integer not null check (position >= 1),
  row_numbers  integer[] not null check (cardinality(row_numbers) between 1 and 2000),
  name         text check (char_length(name) <= 200),
  status       text not null check (status in ('valid', 'error', 'exact_duplicate', 'possible_duplicate')),
  messages     jsonb not null default '[]' check (jsonb_typeof(messages) = 'array'),
  duplicates   jsonb not null default '[]' check (jsonb_typeof(duplicates) = 'array'),
  payload      jsonb,
  outcome      text not null default 'pending' check (outcome in ('pending', 'imported', 'not_selected')),
  entity_type  text check (entity_type in ('product', 'manufacturer', 'supplier')),
  entity_id    uuid,
  duplicate_note text check (char_length(duplicate_note) between 10 and 1000),
  constraint input_import_groups_key unique (import_id, key),
  constraint input_import_groups_payload check ((payload is not null) = (status in ('valid', 'possible_duplicate'))),
  constraint input_import_groups_entity check ((outcome = 'imported') = (entity_id is not null and entity_type is not null)),
  constraint input_import_groups_note check (duplicate_note is null or (outcome = 'imported' and status = 'possible_duplicate'))
);
create index if not exists input_import_groups_import_idx on public.input_import_groups (import_id, position);
create index if not exists input_import_groups_entity_idx on public.input_import_groups (entity_id) where entity_id is not null;

-- Library history can name an import.
alter table public.input_library_events drop constraint if exists input_library_events_entity_type_check;
alter table public.input_library_events add constraint input_library_events_entity_type_check
  check (entity_type in ('product', 'manufacturer', 'supplier', 'document', 'duplicate_review', 'import'));

-- ── protections: history can't be rewritten ──────────────────────────────────

-- An import changes only from 'previewed' (to committed or cancelled), and its
-- file details never change. No deletes.
create or replace function public.input_imports_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Import history can''t be changed or deleted.' using errcode = '42501';
  end if;
  if old.status <> 'previewed'
     or new.id <> old.id or new.kind <> old.kind or new.file_name <> old.file_name or new.file_sha256 <> old.file_sha256
     or new.file_storage_path <> old.file_storage_path
     or new.file_size_bytes <> old.file_size_bytes or new.row_count <> old.row_count or new.summary <> old.summary
     or new.created_by <> old.created_by or new.created_aal <> old.created_aal or new.created_at <> old.created_at then
    raise exception 'Import history can''t be changed or deleted.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists input_imports_guard on public.input_imports;
create trigger input_imports_guard before update or delete on public.input_imports
  for each row execute function public.input_imports_guard();

-- A group records its outcome once (pending → imported or not_selected, with
-- the record created and any duplicate reason), and nothing else about it
-- changes. No deletes.
create or replace function public.input_import_groups_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Import history can''t be changed or deleted.' using errcode = '42501';
  end if;
  if old.outcome <> 'pending'
     or new.id <> old.id or new.import_id <> old.import_id or new.key <> old.key or new.position <> old.position
     or new.row_numbers <> old.row_numbers or new.name is distinct from old.name or new.status <> old.status
     or new.messages <> old.messages or new.duplicates <> old.duplicates or new.payload is distinct from old.payload then
    raise exception 'Import history can''t be changed or deleted.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists input_import_groups_guard on public.input_import_groups;
create trigger input_import_groups_guard before update or delete on public.input_import_groups
  for each row execute function public.input_import_groups_guard();

drop trigger if exists input_imports_no_truncate on public.input_imports;
create trigger input_imports_no_truncate before truncate on public.input_imports
  for each statement execute function public.prevent_history_truncate();
drop trigger if exists input_import_groups_no_truncate on public.input_import_groups;
create trigger input_import_groups_no_truncate before truncate on public.input_import_groups
  for each statement execute function public.prevent_history_truncate();

-- ── writers ──────────────────────────────────────────────────────────────────

-- Stage a validated file. p_groups: [{key, rows: [int], name, status,
-- messages: [], duplicates: [], payload}] in file order.
create or replace function public.input_import_stage(
  p_actor uuid, p_aal text, p_kind text, p_file_name text, p_sha256 text, p_size_bytes integer,
  p_row_count integer, p_summary jsonb, p_groups jsonb, p_file_storage_path text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform public.input_check_actor(p_actor, p_aal, 'CSV import preview', false);
  if p_groups is null or jsonb_typeof(p_groups) <> 'array' then
    raise exception 'Invalid import.' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_groups) > 2000 then
    raise exception 'An import can have at most 2,000 rows.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'input-library-imports' and name = p_file_storage_path) then
    raise exception 'The original file wasn''t stored.' using errcode = 'P0001';
  end if;
  insert into public.input_imports (kind, file_name, file_sha256, file_size_bytes, file_storage_path, row_count, summary, created_by, created_aal)
  values (p_kind, btrim(p_file_name), p_sha256, p_size_bytes, p_file_storage_path, p_row_count, coalesce(p_summary, '{}'), p_actor, p_aal)
  returning id into v_id;
  insert into public.input_import_groups (import_id, key, position, row_numbers, name, status, messages, duplicates, payload)
  select v_id, g->>'key', o::int,
         array(select (x)::int from jsonb_array_elements_text(coalesce(g->'rows', '[]')) x),
         nullif(left(btrim(coalesce(g->>'name', '')), 200), ''), g->>'status',
         coalesce(g->'messages', '[]'), coalesce(g->'duplicates', '[]'),
         case when g->>'status' in ('valid', 'possible_duplicate') then g->'payload' end
    from jsonb_array_elements(p_groups) with ordinality t(g, o);
  return jsonb_build_object('importId', v_id);
end;
$$;

-- Import the chosen groups of a staged file, all or nothing. Products become
-- new drafts (never published, nothing existing touched; a product's group
-- is all of its rows); directory rows become new manufacturers or suppliers.
-- p_notes: {key: reason} for every chosen possible duplicate (kept with the
-- group). p_reviews: {key: [{otherId, note}]} "not a duplicate" decisions for
-- directory rows (a product's import reason never replaces the review needed
-- before publishing). Commits run one at a time, so two imports can't both
-- create the same product.
create or replace function public.input_import_commit(
  p_actor uuid, p_aal text, p_import_id uuid, p_keys text[], p_notes jsonb, p_reviews jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_import public.input_imports%rowtype;
  v_reason text;
  g public.input_import_groups%rowtype;
  v_res jsonb;
  v_entity uuid;
  v_type text;
  v_draft jsonb;
  v_library text;
  v_imported jsonb := '[]';
  v_msg text;
  v_detail text;
  v_state text;
begin
  perform public.input_check_actor(p_actor, p_aal, 'CSV import', false);
  perform pg_advisory_xact_lock(hashtext('input_import_commit'));
  select * into v_import from public.input_imports where id = p_import_id for update;
  if not found then
    raise exception 'Import not found.' using errcode = 'P0001';
  end if;
  if v_import.status = 'committed' then
    raise exception 'This file was already imported from this preview.' using errcode = 'P0001';
  end if;
  if v_import.status <> 'previewed' then
    raise exception 'This import was cancelled. Upload the file again.' using errcode = 'P0001';
  end if;
  if v_import.created_at < now() - interval '24 hours' then
    raise exception 'This preview has expired. Upload the file again.' using errcode = 'P0001';
  end if;
  if p_keys is null or cardinality(p_keys) = 0 then
    raise exception 'Choose at least one row to import.' using errcode = 'P0001';
  end if;
  if exists (select 1 from unnest(p_keys) k where not exists (
               select 1 from public.input_import_groups x where x.import_id = p_import_id and x.key = k)) then
    raise exception 'A chosen row isn''t in this import.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.input_import_groups x where x.import_id = p_import_id and x.key = any(p_keys)
              and x.status in ('error', 'exact_duplicate')) then
    raise exception 'Rows with errors or exact duplicates can''t be imported.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.input_import_groups x where x.import_id = p_import_id and x.key = any(p_keys)
              and x.status = 'possible_duplicate' and char_length(btrim(coalesce(p_notes->>x.key, ''))) < 10) then
    raise exception 'Explain why each chosen possible duplicate is a different record.' using errcode = 'P0001';
  end if;

  v_reason := left('CSV import: ' || v_import.file_name, 500);
  v_library := case v_import.kind when 'chemicals' then 'crop_protection' when 'biologicals' then 'biological' end;

  for g in select * from public.input_import_groups x where x.import_id = p_import_id and x.key = any(p_keys) order by x.position loop
    begin
      if v_library is not null then
        v_draft := g.payload->'draft';
        -- Never a second product with the same name and manufacturer, even if
        -- one was added since the preview.
        if exists (select 1 from public.input_products p
                     join public.input_product_versions v on v.id = coalesce(p.draft_version_id, p.published_version_id)
                    where p.library = v_library
                      and public.input_normalize_name(v.trade_name) = public.input_normalize_name(coalesce(v_draft->>'tradeName', ''))
                      and v.manufacturer_id is not distinct from (v_draft->>'manufacturerId')::uuid) then
          raise exception 'A product with this name and manufacturer is already in the library.' using errcode = 'P0001';
        end if;
        v_res := public.input_product_save_draft(p_actor, p_aal, null, v_library, null, v_draft, v_reason);
        v_entity := (v_res->>'productId')::uuid;
        if jsonb_array_length(coalesce(g.payload->'suppliers', '[]')) > 0 then
          perform public.input_product_set_suppliers(p_actor, p_aal, v_entity, (v_res->>'version')::int, g.payload->'suppliers', v_reason);
        end if;
        v_type := 'product';
      else
        v_type := case v_import.kind when 'manufacturers' then 'manufacturer' else 'supplier' end;
        v_res := public.input_directory_save(p_actor, p_aal, v_type, null, null, g.payload, v_reason,
                                             coalesce(p_reviews->g.key, '[]'));
        v_entity := (v_res->>'id')::uuid;
      end if;
    exception when others then
      get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail, v_state = returned_sqlstate;
      raise exception 'Row %: %', array_to_string(g.row_numbers, ', '), v_msg
        using errcode = v_state, detail = coalesce(v_detail, '');
    end;
    update public.input_import_groups
       set outcome = 'imported', entity_type = v_type, entity_id = v_entity,
           duplicate_note = case when g.status = 'possible_duplicate' then left(btrim(p_notes->>g.key), 1000) end
     where id = g.id;
    v_imported := v_imported || jsonb_build_object('key', g.key, 'entityType', v_type, 'entityId', v_entity, 'name', g.name,
                                                   'duplicateNote', case when g.status = 'possible_duplicate' then btrim(p_notes->>g.key) end);
  end loop;

  update public.input_import_groups set outcome = 'not_selected' where import_id = p_import_id and outcome = 'pending';
  update public.input_imports
     set status = 'committed', committed_by = p_actor, committed_aal = p_aal, committed_at = now(),
         result = jsonb_build_object('imported', jsonb_array_length(v_imported),
                                     'notSelected', (select count(*) from public.input_import_groups where import_id = p_import_id and outcome = 'not_selected'))
   where id = p_import_id;
  perform public.input_log('import', p_import_id, null, 'imported', p_actor, p_aal, v_reason,
                           jsonb_build_object('kind', v_import.kind, 'fileName', v_import.file_name, 'fileSha256', v_import.file_sha256,
                                              'imported', v_imported));
  return jsonb_build_object('importId', p_import_id, 'imported', v_imported);
end;
$$;

create or replace function public.input_import_cancel(p_actor uuid, p_aal text, p_import_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
begin
  perform public.input_check_actor(p_actor, p_aal, 'CSV import cancelled', false);
  select status into v_status from public.input_imports where id = p_import_id for update;
  if v_status is null then
    raise exception 'Import not found.' using errcode = 'P0001';
  end if;
  if v_status <> 'previewed' then
    return jsonb_build_object('importId', p_import_id, 'changed', false);
  end if;
  update public.input_import_groups set outcome = 'not_selected' where import_id = p_import_id and outcome = 'pending';
  update public.input_imports set status = 'cancelled', cancelled_by = p_actor, cancelled_at = now() where id = p_import_id;
  return jsonb_build_object('importId', p_import_id, 'changed', true);
end;
$$;

-- ── the original files: a private bucket (server only; no storage policies) ──
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('input-library-imports', 'input-library-imports', false, 2097152, array['text/csv'])
on conflict (id) do nothing;

-- An imported file can't be deleted, overwritten, moved or renamed through
-- Storage by any caller, the server included, while an import names it.
create or replace function public.input_import_files_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.bucket_id = 'input-library-imports' and exists (select 1 from public.input_imports i where i.file_storage_path = old.name) then
      raise exception 'Imported files can''t be deleted or replaced.' using errcode = 'P0001';
    end if;
    return old;
  end if;
  if old.bucket_id = 'input-library-imports' and exists (select 1 from public.input_imports i where i.file_storage_path = old.name)
     and (new.bucket_id is distinct from old.bucket_id or new.name is distinct from old.name
          or new.version is distinct from old.version or new.metadata is distinct from old.metadata) then
    raise exception 'Imported files can''t be deleted or replaced.' using errcode = 'P0001';
  end if;
  if new.bucket_id = 'input-library-imports' and (new.bucket_id is distinct from old.bucket_id or new.name is distinct from old.name)
     and exists (select 1 from public.input_imports i where i.file_storage_path = new.name) then
    raise exception 'Imported files can''t be deleted or replaced.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists input_import_files_guard on storage.objects;
create trigger input_import_files_guard
  before update or delete on storage.objects
  for each row execute function public.input_import_files_guard();

-- ── grants: the server reads; only the writers above change anything ─────────
do $$
declare
  t text;
  f regprocedure;
begin
  foreach t in array array['input_imports', 'input_import_groups'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, public, service_role', t);
    execute format('grant select on table public.%I to service_role', t);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and p.proname in ('input_imports_guard', 'input_import_groups_guard', 'input_import_files_guard',
                                'input_import_stage', 'input_import_commit', 'input_import_cancel') loop
    execute format('revoke all on function %s from anon, authenticated, public, service_role', f);
  end loop;
end $$;

grant execute on function public.input_import_stage(uuid, text, text, text, text, integer, integer, jsonb, jsonb, text) to service_role;
grant execute on function public.input_import_commit(uuid, text, uuid, text[], jsonb, jsonb) to service_role;
grant execute on function public.input_import_cancel(uuid, text, uuid) to service_role;

-- ── end state ────────────────────────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array['input_imports', 'input_import_groups'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '0180 aborted: row level security is off on public.%', t;
    end if;
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass) then
      raise exception '0180 aborted: unexpected policy on public.%', t;
    end if;
    if has_table_privilege('anon', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger')
       or has_table_privilege('authenticated', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0180 aborted: a customer role can reach public.%', t;
    end if;
    if has_table_privilege('service_role', 'public.' || t, 'insert, update, delete, truncate, references, trigger') then
      raise exception '0180 aborted: service_role can write public.% directly', t;
    end if;
    if not exists (select 1 from pg_trigger where tgrelid = ('public.' || t)::regclass and not tgisinternal and (tgtype & 32) <> 0) then
      raise exception '0180 aborted: public.% has no truncate guard', t;
    end if;
  end loop;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'input\_%'
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) then
    raise exception '0180 aborted: a customer role can run an input_ function';
  end if;
  if exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid
              where c.relnamespace = 'public'::regnamespace and c.relname like 'input\_%' and a.attnum > 0 and not a.attisdropped
                and a.attname ~ '(price|cost|currency|amount_paid|discount|organization)') then
    raise exception '0180 aborted: a price, cost or organization column exists in the product libraries';
  end if;
  if not exists (select 1 from storage.buckets where id = 'input-library-imports' and not public) then
    raise exception '0180 aborted: the input-library-imports bucket is missing or public';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
              and (coalesce(qual, '') || coalesce(with_check, '')) like '%input-library-imports%') then
    raise exception '0180 aborted: a storage policy mentions the input-library-imports bucket';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
              and roles && array['anon', 'authenticated', 'public']::name[]
              and (coalesce(qual, '') || coalesce(with_check, '')) not like '%bucket_id%') then
    raise exception '0180 aborted: a customer storage policy applies to every bucket';
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'input_import_files_guard' and tgrelid = 'storage.objects'::regclass and tgenabled <> 'D') then
    raise exception '0180 aborted: the imported-file guard is missing';
  end if;
end $$;

commit;
