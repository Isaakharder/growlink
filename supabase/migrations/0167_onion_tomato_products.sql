-- Migration 0167: Onions and Tomatoes, and pounds (lb) as a weight unit
--
-- Adds two catalog products, one weight unit, and one column that records the
-- unit a weight harvest was entered in.
--
--   measurement_units      + Pounds (lb), a weight unit of exactly
--                            0.45359237 kg
--   catalog_products       + Onions (onion), Tomatoes (tomato): no colour
--                            (tracks_colour off), sizes optional
--                            (tracks_sizes off), no pack_crop_type, kg by
--                            default, and NOT enabled for new organizations
--   catalog_product_units  + onion and tomato: kg, lb, pcs
--   yield_entries          + entry_unit_code ('kg' or 'lb'): the unit the
--                            harvest was entered in. total_kg, size_kg and
--                            everything derived from them stay kilograms, so
--                            every weight report reads the same numbers. A
--                            pound harvest is converted to kg when it is
--                            saved; this column only lets it be shown and
--                            edited in pounds again.
--
-- Piece counts (pcs) are stored in yield_piece_entries (0151), apart from
-- weight; its trigger already allows any product whose units include pcs.
--
-- Off by default for every organization: no organization_products row is
-- written and enabled_for_new_organizations is false. An organization's
-- admin enables each crop in Setup → Products and picks its default unit
-- (kg, lb or pcs) there.
--
-- Bell Peppers, Cucumbers and Pencil Peppers are unchanged: no lb unit is
-- added to them (checked below).
--
-- Existing rows: the new column has a constant default, so existing harvests
-- read as 'kg' (which they are) without any row being rewritten or any
-- trigger firing. No variety, size, harvest or organization row is written
-- or updated (checked below).
--
-- Compatible with the server already deployed: it never reads or writes
-- entry_unit_code (inserts get 'kg'), and it reads the catalog generically.
-- An organization that enables Onions or Tomatoes on the old server can pick
-- kg or pcs; lb needs the new server, which refuses nothing the old one
-- accepted. Apply this BEFORE deploying the server, which reads the column.
--
-- Safe to run again. The checks at the end roll everything back unless the
-- end state holds.

begin;

do $$
begin
  if to_regclass('public.catalog_products') is null
     or not exists (select 1 from public.catalog_products where code = 'bell_pepper')
     or not exists (select 1 from public.catalog_products where code = 'cucumber') then
    raise exception '0167 aborted: migrations 0148/0149 (product catalog, Cucumbers) are not applied';
  end if;
  if to_regclass('public.yield_piece_entries') is null then
    raise exception '0167 aborted: migration 0151 (piece counts) is not applied';
  end if;
  if not exists (select 1 from public.measurement_units where code = 'pcs') then
    raise exception '0167 aborted: migration 0151 (piece counts) is not applied';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'yield_sizes' and column_name = 'product_code'
  ) then
    raise exception '0167 aborted: migration 0152 (yield sizes per crop) is not applied';
  end if;
end $$;

-- What this migration must not touch, recorded before it runs.
create temporary table m0167_before on commit drop as
select
  (select count(*) from public.organization_products) as organization_products,
  (select md5(coalesce(string_agg(row(organization_id, product_code, default_unit_code, status)::text, ',' order by id), ''))
     from public.organization_products) as organization_products_hash,
  (select md5(coalesce(string_agg(row(code, name, tracks_colour, tracks_sizes, pack_crop_type, default_unit_code, enabled_for_new_organizations)::text, ',' order by code), ''))
     from public.catalog_products where code not in ('onion', 'tomato')) as other_products,
  (select string_agg(product_code || ':' || unit_code, ',' order by product_code, unit_code)
     from public.catalog_product_units where product_code not in ('onion', 'tomato')) as other_units,
  (select count(*) from public.yield_entries) as yield_entries,
  (select md5(coalesce(string_agg(row(id, variety_id, year, week, size_kg, total_kg, kg_per_m2, total_cases)::text, ',' order by id), ''))
     from public.yield_entries) as yield_entries_hash,
  (select count(*) from public.yield_piece_entries) as piece_entries;

insert into public.measurement_units (code, name, dimension, kg_per_unit)
values ('lb', 'Pounds', 'weight', 0.45359237)
on conflict (code) do nothing;

insert into public.catalog_products (code, name, tracks_colour, tracks_sizes, pack_crop_type, default_unit_code, enabled_for_new_organizations)
values
  ('onion', 'Onions', false, false, null, 'kg', false),
  ('tomato', 'Tomatoes', false, false, null, 'kg', false)
on conflict (code) do nothing;

insert into public.catalog_product_units (product_code, unit_code)
values
  ('onion', 'kg'), ('onion', 'lb'), ('onion', 'pcs'),
  ('tomato', 'kg'), ('tomato', 'lb'), ('tomato', 'pcs')
on conflict (product_code, unit_code) do nothing;

-- The unit a weight harvest was entered in. Constant default: existing rows
-- are not rewritten (PostgreSQL 11+ stores the default in the catalog).
alter table public.yield_entries
  add column if not exists entry_unit_code text not null default 'kg';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'yield_entries_entry_unit_code_check') then
    alter table public.yield_entries
      add constraint yield_entries_entry_unit_code_check check (entry_unit_code in ('kg', 'lb'));
  end if;
end $$;

-- A harvest entered in pounds is for a variety whose product supports
-- pounds. Fires only when a row says 'lb', so imports and kg harvests pay
-- nothing for it.
create or replace function public.yield_entries_check_entry_unit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_product text;
begin
  select v.product_code into v_product from public.varieties v where v.id = new.variety_id;
  if not exists (
    select 1 from public.catalog_product_units u where u.product_code = v_product and u.unit_code = new.entry_unit_code
  ) then
    raise exception '% can''t be recorded in %',
      coalesce((select name from public.catalog_products where code = v_product), 'This product'),
      coalesce((select name from public.measurement_units where code = new.entry_unit_code), new.entry_unit_code)
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists yield_entries_check_entry_unit on public.yield_entries;
create trigger yield_entries_check_entry_unit
  before insert or update of entry_unit_code, variety_id on public.yield_entries
  for each row
  when (new.entry_unit_code <> 'kg')
  execute function public.yield_entries_check_entry_unit();

revoke all on function public.yield_entries_check_entry_unit() from anon, authenticated, public;

do $$
declare
  b record;
begin
  select * into b from m0167_before;

  if not exists (select 1 from public.measurement_units where code = 'lb' and dimension = 'weight' and kg_per_unit = 0.45359237) then
    raise exception '0167 aborted: Pounds is not a weight unit of 0.45359237 kg';
  end if;
  if not exists (
    select 1 from public.catalog_products
    where code = 'onion' and name = 'Onions' and not tracks_colour and not tracks_sizes
      and pack_crop_type is null and default_unit_code = 'kg' and not enabled_for_new_organizations
  ) or not exists (
    select 1 from public.catalog_products
    where code = 'tomato' and name = 'Tomatoes' and not tracks_colour and not tracks_sizes
      and pack_crop_type is null and default_unit_code = 'kg' and not enabled_for_new_organizations
  ) then
    raise exception '0167 aborted: the catalog does not hold Onions and Tomatoes as expected';
  end if;
  if (select array_agg(unit_code order by unit_code) from public.catalog_product_units where product_code = 'onion') <> array['kg', 'lb', 'pcs']
     or (select array_agg(unit_code order by unit_code) from public.catalog_product_units where product_code = 'tomato') <> array['kg', 'lb', 'pcs'] then
    raise exception '0167 aborted: Onions and Tomatoes must support kg, lb and pcs';
  end if;
  if (select count(*) from public.organization_products) <> b.organization_products
     or (select md5(coalesce(string_agg(row(organization_id, product_code, default_unit_code, status)::text, ',' order by id), ''))
           from public.organization_products) is distinct from b.organization_products_hash then
    raise exception '0167 aborted: an organization''s products changed';
  end if;
  if (select md5(coalesce(string_agg(row(code, name, tracks_colour, tracks_sizes, pack_crop_type, default_unit_code, enabled_for_new_organizations)::text, ',' order by code), ''))
        from public.catalog_products where code not in ('onion', 'tomato')) is distinct from b.other_products
     or (select string_agg(product_code || ':' || unit_code, ',' order by product_code, unit_code)
        from public.catalog_product_units where product_code not in ('onion', 'tomato')) is distinct from b.other_units then
    raise exception '0167 aborted: another catalog product changed';
  end if;
  if (select count(*) from public.yield_entries) <> b.yield_entries
     or (select md5(coalesce(string_agg(row(id, variety_id, year, week, size_kg, total_kg, kg_per_m2, total_cases)::text, ',' order by id), ''))
           from public.yield_entries) is distinct from b.yield_entries_hash
     or exists (select 1 from public.yield_entries where entry_unit_code <> 'kg')
     or (select count(*) from public.yield_piece_entries) <> b.piece_entries then
    raise exception '0167 aborted: a recorded harvest changed';
  end if;
end $$;

commit;

-- ROLLBACK (only while no organization has enabled Onions or Tomatoes and no
-- harvest was entered in pounds; first remove their varieties, harvests and
-- sizes if any were created):
-- begin;
-- drop trigger if exists yield_entries_check_entry_unit on public.yield_entries;
-- drop function if exists public.yield_entries_check_entry_unit();
-- alter table public.yield_entries drop constraint if exists yield_entries_entry_unit_code_check;
-- alter table public.yield_entries drop column if exists entry_unit_code;
-- delete from public.organization_products where product_code in ('onion', 'tomato');
-- delete from public.catalog_product_units where product_code in ('onion', 'tomato');
-- delete from public.catalog_products where code in ('onion', 'tomato');
-- delete from public.measurement_units where code = 'lb';
-- commit;
