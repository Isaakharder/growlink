-- Migration 0161: Pencil Peppers (pencil_pepper), a catalog product
--
-- Adds one catalog row and its one unit. Nothing else.
--
--   Pencil Peppers (pencil_pepper)  kg is its only and default unit for the
--                                   first release. No colour (tracks_colour
--                                   off: its varieties store no colour, and
--                                   Bell Pepper colour reports leave it out).
--                                   Sizes are optional (tracks_sizes off):
--                                   an organization adds its own Pencil
--                                   Pepper sizes (yield_sizes.product_code,
--                                   0152); with none, a harvest is a total kg.
--                                   No pack_crop_type, so nothing on the pack
--                                   side groups it with Bell Peppers
--                                   ('pepper').
--
-- Off by default for every organization: no organization_products row is
-- written, and enabled_for_new_organizations is false, so neither existing
-- nor new organizations get it. An organization's admin enables it in
-- Setup → Products.
--
-- Imports: FlowMaster and CSV-template yield imports only target crops that
-- track sizes (Bell Peppers), so a Pencil Pepper variety is never matched or
-- accepted as an import target, and its files are never routed into Bell
-- Pepper imports.
--
-- Existing rows: no variety, size, harvest or organization row is written or
-- updated, and the Bell Peppers and Cucumbers catalog rows are unchanged
-- (checked below).
--
-- Compatible with the server already deployed: it reads the catalog
-- generically (products, capabilities and units come from these tables), so
-- this can be applied before or after the server deploy. Apply it first; see
-- the PR for the rollout order.
--
-- Safe to run again: the inserts are "on conflict do nothing", and a second
-- run changes nothing. The checks at the end roll everything back unless the
-- end state holds.

begin;

do $$
begin
  if to_regclass('public.catalog_products') is null
     or not exists (select 1 from public.catalog_products where code = 'bell_pepper')
     or not exists (select 1 from public.catalog_products where code = 'cucumber') then
    raise exception '0161 aborted: migrations 0148/0149 (product catalog, Cucumbers) are not applied';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'yield_sizes' and column_name = 'product_code'
  ) then
    raise exception '0161 aborted: migration 0152 (yield sizes per crop) is not applied';
  end if;
end $$;

-- What this migration must not touch, recorded before it runs.
create temporary table m0161_before on commit drop as
select
  (select count(*) from public.organization_products) as organization_products,
  (select count(*) from public.organization_products where product_code = 'pencil_pepper') as pencil_enabled,
  (select row(name, tracks_colour, tracks_sizes, pack_crop_type, default_unit_code, enabled_for_new_organizations)::text
     from public.catalog_products where code = 'bell_pepper') as bell_pepper,
  (select row(name, tracks_colour, tracks_sizes, pack_crop_type, default_unit_code, enabled_for_new_organizations)::text
     from public.catalog_products where code = 'cucumber') as cucumber,
  (select string_agg(product_code || ':' || unit_code, ',' order by product_code, unit_code)
     from public.catalog_product_units where product_code <> 'pencil_pepper') as other_units;

insert into public.catalog_products (code, name, tracks_colour, tracks_sizes, pack_crop_type, default_unit_code, enabled_for_new_organizations)
values ('pencil_pepper', 'Pencil Peppers', false, false, null, 'kg', false)
on conflict (code) do nothing;

insert into public.catalog_product_units (product_code, unit_code)
values ('pencil_pepper', 'kg')
on conflict (product_code, unit_code) do nothing;

do $$
declare
  b record;
begin
  select * into b from m0161_before;

  if not exists (
    select 1 from public.catalog_products
    where code = 'pencil_pepper' and name = 'Pencil Peppers' and not tracks_colour and not tracks_sizes
      and pack_crop_type is null and default_unit_code = 'kg' and not enabled_for_new_organizations
  ) then
    raise exception '0161 aborted: the catalog does not hold Pencil Peppers as expected';
  end if;
  if (select array_agg(unit_code order by unit_code) from public.catalog_product_units where product_code = 'pencil_pepper') <> array['kg'] then
    raise exception '0161 aborted: Pencil Peppers must be recorded in kg only';
  end if;
  if (select count(*) from public.organization_products) <> b.organization_products
     or (select count(*) from public.organization_products where product_code = 'pencil_pepper') <> b.pencil_enabled then
    raise exception '0161 aborted: an organization''s products changed';
  end if;
  if (select row(name, tracks_colour, tracks_sizes, pack_crop_type, default_unit_code, enabled_for_new_organizations)::text
        from public.catalog_products where code = 'bell_pepper') is distinct from b.bell_pepper
     or (select row(name, tracks_colour, tracks_sizes, pack_crop_type, default_unit_code, enabled_for_new_organizations)::text
        from public.catalog_products where code = 'cucumber') is distinct from b.cucumber
     or (select string_agg(product_code || ':' || unit_code, ',' order by product_code, unit_code)
        from public.catalog_product_units where product_code <> 'pencil_pepper') is distinct from b.other_units then
    raise exception '0161 aborted: Bell Peppers or Cucumbers changed';
  end if;
end $$;

commit;

-- ROLLBACK (only while no organization has enabled Pencil Peppers; first
-- remove its varieties, harvests and sizes if any were created):
-- begin;
-- delete from public.organization_products where product_code = 'pencil_pepper';
-- delete from public.catalog_product_units where product_code = 'pencil_pepper';
-- delete from public.catalog_products where code = 'pencil_pepper';
-- commit;
