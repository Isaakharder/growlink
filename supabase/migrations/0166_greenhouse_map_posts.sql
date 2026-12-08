-- Migration 0166: posts on the greenhouse map
--
-- Posts are landmarks drawn on the map (Setup → Map → Map Builder → Add post):
-- a small square between rows, with an optional label, so people can find
-- their way around the drawing. A post belongs to one phase on the map and is
-- placed relative to that phase's north-west corner (feet, x eastward,
-- y southward), as rows are, so moving the phase moves its posts with it.
--
-- Posts are drawing only. They are not rows or walkways: nothing that counts
-- rows, area, plants, assignments, plantings or yield reads this table, and
-- saving posts never writes greenhouse_rows, greenhouse_variety_assignments,
-- plantings or any report table.
--
-- save_greenhouse_map (0155) is replaced so the one map save also writes each
-- phase's posts; it is otherwise unchanged (same arguments, same checks, same
-- 40001 refusal of a stale save). Phases are deleted and re-inserted on every
-- save, and their posts cascade with them.
--
-- Access: service role only (RLS on, no policies), like 0155.
--
-- Adds a table and replaces one function; no existing row is changed. Safe to run again.

begin;

create table if not exists public.greenhouse_map_posts (
  id               uuid primary key default gen_random_uuid(),
  map_id           uuid not null,
  organization_id  uuid not null,
  group_id         uuid not null,
  x_ft             numeric not null check (x_ft >= 0),
  y_ft             numeric not null check (y_ft >= 0),
  label            text null check (label is null or length(trim(label)) between 1 and 40),
  created_at       timestamptz not null default now(),
  constraint greenhouse_map_posts_phase_fkey foreign key (map_id, group_id)
    references public.greenhouse_map_phases(map_id, group_id) on delete cascade,
  constraint greenhouse_map_posts_map_fkey foreign key (map_id, organization_id)
    references public.greenhouse_maps(id, organization_id) on delete cascade
);

create index if not exists greenhouse_map_posts_map_idx on public.greenhouse_map_posts (map_id);

create or replace function public.save_greenhouse_map(
  p_organization_id     uuid,
  p_map                 jsonb,
  p_user_id             uuid,
  p_expected_updated_at timestamptz
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_map public.greenhouse_maps%rowtype;
  -- milliseconds, so the value survives a round trip through JSON and back
  v_now timestamptz := date_trunc('milliseconds', clock_timestamp());
  v_phase jsonb;
begin
  select * into v_map from public.greenhouse_maps where organization_id = p_organization_id for update;

  if found and (p_expected_updated_at is null or v_map.updated_at <> p_expected_updated_at) then
    raise exception 'The map was changed by another save. Reload it and try again.' using errcode = '40001';
  end if;
  if not found and p_expected_updated_at is not null then
    raise exception 'The map was deleted by another save. Reload it and try again.' using errcode = '40001';
  end if;

  if found then
    update public.greenhouse_maps
       set name = p_map ->> 'name',
           east_west_feet = (p_map ->> 'east_west_feet')::numeric,
           north_south_feet = (p_map ->> 'north_south_feet')::numeric,
           source = coalesce(p_map ->> 'source', 'builder'),
           updated_by = p_user_id,
           updated_at = v_now
     where id = v_map.id
     returning * into v_map;
    delete from public.greenhouse_map_phases where map_id = v_map.id; -- rows and posts cascade
  else
    insert into public.greenhouse_maps (organization_id, name, east_west_feet, north_south_feet, source, created_by, updated_by, created_at, updated_at)
    values (p_organization_id, p_map ->> 'name', (p_map ->> 'east_west_feet')::numeric, (p_map ->> 'north_south_feet')::numeric,
            coalesce(p_map ->> 'source', 'builder'), p_user_id, p_user_id, v_now, v_now)
    returning * into v_map;
  end if;

  for v_phase in select * from jsonb_array_elements(coalesce(p_map -> 'phases', '[]'::jsonb)) loop
    insert into public.greenhouse_map_phases (map_id, organization_id, group_id, x_feet_from_west, y_feet_from_north, east_west_feet, north_south_feet, sort_order)
    values (v_map.id, p_organization_id, (v_phase ->> 'group_id')::uuid,
            (v_phase ->> 'x_feet_from_west')::numeric, (v_phase ->> 'y_feet_from_north')::numeric,
            (v_phase ->> 'east_west_feet')::numeric, (v_phase ->> 'north_south_feet')::numeric,
            (v_phase ->> 'sort_order')::integer);
    insert into public.greenhouse_map_rows (map_id, organization_id, group_id, row_number, x_ft, y_ft, width_ft, length_ft, orientation)
    select v_map.id, p_organization_id, (v_phase ->> 'group_id')::uuid,
           (r ->> 'row_number')::integer, (r ->> 'x_ft')::numeric, (r ->> 'y_ft')::numeric,
           (r ->> 'width_ft')::numeric, (r ->> 'length_ft')::numeric, r ->> 'orientation'
      from jsonb_array_elements(coalesce(v_phase -> 'rows', '[]'::jsonb)) r;
    insert into public.greenhouse_map_posts (map_id, organization_id, group_id, x_ft, y_ft, label)
    select v_map.id, p_organization_id, (v_phase ->> 'group_id')::uuid,
           (t ->> 'x_ft')::numeric, (t ->> 'y_ft')::numeric, nullif(trim(t ->> 'label'), '')
      from jsonb_array_elements(coalesce(v_phase -> 'posts', '[]'::jsonb)) t;
  end loop;

  return jsonb_build_object('id', v_map.id, 'updated_at', v_map.updated_at);
end;
$$;

revoke all on function public.save_greenhouse_map(uuid, jsonb, uuid, timestamptz) from anon, authenticated, public;
grant execute on function public.save_greenhouse_map(uuid, jsonb, uuid, timestamptz) to service_role;

alter table public.greenhouse_map_posts enable row level security;
revoke all on table public.greenhouse_map_posts from anon, authenticated, public;
grant select, insert, update, delete on table public.greenhouse_map_posts to service_role;

do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.greenhouse_map_posts'::regclass) then
    raise exception '0166 aborted: row level security is off on public.greenhouse_map_posts';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'greenhouse_map_posts') then
    raise exception '0166 aborted: unexpected policy on public.greenhouse_map_posts';
  end if;
end $$;

commit;

-- ROLLBACK (drops every post; rows, phases and maps are unaffected):
-- begin;
-- drop table if exists public.greenhouse_map_posts;
-- then re-run save_greenhouse_map from 0155 (a save would otherwise fail on the missing table).
-- commit;
