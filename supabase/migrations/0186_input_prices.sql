-- 0186: negotiated prices for the organization's products (A4a).
--
-- An organization records what it has agreed to pay for each supplier/package
-- combination it buys (organization_input_product_options, 0181). Nothing is
-- computed from these prices yet: costing completed jobs is A4c, bulk tools
-- and CSV are A4b.
--
--   organization_input_price_entries        append-only. Every price, correction
--                                           and withdrawal is a new row; nothing
--                                           is edited or deleted. Each row keeps
--                                           a snapshot of the package it prices
--                                           (product version, size and unit, the
--                                           verified organism count when there is
--                                           one), so a later catalog version never
--                                           changes what a price meant.
--   organization_input_price_slots          which entry is in force for a
--                                           combination from a date. One row per
--                                           combination and date (primary key),
--                                           so two prices can never start on the
--                                           same day; a correction or withdrawal
--                                           points the slot at the new entry.
--   organization_input_price_confirmations  append-only. Copied prices (A4b) start
--                                           unconfirmed; confirming one adds a row.
--
-- Rules:
--   - amounts are numeric with at most 4 decimals, above zero; currency is CAD,
--     USD or EUR, stored per entry. Nothing converts between currencies.
--   - a price is in force from its date to the next price's date or the end of
--     that calendar year, whichever comes first. A date before the year's first
--     price, or in a year with none, has NO price: there is no fallback to an
--     earlier year, and a missing price is never zero. A withdrawn price leaves
--     its period without a price (it never lets an older price run on).
--   - the year is the calendar year of the organization's local date: the
--     server passes local dates (orgToday), never UTC timestamps.
--   - only negotiated prices are stored here (price_type); invoice costs are a
--     separate, later record.
--   - a combination needs a package to be priced. A new price needs an active
--     combination and a package in the product's published version; a
--     correction keeps the package snapshot of the price it corrects.
--   - cost per litre, kilogram or item comes from the package snapshot, and
--     cost per organism only when the package has exactly one verified organism
--     count. Nothing is converted or estimated.
--   - a correction or withdrawal names the entry it replaces and a reason, and
--     is refused if that entry is no longer the one in force (someone else
--     changed it first). Writers lock the combination row, so concurrent
--     changes to one combination run one after the other.
--
-- Who may see or change prices is decided by the server (pricing:view and
-- pricing:edit, part of the IPM feature). The database checks the person is a
-- member of the organization and keeps every row inside it.
--
-- Like 0181/0184: RLS on, no policies; customers hold nothing; service_role
-- may only SELECT; every change goes through the SECURITY DEFINER writers.
--
-- Rollback (only before any organization has recorded a price): drop the
-- functions, then the three tables, then the constraint
-- organization_input_product_options_org_key.

begin;

-- ── tables ───────────────────────────────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organization_input_product_options_org_key') then
    alter table public.organization_input_product_options
      add constraint organization_input_product_options_org_key unique (id, organization_id);
  end if;
end $$;

create table if not exists public.organization_input_price_entries (
  id                          uuid primary key default gen_random_uuid(),
  organization_id             uuid not null references public.organizations(id) on delete restrict,
  option_id                   uuid not null,
  organization_product_id     uuid not null references public.organization_input_products(id) on delete restrict,
  product_id                  uuid not null references public.input_products(id) on delete restrict,
  supplier_id                 uuid references public.input_suppliers(id) on delete restrict,
  package_key                 uuid not null,
  effective_from              date not null check (effective_from between date '2000-01-01' and date '2100-12-31'),
  kind                        text not null check (kind in ('price', 'correction', 'withdrawal')),
  price_type                  text not null default 'negotiated' check (price_type = 'negotiated'),
  amount                      numeric(14, 4) check (amount > 0),
  currency                    text check (currency in ('CAD', 'USD', 'EUR')),
  product_version_id          uuid not null references public.input_product_versions(id) on delete restrict,
  package_size_value          numeric,
  package_size_unit           text,
  package_canonical_quantity  numeric,
  package_canonical_unit      text check (package_canonical_unit in ('mL', 'g', 'count')),
  package_container_type      text,
  package_organisms           numeric check (package_organisms > 0),
  replaces_entry_id           uuid unique references public.organization_input_price_entries(id) on delete restrict,
  source                      text not null default 'manual' check (source in ('manual', 'copied', 'imported')),
  copied_from_entry_id        uuid references public.organization_input_price_entries(id) on delete restrict,
  needs_confirmation          boolean not null default false,
  note                        text check (char_length(note) <= 1000),
  reason                      text check (char_length(reason) between 3 and 1000),
  created_by                  uuid not null,
  created_by_name             text not null check (char_length(created_by_name) between 1 and 200),
  created_at                  timestamptz not null default now(),
  constraint organization_input_price_entries_option_fkey foreign key (option_id, organization_id)
    references public.organization_input_product_options (id, organization_id) on delete restrict,
  constraint organization_input_price_entries_scope_key unique (id, organization_id),
  constraint organization_input_price_entries_amount check (
    case when kind = 'withdrawal' then amount is null and currency is null else amount is not null and currency is not null end),
  constraint organization_input_price_entries_replaces check (
    case when kind = 'price' then replaces_entry_id is null else replaces_entry_id is not null and reason is not null end),
  constraint organization_input_price_entries_copied check (
    (source = 'copied') = (copied_from_entry_id is not null) and (source <> 'copied' or needs_confirmation)),
  constraint organization_input_price_entries_amount_scale check (amount is null or amount = round(amount, 4))
);
create index if not exists organization_input_price_entries_option_idx
  on public.organization_input_price_entries (option_id, effective_from);
create index if not exists organization_input_price_entries_org_idx
  on public.organization_input_price_entries (organization_id, effective_from);

create table if not exists public.organization_input_price_slots (
  option_id        uuid not null,
  organization_id  uuid not null,
  effective_from   date not null,
  entry_id         uuid not null unique,
  updated_at       timestamptz not null default now(),
  primary key (option_id, effective_from),
  constraint organization_input_price_slots_option_fkey foreign key (option_id, organization_id)
    references public.organization_input_product_options (id, organization_id) on delete restrict,
  constraint organization_input_price_slots_entry_fkey foreign key (entry_id, organization_id)
    references public.organization_input_price_entries (id, organization_id) on delete restrict
);
create index if not exists organization_input_price_slots_org_idx
  on public.organization_input_price_slots (organization_id, effective_from);

create table if not exists public.organization_input_price_confirmations (
  entry_id           uuid primary key,
  organization_id    uuid not null,
  confirmed_by       uuid not null,
  confirmed_by_name  text not null check (char_length(confirmed_by_name) between 1 and 200),
  confirmed_at       timestamptz not null default now(),
  constraint organization_input_price_confirmations_entry_fkey foreign key (entry_id, organization_id)
    references public.organization_input_price_entries (id, organization_id) on delete restrict
);

-- ── access ───────────────────────────────────────────────────────────────────
alter table public.organization_input_price_entries enable row level security;
alter table public.organization_input_price_slots enable row level security;
alter table public.organization_input_price_confirmations enable row level security;
revoke all on table public.organization_input_price_entries, public.organization_input_price_slots,
  public.organization_input_price_confirmations from public, anon, authenticated, service_role;
grant select on table public.organization_input_price_entries, public.organization_input_price_slots,
  public.organization_input_price_confirmations to service_role;

-- ── guards ───────────────────────────────────────────────────────────────────
create or replace function public.organization_input_price_history_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'Price history can''t be changed or deleted; record a correction instead.' using errcode = '42501';
end;
$$;
drop trigger if exists organization_input_price_entries_guard on public.organization_input_price_entries;
create trigger organization_input_price_entries_guard before update or delete on public.organization_input_price_entries
  for each row execute function public.organization_input_price_history_guard();
drop trigger if exists organization_input_price_confirmations_guard on public.organization_input_price_confirmations;
create trigger organization_input_price_confirmations_guard before update or delete on public.organization_input_price_confirmations
  for each row execute function public.organization_input_price_history_guard();

-- A slot only ever moves to a newer entry for the same combination and date.
create or replace function public.organization_input_price_slots_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_entry public.organization_input_price_entries%rowtype;
begin
  if tg_op = 'DELETE' then
    raise exception 'A price period can''t be deleted; withdraw the price instead.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and (new.option_id, new.organization_id, new.effective_from)
       is distinct from (old.option_id, old.organization_id, old.effective_from) then
    raise exception 'A price period can''t be moved.' using errcode = '42501';
  end if;
  select * into v_entry from public.organization_input_price_entries where id = new.entry_id;
  if v_entry.option_id is distinct from new.option_id or v_entry.effective_from is distinct from new.effective_from then
    raise exception 'A price period can only hold a price for its own combination and date.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and v_entry.replaces_entry_id is distinct from old.entry_id then
    raise exception 'A price period can only move to the entry that replaces its current one.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists organization_input_price_slots_guard on public.organization_input_price_slots;
create trigger organization_input_price_slots_guard before insert or update or delete on public.organization_input_price_slots
  for each row execute function public.organization_input_price_slots_guard();

do $$
declare
  t text;
begin
  foreach t in array array['organization_input_price_entries', 'organization_input_price_slots', 'organization_input_price_confirmations'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_no_truncate', t);
    execute format('create trigger %I before truncate on public.%I for each statement execute function public.prevent_history_truncate()', t || '_no_truncate', t);
  end loop;
end $$;

-- ── helpers ──────────────────────────────────────────────────────────────────
-- A number as text without trailing zeros (exact; never a float).
create or replace function public.input_price_text(p numeric)
returns text
language sql
immutable
set search_path = public
as $$
  select case when p is null then null else trim_scale(p)::text end;
$$;

-- The package a new price is for, from the product's published version.
create or replace function public.input_price_package(p_product_id uuid, p_package_key uuid)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_version uuid;
  v_pkg public.input_version_packages%rowtype;
  v_organisms numeric;
  v_contents integer;
begin
  select published_version_id into v_version from public.input_products where id = p_product_id;
  if v_version is null then
    raise exception 'This product has no published version to price.' using errcode = 'P0001';
  end if;
  select * into v_pkg from public.input_version_packages where version_id = v_version and package_key = p_package_key;
  if not found then
    raise exception 'This package isn''t in the product''s current version, so it can''t be given a new price.' using errcode = 'P0001';
  end if;
  -- Cost per organism only when the package lists exactly one organism count.
  select count(*), max(c.quantity) filter (where c.unit = 'organisms') into v_contents, v_organisms
    from public.input_version_package_contents c where c.package_id = v_pkg.id;
  if v_contents <> 1 then
    v_organisms := null;
  end if;
  return jsonb_build_object('versionId', v_version, 'sizeValue', v_pkg.size_value, 'sizeUnit', v_pkg.size_unit,
                            'canonicalQuantity', v_pkg.canonical_quantity, 'canonicalUnit', v_pkg.canonical_unit,
                            'containerType', v_pkg.container_type, 'organisms', v_organisms);
end;
$$;

create or replace function public.input_price_entry_json(e public.organization_input_price_entries)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', e.id, 'optionId', e.option_id, 'effectiveFrom', e.effective_from, 'year', extract(year from e.effective_from)::int,
    'kind', e.kind, 'priceType', e.price_type, 'amount', public.input_price_text(e.amount), 'currency', e.currency,
    'package', jsonb_build_object('versionId', e.product_version_id, 'packageKey', e.package_key,
                                  'sizeValue', public.input_price_text(e.package_size_value), 'sizeUnit', e.package_size_unit,
                                  'containerType', e.package_container_type,
                                  'organisms', public.input_price_text(e.package_organisms)),
    -- Per litre / kilogram / item from the package snapshot; per organism only
    -- with a verified count. Rounded for display; the amount stays exact.
    -- Volume, mass and count stay apart: mL packages give a cost per litre,
    -- g packages per kilogram, counted packages per item. Nothing converts
    -- between them (no densities), and any other unit gives no unit cost.
    'perUnit', case when e.amount is null or e.package_canonical_quantity is null
                         or e.package_canonical_unit is null or e.package_canonical_unit not in ('mL', 'g', 'count') then null
                    else jsonb_build_object(
                      'unit', case e.package_canonical_unit when 'mL' then 'L' when 'g' then 'kg' when 'count' then 'item' end,
                      'amount', public.input_price_text(round(e.amount * case when e.package_canonical_unit = 'count' then 1 else 1000 end
                                                              / e.package_canonical_quantity, 6))) end,
    'perMillionOrganisms', case when e.amount is null or e.package_organisms is null then null
                                else public.input_price_text(round(e.amount * 1000000 / e.package_organisms, 6)) end,
    'replacesEntryId', e.replaces_entry_id, 'source', e.source, 'copiedFromEntryId', e.copied_from_entry_id,
    -- A copied price shows where it came from: the source year and amount.
    'copiedFrom', (select jsonb_build_object('year', extract(year from src.effective_from)::int, 'effectiveFrom', src.effective_from,
                                             'amount', public.input_price_text(src.amount), 'currency', src.currency)
                     from public.organization_input_price_entries src where src.id = e.copied_from_entry_id),
    'confirmed', not e.needs_confirmation
                 or exists (select 1 from public.organization_input_price_confirmations c where c.entry_id = e.id),
    'note', e.note, 'reason', e.reason, 'createdByName', e.created_by_name, 'createdAt', e.created_at);
$$;

create or replace function public.input_price_lock_option(p_org uuid, p_option_id uuid)
returns public.organization_input_product_options
language plpgsql
set search_path = public
as $$
declare
  v_option public.organization_input_product_options%rowtype;
begin
  select * into v_option from public.organization_input_product_options
   where id = p_option_id and organization_id = p_org for update;
  if not found then
    raise exception 'Not found: this supplier and package combination isn''t in your products.' using errcode = 'P0001';
  end if;
  return v_option;
end;
$$;

create or replace function public.input_price_check_reason(p_reason text)
returns text
language plpgsql
immutable
set search_path = public
as $$
begin
  if p_reason is null or char_length(btrim(p_reason)) < 3 or char_length(btrim(p_reason)) > 1000 then
    raise exception 'Give a reason (3 to 1,000 characters).' using errcode = 'P0001';
  end if;
  return btrim(p_reason);
end;
$$;

-- ── writers ──────────────────────────────────────────────────────────────────
-- Record a price from a date, or correct the price already in force from that
-- date (p_replaces = its entry, with a reason).
create or replace function public.input_price_set(p_org uuid, p_actor uuid, p_actor_name text, p_option_id uuid,
                                                  p_effective_from date, p_amount numeric, p_currency text, p_note text,
                                                  p_replaces uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_option public.organization_input_product_options%rowtype;
  v_slot public.organization_input_price_slots%rowtype;
  v_old public.organization_input_price_entries%rowtype;
  v_pkg jsonb;
  v_entry public.organization_input_price_entries%rowtype;
  v_name text := left(coalesce(nullif(btrim(p_actor_name), ''), 'Unknown'), 200);
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 4) or p_amount >= 10000000000 then
    raise exception 'Enter a price above zero with at most 4 decimals.' using errcode = 'P0001';
  end if;
  if p_currency is null or p_currency not in ('CAD', 'USD', 'EUR') then
    raise exception 'Choose CAD, USD or EUR.' using errcode = 'P0001';
  end if;
  if p_effective_from is null or p_effective_from not between date '2000-01-01' and date '2100-12-31' then
    raise exception 'Choose the date the price starts.' using errcode = 'P0001';
  end if;
  if p_note is not null and char_length(p_note) > 1000 then
    raise exception 'Keep the note under 1,000 characters.' using errcode = 'P0001';
  end if;
  v_option := public.input_price_lock_option(p_org, p_option_id);
  if v_option.package_key is null then
    raise exception 'Choose a package for this combination before pricing it: a price is per package.' using errcode = 'P0001';
  end if;
  select * into v_slot from public.organization_input_price_slots
   where option_id = p_option_id and effective_from = p_effective_from for update;

  if not found then
    if p_replaces is not null then
      raise exception 'These prices changed since you loaded them.' using errcode = 'P0001';
    end if;
    if v_option.status <> 'active' then
      raise exception 'This combination is no longer listed, so it can''t be given a new price.' using errcode = 'P0001';
    end if;
    v_pkg := public.input_price_package(v_option.product_id, v_option.package_key);
    insert into public.organization_input_price_entries (
      organization_id, option_id, organization_product_id, product_id, supplier_id, package_key, effective_from, kind,
      amount, currency, product_version_id, package_size_value, package_size_unit, package_canonical_quantity,
      package_canonical_unit, package_container_type, package_organisms, note, reason, created_by, created_by_name)
    values (p_org, p_option_id, v_option.organization_product_id, v_option.product_id, v_option.supplier_id, v_option.package_key,
            p_effective_from, 'price', p_amount, p_currency, (v_pkg->>'versionId')::uuid, (v_pkg->>'sizeValue')::numeric,
            v_pkg->>'sizeUnit', (v_pkg->>'canonicalQuantity')::numeric, v_pkg->>'canonicalUnit', v_pkg->>'containerType',
            (v_pkg->>'organisms')::numeric, nullif(btrim(p_note), ''), null, p_actor, v_name)
    returning * into v_entry;
    insert into public.organization_input_price_slots (option_id, organization_id, effective_from, entry_id)
    values (p_option_id, p_org, p_effective_from, v_entry.id);
    return public.input_price_entry_json(v_entry);
  end if;

  if p_replaces is null then
    raise exception 'A price already starts on this date. Correct that price instead.' using errcode = 'P0001';
  end if;
  if p_replaces is distinct from v_slot.entry_id then
    raise exception 'These prices changed since you loaded them.' using errcode = 'P0001';
  end if;
  select * into v_old from public.organization_input_price_entries where id = v_slot.entry_id;
  insert into public.organization_input_price_entries (
    organization_id, option_id, organization_product_id, product_id, supplier_id, package_key, effective_from, kind,
    amount, currency, product_version_id, package_size_value, package_size_unit, package_canonical_quantity,
    package_canonical_unit, package_container_type, package_organisms, replaces_entry_id, note, reason, created_by, created_by_name)
  values (p_org, p_option_id, v_old.organization_product_id, v_old.product_id, v_old.supplier_id, v_old.package_key,
          p_effective_from, 'correction', p_amount, p_currency, v_old.product_version_id, v_old.package_size_value,
          v_old.package_size_unit, v_old.package_canonical_quantity, v_old.package_canonical_unit, v_old.package_container_type,
          v_old.package_organisms, v_old.id, nullif(btrim(p_note), ''), public.input_price_check_reason(p_reason), p_actor, v_name)
  returning * into v_entry;
  update public.organization_input_price_slots set entry_id = v_entry.id, updated_at = now()
   where option_id = p_option_id and effective_from = p_effective_from;
  return public.input_price_entry_json(v_entry);
end;
$$;

-- Withdraw the price in force from a date: that period then has no price.
create or replace function public.input_price_withdraw(p_org uuid, p_actor uuid, p_actor_name text, p_entry_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.organization_input_price_entries%rowtype;
  v_entry public.organization_input_price_entries%rowtype;
  v_reason text;
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  v_reason := public.input_price_check_reason(p_reason);
  select * into v_old from public.organization_input_price_entries where id = p_entry_id and organization_id = p_org;
  if not found then
    raise exception 'Not found: this price isn''t in your prices.' using errcode = 'P0001';
  end if;
  perform public.input_price_lock_option(p_org, v_old.option_id);
  if not exists (select 1 from public.organization_input_price_slots where entry_id = p_entry_id) then
    raise exception 'These prices changed since you loaded them.' using errcode = 'P0001';
  end if;
  if v_old.kind = 'withdrawal' then
    raise exception 'This price is already withdrawn.' using errcode = 'P0001';
  end if;
  insert into public.organization_input_price_entries (
    organization_id, option_id, organization_product_id, product_id, supplier_id, package_key, effective_from, kind,
    product_version_id, package_size_value, package_size_unit, package_canonical_quantity, package_canonical_unit,
    package_container_type, package_organisms, replaces_entry_id, reason, created_by, created_by_name)
  values (p_org, v_old.option_id, v_old.organization_product_id, v_old.product_id, v_old.supplier_id, v_old.package_key,
          v_old.effective_from, 'withdrawal', v_old.product_version_id, v_old.package_size_value, v_old.package_size_unit,
          v_old.package_canonical_quantity, v_old.package_canonical_unit, v_old.package_container_type, v_old.package_organisms,
          v_old.id, v_reason, p_actor, left(coalesce(nullif(btrim(p_actor_name), ''), 'Unknown'), 200))
  returning * into v_entry;
  update public.organization_input_price_slots set entry_id = v_entry.id, updated_at = now() where entry_id = v_old.id;
  return public.input_price_entry_json(v_entry);
end;
$$;

-- Confirm unconfirmed prices in force (one or many). Each must still be in
-- force; prices already confirmed are skipped.
create or replace function public.input_price_confirm(p_org uuid, p_actor uuid, p_actor_name text, p_entry_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
  v_option uuid;
  v_count integer := 0;
  v_entry public.organization_input_price_entries%rowtype;
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  select array_agg(distinct x) into v_ids from unnest(p_entry_ids) x where x is not null;
  if v_ids is null or cardinality(v_ids) = 0 or cardinality(v_ids) > 500 then
    raise exception 'Choose 1 to 500 prices to confirm.' using errcode = 'P0001';
  end if;
  if (select count(*) from public.organization_input_price_entries where id = any(v_ids) and organization_id = p_org) <> cardinality(v_ids) then
    raise exception 'Not found: a price isn''t in your prices.' using errcode = 'P0001';
  end if;
  -- Lock each combination once, in a fixed order.
  for v_option in select distinct option_id from public.organization_input_price_entries where id = any(v_ids) order by option_id loop
    perform public.input_price_lock_option(p_org, v_option);
  end loop;
  for v_entry in select * from public.organization_input_price_entries where id = any(v_ids) loop
    if not exists (select 1 from public.organization_input_price_slots where entry_id = v_entry.id) or v_entry.kind = 'withdrawal' then
      raise exception 'These prices changed since you loaded them.' using errcode = 'P0001';
    end if;
    if v_entry.needs_confirmation then
      insert into public.organization_input_price_confirmations (entry_id, organization_id, confirmed_by, confirmed_by_name)
      values (v_entry.id, p_org, p_actor, left(coalesce(nullif(btrim(p_actor_name), ''), 'Unknown'), 200))
      on conflict (entry_id) do nothing;
      if found then v_count := v_count + 1; end if;
    end if;
  end loop;
  return jsonb_build_object('confirmed', v_count);
end;
$$;

-- ── reads ────────────────────────────────────────────────────────────────────
-- The price in force for a combination on a local date: priced,
-- unconfirmed_price or missing_price. No earlier year is ever used.
create or replace function public.input_price_at(p_org uuid, p_option_id uuid, p_date date)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_entry public.organization_input_price_entries%rowtype;
begin
  if not exists (select 1 from public.organization_input_product_options where id = p_option_id and organization_id = p_org) then
    raise exception 'Not found: this supplier and package combination isn''t in your products.' using errcode = 'P0001';
  end if;
  select e.* into v_entry
    from public.organization_input_price_slots s
    join public.organization_input_price_entries e on e.id = s.entry_id
   where s.option_id = p_option_id and s.organization_id = p_org
     and s.effective_from <= p_date and extract(year from s.effective_from) = extract(year from p_date)
   order by s.effective_from desc limit 1;
  if not found or v_entry.kind = 'withdrawal' then
    return jsonb_build_object('status', 'missing_price', 'date', p_date, 'entry', case when found then public.input_price_entry_json(v_entry) end);
  end if;
  return jsonb_build_object('status', case when (public.input_price_entry_json(v_entry)->>'confirmed')::boolean then 'priced' else 'unconfirmed_price' end,
                            'date', p_date, 'entry', public.input_price_entry_json(v_entry));
end;
$$;

-- Every priceable combination of the organization with the prices in force
-- during a year. Combinations without a package are listed so they can be
-- given one; inactive combinations only when they have a price that year.
create or replace function public.input_prices_year(p_org uuid, p_year integer)
returns jsonb
language sql
stable
set search_path = public
as $$
  with opts as (
    select o.*, op.display_name, op.status as product_enabled_status, p.status as product_status, p.published_version_id,
           (select jsonb_agg(public.input_price_entry_json(e) order by s.effective_from)
              from public.organization_input_price_slots s
              join public.organization_input_price_entries e on e.id = s.entry_id
             where s.option_id = o.id and extract(year from s.effective_from) = p_year) as entries
      from public.organization_input_product_options o
      join public.organization_input_products op on op.id = o.organization_product_id
      join public.input_products p on p.id = o.product_id
     where o.organization_id = p_org
  )
  select jsonb_build_object(
    'year', p_year,
    'defaultCurrency', coalesce((select currency from public.organization_settings where organization_id = p_org), 'CAD'),
    'items', coalesce(jsonb_agg(jsonb_build_object(
      'optionId', x.id, 'productId', x.product_id, 'library', (select library from public.input_products where id = x.product_id),
      'tradeName', v.trade_name, 'displayName', x.display_name, 'productStatus', x.product_status,
      'enabled', x.product_enabled_status = 'enabled', 'optionStatus', x.status, 'preferred', x.preferred,
      'supplierId', x.supplier_id, 'supplierName', sup.name, 'supplierProductCode', x.supplier_product_code,
      'packageKey', x.package_key,
      'package', case when k.id is null then null else jsonb_build_object(
        'sizeValue', public.input_price_text(k.size_value), 'sizeUnit', k.size_unit, 'containerType', k.container_type) end,
      'entries', coalesce(x.entries, '[]'::jsonb),
      'firstPriceFrom', (select min((e->>'effectiveFrom')::date) from jsonb_array_elements(coalesce(x.entries, '[]')) e
                          where e->>'kind' <> 'withdrawal'),
      'unconfirmed', (select count(*) from jsonb_array_elements(coalesce(x.entries, '[]')) e
                       where e->>'kind' <> 'withdrawal' and not (e->>'confirmed')::boolean)
    ) order by lower(coalesce(x.display_name, v.trade_name)), lower(coalesce(sup.name, '')), k.position), '[]'::jsonb))
  from opts x
  left join public.input_product_versions v on v.id = x.published_version_id
  left join public.input_suppliers sup on sup.id = x.supplier_id
  left join public.input_version_packages k on k.version_id = x.published_version_id and k.package_key = x.package_key
  where x.status = 'active' or x.entries is not null;
$$;

-- Every entry ever recorded for a combination, newest first, including the
-- ones that were corrected or withdrawn.
create or replace function public.input_price_history(p_org uuid, p_option_id uuid)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
begin
  if not exists (select 1 from public.organization_input_product_options where id = p_option_id and organization_id = p_org) then
    raise exception 'Not found: this supplier and package combination isn''t in your products.' using errcode = 'P0001';
  end if;
  return coalesce((
    select jsonb_agg(public.input_price_entry_json(e)
             || jsonb_build_object('inForce', exists (select 1 from public.organization_input_price_slots s where s.entry_id = e.id),
                                   'confirmation', (select jsonb_build_object('byName', c.confirmed_by_name, 'at', c.confirmed_at)
                                                      from public.organization_input_price_confirmations c where c.entry_id = e.id))
             order by e.created_at desc, e.id)
      from public.organization_input_price_entries e
     where e.option_id = p_option_id and e.organization_id = p_org), '[]'::jsonb);
end;
$$;

-- ── grants ───────────────────────────────────────────────────────────────────
do $$
declare
  f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and (p.proname like 'input\_price\_%' or p.proname in ('input_prices_year', 'organization_input_price_history_guard',
                                                                       'organization_input_price_slots_guard'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
end $$;

grant execute on function public.input_price_set(uuid, uuid, text, uuid, date, numeric, text, text, uuid, text) to service_role;
grant execute on function public.input_price_withdraw(uuid, uuid, text, uuid, text) to service_role;
grant execute on function public.input_price_confirm(uuid, uuid, text, uuid[]) to service_role;
-- Reads run as the server, which may read the tables.
grant execute on function public.input_price_at(uuid, uuid, date) to service_role;
grant execute on function public.input_prices_year(uuid, integer) to service_role;
grant execute on function public.input_price_history(uuid, uuid) to service_role;
grant execute on function public.input_price_entry_json(public.organization_input_price_entries) to service_role;
grant execute on function public.input_price_text(numeric) to service_role;

-- ── end state ────────────────────────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array['organization_input_price_entries', 'organization_input_price_slots', 'organization_input_price_confirmations'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '0186 aborted: row level security is off on public.%', t;
    end if;
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass) then
      raise exception '0186 aborted: unexpected policy on public.%', t;
    end if;
    if has_table_privilege('anon', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger')
       or has_table_privilege('authenticated', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0186 aborted: a customer role can reach public.%', t;
    end if;
    if has_table_privilege('service_role', 'public.' || t, 'insert, update, delete, truncate, references, trigger') then
      raise exception '0186 aborted: service_role can write public.% directly', t;
    end if;
    if not exists (select 1 from pg_trigger where tgrelid = ('public.' || t)::regclass and not tgisinternal and (tgtype & 32) <> 0) then
      raise exception '0186 aborted: public.% has no truncate guard', t;
    end if;
  end loop;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
              and (p.proname like 'input\_price%' or p.proname like 'organization\_input\_price%')
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) then
    raise exception '0186 aborted: a customer role can run a price function';
  end if;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
              and p.proname in ('input_price_lock_option', 'input_price_package', 'input_price_check_reason')
              and has_function_privilege('service_role', p.oid, 'execute')) then
    raise exception '0186 aborted: service_role can call an internal price helper';
  end if;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
              and p.proname in ('input_price_set', 'input_price_withdraw', 'input_price_confirm') and not p.prosecdef) then
    raise exception '0186 aborted: a price writer is not SECURITY DEFINER';
  end if;
  -- The global libraries stay free of price data.
  if exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid
              where c.relnamespace = 'public'::regnamespace and c.relname like 'input\_%' and a.attnum > 0 and not a.attisdropped
                and a.attname ~ '(price|cost|currency|amount|discount)') then
    raise exception '0186 aborted: a price column exists in the product libraries';
  end if;
end $$;

commit;
