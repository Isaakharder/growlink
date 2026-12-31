-- 0185: regulatory eligibility for Pest Control chemicals linked to the catalog.
--
-- Since 0184 a chemical can be linked to a catalog product, but jobs still use
-- the chemical's own record: an active chemical linked to a suspended or
-- cancelled product could still be planned. From here on the database decides
-- whether a linked chemical may be used, from the product's current published
-- version and the organization's regulatory country:
--
--   eligible                   registered in the organization's country
--   commercially_discontinued  archived by GrowLink as no longer sold, and
--                              still registered there: existing stock can be
--                              used (a commercial decision isn't a legal one)
--   ineligible                 suspended, cancelled or discontinued there, or
--                              archived by GrowLink for a regulatory reason
--   unknown                    no country set, no registration for the
--                              country, an unknown status, registrations that
--                              disagree, or archived without a stated reason
--   unlinked                   not linked: legacy chemicals keep working as
--                              before
--
-- eligible, commercially_discontinued and unlinked are allowed; ineligible and
-- unknown are not. A discontinued registration is refused because a verified
-- use-up period isn't recorded yet; pest_product_eligibility is the one place
-- such a period would be added (a future 'use_up' status, allowed until its
-- end date).
--
-- Where it is enforced (all in the database, so no client can skip it):
--   * Jobs: a chemical that isn't allowed can't be put on a new job, moved
--     onto a job, or used by a reopened job (the 0183 trigger, extended).
--     Reactivating a chemical changes nothing here: the check reads the link.
--   * Open jobs: no new tank can be started (a mix inserted as active) while
--     the job's chemical isn't allowed. Tanks already recorded can be
--     corrected and closed, a tank already applied can be recorded as
--     finished, progress can be recorded, and the job can be completed (stock
--     is deducted for what was applied) or cancelled. Nothing recorded is
--     changed or deleted.
--   * Links: a chemical linked to a product that isn't allowed can't be
--     unlinked, and can only be relinked to a product whose registration
--     number matches the chemical's (trigger on pest_chemical_catalog_links,
--     whatever writes it); its registration number can't be edited meanwhile
--     (trigger on pest_chemicals), so it can't be changed to fit another
--     product. Linking an unlinked chemical to such a product is allowed: it
--     records what the chemical is, and blocks it.
--
-- Races: the job and mix checks lock the chemical, its link, the product and
-- the organization's settings row FOR SHARE before reading them; the writers
-- of each (link writers, catalog publish/archive, settings) lock the same row
-- FOR UPDATE. Whichever commits second sees the other's result.
--
-- Also added:
--   organization_settings.regulatory_country   ISO country whose registrations
--     apply (null = not set: linked chemicals are 'unknown'); recorded in
--     organization_settings_events like the other settings.
--   input_products.archive_kind   'commercial' or 'regulatory', given when
--     GrowLink staff archive a product (null = not stated); cleared on restore.
--   input_product_set_status gains p_archive_kind (default null, so the
--     server deployed before this migration keeps working).
--
-- Nothing changes for chemicals that aren't linked, and no existing row is
-- changed (no chemical is linked in production when this is applied).
--
-- Rollback:
--   drop trigger pest_job_mixes_eligibility on public.pest_job_mixes;
--   drop trigger pest_chemical_catalog_links_eligibility on public.pest_chemical_catalog_links;
--   drop trigger pest_chemicals_registration_guard on public.pest_chemicals;
--   then re-run the 0183 definition of public.pest_control_todos_chemical_active();
--   drop function public.pest_chemicals_eligibility(uuid), public.pest_products_eligibility(uuid, uuid, uuid[]),
--     public.pest_chemical_eligibility(uuid, uuid, boolean), public.pest_product_eligibility(uuid, uuid, text, boolean);
--   (the two new columns and their history can stay; input_product_set_status
--   keeps working with its default.)

begin;

-- ── settings: the organization's regulatory country ─────────────────────────
alter table public.organization_settings
  add column if not exists regulatory_country text check (regulatory_country ~ '^[A-Z]{2}$');
alter table public.organization_settings_events
  add column if not exists regulatory_country text;

create or replace function public.organization_settings_record_event()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE'
     and (new.currency, new.length_unit, new.area_unit, new.volume_unit, new.mass_unit, new.temperature_unit, new.regulatory_country)
         is not distinct from
         (old.currency, old.length_unit, old.area_unit, old.volume_unit, old.mass_unit, old.temperature_unit, old.regulatory_country) then
    return new;
  end if;
  insert into public.organization_settings_events
    (organization_id, currency, length_unit, area_unit, volume_unit, mass_unit, temperature_unit, regulatory_country, changed_by)
  values
    (new.organization_id, new.currency, new.length_unit, new.area_unit, new.volume_unit, new.mass_unit, new.temperature_unit,
     new.regulatory_country, new.updated_by);
  return new;
end;
$$;

-- ── catalog: why a product was archived ──────────────────────────────────────
alter table public.input_products
  add column if not exists archive_kind text check (archive_kind in ('commercial', 'regulatory'));

create or replace function public.input_products_archive_kind()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status <> 'archived' then
    new.archive_kind := null;
  end if;
  return new;
end;
$$;
drop trigger if exists input_products_archive_kind on public.input_products;
create trigger input_products_archive_kind before insert or update on public.input_products
  for each row execute function public.input_products_archive_kind();

drop function if exists public.input_product_set_status(uuid, text, uuid, text, integer, text);
create or replace function public.input_product_set_status(
  p_actor uuid, p_aal text, p_product_id uuid, p_status text, p_expected_version integer, p_reason text,
  p_archive_kind text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := public.input_check_actor(p_actor, p_aal, p_reason, true);
  v_product public.input_products%rowtype;
begin
  if p_status not in ('archived', 'published') then
    raise exception 'Unknown product change.' using errcode = 'P0001';
  end if;
  if p_archive_kind is not null and (p_status <> 'archived' or p_archive_kind not in ('commercial', 'regulatory')) then
    raise exception 'Say whether the product is archived for commercial or regulatory reasons.' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('input_product:' || p_product_id::text));
  select * into v_product from public.input_products where id = p_product_id for update;
  if not found then
    raise exception 'Product not found.' using errcode = 'P0001';
  end if;
  if p_expected_version is distinct from v_product.version then
    raise exception 'This product changed since you loaded it.' using errcode = 'P0001';
  end if;
  if p_status = 'archived' then
    if v_product.status = 'archived' then
      raise exception 'This product is already archived.' using errcode = 'P0001';
    end if;
    if v_product.published_version_id is null then
      raise exception 'A product that was never published is discarded, not archived.' using errcode = 'P0001';
    end if;
  else
    if v_product.status <> 'archived' or v_product.published_version_id is null then
      raise exception 'Only an archived product that was published can be restored.' using errcode = 'P0001';
    end if;
  end if;
  update public.input_products
     set status = p_status, version = version + 1, updated_by = p_actor, updated_at = now(),
         archived_at = case when p_status = 'archived' then now() end,
         archived_by = case when p_status = 'archived' then p_actor end,
         archive_kind = case when p_status = 'archived' then p_archive_kind end
   where id = p_product_id
   returning * into v_product;
  perform public.input_log('product', p_product_id, p_product_id, case when p_status = 'archived' then 'archived' else 'restored' end,
                           p_actor, p_aal, v_reason,
                           case when p_status = 'archived' then jsonb_build_object('archiveKind', p_archive_kind) else '{}'::jsonb end);
  return jsonb_build_object('productId', p_product_id, 'version', v_product.version, 'status', v_product.status,
                            'archiveKind', v_product.archive_kind);
end;
$$;

-- ── eligibility ──────────────────────────────────────────────────────────────

-- Whether an organization may use a catalog product, from the product's
-- current published version and the organization's regulatory country.
-- p_registration_number: the chemical's own number, used to pick the
-- registration when the product has several in the country.
-- p_lock: lock the product and the settings row FOR SHARE (job and mix
-- checks, link changes) so a concurrent change waits or is waited for.
-- SECURITY DEFINER because a row lock needs more than the server's SELECT on
-- the catalog and link tables; only the server can run it, and it only reads.
create or replace function public.pest_product_eligibility(p_org uuid, p_product_id uuid, p_registration_number text, p_lock boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.input_products%rowtype;
  v_country text;
  v_norm text := public.input_normalize_registration(p_registration_number);
  v_n integer;
  v_statuses text[];
  v_reg_status text;
  v_reg_number text;
  v_status text;
  v_reason text;
  v_base jsonb;
begin
  if p_lock then
    select * into p from public.input_products where id = p_product_id for share;
    perform 1 from public.organization_settings where organization_id = p_org for share;
  else
    select * into p from public.input_products where id = p_product_id;
  end if;
  select s.regulatory_country into v_country from public.organization_settings s where s.organization_id = p_org;

  v_base := jsonb_build_object('productId', p_product_id, 'versionId', p.published_version_id, 'country', v_country,
                               'productStatus', p.status, 'archiveKind', p.archive_kind);
  if p.id is null or p.published_version_id is null then
    return v_base || jsonb_build_object('status', 'unknown', 'allowed', false,
      'reason', 'This product has no published information in the catalog.');
  end if;
  if v_country is null then
    return v_base || jsonb_build_object('status', 'unknown', 'allowed', false,
      'reason', 'Your organization''s country for registrations isn''t set. An owner or admin sets it on the Link chemicals page.');
  end if;

  select count(*), array_agg(distinct coalesce(vr.registration_status, 'unknown'))
    into v_n, v_statuses
    from public.input_version_registrations vr
    join public.input_registrations r on r.id = vr.registration_id
   where vr.version_id = p.published_version_id and r.country_code = v_country;

  if v_norm is not null then
    select coalesce(vr.registration_status, 'unknown'), r.registration_number into v_reg_status, v_reg_number
      from public.input_version_registrations vr
      join public.input_registrations r on r.id = vr.registration_id
     where vr.version_id = p.published_version_id and r.country_code = v_country and r.normalized_number = v_norm
     limit 1;
  end if;
  if v_reg_status is null and v_n = 1 then
    select coalesce(vr.registration_status, 'unknown'), r.registration_number into v_reg_status, v_reg_number
      from public.input_version_registrations vr
      join public.input_registrations r on r.id = vr.registration_id
     where vr.version_id = p.published_version_id and r.country_code = v_country;
  elsif v_reg_status is null and v_n > 1 and array_length(v_statuses, 1) = 1 then
    v_reg_status := v_statuses[1];
  end if;

  if v_n = 0 then
    v_status := 'unknown';
    v_reason := format('The catalog has no registration for this product in %s.', v_country);
  elsif v_reg_status is null then
    v_status := 'unknown';
    v_reason := format('This product has several registrations in %s with different statuses, and none matches the chemical''s registration number.', v_country);
  elsif v_reg_status = 'registered' then
    v_status := 'eligible';
    v_reason := null;
  elsif v_reg_status = 'suspended' then
    v_status := 'ineligible';
    v_reason := format('Its registration in %s is suspended.', v_country);
  elsif v_reg_status = 'cancelled' then
    v_status := 'ineligible';
    v_reason := format('Its registration in %s is cancelled.', v_country);
  elsif v_reg_status = 'discontinued' then
    v_status := 'ineligible';
    v_reason := format('Its registration in %s is discontinued. Using remaining stock needs a verified use-up period, which GrowLink doesn''t record yet.', v_country);
  else
    v_status := 'unknown';
    v_reason := format('Its registration status in %s is unknown.', v_country);
  end if;

  if p.status = 'archived' then
    if p.archive_kind = 'regulatory' then
      v_status := 'ineligible';
      v_reason := 'GrowLink archived this product for a regulatory reason.';
    elsif p.archive_kind is null and v_status = 'eligible' then
      v_status := 'unknown';
      v_reason := 'GrowLink archived this product without saying whether it was for commercial or regulatory reasons.';
    elsif p.archive_kind = 'commercial' and v_status = 'eligible' then
      v_status := 'commercially_discontinued';
      v_reason := format('No longer sold, but still registered in %s: existing stock can be used.', v_country);
    end if;
  end if;

  return v_base || jsonb_build_object('status', v_status, 'allowed', v_status in ('eligible', 'commercially_discontinued'),
                                      'reason', v_reason, 'registrationNumber', v_reg_number, 'registrationStatus', v_reg_status);
end;
$$;

-- A chemical's eligibility: 'unlinked' (allowed) unless it is linked. The
-- caller locks the chemical first when p_lock (the job and mix checks do).
create or replace function public.pest_chemical_eligibility(p_org uuid, p_chemical uuid, p_lock boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_product uuid;
  v_number text;
begin
  select c.registration_number into v_number from public.pest_chemicals c where c.id = p_chemical and c.organization_id = p_org;
  if p_lock then
    select l.product_id into v_product from public.pest_chemical_catalog_links l
     where l.chemical_id = p_chemical and l.organization_id = p_org for share;
  else
    select l.product_id into v_product from public.pest_chemical_catalog_links l
     where l.chemical_id = p_chemical and l.organization_id = p_org;
  end if;
  if v_product is null then
    return jsonb_build_object('status', 'unlinked', 'allowed', true, 'reason', null);
  end if;
  return public.pest_product_eligibility(p_org, v_product, v_number, p_lock);
end;
$$;

-- Reads for the server: every linked chemical of an organization, and a list
-- of candidate products for one chemical (keyed by id).
create or replace function public.pest_chemicals_eligibility(p_org uuid)
returns jsonb
language sql
set search_path = public
as $$
  select coalesce(jsonb_object_agg(c.id, public.pest_product_eligibility(p_org, l.product_id, c.registration_number, false)), '{}'::jsonb)
    from public.pest_chemicals c
    join public.pest_chemical_catalog_links l on l.chemical_id = c.id and l.organization_id = c.organization_id
   where c.organization_id = p_org and l.product_id is not null;
$$;

create or replace function public.pest_products_eligibility(p_org uuid, p_chemical uuid, p_products uuid[])
returns jsonb
language sql
set search_path = public
as $$
  select coalesce(jsonb_object_agg(x.id, public.pest_product_eligibility(p_org, x.id, c.registration_number, false)), '{}'::jsonb)
    from (select distinct unnest(coalesce(p_products, '{}'::uuid[])) id) x
    left join public.pest_chemicals c on c.id = p_chemical and c.organization_id = p_org
   where cardinality(coalesce(p_products, '{}'::uuid[])) <= 50;
$$;

-- ── jobs: inactive or not-allowed chemicals stay off new work ───────────────
-- Replaces the 0183 trigger function (same trigger). Runs when a job is
-- created, its chemical changes, or it becomes open again. Locks the chemical
-- (FOR SHARE) and, through pest_chemical_eligibility, its link, the product
-- and the settings row.
create or replace function public.pest_control_todos_chemical_active()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_active boolean;
  v_elig jsonb;
begin
  if new.chemical_id is null or new.status not in ('pending', 'in_progress') then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.chemical_id is not distinct from old.chemical_id
     and old.status in ('pending', 'in_progress') then
    return new;
  end if;
  select c.active into v_active
    from public.pest_chemicals c
   where c.id = new.chemical_id and c.organization_id = new.organization_id
   for share;
  if not found then
    raise exception 'Chemical not found' using errcode = 'GL404';
  end if;
  if not v_active then
    raise exception 'This chemical is inactive. Reactivate it in Pest Control Inventory to use it on a job.' using errcode = 'GL422';
  end if;
  v_elig := public.pest_chemical_eligibility(new.organization_id, new.chemical_id, true);
  if not (v_elig->>'allowed')::boolean then
    raise exception 'This chemical can''t be used on a job: %', coalesce(v_elig->>'reason', 'its product isn''t allowed.') using errcode = 'GL422';
  end if;
  return new;
end;
$$;

-- ── open jobs: no new tank while the chemical isn't allowed ──────────────────
-- A mix inserted as 'active' starts a tank; a mix inserted as 'completed'
-- records one already applied, and legacy mixes imported from before 0158
-- ('planned_estimate') are past work. Only the first is refused.
create or replace function public.pest_job_mixes_eligibility()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_chemical uuid;
  v_elig jsonb;
begin
  if new.status <> 'active' or new.amount_source <> 'recorded' then
    return new;
  end if;
  select t.chemical_id into v_chemical from public.pest_control_todos t
   where t.id = new.todo_id and t.organization_id = new.organization_id;
  if v_chemical is null then
    return new;
  end if;
  perform 1 from public.pest_chemicals c where c.id = v_chemical and c.organization_id = new.organization_id for share;
  v_elig := public.pest_chemical_eligibility(new.organization_id, v_chemical, true);
  if not (v_elig->>'allowed')::boolean then
    raise exception 'No new tank can be started for this job: %. Record tanks already applied as finished, then complete or cancel the job.',
      rtrim(coalesce(v_elig->>'reason', 'its product isn''t allowed'), '.') using errcode = 'GL422';
  end if;
  return new;
end;
$$;
drop trigger if exists pest_job_mixes_eligibility on public.pest_job_mixes;
create trigger pest_job_mixes_eligibility before insert on public.pest_job_mixes
  for each row execute function public.pest_job_mixes_eligibility();

-- ── links: unlinking or relinking can't get around a block ──────────────────
create or replace function public.pest_chemical_catalog_links_eligibility()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_number text;
  v_elig jsonb;
begin
  if old.product_id is null or new.product_id is not distinct from old.product_id then
    return new;
  end if;
  select c.registration_number into v_number from public.pest_chemicals c
   where c.id = old.chemical_id and c.organization_id = old.organization_id;
  v_elig := public.pest_product_eligibility(old.organization_id, old.product_id, v_number, true);
  if (v_elig->>'allowed')::boolean then
    return new;
  end if;
  if new.product_id is null then
    raise exception 'This chemical is linked to a product that can''t be used here (%). It can''t be unlinked: link it to the correct product instead.',
      rtrim(coalesce(v_elig->>'reason', 'not allowed'), '.') using errcode = 'P0001';
  end if;
  if public.pest_chemical_registration_match(v_number, new.linked_version_id) <> 'match' then
    raise exception 'This chemical is linked to a product that can''t be used here (%). It can only be relinked to a product whose registration number matches the chemical''s.',
      rtrim(coalesce(v_elig->>'reason', 'not allowed'), '.') using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists pest_chemical_catalog_links_eligibility on public.pest_chemical_catalog_links;
create trigger pest_chemical_catalog_links_eligibility before update on public.pest_chemical_catalog_links
  for each row execute function public.pest_chemical_catalog_links_eligibility();

-- A blocked chemical's registration number stays as it is, so it can't be
-- edited to match another product and relinked.
create or replace function public.pest_chemicals_registration_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_elig jsonb;
begin
  if public.input_normalize_registration(new.registration_number) is not distinct from public.input_normalize_registration(old.registration_number) then
    return new;
  end if;
  v_elig := public.pest_chemical_eligibility(old.organization_id, old.id, true);
  if v_elig->>'status' <> 'unlinked' and not (v_elig->>'allowed')::boolean then
    raise exception 'This chemical is linked to a product that can''t be used here (%). Its registration number can''t be changed meanwhile.',
      rtrim(coalesce(v_elig->>'reason', 'not allowed'), '.') using errcode = 'GL409';
  end if;
  return new;
end;
$$;
drop trigger if exists pest_chemicals_registration_guard on public.pest_chemicals;
create trigger pest_chemicals_registration_guard before update of registration_number on public.pest_chemicals
  for each row execute function public.pest_chemicals_registration_guard();

-- ── grants ───────────────────────────────────────────────────────────────────
revoke all on function public.input_product_set_status(uuid, text, uuid, text, integer, text, text) from public, anon, authenticated;
revoke all on function public.input_products_archive_kind() from public, anon, authenticated;
revoke all on function public.pest_product_eligibility(uuid, uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.pest_chemical_eligibility(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.pest_chemicals_eligibility(uuid) from public, anon, authenticated;
revoke all on function public.pest_products_eligibility(uuid, uuid, uuid[]) from public, anon, authenticated;
revoke all on function public.pest_control_todos_chemical_active() from public, anon, authenticated;
revoke all on function public.pest_job_mixes_eligibility() from public, anon, authenticated;
revoke all on function public.pest_chemical_catalog_links_eligibility() from public, anon, authenticated;
revoke all on function public.pest_chemicals_registration_guard() from public, anon, authenticated;
revoke all on function public.organization_settings_record_event() from public, anon, authenticated;
grant execute on function public.input_product_set_status(uuid, text, uuid, text, integer, text, text) to service_role;
grant execute on function public.pest_chemicals_eligibility(uuid) to service_role;
grant execute on function public.pest_products_eligibility(uuid, uuid, uuid[]) to service_role;
grant execute on function public.pest_chemical_eligibility(uuid, uuid, boolean) to service_role;
grant execute on function public.pest_product_eligibility(uuid, uuid, text, boolean) to service_role;

-- ── end state ────────────────────────────────────────────────────────────────
do $$
begin
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
              and p.proname in ('pest_product_eligibility', 'pest_chemical_eligibility', 'pest_chemicals_eligibility',
                                'pest_products_eligibility', 'pest_job_mixes_eligibility', 'pest_chemical_catalog_links_eligibility',
                                'input_product_set_status', 'input_products_archive_kind', 'pest_chemicals_registration_guard')
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) then
    raise exception '0185 aborted: a customer role can run an eligibility function';
  end if;
  if (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'input_product_set_status') <> 1 then
    raise exception '0185 aborted: input_product_set_status should have exactly one definition';
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'pest_job_mixes_eligibility' and tgrelid = 'public.pest_job_mixes'::regclass)
     or not exists (select 1 from pg_trigger where tgname = 'pest_chemical_catalog_links_eligibility' and tgrelid = 'public.pest_chemical_catalog_links'::regclass)
     or not exists (select 1 from pg_trigger where tgname = 'pest_control_todos_chemical_active' and tgrelid = 'public.pest_control_todos'::regclass)
     or not exists (select 1 from pg_trigger where tgname = 'input_products_archive_kind' and tgrelid = 'public.input_products'::regclass)
     or not exists (select 1 from pg_trigger where tgname = 'pest_chemicals_registration_guard' and tgrelid = 'public.pest_chemicals'::regclass) then
    raise exception '0185 aborted: an eligibility trigger is missing';
  end if;
  if has_table_privilege('anon', 'public.organization_settings', 'select') or has_table_privilege('authenticated', 'public.organization_settings', 'select') then
    raise exception '0185 aborted: a customer role can read organization_settings';
  end if;
end;
$$;

commit;
