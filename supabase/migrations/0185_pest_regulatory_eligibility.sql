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
--                              country, an unknown status, a chemical number
--                              that matches none of the product's
--                              registrations there (or no number while the
--                              product has several), or archived without a
--                              stated reason
--
-- The registration that applies is the one in the organization's country
-- whose number is the chemical's; a chemical without a number uses the
-- product's registration there only when it has exactly one. A chemical is
-- never judged by another registration of the same product.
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
--   * Open jobs: no tank can be added while the job's chemical isn't
--     allowed, whether sent as started or as finished. The tank in use can be
--     closed, recorded tanks can be corrected, progress can be recorded, and
--     the job can be completed (stock is deducted once, for what was mixed)
--     or cancelled. An owner or admin can record a tank applied before the
--     hold that never reached GrowLink, with when and why
--     (pest_mix_record_applied). Nothing recorded is changed or deleted.
--   * Offline work keeps its times: each tank change keeps when it was done
--     on the device and whether it was queued offline, next to when GrowLink
--     received it.
--   * Links: a chemical linked to a product that isn't allowed can't be
--     unlinked, and can only be relinked to a product whose registration
--     number matches the chemical's (trigger on pest_chemical_catalog_links,
--     whatever writes it); its registration number can't be edited meanwhile
--     (trigger on pest_chemicals), so it can't be changed to fit another
--     product. Linking an unlinked chemical to such a product is allowed: it
--     records what the chemical is, and blocks it.
--   * Corrections: a chemical blocked only because its own number is wrong or
--     missing can have it set, by an owner or admin with a reason, to one of
--     the linked product's registrations in the country
--     (pest_chemical_correct_registration, recorded in the link history).
--     There is no override: the corrected registration's status applies.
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
--   pest_job_mixes.device_started_at, device_ended_at, entry_kind ('tank' or
--     'applied_record'), eligibility_snapshot; pest_job_mix_revisions
--     .device_recorded_at, recorded_offline. Existing rows keep null device
--     times, kind 'tank' and recorded_offline false.
--
-- Nothing changes for chemicals that aren't linked, and no existing row's
-- values change (no chemical is linked in production when this is applied).
--
-- Rollback:
--   drop trigger pest_job_mixes_eligibility on public.pest_job_mixes;
--   drop trigger pest_chemical_catalog_links_eligibility on public.pest_chemical_catalog_links;
--   drop trigger pest_chemicals_registration_guard on public.pest_chemicals;
--   then re-run the 0158 definitions of public.pest_mix_save, public.pest_job_mixes_load and public.pest_mix_json;
--   drop function public.pest_mix_record_applied(uuid, uuid, uuid, jsonb), public.pest_mix_device_time(jsonb),
--     public.pest_chemical_correct_registration(uuid, uuid, text, uuid, integer, text, text);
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
  v_basis text;
  v_correctable boolean := false;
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

  select count(*) into v_n
    from public.input_version_registrations vr
    join public.input_registrations r on r.id = vr.registration_id
   where vr.version_id = p.published_version_id and r.country_code = v_country;

  -- The applicable registration: the one in the country whose number is the
  -- chemical's. Only a chemical without a number falls back to the product's
  -- registration there, and only when there is exactly one. A number that
  -- matches none of them is never judged by another registration.
  if v_norm is not null then
    select coalesce(vr.registration_status, 'unknown'), r.registration_number into v_reg_status, v_reg_number
      from public.input_version_registrations vr
      join public.input_registrations r on r.id = vr.registration_id
     where vr.version_id = p.published_version_id and r.country_code = v_country and r.normalized_number = v_norm
     order by r.registration_number
     limit 1;
    v_basis := case when v_reg_status is not null then 'number' end;
  elsif v_n = 1 then
    select coalesce(vr.registration_status, 'unknown'), r.registration_number into v_reg_status, v_reg_number
      from public.input_version_registrations vr
      join public.input_registrations r on r.id = vr.registration_id
     where vr.version_id = p.published_version_id and r.country_code = v_country;
    v_basis := 'only_registration';
  end if;

  if v_n = 0 then
    v_status := 'unknown';
    v_reason := format('The catalog has no registration for this product in %s.', v_country);
  elsif v_reg_status is null and v_norm is not null then
    v_status := 'unknown';
    v_correctable := true;
    v_reason := format('The chemical''s registration number (%s) isn''t one of this product''s registrations in %s.', btrim(p_registration_number), v_country);
  elsif v_reg_status is null then
    v_status := 'unknown';
    v_correctable := true;
    v_reason := format('This product has several registrations in %s. The chemical''s registration number isn''t recorded, so it isn''t known which applies.', v_country);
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

  -- correctable: blocked only because the chemical's own number is missing or
  -- matches none of the product's registrations in the country, which an
  -- owner or admin may correct (pest_chemical_correct_registration).
  return v_base || jsonb_build_object('status', v_status, 'allowed', v_status in ('eligible', 'commercially_discontinued'),
                                      'reason', v_reason, 'registrationNumber', v_reg_number, 'registrationStatus', v_reg_status,
                                      'registrationBasis', v_basis, 'correctable', v_correctable and p.archive_kind is distinct from 'regulatory');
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
-- While a job's chemical isn't allowed, no tank can be added to it by the
-- crew, whatever status the tank is sent with: starting a tank, or recording
-- one as already finished, would both add product to the crop. What stays
-- possible is recording work already done:
--   * the tank in use can be closed, with its leftover;
--   * recorded tanks can be corrected (each correction is in the history);
--   * an owner or admin can record a tank that was applied before the hold
--     but never reached GrowLink (for example one started on a phone that was
--     offline), with when it was applied and why (pest_mix_record_applied).
--     It is entered as finished, never as a tank in use, and keeps the
--     eligibility it was recorded under;
--   * the job can be completed (stock is deducted once, for what was mixed)
--     or cancelled.
--
-- Times: started_at, ended_at and each history entry's changed_at are when
-- GrowLink received the change (for an offline phone, when it synced).
-- device_started_at, device_ended_at and the history's device_recorded_at are
-- when the person did it on the device, and recorded_offline says the phone
-- queued it offline. They are kept as reported; GrowLink's own times stay the
-- authority for every check.
alter table public.pest_job_mixes
  add column if not exists device_started_at timestamptz,
  add column if not exists device_ended_at timestamptz,
  add column if not exists entry_kind text not null default 'tank' check (entry_kind in ('tank', 'applied_record')),
  add column if not exists eligibility_snapshot jsonb;
alter table public.pest_job_mix_revisions
  add column if not exists device_recorded_at timestamptz,
  add column if not exists recorded_offline boolean not null default false;

create or replace function public.pest_mix_json(m public.pest_job_mixes)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'id', m.id, 'client_key', m.client_key, 'mix_number', m.mix_number,
    'status', m.status, 'is_extra', m.is_extra,
    'planned_water_l', m.planned_water_l, 'planned_chemicals', m.planned_chemicals,
    'water_l', m.water_l, 'chemicals', m.chemicals, 'leftover_l', m.leftover_l,
    'amount_source', m.amount_source,
    'started_at', m.started_at, 'ended_at', m.ended_at, 'revision', m.revision,
    'created_by', m.created_by, 'updated_by', m.updated_by, 'updated_at', m.updated_at,
    'device_started_at', m.device_started_at, 'device_ended_at', m.device_ended_at,
    'entry_kind', m.entry_kind, 'eligibility_snapshot', m.eligibility_snapshot
  );
$$;

-- When the person did it on the device (an ISO time in p_mix), or null. A
-- time more than a day ahead of GrowLink's clock is refused: the device's
-- clock is wrong.
create or replace function public.pest_mix_device_time(p_mix jsonb)
returns timestamptz
language plpgsql
stable
set search_path = public
as $$
declare
  v timestamptz;
begin
  if p_mix->'device_recorded_at' is null or jsonb_typeof(p_mix->'device_recorded_at') = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_mix->'device_recorded_at') <> 'string' or (p_mix->>'device_recorded_at') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)$' then
    raise exception 'device_recorded_at must be an ISO time with its time zone' using errcode = 'GL422';
  end if;
  begin
    v := (p_mix->>'device_recorded_at')::timestamptz;
  exception when others then
    raise exception 'device_recorded_at must be a time' using errcode = 'GL422';
  end;
  if v > now() + interval '1 day' then
    raise exception 'The device''s clock is ahead of GrowLink''s: check the date and time on the device.' using errcode = 'GL422';
  end if;
  return v;
end;
$$;

-- 0158's pest_mix_save, unchanged except that it keeps the device time and
-- the offline flag with each change.
create or replace function public.pest_mix_save(p_org uuid, p_todo uuid, p_user uuid, p_mix jsonb)
returns jsonb
language plpgsql
as $$
declare
  t record;
  m public.pest_job_mixes;
  prev public.pest_job_mixes;
  v_before jsonb;
  v_key uuid;
  v_num integer;
  v_next integer;
  v_planned integer;
  v_water numeric;
  v_leftover numeric;
  v_prev_leftover numeric;
  v_chems jsonb;
  v_status text;
  v_reason text;
  v_action text;
  v_unit text;
  v_source text;
  v_has_prev_leftover boolean;
  v_is_last boolean;
  v_planned_water numeric;
  v_planned_chem numeric;
  v_device timestamptz;
  v_offline boolean;
begin
  if p_mix is null or jsonb_typeof(p_mix) <> 'object' then
    raise exception 'Invalid mix' using errcode = 'GL422';
  end if;

  select id, status, chemical_id, chemical_snapshot, calculation_snapshot
    into t
    from public.pest_control_todos
   where id = p_todo and organization_id = p_org
   for update;
  if not found then
    raise exception 'Todo not found' using errcode = 'GL404';
  end if;

  begin
    v_key := (p_mix->>'client_key')::uuid;
  exception when others then
    raise exception 'client_key must be a UUID' using errcode = 'GL422';
  end;
  if v_key is null then
    raise exception 'client_key must be a UUID' using errcode = 'GL422';
  end if;

  if jsonb_typeof(p_mix->'water_l') <> 'number' or (p_mix->>'water_l')::numeric < 0 then
    raise exception 'Water must be 0 L or more' using errcode = 'GL422';
  end if;
  v_water := (p_mix->>'water_l')::numeric;
  v_chems := public.pest_mix_chemicals(coalesce(p_mix->'chemicals', '[]'::jsonb), t.chemical_id);
  v_reason := nullif(btrim(coalesce(p_mix->>'reason', '')), '');
  v_device := public.pest_mix_device_time(p_mix);
  v_offline := coalesce(jsonb_typeof(p_mix->'recorded_offline') = 'boolean' and (p_mix->>'recorded_offline')::boolean, false);

  select * into m from public.pest_job_mixes where todo_id = p_todo and client_key = v_key for update;

  if not found then
    -- ── New mix ──────────────────────────────────────────────────────────
    if t.status in ('completed', 'cancelled') then
      raise exception 'This job is already %', t.status using errcode = 'GL409';
    end if;
    if jsonb_typeof(p_mix->'mix_number') <> 'number' then
      raise exception 'mix_number is required' using errcode = 'GL422';
    end if;
    v_num := (p_mix->>'mix_number')::int;
    select coalesce(max(mix_number), 0) + 1 into v_next from public.pest_job_mixes where todo_id = p_todo;
    if v_num <> v_next then
      raise exception 'Mix #% was already recorded for this job (next is #%). Reload the job.', v_num, v_next using errcode = 'GL409';
    end if;
    v_leftover := case when jsonb_typeof(p_mix->'leftover_l') = 'number' then (p_mix->>'leftover_l')::numeric end;
    if v_leftover is not null and (v_leftover < 0 or v_leftover > v_water) then
      raise exception 'Leftover must be between 0 and the water in the tank' using errcode = 'GL422';
    end if;

    -- Close the mix that was in use. Its leftover is recorded here so a
    -- retry of this whole call cannot record it twice.
    -- Absent or null = not known: the closed tank keeps a NULL leftover.
    v_has_prev_leftover := jsonb_typeof(p_mix->'previous_leftover_l') = 'number';
    v_prev_leftover := case when v_has_prev_leftover then (p_mix->>'previous_leftover_l')::numeric end;
    for prev in
      select * from public.pest_job_mixes where todo_id = p_todo and status = 'active' for update
    loop
      if v_prev_leftover is not null and (v_prev_leftover < 0 or v_prev_leftover > prev.water_l) then
        raise exception 'Leftover in mix #% must be between 0 and % L', prev.mix_number, prev.water_l using errcode = 'GL422';
      end if;
      v_before := public.pest_mix_json(prev);
      update public.pest_job_mixes
         set status = 'completed',
             ended_at = now(),
             device_ended_at = coalesce(device_ended_at, v_device),
             leftover_l = case when v_has_prev_leftover then v_prev_leftover else leftover_l end,
             revision = revision + 1,
             updated_by = p_user,
             updated_at = now()
       where id = prev.id
       returning * into prev;
      insert into public.pest_job_mix_revisions (organization_id, todo_id, mix_id, revision, action, before, after, reason, changed_by,
                                                 device_recorded_at, recorded_offline)
      values (p_org, p_todo, prev.id, prev.revision, 'closed', v_before, public.pest_mix_json(prev), null, p_user, v_device, v_offline);
    end loop;

    -- Planned baseline for this mix number (full tank; the plan's final
    -- partial tank for the last planned number; a full tank for extras).
    v_planned := coalesce(nullif(t.calculation_snapshot->>'tank_count', '')::numeric::int, 0);
    v_is_last := v_planned > 0 and v_num = v_planned and coalesce((t.calculation_snapshot->>'is_last_full')::boolean, false) = false;
    v_planned_water := case when v_is_last then coalesce(nullif(t.calculation_snapshot->>'final_tank_volume_l', '')::numeric, nullif(t.calculation_snapshot->>'tank_volume_l', '')::numeric)
                            else nullif(t.calculation_snapshot->>'tank_volume_l', '')::numeric end;
    v_planned_chem := case when v_is_last then coalesce(nullif(t.calculation_snapshot->>'chem_for_final_tank_ml', '')::numeric, nullif(t.calculation_snapshot->>'chem_per_full_tank_ml', '')::numeric)
                           else nullif(t.calculation_snapshot->>'chem_per_full_tank_ml', '')::numeric end;
    v_unit := case when coalesce(t.calculation_snapshot->>'rate_unit', t.chemical_snapshot->>'rate_unit', '') ~ '^(g|kg)_' then 'g' else 'ml' end;

    insert into public.pest_job_mixes (
      organization_id, todo_id, client_key, mix_number, status, is_extra,
      planned_water_l, planned_chemicals, water_l, chemicals, leftover_l,
      created_by, updated_by, device_started_at
    ) values (
      p_org, p_todo, v_key, v_num,
      case when p_mix->>'status' = 'completed' then 'completed' else 'active' end,
      v_planned > 0 and v_num > v_planned,
      v_planned_water,
      case when t.chemical_id is null or v_planned_chem is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
        'chemical_id', t.chemical_id, 'name', coalesce(t.chemical_snapshot->>'name', ''),
        'amount', v_planned_chem, 'unit', v_unit)) end,
      v_water, v_chems, v_leftover,
      p_user, p_user, v_device
    )
    returning * into m;
    if m.status = 'completed' then
      update public.pest_job_mixes set ended_at = now(), device_ended_at = v_device where id = m.id returning * into m;
    end if;

    insert into public.pest_job_mix_revisions (organization_id, todo_id, mix_id, revision, action, before, after, reason, changed_by,
                                               device_recorded_at, recorded_offline)
    values (p_org, p_todo, m.id, 1, 'created', null, public.pest_mix_json(m), v_reason, p_user, v_device, v_offline);

    if t.status = 'pending' then
      update public.pest_control_todos set status = 'in_progress', updated_at = now()
       where id = p_todo and organization_id = p_org;
    end if;

    return jsonb_build_object('mix', public.pest_mix_json(m), 'created', true, 'changed', true);
  end if;

  -- ── Existing mix: correction / leftover / close ────────────────────────
  if m.organization_id <> p_org then
    raise exception 'Todo not found' using errcode = 'GL404';
  end if;
  v_leftover := case when not (p_mix ? 'leftover_l') then m.leftover_l
                     when jsonb_typeof(p_mix->'leftover_l') = 'number' then (p_mix->>'leftover_l')::numeric
                     else null end;
  if v_leftover is not null and (v_leftover < 0 or v_leftover > v_water) then
    raise exception 'Leftover must be between 0 and the water in the tank' using errcode = 'GL422';
  end if;
  v_status := coalesce(p_mix->>'status', m.status);
  if v_status not in ('active', 'completed') then
    raise exception 'status must be active or completed' using errcode = 'GL422';
  end if;
  if m.status = 'completed' and v_status = 'active' then
    raise exception 'A finished mix cannot be put back in use; start a new mix instead' using errcode = 'GL409';
  end if;

  -- Entering new amounts, or confirming, makes them operator-recorded.
  v_source := case when m.water_l <> v_water or m.chemicals <> v_chems
                     or coalesce((p_mix->>'confirm')::boolean, false)
                   then 'recorded' else m.amount_source end;

  if m.water_l = v_water and m.chemicals = v_chems and m.leftover_l is not distinct from v_leftover
     and m.status = v_status and m.amount_source = v_source then
    return jsonb_build_object('mix', public.pest_mix_json(m), 'created', false, 'changed', false);
  end if;

  if m.water_l <> v_water or m.chemicals <> v_chems then
    v_action := 'corrected';
  elsif m.amount_source <> v_source then
    v_action := 'confirmed';
  elsif m.leftover_l is distinct from v_leftover then
    v_action := 'leftover';
  else
    v_action := 'closed';
  end if;

  v_before := public.pest_mix_json(m);
  update public.pest_job_mixes
     set water_l = v_water,
         chemicals = v_chems,
         leftover_l = v_leftover,
         amount_source = v_source,
         status = v_status,
         ended_at = case when v_status = 'completed' then coalesce(ended_at, now()) else ended_at end,
         device_ended_at = case when v_status = 'completed' and m.status <> 'completed' then coalesce(device_ended_at, v_device)
                                else device_ended_at end,
         revision = revision + 1,
         updated_by = p_user,
         updated_at = now()
   where id = m.id
   returning * into m;

  insert into public.pest_job_mix_revisions (organization_id, todo_id, mix_id, revision, action, before, after, reason, changed_by,
                                             device_recorded_at, recorded_offline)
  values (p_org, p_todo, m.id, m.revision, v_action, v_before, public.pest_mix_json(m), v_reason, p_user, v_device, v_offline);

  return jsonb_build_object('mix', public.pest_mix_json(m), 'created', false, 'changed', true);
end;
$$;

-- 0158's pest_job_mixes_load, unchanged except that a job on hold doesn't
-- bring in mixes from its progress record (see the comment inside).
create or replace function public.pest_job_mixes_load(p_org uuid, p_todo uuid)
returns jsonb
language plpgsql
as $$
declare
  t record;
  v_legacy jsonb;
  v_unit text;
  m public.pest_job_mixes;
begin
  select id, chemical_id, chemical_snapshot, calculation_snapshot, progress_snapshot
    into t
    from public.pest_control_todos
   where id = p_todo and organization_id = p_org;
  if not found then
    raise exception 'Todo not found' using errcode = 'GL404';
  end if;

  -- Jobs started before 0158 kept their mixes in progress_snapshot.mixes
  -- with the planned amounts. Bring them in once so they keep counting.
  v_legacy := t.progress_snapshot->'mixes';
  -- Not while the job's chemical is on hold: the progress record can be
  -- written by the crew, so its old mixes would otherwise add tanks. They
  -- stay in progress_snapshot and come in if the chemical is allowed again.
  if jsonb_typeof(v_legacy) = 'array' and jsonb_array_length(v_legacy) > 0
     and not exists (select 1 from public.pest_job_mixes where todo_id = p_todo)
     and (t.chemical_id is null or coalesce((public.pest_chemical_eligibility(p_org, t.chemical_id, false)->>'allowed')::boolean, false)) then
    v_unit := case when coalesce(t.calculation_snapshot->>'rate_unit', t.chemical_snapshot->>'rate_unit', '') ~ '^(g|kg)_' then 'g' else 'ml' end;
    for m in
      insert into public.pest_job_mixes (
        organization_id, todo_id, client_key, mix_number, status, is_extra,
        planned_water_l, planned_chemicals, water_l, chemicals, leftover_l,
        amount_source, started_at, ended_at
      )
      select p_org, p_todo,
             md5(p_todo::text || ':legacy-mix:' || (e->>'mixNumber'))::uuid,
             (e->>'mixNumber')::int,
             case when e->>'status' = 'completed' then 'completed' else 'active' end,
             false,
             (e->>'waterVolumeL')::numeric,
             case when t.chemical_id is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
               'chemical_id', t.chemical_id, 'name', coalesce(t.chemical_snapshot->>'name', ''),
               'amount', coalesce((e->>'chemicalAmountMl')::numeric, 0), 'unit', v_unit)) end,
             greatest(coalesce((e->>'waterVolumeL')::numeric, 0), 0),
             case when t.chemical_id is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
               'chemical_id', t.chemical_id, 'name', coalesce(t.chemical_snapshot->>'name', ''),
               'amount', greatest(coalesce((e->>'chemicalAmountMl')::numeric, 0), 0), 'unit', v_unit)) end,
             null,                -- leftover was never recorded
             'planned_estimate',  -- the plan's amounts, until an operator confirms
             coalesce((e->>'startedAt')::timestamptz, now()),
             (e->>'endedAt')::timestamptz
        from jsonb_array_elements(v_legacy) e
       where jsonb_typeof(e->'mixNumber') = 'number'
      on conflict do nothing
      returning *
    loop
      insert into public.pest_job_mix_revisions (organization_id, todo_id, mix_id, revision, action, before, after, reason)
      values (p_org, p_todo, m.id, 1, 'imported', null, public.pest_mix_json(m), 'Carried over from before tank tracking: planned amounts, leftover not recorded');
    end loop;
  end if;

  return jsonb_build_object(
    'mixes', coalesce((
      select jsonb_agg(public.pest_mix_json(x) order by x.mix_number)
        from public.pest_job_mixes x
       where x.todo_id = p_todo and x.organization_id = p_org
    ), '[]'::jsonb),
    'revisions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'mix_id', r.mix_id, 'revision', r.revision, 'action', r.action,
               'before', r.before, 'after', r.after, 'reason', r.reason,
               'changed_by', r.changed_by, 'changed_at', r.changed_at
             ) order by r.changed_at, r.revision)
        from public.pest_job_mix_revisions r
       where r.todo_id = p_todo and r.organization_id = p_org
    ), '[]'::jsonb)
  );
end;
$$;

-- An owner or admin records a tank that was applied before the job's chemical
-- was put on hold but never reached GrowLink. Only while the job is open, its
-- chemical isn't allowed and no tank is in use; with when it was applied and
-- a reason. Entered finished. Retrying with the same client_key returns the
-- same entry.
create or replace function public.pest_mix_record_applied(p_org uuid, p_todo uuid, p_user uuid, p_mix jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  t record;
  m public.pest_job_mixes;
  v_key uuid;
  v_num integer;
  v_next integer;
  v_water numeric;
  v_leftover numeric;
  v_chems jsonb;
  v_reason text;
  v_applied timestamptz;
  v_elig jsonb;
begin
  if p_mix is null or jsonb_typeof(p_mix) <> 'object' then
    raise exception 'Invalid mix' using errcode = 'GL422';
  end if;
  if not exists (select 1 from public.memberships where organization_id = p_org and user_id = p_user and role in ('owner', 'admin')) then
    raise exception 'Only an owner or admin can record a tank applied before a hold.' using errcode = 'GL403';
  end if;
  begin
    v_key := (p_mix->>'client_key')::uuid;
  exception when others then
    raise exception 'client_key must be a UUID' using errcode = 'GL422';
  end;
  if v_key is null then
    raise exception 'client_key must be a UUID' using errcode = 'GL422';
  end if;

  select id, status, chemical_id, created_at into t
    from public.pest_control_todos
   where id = p_todo and organization_id = p_org
   for update;
  if not found then
    raise exception 'Todo not found' using errcode = 'GL404';
  end if;

  select * into m from public.pest_job_mixes where todo_id = p_todo and client_key = v_key;
  if found then
    if m.entry_kind <> 'applied_record' then
      raise exception 'This entry was already used for a tank.' using errcode = 'GL409';
    end if;
    return jsonb_build_object('mix', public.pest_mix_json(m), 'created', false, 'changed', false);
  end if;

  if t.status not in ('pending', 'in_progress') then
    raise exception 'This job is already %', t.status using errcode = 'GL409';
  end if;
  if t.chemical_id is null then
    raise exception 'This job has no chemical from inventory.' using errcode = 'GL409';
  end if;
  perform 1 from public.pest_chemicals c where c.id = t.chemical_id and c.organization_id = p_org for share;
  v_elig := public.pest_chemical_eligibility(p_org, t.chemical_id, true);
  if (v_elig->>'allowed')::boolean then
    raise exception 'This job''s chemical isn''t on hold: record the tank the usual way.' using errcode = 'GL409';
  end if;
  if exists (select 1 from public.pest_job_mixes where todo_id = p_todo and status = 'active') then
    raise exception 'Close the tank in use first.' using errcode = 'GL409';
  end if;

  if coalesce(jsonb_typeof(p_mix->'mix_number'), '') <> 'number' then
    raise exception 'mix_number is required' using errcode = 'GL422';
  end if;
  v_num := (p_mix->>'mix_number')::int;
  select coalesce(max(mix_number), 0) + 1 into v_next from public.pest_job_mixes where todo_id = p_todo;
  if v_num <> v_next then
    raise exception 'Mix #% was already recorded for this job (next is #%). Reload the job.', v_num, v_next using errcode = 'GL409';
  end if;
  if coalesce(jsonb_typeof(p_mix->'water_l'), '') <> 'number' or (p_mix->>'water_l')::numeric < 0 then
    raise exception 'Water must be 0 L or more' using errcode = 'GL422';
  end if;
  v_water := (p_mix->>'water_l')::numeric;
  v_chems := public.pest_mix_chemicals(coalesce(p_mix->'chemicals', '[]'::jsonb), t.chemical_id);
  v_leftover := case when jsonb_typeof(p_mix->'leftover_l') = 'number' then (p_mix->>'leftover_l')::numeric end;
  if v_leftover is not null and (v_leftover < 0 or v_leftover > v_water) then
    raise exception 'Leftover must be between 0 and the water in the tank' using errcode = 'GL422';
  end if;
  v_reason := nullif(btrim(coalesce(p_mix->>'reason', '')), '');
  if char_length(coalesce(v_reason, '')) < 10 or char_length(v_reason) > 1000 then
    raise exception 'Say why this tank is being recorded now (10 to 1000 characters).' using errcode = 'GL422';
  end if;
  if coalesce(jsonb_typeof(p_mix->'applied_at'), '') <> 'string' or (p_mix->>'applied_at') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)$' then
    raise exception 'Say when the tank was applied.' using errcode = 'GL422';
  end if;
  begin
    v_applied := (p_mix->>'applied_at')::timestamptz;
  exception when others then
    raise exception 'Say when the tank was applied.' using errcode = 'GL422';
  end;
  if v_applied > now() then
    raise exception 'The time the tank was applied can''t be in the future.' using errcode = 'GL422';
  end if;
  if t.created_at is not null and v_applied < t.created_at - interval '1 day' then
    raise exception 'The tank can''t have been applied before the job was created.' using errcode = 'GL422';
  end if;

  insert into public.pest_job_mixes (
    organization_id, todo_id, client_key, mix_number, status, is_extra, planned_water_l, planned_chemicals,
    water_l, chemicals, leftover_l, created_by, updated_by, ended_at, device_started_at, device_ended_at,
    entry_kind, eligibility_snapshot
  ) values (
    p_org, p_todo, v_key, v_num, 'completed', false, null, '[]'::jsonb,
    v_water, v_chems, v_leftover, p_user, p_user, now(), v_applied, v_applied,
    'applied_record', v_elig
  )
  returning * into m;
  insert into public.pest_job_mix_revisions (organization_id, todo_id, mix_id, revision, action, before, after, reason, changed_by,
                                             device_recorded_at, recorded_offline)
  values (p_org, p_todo, m.id, 1, 'created', null, public.pest_mix_json(m), v_reason, p_user, v_applied, false);
  if t.status = 'pending' then
    update public.pest_control_todos set status = 'in_progress', updated_at = now() where id = p_todo and organization_id = p_org;
  end if;
  return jsonb_build_object('mix', public.pest_mix_json(m), 'created', true, 'changed', true);
end;
$$;

-- Every insert, whatever writes it: only pest_mix_record_applied's entries
-- (finished, kind applied_record) get past a hold.
create or replace function public.pest_job_mixes_eligibility()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_chemical uuid;
  v_elig jsonb;
begin
  select t.chemical_id into v_chemical from public.pest_control_todos t
   where t.id = new.todo_id and t.organization_id = new.organization_id;
  if v_chemical is null then
    if new.entry_kind <> 'tank' then
      raise exception 'Only a job with a chemical from inventory can have a tank recorded this way.' using errcode = 'GL422';
    end if;
    return new;
  end if;
  perform 1 from public.pest_chemicals c where c.id = v_chemical and c.organization_id = new.organization_id for share;
  v_elig := public.pest_chemical_eligibility(new.organization_id, v_chemical, true);
  if (v_elig->>'allowed')::boolean then
    if new.entry_kind <> 'tank' then
      raise exception 'This job''s chemical isn''t on hold: record the tank the usual way.' using errcode = 'GL409';
    end if;
    return new;
  end if;
  if new.entry_kind = 'applied_record' and new.status = 'completed' then
    return new;
  end if;
  raise exception 'No new tank can be added to this job: %. Close the tank in use and complete or cancel the job. A tank applied before the hold that isn''t in GrowLink yet can be recorded by an owner or admin.',
    rtrim(coalesce(v_elig->>'reason', 'its product isn''t allowed'), '.') using errcode = 'GL422';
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
-- edited to match another product and relinked. The one exception is the
-- audited correction below.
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
  if coalesce(current_setting('growlink.pest_registration_correction', true), '') = old.id::text then
    return new;  -- pest_chemical_correct_registration, which checks and records it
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

-- ── correcting a chemical's registration number ──────────────────────────────
-- A linked chemical can be blocked only because its own registration number
-- is wrong or missing: the number matches none of the linked product's
-- registrations in the organization's country, or the product has several
-- there and the chemical has no number. An owner or admin may then set the
-- number, with a reason, to a registration in that country listed in the
-- catalog: one of the linked product's (eligibility is then judged by it: a
-- suspended or cancelled one stays blocked), or another product's, when the
-- chemical was also linked to the wrong product (it stays blocked until it is
-- relinked to that product, through the usual link with its own record).
-- Not possible when the number already matches a registration (its status is
-- what applies), for a product GrowLink archived for a regulatory reason, or
-- for a chemical that is allowed (edit it the usual way). The change and the
-- eligibility before and after are recorded in the link history; the link's
-- version moves on, so a page loaded before it can't save over it.
alter table public.pest_chemical_catalog_link_events drop constraint if exists pest_chemical_catalog_link_events_action_check;
alter table public.pest_chemical_catalog_link_events add constraint pest_chemical_catalog_link_events_action_check
  check (action in ('linked', 'relinked', 'updated', 'unlinked', 'requested', 'registration_corrected'));

create or replace function public.pest_chemical_correct_registration(p_org uuid, p_actor uuid, p_actor_name text, p_chemical uuid,
                                                                     p_expected_version integer, p_number text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.pest_chemicals;
  l public.pest_chemical_catalog_links;
  v_locked record;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_number text := nullif(btrim(coalesce(p_number, '')), '');
  v_before jsonb;
  v_after jsonb;
  v_country text;
  v_version uuid;
  v_on_linked boolean;
begin
  select * into v_locked from public.pest_chemical_link_lock(p_org, p_actor, p_chemical, p_expected_version);
  c := v_locked.c;
  l := v_locked.l;
  if not exists (select 1 from public.memberships where organization_id = p_org and user_id = p_actor and role in ('owner', 'admin')) then
    raise exception 'Forbidden: only an owner or admin can correct a registration number.' using errcode = 'P0001';
  end if;
  if l.product_id is null then
    raise exception 'This chemical isn''t linked: edit its registration number in Pest Control Inventory.' using errcode = 'P0001';
  end if;
  if char_length(coalesce(v_reason, '')) < 10 or char_length(v_reason) > 1000 then
    raise exception 'Say why the registration number is wrong (10 to 1000 characters).' using errcode = 'P0001';
  end if;
  if v_number is null or char_length(v_number) > 100 then
    raise exception 'Enter the registration number.' using errcode = 'P0001';
  end if;

  v_before := public.pest_chemical_eligibility(p_org, p_chemical, true);
  if (v_before->>'allowed')::boolean then
    raise exception 'This chemical can be used: edit its registration number in Pest Control Inventory.' using errcode = 'P0001';
  end if;
  if not coalesce((v_before->>'correctable')::boolean, false) then
    raise exception 'This chemical''s registration number matches the product''s registration, whose status applies (%). It can''t be corrected here.',
      rtrim(coalesce(v_before->>'reason', 'not allowed'), '.') using errcode = 'P0001';
  end if;

  select s.regulatory_country into v_country from public.organization_settings s where s.organization_id = p_org;
  select published_version_id into v_version from public.input_products where id = l.product_id;
  -- The number must be a registration in the country that the catalog
  -- lists: the linked product's (it is then judged by it), or another
  -- published product's (it stays blocked until it is linked to that one).
  v_on_linked := exists (select 1 from public.input_version_registrations vr join public.input_registrations r on r.id = vr.registration_id
                          where vr.version_id = v_version and r.country_code = v_country
                            and r.normalized_number = public.input_normalize_registration(v_number));
  if not v_on_linked and not exists (
       select 1 from public.input_products p
         join public.input_version_registrations vr on vr.version_id = p.published_version_id
         join public.input_registrations r on r.id = vr.registration_id
        where p.status = 'published' and p.library = 'crop_protection' and r.country_code = v_country
          and r.normalized_number = public.input_normalize_registration(v_number)) then
    raise exception 'That number isn''t a registration in % of any product in the catalog.', v_country using errcode = 'P0001';
  end if;

  perform set_config('growlink.pest_registration_correction', p_chemical::text, true);
  update public.pest_chemicals set registration_number = v_number, updated_at = now()
   where id = p_chemical and organization_id = p_org;
  perform set_config('growlink.pest_registration_correction', '', true);
  v_after := public.pest_chemical_eligibility(p_org, p_chemical, true);

  insert into public.pest_chemical_catalog_link_events (organization_id, chemical_id, action, product_id, version_id, package_key,
    registration_match, reason, chemical_snapshot, details, actor_user_id, actor_name)
  values (p_org, p_chemical, 'registration_corrected', l.product_id, l.linked_version_id, l.package_key,
    case when v_on_linked then 'match' else 'conflict' end, v_reason,
    public.pest_chemical_legacy_json(c),
    jsonb_build_object('previousNumber', c.registration_number, 'number', v_number, 'onLinkedProduct', v_on_linked,
                       'eligibilityBefore', v_before, 'eligibilityAfter', v_after),
    p_actor, left(coalesce(nullif(btrim(p_actor_name), ''), 'Unknown'), 200));
  update public.pest_chemical_catalog_links set version = version + 1, updated_by = p_actor, updated_at = now()
   where id = l.id
  returning * into l;
  return jsonb_build_object('chemicalId', p_chemical, 'linkVersion', l.version, 'action', 'registration_corrected',
                            'onLinkedProduct', v_on_linked, 'eligibility', v_after);
end;
$$;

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
revoke all on function public.pest_chemical_correct_registration(uuid, uuid, text, uuid, integer, text, text) from public, anon, authenticated;
revoke all on function public.pest_mix_record_applied(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.pest_mix_device_time(jsonb) from public, anon, authenticated;
revoke all on function public.pest_mix_save(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.pest_job_mixes_load(uuid, uuid) from public, anon, authenticated;
revoke all on function public.pest_mix_json(public.pest_job_mixes) from public, anon, authenticated;
grant execute on function public.pest_chemical_correct_registration(uuid, uuid, text, uuid, integer, text, text) to service_role;
grant execute on function public.pest_mix_record_applied(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.pest_mix_device_time(jsonb) to service_role;
grant execute on function public.pest_mix_save(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.pest_job_mixes_load(uuid, uuid) to service_role;
grant execute on function public.pest_mix_json(public.pest_job_mixes) to service_role;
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
                                'input_product_set_status', 'input_products_archive_kind', 'pest_chemicals_registration_guard',
                                'pest_chemical_correct_registration', 'pest_mix_record_applied', 'pest_mix_device_time', 'pest_mix_save')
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
  if (select count(*) from pg_constraint where conrelid = 'public.pest_chemical_catalog_link_events'::regclass and contype = 'c'
        and pg_get_constraintdef(oid) like '%action%') <> 1
     or not exists (select 1 from pg_constraint where conname = 'pest_chemical_catalog_link_events_action_check'
                     and pg_get_constraintdef(oid) like '%registration_corrected%') then
    raise exception '0185 aborted: link event actions should have exactly one check, allowing registration_corrected';
  end if;
  if (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'pest_mix_save') <> 1 then
    raise exception '0185 aborted: pest_mix_save should have exactly one definition';
  end if;
  if has_table_privilege('anon', 'public.organization_settings', 'select') or has_table_privilege('authenticated', 'public.organization_settings', 'select') then
    raise exception '0185 aborted: a customer role can read organization_settings';
  end if;
end;
$$;

commit;
