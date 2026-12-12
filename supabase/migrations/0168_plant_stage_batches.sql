-- Migration 0168: Track plant stages (optional, per variety)
--
-- Records when a batch of plants actually reached each propagation stage:
-- Seeded, First emerged, Transplanted (to a larger plug or pot) and Placed in
-- greenhouse. The dates belong to a batch, never to the variety, so one
-- variety can have several batches in the same season, each with its own
-- history.
--
--   varieties.track_stages   + off by default (existing and new varieties).
--                              Turning it on shows the variety in Plant
--                              Stages; turning it off only stops new logging.
--                              Batches and their dates are kept and still
--                              reported.
--   plant_stage_batches      + one batch: its variety, season, a label that
--                              tells it apart from the variety's other
--                              batches that season, the four actual stage
--                              dates (each optional, since a crop can skip a
--                              step or a date can be missed), and an optional
--                              link to a planting (0162) made later.
--
-- A batch can be started on the day it is seeded, before any greenhouse rows
-- are assigned or any planting exists: planting_id is optional and can be
-- set later. Deleting a planting unlinks its batches (their dates stay).
--
-- These are actual dates. Planned dates stay on plantings (planting_date and
-- pull_out_date) and are never read or written here.
--
-- Rules the database enforces:
--   * Stage dates that are filled in are in order: Seeded <= First emerged <=
--     Transplanted <= Placed in greenhouse. A blank stage is skipped, so
--     Seeded <= Placed still holds when the two middle stages are blank.
--   * A batch's variety and linked planting belong to its organization, and
--     the planting is of the batch's variety.
--   * Labels are unique per variety and season, so two batches of one
--     variety in one season can't be mixed up.
--   * A variety with batches can't be deleted (on delete restrict); the
--     server explains this and suggests making it inactive.
--
-- Nothing existing is changed: the new column has a constant default (no row
-- is rewritten) and the table starts empty.
--
-- Access: service role only (RLS on, no policies), like 0154, 0155 and 0162.
--
-- Safe to run again.

begin;

do $$
begin
  if to_regclass('public.plantings') is null then
    raise exception '0168 aborted: migration 0162 (dated plantings) is not applied';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'varieties' and column_name = 'product_code'
  ) then
    raise exception '0168 aborted: migration 0148 (product catalog) is not applied';
  end if;
end $$;

create temporary table m0168_before on commit drop as
select
  (select count(*) from public.varieties) as varieties,
  (select md5(coalesce(string_agg(row(id, name, product_code, status, case_kg, area_m2, planting_date, pull_out_date)::text, ',' order by id), ''))
     from public.varieties) as varieties_hash,
  (select count(*) from public.plantings) as plantings;

alter table public.varieties
  add column if not exists track_stages boolean not null default false;

create table if not exists public.plant_stage_batches (
  id                       uuid primary key default gen_random_uuid(),
  organization_id          uuid not null references public.organizations(id) on delete cascade,
  variety_id               uuid not null references public.varieties(id) on delete restrict,
  planting_id              uuid null references public.plantings(id) on delete set null,
  season                   integer not null check (season between 2000 and 2100),
  label                    text not null check (length(btrim(label)) between 1 and 60),
  seeded_on                date null,
  first_emerged_on         date null,
  transplanted_on          date null,
  placed_in_greenhouse_on  date null,
  status                   text not null default 'active' check (status in ('active', 'finished')),
  notes                    text null check (notes is null or length(notes) <= 2000),
  created_by               uuid null,
  updated_by               uuid null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint plant_stage_batches_label_key unique (organization_id, variety_id, season, label),
  constraint plant_stage_batches_stage_order_check check (
        (seeded_on is null or first_emerged_on is null or seeded_on <= first_emerged_on)
    and (seeded_on is null or transplanted_on is null or seeded_on <= transplanted_on)
    and (seeded_on is null or placed_in_greenhouse_on is null or seeded_on <= placed_in_greenhouse_on)
    and (first_emerged_on is null or transplanted_on is null or first_emerged_on <= transplanted_on)
    and (first_emerged_on is null or placed_in_greenhouse_on is null or first_emerged_on <= placed_in_greenhouse_on)
    and (transplanted_on is null or placed_in_greenhouse_on is null or transplanted_on <= placed_in_greenhouse_on)
  )
);

create index if not exists plant_stage_batches_org_season_idx on public.plant_stage_batches (organization_id, season);
create index if not exists plant_stage_batches_variety_idx on public.plant_stage_batches (variety_id);
create index if not exists plant_stage_batches_planting_idx on public.plant_stage_batches (planting_id) where planting_id is not null;

alter table public.plant_stage_batches enable row level security;
grant select, insert, update, delete on table public.plant_stage_batches to service_role;

-- A batch's variety and planting belong to its organization; the planting is
-- of the same variety.
create or replace function public.plant_stage_batches_check()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.varieties v where v.id = new.variety_id and v.organization_id = new.organization_id) then
    raise exception 'A batch''s variety must belong to the batch''s organization' using errcode = 'check_violation';
  end if;
  if new.planting_id is not null and not exists (
    select 1 from public.plantings p
    where p.id = new.planting_id and p.organization_id = new.organization_id and p.variety_id = new.variety_id
  ) then
    raise exception 'A batch can only be linked to a planting of the same variety' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists plant_stage_batches_check on public.plant_stage_batches;
create trigger plant_stage_batches_check
  before insert or update of organization_id, variety_id, planting_id on public.plant_stage_batches
  for each row
  execute function public.plant_stage_batches_check();

revoke all on function public.plant_stage_batches_check() from anon, authenticated, public;

do $$
declare
  b record;
begin
  select * into b from m0168_before;
  if (select count(*) from public.varieties) <> b.varieties
     or (select md5(coalesce(string_agg(row(id, name, product_code, status, case_kg, area_m2, planting_date, pull_out_date)::text, ',' order by id), ''))
           from public.varieties) is distinct from b.varieties_hash then
    raise exception '0168 aborted: a variety changed';
  end if;
  if (select count(*) from public.plantings) <> b.plantings then
    raise exception '0168 aborted: plantings changed';
  end if;
end $$;

commit;

-- ROLLBACK (deletes every logged stage date; only before anyone has used it):
-- begin;
-- drop table if exists public.plant_stage_batches;
-- drop function if exists public.plant_stage_batches_check();
-- alter table public.varieties drop column if exists track_stages;
-- commit;
