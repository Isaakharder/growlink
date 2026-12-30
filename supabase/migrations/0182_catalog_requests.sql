-- 0182: customer requests for the Product Libraries (A3c-2).
--
-- A customer organization (with IPM) asks GrowLink to add a missing chemical,
-- biological, manufacturer or supplier, another package size for a product,
-- or a correction to a product's information or documents. GrowLink staff
-- with catalog:review_requests work a central queue: they change the status,
-- reply to the customer, keep internal notes and link the request to the
-- catalog record it concerns. Several organizations' requests can be linked to
-- the same product; no organization ever sees another's requests.
--
--   organization_input_requests        one request; its organization, what is asked,
--                                      status, linked record, and when the
--                                      organization last looked at it.
--   organization_input_request_files   supporting files the customer uploaded, in
--                                      the private input-library-requests bucket.
--                                      They are never library documents and never
--                                      verified: staff who use one upload it to the
--                                      library through the normal document and
--                                      verification flow.
--   organization_input_request_events  append-only history: submitted, files,
--                                      replies both ways, status changes, links and
--                                      staff-only notes.
--
-- Resolving a request changes nothing in the libraries: a product still goes
-- through draft, verification, duplicate review, publishing and MFA (0179).
-- "Approved and added" and "Already available" need the request linked to a
-- published product (chemicals and biologicals) or an active directory record
-- (manufacturers and suppliers). A package size request is "added" only when
-- staff point at the package in the product's published version and that
-- package wasn't in the version the customer saw (if it was: "Already
-- available"). A correction is "added" only once a newer version of the
-- product than the one the customer reported has been published. Nothing is
-- enabled for the organization.
--
-- Limits (against storage and queue abuse), enforced here before anything is
-- recorded and checked by the server before anything is stored: 100 open
-- requests and 20 new requests a day per organization; 10 files and 25 MB per
-- request; 30 files and 100 MB uploaded a day per organization; 100 replies a
-- day per organization.
--
-- Statuses: submitted, in_review, needs_info (more information required),
-- added (approved and added), already_available, declined. A customer's reply
-- to needs_info moves the request back to in_review. The organization sees an
-- update badge when GrowLink changes the status, replies, or a linked
-- product is first published (once per organization and product: on its
-- earliest request for it; later versions don't notify again).
--
-- Like 0179–0181: RLS on, no policies; customers hold nothing; service_role
-- may only SELECT; changes go through the SECURITY DEFINER writers below.
--
-- Rollback (only before any request exists): drop the storage trigger
-- organization_input_request_files_guard, the functions, the three tables and
-- the bucket.

begin;

-- ── tables ───────────────────────────────────────────────────────────────────
create table if not exists public.organization_input_requests (
  id                      uuid primary key default gen_random_uuid(),
  organization_id         uuid not null references public.organizations(id) on delete restrict,
  kind                    text not null check (kind in ('chemical', 'biological', 'manufacturer', 'supplier', 'package_size', 'correction')),
  status                  text not null default 'submitted'
                            check (status in ('submitted', 'in_review', 'needs_info', 'added', 'already_available', 'declined')),
  subject                 text not null check (char_length(btrim(subject)) between 2 and 200),
  registration_number     text check (char_length(registration_number) between 1 and 40),
  manufacturer_name       text check (char_length(manufacturer_name) between 1 and 200),
  supplier_name           text check (char_length(supplier_name) between 1 and 200),
  website                 text check (website ~* '^https?://' and char_length(website) <= 300),
  details                 text check (char_length(details) <= 4000),
  product_id              uuid references public.input_products(id) on delete restrict,
  product_version_id      uuid,   -- the product's published version when the customer asked
  linked_product_id       uuid references public.input_products(id) on delete restrict,
  linked_manufacturer_id  uuid references public.input_manufacturers(id) on delete restrict,
  linked_supplier_id      uuid references public.input_suppliers(id) on delete restrict,
  linked_package_key      uuid,   -- package size requests: the package (input_version_packages.package_key)
  version                 integer not null default 1 check (version >= 1),
  created_by              uuid not null,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  status_changed_at       timestamptz not null default now(),
  last_staff_event_at     timestamptz,
  customer_seen_at        timestamptz,
  constraint organization_input_requests_scope_key unique (id, organization_id),
  constraint organization_input_requests_product_kind check ((product_id is not null) = (kind in ('package_size', 'correction'))),
  constraint organization_input_requests_product_version check ((product_version_id is null) = (product_id is null)),
  constraint organization_input_requests_product_version_fkey foreign key (product_version_id, product_id)
    references public.input_product_versions (id, product_id) on delete restrict,
  constraint organization_input_requests_link_kind check (
    (linked_product_id is null or kind in ('chemical', 'biological'))
    and (linked_manufacturer_id is null or kind = 'manufacturer')
    and (linked_supplier_id is null or kind = 'supplier')
    and (linked_package_key is null or kind = 'package_size'))
);
create index if not exists organization_input_requests_org_idx on public.organization_input_requests (organization_id, created_at desc);
create index if not exists organization_input_requests_status_idx on public.organization_input_requests (status, created_at);
create index if not exists organization_input_requests_linked_product_idx on public.organization_input_requests (linked_product_id) where linked_product_id is not null;

create table if not exists public.organization_input_request_files (
  id                 uuid primary key default gen_random_uuid(),
  request_id         uuid not null,
  organization_id    uuid not null,
  storage_path       text not null unique,
  sha256             text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes         bigint not null check (size_bytes between 1 and 10485760),
  mime_type          text not null check (mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  original_filename  text not null check (char_length(original_filename) between 1 and 200),
  created_by         uuid not null,
  created_at         timestamptz not null default now(),
  constraint organization_input_request_files_request_fkey foreign key (request_id, organization_id)
    references public.organization_input_requests (id, organization_id) on delete restrict,
  constraint organization_input_request_files_once unique (request_id, sha256),
  constraint organization_input_request_files_path check (storage_path ~ ('^requests/' || request_id::text || '/' || sha256 || '\.(pdf|jpg|png|webp)$'))
);

create table if not exists public.organization_input_request_events (
  id                   uuid primary key default gen_random_uuid(),
  seq                  bigint generated always as identity,  -- order of events (one step can log several)
  request_id           uuid not null,
  organization_id      uuid not null,
  action               text not null check (action in ('submitted', 'file_added', 'customer_reply', 'staff_reply',
                         'status_changed', 'linked', 'internal_note')),
  actor_side           text not null check (actor_side in ('customer', 'staff')),
  actor_user_id        uuid not null,
  actor_aal            text check (actor_aal in ('aal1', 'aal2')),
  from_status          text,
  to_status            text,
  message              text check (char_length(message) <= 4000),
  visible_to_customer  boolean not null,
  details              jsonb not null default '{}',
  created_at           timestamptz not null default clock_timestamp(),
  constraint organization_input_request_events_request_fkey foreign key (request_id, organization_id)
    references public.organization_input_requests (id, organization_id) on delete restrict,
  constraint organization_input_request_events_internal check (action <> 'internal_note' or not visible_to_customer)
);
create index if not exists organization_input_request_events_request_idx on public.organization_input_request_events (request_id, seq);

-- ── protections ──────────────────────────────────────────────────────────────

-- What the customer asked never changes and a request is never deleted; only
-- its status, links, version and timestamps move.
create or replace function public.organization_input_requests_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Request history can''t be changed or deleted.' using errcode = '42501';
  end if;
  if (new.organization_id, new.kind, new.subject, new.registration_number, new.manufacturer_name, new.supplier_name,
      new.website, new.details, new.product_id, new.product_version_id, new.created_by, new.created_at)
     is distinct from
     (old.organization_id, old.kind, old.subject, old.registration_number, old.manufacturer_name, old.supplier_name,
      old.website, old.details, old.product_id, old.product_version_id, old.created_by, old.created_at) then
    raise exception 'Request history can''t be changed or deleted.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists organization_input_requests_guard on public.organization_input_requests;
create trigger organization_input_requests_guard before update or delete on public.organization_input_requests
  for each row execute function public.organization_input_requests_guard();

create or replace function public.organization_input_request_history_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'Request history can''t be changed or deleted.' using errcode = '42501';
end;
$$;
drop trigger if exists organization_input_request_files_no_update on public.organization_input_request_files;
create trigger organization_input_request_files_no_update before update or delete on public.organization_input_request_files
  for each row execute function public.organization_input_request_history_guard();
drop trigger if exists organization_input_request_events_no_update on public.organization_input_request_events;
create trigger organization_input_request_events_no_update before update or delete on public.organization_input_request_events
  for each row execute function public.organization_input_request_history_guard();

do $$
declare
  t text;
begin
  foreach t in array array['organization_input_requests', 'organization_input_request_files', 'organization_input_request_events'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_no_truncate', t);
    execute format('create trigger %I before truncate on public.%I for each statement execute function public.prevent_history_truncate()', t || '_no_truncate', t);
  end loop;
end $$;

-- ── helpers ──────────────────────────────────────────────────────────────────

create or replace function public.input_request_log(p_request public.organization_input_requests, p_action text, p_side text,
                                                    p_actor uuid, p_aal text, p_from text, p_to text, p_message text,
                                                    p_visible boolean, p_details jsonb)
returns void
language sql
set search_path = public
as $$
  insert into public.organization_input_request_events (request_id, organization_id, action, actor_side, actor_user_id, actor_aal,
                                                        from_status, to_status, message, visible_to_customer, details)
  values ((p_request).id, (p_request).organization_id, p_action, p_side, p_actor, p_aal, p_from, p_to,
          nullif(btrim(coalesce(p_message, '')), ''), p_visible, coalesce(p_details, '{}'));
$$;

create or replace function public.input_request_is_open(p_status text)
returns boolean
language sql
immutable
as $$
  select p_status in ('submitted', 'in_review', 'needs_info');
$$;

-- When the product a request is linked to was first published.
create or replace function public.input_request_available_since(p_product_id uuid)
returns timestamptz
language sql
stable
set search_path = public
as $$
  select min(v.published_at) from public.input_products p join public.input_product_versions v on v.product_id = p.id
   where p.id = p_product_id and p.status = 'published' and v.state in ('published', 'superseded');
$$;

-- Limits. With p_request_id: the request must be this organization's and open.
-- Raises 'Limit: …' (the server answers 429) when adding p_new_requests
-- requests or p_files files of p_bytes in total would go over a limit.
create or replace function public.input_request_check_limits(p_org uuid, p_request_id uuid, p_new_requests integer,
                                                            p_files integer, p_bytes bigint)
returns void
language plpgsql
stable
set search_path = public
as $$
declare
  v_status text;
  v_count bigint;
  v_bytes bigint;
begin
  if p_request_id is not null then
    select status into v_status from public.organization_input_requests where id = p_request_id and organization_id = p_org;
    if not found then
      raise exception 'Not found: request not found.' using errcode = 'P0001';
    end if;
    if not public.input_request_is_open(v_status) then
      raise exception 'This request is closed: start a new request instead.' using errcode = 'P0001';
    end if;
  end if;
  if coalesce(p_new_requests, 0) > 0 then
    if (select count(*) from public.organization_input_requests
         where organization_id = p_org and public.input_request_is_open(status)) + p_new_requests > 100 then
      raise exception 'Limit: your organization has 100 open requests. Wait for some to be answered before adding more.' using errcode = 'P0001';
    end if;
    if (select count(*) from public.organization_input_requests
         where organization_id = p_org and created_at > now() - interval '24 hours') + p_new_requests > 20 then
      raise exception 'Limit: your organization can send 20 requests a day. Try again tomorrow.' using errcode = 'P0001';
    end if;
  end if;
  if coalesce(p_files, 0) > 0 then
    -- Per request (a new request has none yet).
    select count(*), coalesce(sum(size_bytes), 0) into v_count, v_bytes
      from public.organization_input_request_files where request_id = p_request_id;
    if v_count + p_files > 10 then
      raise exception 'Limit: a request can have at most 10 files.' using errcode = 'P0001';
    end if;
    if v_bytes + coalesce(p_bytes, 0) > 26214400 then
      raise exception 'Limit: a request''s files can total at most 25 MB.' using errcode = 'P0001';
    end if;
    select count(*), coalesce(sum(size_bytes), 0) into v_count, v_bytes
      from public.organization_input_request_files where organization_id = p_org and created_at > now() - interval '24 hours';
    if v_count + p_files > 30 or v_bytes + coalesce(p_bytes, 0) > 104857600 then
      raise exception 'Limit: your organization can upload 30 files or 100 MB a day. Try again tomorrow.' using errcode = 'P0001';
    end if;
  end if;
end;
$$;

-- ── customer writers (the organization comes from the server) ────────────────

create or replace function public.input_request_create(p_org uuid, p_actor uuid, p_kind text, p_subject text,
                                                       p_registration_number text, p_manufacturer_name text,
                                                       p_supplier_name text, p_website text, p_details text,
                                                       p_product_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.organization_input_requests%rowtype;
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  if p_kind not in ('chemical', 'biological', 'manufacturer', 'supplier', 'package_size', 'correction') then
    raise exception 'Choose what you''re requesting.' using errcode = 'P0001';
  end if;
  if p_kind in ('package_size', 'correction') then
    if p_product_id is null or not exists (
         select 1 from public.input_products p
          where p.id = p_product_id and p.published_version_id is not null
            and (p.status = 'published' or exists (select 1 from public.organization_input_products o
                                                    where o.organization_id = p_org and o.product_id = p.id))) then
      raise exception 'Not found: choose a product from the catalog.' using errcode = 'P0001';
    end if;
  elsif p_product_id is not null then
    raise exception 'Only package size and correction requests refer to a catalog product.' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('organization_input_requests:' || p_org::text));
  perform public.input_request_check_limits(p_org, null, 1, 0, 0);
  insert into public.organization_input_requests (organization_id, kind, subject, registration_number, manufacturer_name,
                                                  supplier_name, website, details, product_id, product_version_id,
                                                  created_by, customer_seen_at)
  values (p_org, p_kind, btrim(p_subject), nullif(btrim(coalesce(p_registration_number, '')), ''),
          nullif(btrim(coalesce(p_manufacturer_name, '')), ''), nullif(btrim(coalesce(p_supplier_name, '')), ''),
          nullif(btrim(coalesce(p_website, '')), ''), nullif(btrim(coalesce(p_details, '')), ''), p_product_id,
          (select published_version_id from public.input_products where id = p_product_id), p_actor, now())
  returning * into v_row;
  perform public.input_request_log(v_row, 'submitted', 'customer', p_actor, null, null, 'submitted', null, true, '{}');
  return jsonb_build_object('requestId', v_row.id, 'version', v_row.version);
end;
$$;

-- Record a file the server stored in input-library-requests for an open request.
create or replace function public.input_request_add_file(p_org uuid, p_actor uuid, p_request_id uuid, p_storage_path text,
                                                         p_sha256 text, p_size_bytes bigint, p_mime_type text, p_original_filename text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.organization_input_requests%rowtype;
  v_id uuid;
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  perform pg_advisory_xact_lock(hashtext('organization_input_requests:' || p_org::text));
  select * into v_row from public.organization_input_requests where id = p_request_id and organization_id = p_org for update;
  if not found then
    raise exception 'Not found: request not found.' using errcode = 'P0001';
  end if;
  if not public.input_request_is_open(v_row.status) then
    raise exception 'This request is closed: start a new request instead.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'input-library-requests' and name = p_storage_path) then
    raise exception 'The file wasn''t stored.' using errcode = 'P0001';
  end if;
  select id into v_id from public.organization_input_request_files where request_id = p_request_id and sha256 = p_sha256;
  if v_id is not null then
    return jsonb_build_object('fileId', v_id, 'existing', true);
  end if;
  perform public.input_request_check_limits(p_org, p_request_id, 0, 1, p_size_bytes);
  insert into public.organization_input_request_files (request_id, organization_id, storage_path, sha256, size_bytes, mime_type,
                                                       original_filename, created_by)
  values (p_request_id, p_org, p_storage_path, p_sha256, p_size_bytes, p_mime_type, p_original_filename, p_actor)
  returning id into v_id;
  perform public.input_request_log(v_row, 'file_added', 'customer', p_actor, null, null, null, null, true,
                                   jsonb_build_object('fileId', v_id, 'filename', p_original_filename));
  return jsonb_build_object('fileId', v_id, 'existing', false);
end;
$$;

-- The customer adds information. A reply to "more information required" goes back to review.
create or replace function public.input_request_customer_reply(p_org uuid, p_actor uuid, p_request_id uuid, p_message text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.organization_input_requests%rowtype;
  v_from text;
  v_message text := btrim(coalesce(p_message, ''));
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  if char_length(v_message) < 1 or char_length(v_message) > 4000 then
    raise exception 'Write a message (up to 4,000 characters).' using errcode = 'P0001';
  end if;
  select * into v_row from public.organization_input_requests where id = p_request_id and organization_id = p_org for update;
  if not found then
    raise exception 'Not found: request not found.' using errcode = 'P0001';
  end if;
  if not public.input_request_is_open(v_row.status) then
    raise exception 'This request is closed: start a new request instead.' using errcode = 'P0001';
  end if;
  if (select count(*) from public.organization_input_request_events
       where organization_id = p_org and action = 'customer_reply' and created_at > now() - interval '24 hours') >= 100 then
    raise exception 'Limit: your organization can send 100 replies a day. Try again tomorrow.' using errcode = 'P0001';
  end if;
  v_from := v_row.status;
  update public.organization_input_requests
     set status = case when status = 'needs_info' then 'in_review' else status end,
         status_changed_at = case when status = 'needs_info' then now() else status_changed_at end,
         version = version + 1, updated_at = now(), customer_seen_at = now()
   where id = v_row.id returning * into v_row;
  perform public.input_request_log(v_row, 'customer_reply', 'customer', p_actor, null, v_from,
                                   case when v_from <> v_row.status then v_row.status end, v_message, true, '{}');
  return jsonb_build_object('requestId', v_row.id, 'version', v_row.version, 'status', v_row.status);
end;
$$;

create or replace function public.input_request_mark_seen(p_org uuid, p_actor uuid, p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  update public.organization_input_requests set customer_seen_at = now()
   where id = p_request_id and organization_id = p_org;
end;
$$;

-- ── staff writer ─────────────────────────────────────────────────────────────

-- Change status, reply, note and/or link, in one step. p_link (optional):
-- {"productId"|"manufacturerId"|"supplierId"|"packageKey": uuid or null}. The server
-- checks catalog:review_requests; the database checks the rules.
create or replace function public.input_request_staff_update(p_actor uuid, p_aal text, p_request_id uuid, p_expected_version integer,
                                                             p_status text, p_message text, p_internal_note text, p_link jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.organization_input_requests%rowtype;
  v_old public.organization_input_requests%rowtype;
  v_message text := nullif(btrim(coalesce(p_message, '')), '');
  v_note text := nullif(btrim(coalesce(p_internal_note, '')), '');
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
  v_link jsonb := coalesce(p_link, '{}');
  v_product public.input_products%rowtype;
  v_target uuid;
begin
  if p_actor is null then
    raise exception 'The person making the change is required.' using errcode = 'P0001';
  end if;
  if p_aal is null or p_aal not in ('aal1', 'aal2') then
    raise exception 'The session''s sign-in level is required.' using errcode = 'P0001';
  end if;
  if char_length(coalesce(v_message, '')) > 4000 or char_length(coalesce(v_note, '')) > 4000 then
    raise exception 'Keep messages under 4,000 characters.' using errcode = 'P0001';
  end if;
  select * into v_row from public.organization_input_requests where id = p_request_id for update;
  if not found then
    raise exception 'Not found: request not found.' using errcode = 'P0001';
  end if;
  if p_expected_version is distinct from v_row.version then
    raise exception 'This request changed since you loaded it.' using errcode = 'P0001';
  end if;
  v_old := v_row;
  if v_status = v_row.status then
    v_status := null;
  end if;
  if v_status is null and v_message is null and v_note is null and v_link = '{}'::jsonb then
    raise exception 'Nothing to change.' using errcode = 'P0001';
  end if;
  if v_status is not null and v_status not in ('submitted', 'in_review', 'needs_info', 'added', 'already_available', 'declined') then
    raise exception 'Unknown status.' using errcode = 'P0001';
  end if;
  if v_status in ('needs_info', 'added', 'already_available', 'declined') and char_length(coalesce(v_message, '')) < 3 then
    raise exception 'Write a reply to the customer for this status.' using errcode = 'P0001';
  end if;

  -- Links.
  if v_link ? 'productId' then
    v_target := nullif(v_link->>'productId', '')::uuid;
    if v_row.kind not in ('chemical', 'biological') then
      raise exception 'Only chemical and biological requests are linked to a product.' using errcode = 'P0001';
    end if;
    if v_target is not null then
      select * into v_product from public.input_products where id = v_target;
      if not found then
        raise exception 'Not found: product not found.' using errcode = 'P0001';
      end if;
      if v_product.library <> (case v_row.kind when 'chemical' then 'crop_protection' else 'biological' end) then
        raise exception 'Link a product from the matching library.' using errcode = 'P0001';
      end if;
    end if;
    v_row.linked_product_id := v_target;
  end if;
  if v_link ? 'manufacturerId' then
    v_target := nullif(v_link->>'manufacturerId', '')::uuid;
    if v_row.kind <> 'manufacturer' then
      raise exception 'Only manufacturer requests are linked to a manufacturer.' using errcode = 'P0001';
    end if;
    if v_target is not null and not exists (select 1 from public.input_manufacturers where id = v_target) then
      raise exception 'Not found: manufacturer not found.' using errcode = 'P0001';
    end if;
    v_row.linked_manufacturer_id := v_target;
  end if;
  if v_link ? 'supplierId' then
    v_target := nullif(v_link->>'supplierId', '')::uuid;
    if v_row.kind <> 'supplier' then
      raise exception 'Only supplier requests are linked to a supplier.' using errcode = 'P0001';
    end if;
    if v_target is not null and not exists (select 1 from public.input_suppliers where id = v_target) then
      raise exception 'Not found: supplier not found.' using errcode = 'P0001';
    end if;
    v_row.linked_supplier_id := v_target;
  end if;
  if v_link ? 'packageKey' then
    v_target := nullif(v_link->>'packageKey', '')::uuid;
    if v_row.kind <> 'package_size' then
      raise exception 'Only package size requests are linked to a package.' using errcode = 'P0001';
    end if;
    if v_target is not null and not exists (
         select 1 from public.input_products p join public.input_version_packages k on k.version_id = p.published_version_id
          where p.id = v_row.product_id and k.package_key = v_target) then
      raise exception 'Not found: that package isn''t in the product''s published version.' using errcode = 'P0001';
    end if;
    v_row.linked_package_key := v_target;
  end if;

  -- "Approved and added" / "Already available" point at something customers can
  -- use: checked when a request gets one of those statuses, and when the link
  -- of a request that has one changes.
  if v_status in ('added', 'already_available')
     or (v_row.status in ('added', 'already_available')
         and (v_old.linked_product_id, v_old.linked_manufacturer_id, v_old.linked_supplier_id, v_old.linked_package_key)
             is distinct from (v_row.linked_product_id, v_row.linked_manufacturer_id, v_row.linked_supplier_id, v_row.linked_package_key)) then
    if v_row.kind = 'package_size' then
      if not exists (select 1 from public.input_products p join public.input_version_packages k on k.version_id = p.published_version_id
                      where p.id = v_row.product_id and p.status = 'published' and k.package_key = v_row.linked_package_key) then
        raise exception 'Choose the package in the product''s published version first: publish the version with the new package before marking the request.' using errcode = 'P0001';
      end if;
      if coalesce(v_status, v_row.status) = 'added' and exists (
           select 1 from public.input_version_packages k where k.version_id = v_row.product_version_id and k.package_key = v_row.linked_package_key) then
        raise exception 'That package was already in the product when the customer asked: use Already available.' using errcode = 'P0001';
      end if;
    end if;
    if v_row.kind = 'correction' then
      if coalesce(v_status, v_row.status) = 'already_available' then
        raise exception 'A correction is either published (Approved and added) or declined with an explanation.' using errcode = 'P0001';
      end if;
      if not exists (select 1 from public.input_products p
                      where p.id = v_row.product_id and p.status = 'published' and p.published_version_id <> v_row.product_version_id) then
        raise exception 'Publish the corrected version first: the product hasn''t changed since the customer reported it.' using errcode = 'P0001';
      end if;
    end if;
    if v_row.kind in ('chemical', 'biological') and not exists (
         select 1 from public.input_products where id = v_row.linked_product_id and status = 'published') then
      raise exception 'Link the published product first: it must be published before the request is marked available.' using errcode = 'P0001';
    end if;
    if v_row.kind = 'manufacturer' and not exists (select 1 from public.input_manufacturers where id = v_row.linked_manufacturer_id and status = 'active') then
      raise exception 'Link the active manufacturer first.' using errcode = 'P0001';
    end if;
    if v_row.kind = 'supplier' and not exists (select 1 from public.input_suppliers where id = v_row.linked_supplier_id and status = 'active') then
      raise exception 'Link the active supplier first.' using errcode = 'P0001';
    end if;
  end if;

  update public.organization_input_requests
     set status = coalesce(v_status, status),
         status_changed_at = case when v_status is not null then now() else status_changed_at end,
         linked_product_id = v_row.linked_product_id, linked_manufacturer_id = v_row.linked_manufacturer_id,
         linked_supplier_id = v_row.linked_supplier_id, linked_package_key = v_row.linked_package_key,
         last_staff_event_at = case when v_status is not null or v_message is not null then now() else last_staff_event_at end,
         version = version + 1, updated_at = now()
   where id = v_row.id returning * into v_row;

  if (v_old.linked_product_id, v_old.linked_manufacturer_id, v_old.linked_supplier_id, v_old.linked_package_key)
     is distinct from (v_row.linked_product_id, v_row.linked_manufacturer_id, v_row.linked_supplier_id, v_row.linked_package_key) then
    perform public.input_request_log(v_row, 'linked', 'staff', p_actor, p_aal, null, null, null, false,
      jsonb_build_object('productId', v_row.linked_product_id, 'manufacturerId', v_row.linked_manufacturer_id,
                         'supplierId', v_row.linked_supplier_id, 'packageKey', v_row.linked_package_key));
  end if;
  if v_status is not null then
    perform public.input_request_log(v_row, 'status_changed', 'staff', p_actor, p_aal, v_old.status, v_status, v_message, true, '{}');
  elsif v_message is not null then
    perform public.input_request_log(v_row, 'staff_reply', 'staff', p_actor, p_aal, null, null, v_message, true, '{}');
  end if;
  if v_note is not null then
    perform public.input_request_log(v_row, 'internal_note', 'staff', p_actor, p_aal, null, null, v_note, false, '{}');
  end if;
  return jsonb_build_object('requestId', v_row.id, 'version', v_row.version, 'status', v_row.status);
end;
$$;

-- ── customer reads (their own organization only) ─────────────────────────────

create or replace function public.input_request_org_json(p_row public.organization_input_requests)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', (p_row).id, 'kind', (p_row).kind, 'status', (p_row).status, 'subject', (p_row).subject,
    'registrationNumber', (p_row).registration_number, 'manufacturerName', (p_row).manufacturer_name,
    'supplierName', (p_row).supplier_name, 'website', (p_row).website, 'details', (p_row).details,
    'createdAt', (p_row).created_at, 'statusChangedAt', (p_row).status_changed_at,
    'product', (select jsonb_build_object('id', p.id, 'tradeName', v.trade_name)
                  from public.input_products p join public.input_product_versions v on v.id = p.published_version_id
                 where p.id = (p_row).product_id),
    'availableProduct', (select jsonb_build_object('id', p.id, 'tradeName', v.trade_name, 'library', p.library,
                                                   'enabled', exists (select 1 from public.organization_input_products o
                                                                       where o.organization_id = (p_row).organization_id
                                                                         and o.product_id = p.id and o.status = 'enabled'))
                           from public.input_products p join public.input_product_versions v on v.id = p.published_version_id
                          where p.id = (p_row).linked_product_id and p.status = 'published'),
    'availableDirectoryName', case when (p_row).status in ('added', 'already_available') then
                                coalesce((select name from public.input_manufacturers where id = (p_row).linked_manufacturer_id and status = 'active'),
                                         (select name from public.input_suppliers where id = (p_row).linked_supplier_id and status = 'active')) end,
    'availablePackage', case when (p_row).status in ('added', 'already_available') then
                          (select jsonb_build_object('sizeValue', k.size_value, 'sizeUnit', k.size_unit, 'containerType', k.container_type)
                             from public.input_products p join public.input_version_packages k on k.version_id = p.published_version_id
                            where p.id = (p_row).product_id and p.status = 'published' and k.package_key = (p_row).linked_package_key) end,
    -- A linked product's first publication notifies once per organization and
    -- product: on the organization's earliest request linked to it.
    'unread', coalesce((p_row).last_staff_event_at > coalesce((p_row).customer_seen_at, '-infinity'::timestamptz), false)
              or (coalesce(public.input_request_available_since((p_row).linked_product_id) > coalesce((p_row).customer_seen_at, '-infinity'::timestamptz), false)
                  and not exists (select 1 from public.organization_input_requests x
                                   where x.organization_id = (p_row).organization_id and x.linked_product_id = (p_row).linked_product_id
                                     and (x.created_at, x.id) < ((p_row).created_at, (p_row).id)))
  );
$$;

-- p: {status ('open'|'closed'|'all'|a status), limit, offset}
create or replace function public.input_request_list_org(p_org uuid, p jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  with mine as (
    select r.*, public.input_request_org_json(r) as j from public.organization_input_requests r where r.organization_id = p_org
  ), filtered as (
    select * from mine m
     where case coalesce(p->>'status', 'all')
             when 'all' then true
             when 'open' then public.input_request_is_open(m.status)
             when 'closed' then not public.input_request_is_open(m.status)
             else m.status = p->>'status' end
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'unread', (select count(*) from mine where (j->>'unread')::boolean),
    'items', (select coalesce(jsonb_agg(j order by created_at desc), '[]') from (
               select j, created_at from filtered order by created_at desc
                limit least(greatest(coalesce((p->>'limit')::int, 50), 1), 200) offset greatest(coalesce((p->>'offset')::int, 0), 0)) page)
  );
$$;

create or replace function public.input_request_detail_org(p_org uuid, p_request_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select public.input_request_org_json(r) || jsonb_build_object(
    'events', (select coalesce(jsonb_agg(jsonb_build_object('action', e.action, 'side', e.actor_side,
                 'actorUserId', case when e.actor_side = 'customer' then e.actor_user_id end,
                 'fromStatus', e.from_status, 'toStatus', e.to_status, 'message', e.message,
                 'filename', e.details->>'filename', 'createdAt', e.created_at) order by e.seq), '[]')
                 from public.organization_input_request_events e where e.request_id = r.id and e.visible_to_customer),
    'files', (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'filename', f.original_filename, 'mimeType', f.mime_type,
                 'sizeBytes', f.size_bytes, 'createdAt', f.created_at) order by f.created_at), '[]')
                from public.organization_input_request_files f where f.request_id = r.id)
  )
  from public.organization_input_requests r
  where r.id = p_request_id and r.organization_id = p_org;
$$;

create or replace function public.input_request_file_org(p_org uuid, p_file_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object('storagePath', storage_path, 'filename', original_filename)
    from public.organization_input_request_files where id = p_file_id and organization_id = p_org;
$$;

-- ── staff reads ──────────────────────────────────────────────────────────────

-- p: {status ('open'|'all'|a status), kind, q, organizationId, linkedProductId, limit, offset}
create or replace function public.input_request_queue(p jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  with base as (
    select r.*, o.name as organization_name from public.organization_input_requests r join public.organizations o on o.id = r.organization_id
  ), filtered as (
    select * from base b
     where case coalesce(p->>'status', 'open')
             when 'all' then true when 'open' then public.input_request_is_open(b.status) else b.status = p->>'status' end
       and (nullif(p->>'kind', '') is null or b.kind = p->>'kind')
       and (nullif(p->>'organizationId', '') is null or b.organization_id = (p->>'organizationId')::uuid)
       and (nullif(p->>'linkedProductId', '') is null or b.linked_product_id = (p->>'linkedProductId')::uuid)
       and (nullif(btrim(p->>'q'), '') is null
            or b.subject ilike '%' || btrim(p->>'q') || '%' or b.organization_name ilike '%' || btrim(p->>'q') || '%'
            or b.manufacturer_name ilike '%' || btrim(p->>'q') || '%' or b.supplier_name ilike '%' || btrim(p->>'q') || '%'
            or public.input_normalize_registration(b.registration_number) = public.input_normalize_registration(p->>'q'))
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'counts', (select coalesce(jsonb_object_agg(status, n), '{}') from (select status, count(*) n from base group by status) c),
    'items', (select coalesce(jsonb_agg(item order by created_at), '[]') from (
      select f.created_at, jsonb_build_object('id', f.id, 'kind', f.kind, 'status', f.status, 'subject', f.subject,
               'registrationNumber', f.registration_number, 'organizationId', f.organization_id, 'organizationName', f.organization_name,
               'createdAt', f.created_at, 'statusChangedAt', f.status_changed_at, 'version', f.version,
               'linkedProductId', f.linked_product_id, 'fileCount', (select count(*) from public.organization_input_request_files x where x.request_id = f.id),
               'awaitingStaff', coalesce((select max(e.created_at) from public.organization_input_request_events e
                                           where e.request_id = f.id and e.actor_side = 'customer') > coalesce(f.last_staff_event_at, '-infinity'::timestamptz), false)
             ) as item
        from filtered f order by f.created_at
       limit least(greatest(coalesce((p->>'limit')::int, 50), 1), 200) offset greatest(coalesce((p->>'offset')::int, 0), 0)) page)
  );
$$;

create or replace function public.input_request_staff_detail(p_request_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', r.id, 'kind', r.kind, 'status', r.status, 'version', r.version, 'subject', r.subject,
    'registrationNumber', r.registration_number, 'manufacturerName', r.manufacturer_name, 'supplierName', r.supplier_name,
    'website', r.website, 'details', r.details, 'createdAt', r.created_at, 'createdBy', r.created_by,
    'statusChangedAt', r.status_changed_at, 'organizationId', r.organization_id, 'organizationName', o.name,
    'product', (select jsonb_build_object('id', p.id, 'status', p.status, 'tradeName', v.trade_name)
                  from public.input_products p join public.input_product_versions v on v.id = coalesce(p.published_version_id, p.draft_version_id)
                 where p.id = r.product_id),
    'linkedProduct', (select jsonb_build_object('id', p.id, 'status', p.status, 'library', p.library, 'tradeName', v.trade_name)
                        from public.input_products p
                        join public.input_product_versions v on v.id = coalesce(p.published_version_id, p.draft_version_id,
                               (select x.id from public.input_product_versions x where x.product_id = p.id order by x.created_at desc limit 1))
                       where p.id = r.linked_product_id),
    'linkedManufacturer', (select jsonb_build_object('id', m.id, 'name', m.name, 'status', m.status) from public.input_manufacturers m where m.id = r.linked_manufacturer_id),
    'linkedSupplier', (select jsonb_build_object('id', s.id, 'name', s.name, 'status', s.status) from public.input_suppliers s where s.id = r.linked_supplier_id),
    'linkedPackageKey', r.linked_package_key,
    -- Package size and correction requests: has a newer version been published
    -- since the customer asked, and which packages does the published version have?
    'productUpdatedSinceRequest', (select p.published_version_id is distinct from r.product_version_id
                                     from public.input_products p where p.id = r.product_id),
    'packages', case when r.kind = 'package_size' then
                  (select coalesce(jsonb_agg(jsonb_build_object('packageKey', k.package_key, 'sizeValue', k.size_value, 'sizeUnit', k.size_unit,
                            'containerType', k.container_type,
                            'newSinceRequest', not exists (select 1 from public.input_version_packages o
                                                            where o.version_id = r.product_version_id and o.package_key = k.package_key))
                            order by k.position), '[]')
                     from public.input_products p join public.input_version_packages k on k.version_id = p.published_version_id
                    where p.id = r.product_id) end,
    'events', (select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'action', e.action, 'side', e.actor_side, 'actorUserId', e.actor_user_id,
                 'actorAal', e.actor_aal, 'fromStatus', e.from_status, 'toStatus', e.to_status, 'message', e.message,
                 'visibleToCustomer', e.visible_to_customer, 'details', e.details, 'createdAt', e.created_at) order by e.seq), '[]')
                 from public.organization_input_request_events e where e.request_id = r.id),
    'files', (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'filename', f.original_filename, 'mimeType', f.mime_type,
                 'sizeBytes', f.size_bytes, 'sha256', f.sha256, 'createdAt', f.created_at) order by f.created_at), '[]')
                from public.organization_input_request_files f where f.request_id = r.id),
    -- Other organizations' requests for the same thing (staff only).
    'related', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'status', x.status, 'subject', x.subject, 'kind', x.kind,
                  'organizationName', xo.name, 'createdAt', x.created_at) order by x.created_at), '[]')
                  from public.organization_input_requests x join public.organizations xo on xo.id = x.organization_id
                 where x.id <> r.id
                   and ((r.linked_product_id is not null and x.linked_product_id = r.linked_product_id)
                        or (r.product_id is not null and x.product_id = r.product_id)
                        or (r.linked_manufacturer_id is not null and x.linked_manufacturer_id = r.linked_manufacturer_id)
                        or (r.linked_supplier_id is not null and x.linked_supplier_id = r.linked_supplier_id)
                        or (r.registration_number is not null
                            and public.input_normalize_registration(x.registration_number) = public.input_normalize_registration(r.registration_number))
                        or (x.kind = r.kind and public.input_normalize_name(x.subject) = public.input_normalize_name(r.subject))))
  )
  from public.organization_input_requests r join public.organizations o on o.id = r.organization_id
  where r.id = p_request_id;
$$;

create or replace function public.input_request_file_staff(p_file_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object('storagePath', storage_path, 'filename', original_filename)
    from public.organization_input_request_files where id = p_file_id;
$$;

-- ── files: a private bucket (server only; no storage policies) ───────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('input-library-requests', 'input-library-requests', false, 10485760,
        array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- A request's file can't be deleted, overwritten, moved or renamed through
-- Storage by any caller, the server included.
create or replace function public.organization_input_request_files_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.bucket_id = 'input-library-requests' and exists (select 1 from public.organization_input_request_files f where f.storage_path = old.name) then
      raise exception 'Request files can''t be deleted or replaced.' using errcode = 'P0001';
    end if;
    return old;
  end if;
  if old.bucket_id = 'input-library-requests' and exists (select 1 from public.organization_input_request_files f where f.storage_path = old.name)
     and (new.bucket_id is distinct from old.bucket_id or new.name is distinct from old.name
          or new.version is distinct from old.version or new.metadata is distinct from old.metadata) then
    raise exception 'Request files can''t be deleted or replaced.' using errcode = 'P0001';
  end if;
  if new.bucket_id = 'input-library-requests' and (new.bucket_id is distinct from old.bucket_id or new.name is distinct from old.name)
     and exists (select 1 from public.organization_input_request_files f where f.storage_path = new.name) then
    raise exception 'Request files can''t be deleted or replaced.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists organization_input_request_files_guard on storage.objects;
create trigger organization_input_request_files_guard
  before update or delete on storage.objects
  for each row execute function public.organization_input_request_files_guard();

-- ── grants: the server reads; only the writers above change anything ─────────
do $$
declare
  t text;
  f regprocedure;
begin
  foreach t in array array['organization_input_requests', 'organization_input_request_files', 'organization_input_request_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, public, service_role', t);
    execute format('grant select on table public.%I to service_role', t);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and (p.proname like 'input\_request\_%' or p.proname like 'organization\_input\_request%') loop
    execute format('revoke all on function %s from anon, authenticated, public, service_role', f);
  end loop;
end $$;

grant execute on function public.input_request_create(uuid, uuid, text, text, text, text, text, text, text, uuid) to service_role;
grant execute on function public.input_request_add_file(uuid, uuid, uuid, text, text, bigint, text, text) to service_role;
grant execute on function public.input_request_check_limits(uuid, uuid, integer, integer, bigint) to service_role;
grant execute on function public.input_request_customer_reply(uuid, uuid, uuid, text) to service_role;
grant execute on function public.input_request_mark_seen(uuid, uuid, uuid) to service_role;
grant execute on function public.input_request_staff_update(uuid, text, uuid, integer, text, text, text, jsonb) to service_role;
grant execute on function public.input_request_list_org(uuid, jsonb) to service_role;
grant execute on function public.input_request_detail_org(uuid, uuid) to service_role;
grant execute on function public.input_request_file_org(uuid, uuid) to service_role;
grant execute on function public.input_request_queue(jsonb) to service_role;
grant execute on function public.input_request_staff_detail(uuid) to service_role;
grant execute on function public.input_request_file_staff(uuid) to service_role;
-- Read helpers the reads above call (they run as the caller).
grant execute on function public.input_request_org_json(public.organization_input_requests) to service_role;
grant execute on function public.input_request_is_open(text) to service_role;
grant execute on function public.input_request_available_since(uuid) to service_role;

-- ── end state ────────────────────────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array['organization_input_requests', 'organization_input_request_files', 'organization_input_request_events'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '0182 aborted: row level security is off on public.%', t;
    end if;
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass) then
      raise exception '0182 aborted: unexpected policy on public.%', t;
    end if;
    if has_table_privilege('anon', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger')
       or has_table_privilege('authenticated', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0182 aborted: a customer role can reach public.%', t;
    end if;
    if has_table_privilege('service_role', 'public.' || t, 'insert, update, delete, truncate, references, trigger') then
      raise exception '0182 aborted: service_role can write public.% directly', t;
    end if;
    if not exists (select 1 from pg_trigger where tgrelid = ('public.' || t)::regclass and not tgisinternal and (tgtype & 32) <> 0) then
      raise exception '0182 aborted: public.% has no truncate guard', t;
    end if;
  end loop;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
              and (p.proname like 'input\_%' or p.proname like 'organization\_input\_%')
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) then
    raise exception '0182 aborted: a customer role can run a product library function';
  end if;
  if exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid
              where c.relnamespace = 'public'::regnamespace and c.relname like 'input\_%' and a.attnum > 0 and not a.attisdropped
                and a.attname ~ '(price|cost|currency|amount_paid|discount|organization)') then
    raise exception '0182 aborted: a price, cost or organization column exists in the product libraries';
  end if;
  if not exists (select 1 from storage.buckets where id = 'input-library-requests' and not public) then
    raise exception '0182 aborted: the input-library-requests bucket is missing or public';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
              and (coalesce(qual, '') || coalesce(with_check, '')) like '%input-library-requests%') then
    raise exception '0182 aborted: a storage policy mentions the input-library-requests bucket';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
              and roles && array['anon', 'authenticated', 'public']::name[]
              and (coalesce(qual, '') || coalesce(with_check, '')) not like '%bucket_id%') then
    raise exception '0182 aborted: a customer storage policy applies to every bucket';
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'organization_input_request_files_guard' and tgrelid = 'storage.objects'::regclass and tgenabled <> 'D') then
    raise exception '0182 aborted: the request-file guard is missing';
  end if;
end $$;

commit;
