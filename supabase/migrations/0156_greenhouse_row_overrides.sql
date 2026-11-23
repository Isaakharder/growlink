-- Migration 0156: protect individually corrected greenhouse rows
--
-- Saving a row section in Greenhouse Setup used to copy the section's values
-- onto every row in its range, silently undoing corrections made to single
-- rows (e.g. Phase 2 odd rows 503-571 corrected back to 300 ft, or Phase 1
-- rows 79/81 with no slabs), and hard-deleted rows that fell out of the range
-- (taking their irrigation valve links with them). It also ran as several
-- separate requests, so a failure part-way left the section and its rows
-- out of step.
--
-- This migration:
--   * greenhouse_rows.overridden_fields: which of a row's values were set on
--     the row itself and differ from its section (slab_count, plants_per_slab,
--     stems_per_plant, width_meters, length_meters), plus who/when.
--     Backfilled from the rows that differ from their section today.
--   * greenhouse_row_changes: a history of every change to a row's values,
--     from a row edit, a section save or a section delete.
--   * greenhouse_section_plan(): what saving a section would do, without
--     doing it: rows created, updated, left unchanged, corrected rows kept,
--     rows removed (and their valve links), rows that can't be removed
--     because they have yield samples, and rows owned by another section.
--   * greenhouse_section_apply(): saves a section and its rows in ONE
--     transaction. Corrected values are kept unless the caller explicitly
--     asks to overwrite them; removing rows or overwriting corrections needs
--     a confirmation repeating the exact counts from the plan; a section may
--     never take over rows owned by another section (no overlaps); rows with
--     yield samples are never removed.
--   * greenhouse_section_delete_plan() / greenhouse_section_delete(): the
--     same for deleting a section.
--   * greenhouse_row_update(): edits one row and records which values now
--     differ from its section.
--
-- Changes no row's values. Access: service role only (the server checks the
-- organization on every request), like 0154.

begin;

-- ---------------------------------------------------------------------------
-- Which values were corrected on the row itself
-- ---------------------------------------------------------------------------

alter table public.greenhouse_rows
  add column if not exists overridden_fields text[] not null default '{}',
  add column if not exists overridden_at timestamptz,
  add column if not exists overridden_by uuid;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'greenhouse_rows_overridden_fields_check'
      and conrelid = 'public.greenhouse_rows'::regclass
  ) then
    alter table public.greenhouse_rows
      add constraint greenhouse_rows_overridden_fields_check
      check (overridden_fields <@ array['slab_count', 'plants_per_slab', 'stems_per_plant', 'width_meters', 'length_meters']::text[]);
  end if;
end $$;

-- The fields whose row value (r_*) differs from the section value (s_*).
create or replace function public.greenhouse_row_differing_fields(
  r_slab_count integer, r_plants_per_slab integer, r_stems_per_plant numeric, r_width_meters numeric, r_length_meters numeric,
  s_slab_count integer, s_plants_per_slab integer, s_stems_per_plant numeric, s_width_meters numeric, s_length_meters numeric
) returns text[]
language sql immutable
as $$
  select array_remove(array[
    case when r_slab_count is distinct from s_slab_count then 'slab_count' end,
    case when r_plants_per_slab is distinct from s_plants_per_slab then 'plants_per_slab' end,
    case when r_stems_per_plant is distinct from s_stems_per_plant then 'stems_per_plant' end,
    case when r_width_meters is distinct from s_width_meters then 'width_meters' end,
    case when r_length_meters is distinct from s_length_meters then 'length_meters' end
  ], null)::text[];
$$;

-- Backfill: rows whose values differ from their section today were corrected
-- on the row itself. Marks them; never changes a row value. Only touches rows
-- not already marked, so it is safe to run again. Returns how many rows it
-- marked. (A function so the tests can run exactly the same statement.)
create or replace function public.greenhouse_rows_backfill_overrides(p_org uuid default null)
returns integer
language plpgsql
as $$
declare
  v_count integer;
begin
  update public.greenhouse_rows r
  set overridden_fields = public.greenhouse_row_differing_fields(
        r.slab_count, r.plants_per_slab, r.stems_per_plant, r.width_meters, r.length_meters,
        s.slab_count, s.plants_per_slab, s.stems_per_plant, s.width_meters, s.length_meters),
      overridden_at = r.updated_at
  from public.greenhouse_row_sections s
  where s.id = r.section_id
    and (p_org is null or r.organization_id = p_org)
    and r.overridden_fields = '{}'
    and cardinality(public.greenhouse_row_differing_fields(
        r.slab_count, r.plants_per_slab, r.stems_per_plant, r.width_meters, r.length_meters,
        s.slab_count, s.plants_per_slab, s.stems_per_plant, s.width_meters, s.length_meters)) > 0;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

select public.greenhouse_rows_backfill_overrides();

-- ---------------------------------------------------------------------------
-- History of row value changes
-- ---------------------------------------------------------------------------

create table if not exists public.greenhouse_row_changes (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  group_id         uuid not null,
  row_number       integer not null,
  row_id           uuid,
  section_id       uuid,
  source           text not null check (source in ('row_edit', 'section_save', 'section_delete')),
  changed_by       uuid,
  changed_at       timestamptz not null default now(),
  before_values    jsonb,
  after_values     jsonb
);

create index if not exists greenhouse_row_changes_row_idx
  on public.greenhouse_row_changes (organization_id, group_id, row_number, changed_at desc);

alter table public.greenhouse_row_changes enable row level security;

create or replace function public.greenhouse_row_values(p_row public.greenhouse_rows)
returns jsonb
language sql immutable
as $$
  select jsonb_build_object(
    'slab_count', p_row.slab_count,
    'plants_per_slab', p_row.plants_per_slab,
    'stems_per_plant', p_row.stems_per_plant,
    'width_meters', p_row.width_meters,
    'length_meters', p_row.length_meters,
    'section_id', p_row.section_id,
    'overridden_fields', to_jsonb(p_row.overridden_fields)
  );
$$;

-- ---------------------------------------------------------------------------
-- Section save: plan
-- ---------------------------------------------------------------------------

-- p_payload: group_id, start_row, end_row, row_pattern ('all' | 'every_other'),
-- slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters.
-- p_section_id is null for a new section.
create or replace function public.greenhouse_section_plan(
  p_org uuid,
  p_section_id uuid,
  p_payload jsonb
) returns jsonb
language plpgsql stable
as $$
declare
  v_group uuid := (p_payload ->> 'group_id')::uuid;
  v_start integer := (p_payload ->> 'start_row')::integer;
  v_end integer := (p_payload ->> 'end_row')::integer;
  v_step integer := case when p_payload ->> 'row_pattern' = 'all' then 1 else 2 end;
  v_slabs integer := (p_payload ->> 'slab_count')::integer;
  v_pps integer := (p_payload ->> 'plants_per_slab')::integer;
  v_stems numeric := (p_payload ->> 'stems_per_plant')::numeric;
  v_width numeric := nullif(p_payload ->> 'width_meters', '')::numeric;
  v_length numeric := nullif(p_payload ->> 'length_meters', '')::numeric;
  v_result jsonb;
begin
  if v_group is null or v_start is null or v_end is null or v_end < v_start then
    raise exception 'GREENHOUSE_SECTION_INVALID' using detail = 'group_id, start_row and end_row (>= start_row) are required';
  end if;

  with target as (
    select generate_series(v_start, v_end, v_step) as row_number
  ),
  existing as (
    select r.*, t.row_number is not null as in_target
    from public.greenhouse_rows r
    left join target t on t.row_number = r.row_number and r.group_id = v_group
    where r.organization_id = p_org
      and ((r.group_id = v_group and t.row_number is not null) or (p_section_id is not null and r.section_id = p_section_id))
  ),
  kept as (
    select e.*,
           public.greenhouse_row_differing_fields(
             e.slab_count, e.plants_per_slab, e.stems_per_plant, e.width_meters, e.length_meters,
             v_slabs, v_pps, v_stems, v_width, v_length) as would_change
    from existing e
    where e.in_target and (e.section_id is null or e.section_id is not distinct from p_section_id)
  ),
  conflicts as (
    select e.row_number, e.section_id, s.start_row, s.end_row, s.row_pattern
    from existing e
    join public.greenhouse_row_sections s on s.id = e.section_id
    where e.in_target and e.section_id is distinct from p_section_id
  ),
  removed as (
    select e.*,
           (select count(*) from public.daily_yield_samples d where d.row_id = e.id) as yield_samples,
           (select count(*) from public.greenhouse_row_valves v where v.row_id = e.id) as valve_links
    from existing e
    where not e.in_target and e.section_id = p_section_id
  )
  select jsonb_build_object(
    'rows_to_create', coalesce((select jsonb_agg(t.row_number order by t.row_number) from target t
                                where not exists (select 1 from existing e where e.in_target and e.row_number = t.row_number)), '[]'::jsonb),
    'rows_to_update', coalesce((select jsonb_agg(k.row_number order by k.row_number) from kept k
                                where cardinality(array(select unnest(k.would_change) except select unnest(k.overridden_fields))) > 0
                                   or k.section_id is distinct from p_section_id), '[]'::jsonb),
    'rows_unchanged', coalesce((select jsonb_agg(k.row_number order by k.row_number) from kept k
                                where cardinality(array(select unnest(k.would_change) except select unnest(k.overridden_fields))) = 0
                                  and k.section_id is not distinct from p_section_id), '[]'::jsonb),
    'corrected_rows', coalesce((select jsonb_agg(jsonb_build_object(
                                   'row_number', k.row_number,
                                   'fields', to_jsonb(array(select unnest(k.overridden_fields) intersect select unnest(k.would_change) order by 1)),
                                   'values', jsonb_build_object(
                                     'slab_count', k.slab_count, 'plants_per_slab', k.plants_per_slab,
                                     'stems_per_plant', k.stems_per_plant, 'width_meters', k.width_meters,
                                     'length_meters', k.length_meters))
                                 order by k.row_number)
                                from kept k
                                where cardinality(array(select unnest(k.overridden_fields) intersect select unnest(k.would_change))) > 0), '[]'::jsonb),
    'rows_to_remove', coalesce((select jsonb_agg(rm.row_number order by rm.row_number) from removed rm where rm.yield_samples = 0), '[]'::jsonb),
    'row_ids_to_remove', coalesce((select jsonb_agg(rm.id) from removed rm where rm.yield_samples = 0), '[]'::jsonb),
    'rows_blocked_by_yield', coalesce((select jsonb_agg(rm.row_number order by rm.row_number) from removed rm where rm.yield_samples > 0), '[]'::jsonb),
    'valve_links_removed', coalesce((select sum(rm.valve_links) from removed rm where rm.yield_samples = 0), 0),
    'conflicts', coalesce((select jsonb_agg(jsonb_build_object(
                              'row_number', c.row_number, 'section_id', c.section_id,
                              'section', c.start_row || '-' || c.end_row || ' ' || c.row_pattern)
                            order by c.row_number) from conflicts c), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Section save: apply (one transaction)
-- ---------------------------------------------------------------------------

-- p_confirm: { rows_to_remove, valve_links_removed, corrected_rows_overwritten }
-- must repeat the plan's counts whenever rows would be removed, valve links
-- deleted, or corrected rows overwritten. p_overwrite_corrections = false
-- (the default) keeps every corrected value.
create or replace function public.greenhouse_section_apply(
  p_org uuid,
  p_section_id uuid,
  p_payload jsonb,
  p_confirm jsonb default '{}'::jsonb,
  p_overwrite_corrections boolean default false,
  p_actor uuid default null
) returns jsonb
language plpgsql
as $$
declare
  v_group uuid := (p_payload ->> 'group_id')::uuid;
  v_pattern text := case when p_payload ->> 'row_pattern' = 'all' then 'all'
                         when ((p_payload ->> 'start_row')::integer) % 2 = 1 then 'odd' else 'even' end;
  v_slabs integer := (p_payload ->> 'slab_count')::integer;
  v_pps integer := (p_payload ->> 'plants_per_slab')::integer;
  v_stems numeric := (p_payload ->> 'stems_per_plant')::numeric;
  v_width numeric := nullif(p_payload ->> 'width_meters', '')::numeric;
  v_length numeric := nullif(p_payload ->> 'length_meters', '')::numeric;
  v_plan jsonb;
  v_section uuid := p_section_id;
  v_remove_count integer;
  v_valves integer;
  v_corrected integer;
  r public.greenhouse_rows;
  v_after public.greenhouse_rows;
  v_n integer;
begin
  if not exists (select 1 from public.greenhouse_groups g where g.id = v_group and g.organization_id = p_org) then
    raise exception 'GREENHOUSE_GROUP_NOT_FOUND';
  end if;
  if p_section_id is not null and not exists (
    select 1 from public.greenhouse_row_sections s where s.id = p_section_id and s.organization_id = p_org
  ) then
    raise exception 'GREENHOUSE_SECTION_NOT_FOUND';
  end if;

  -- One section save per group at a time.
  perform pg_advisory_xact_lock(hashtext('greenhouse_group:' || v_group::text));

  v_plan := public.greenhouse_section_plan(p_org, p_section_id, p_payload);

  if jsonb_array_length(v_plan -> 'conflicts') > 0 then
    raise exception 'GREENHOUSE_SECTION_OVERLAP' using detail = (v_plan -> 'conflicts')::text;
  end if;
  if jsonb_array_length(v_plan -> 'rows_blocked_by_yield') > 0 then
    raise exception 'GREENHOUSE_ROWS_HAVE_YIELD' using detail = (v_plan -> 'rows_blocked_by_yield')::text;
  end if;

  v_remove_count := jsonb_array_length(v_plan -> 'rows_to_remove');
  v_valves := (v_plan ->> 'valve_links_removed')::integer;
  v_corrected := case when p_overwrite_corrections then jsonb_array_length(v_plan -> 'corrected_rows') else 0 end;

  if (v_remove_count > 0 or v_valves > 0 or v_corrected > 0) and (
       coalesce((p_confirm ->> 'rows_to_remove')::integer, -1) <> v_remove_count
    or coalesce((p_confirm ->> 'valve_links_removed')::integer, -1) <> v_valves
    or coalesce((p_confirm ->> 'corrected_rows_overwritten')::integer, -1) <> v_corrected
  ) then
    raise exception 'GREENHOUSE_SECTION_CONFIRMATION_REQUIRED' using detail = v_plan::text;
  end if;

  -- The section itself.
  if v_section is null then
    insert into public.greenhouse_row_sections (organization_id, group_id, start_row, end_row, row_pattern, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
    values (p_org, v_group, (p_payload ->> 'start_row')::integer, (p_payload ->> 'end_row')::integer, v_pattern, v_slabs, v_pps, v_stems, v_width, v_length)
    returning id into v_section;
  else
    update public.greenhouse_row_sections
    set group_id = v_group, start_row = (p_payload ->> 'start_row')::integer, end_row = (p_payload ->> 'end_row')::integer,
        row_pattern = v_pattern, slab_count = v_slabs, plants_per_slab = v_pps, stems_per_plant = v_stems,
        width_meters = v_width, length_meters = v_length, updated_at = now()
    where id = v_section and organization_id = p_org;
  end if;

  -- Rows leaving the section (confirmed above). Their valve links go with them.
  for r in
    select * from public.greenhouse_rows
    where organization_id = p_org and section_id = v_section
      and id in (select (jsonb_array_elements_text(v_plan -> 'row_ids_to_remove'))::uuid)
  loop
    insert into public.greenhouse_row_changes (organization_id, group_id, row_number, row_id, section_id, source, changed_by, before_values, after_values)
    values (p_org, r.group_id, r.row_number, r.id, v_section, 'section_save', p_actor, public.greenhouse_row_values(r), null);
    delete from public.greenhouse_rows where id = r.id;
  end loop;

  -- New rows.
  for v_n in select (jsonb_array_elements_text(v_plan -> 'rows_to_create'))::integer loop
    insert into public.greenhouse_rows (organization_id, group_id, section_id, row_number, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
    values (p_org, v_group, v_section, v_n, v_slabs, v_pps, v_stems, v_width, v_length)
    returning * into v_after;
    insert into public.greenhouse_row_changes (organization_id, group_id, row_number, row_id, section_id, source, changed_by, before_values, after_values)
    values (p_org, v_group, v_n, v_after.id, v_section, 'section_save', p_actor, null, public.greenhouse_row_values(v_after));
  end loop;

  -- Existing rows in range: section values, except corrected values unless
  -- overwriting was explicitly confirmed.
  for r in
    select * from public.greenhouse_rows
    where organization_id = p_org and group_id = v_group
      and row_number in (
        select (jsonb_array_elements_text(v_plan -> 'rows_to_update'))::integer
        union select (jsonb_array_elements_text(v_plan -> 'rows_unchanged'))::integer
        union select (e ->> 'row_number')::integer from jsonb_array_elements(v_plan -> 'corrected_rows') e
      )
    for update
  loop
    update public.greenhouse_rows g
    set section_id = v_section,
        slab_count = case when not p_overwrite_corrections and 'slab_count' = any(r.overridden_fields) then r.slab_count else v_slabs end,
        plants_per_slab = case when not p_overwrite_corrections and 'plants_per_slab' = any(r.overridden_fields) then r.plants_per_slab else v_pps end,
        stems_per_plant = case when not p_overwrite_corrections and 'stems_per_plant' = any(r.overridden_fields) then r.stems_per_plant else v_stems end,
        width_meters = case when not p_overwrite_corrections and 'width_meters' = any(r.overridden_fields) then r.width_meters else v_width end,
        length_meters = case when not p_overwrite_corrections and 'length_meters' = any(r.overridden_fields) then r.length_meters else v_length end,
        overridden_fields = case when p_overwrite_corrections then '{}'::text[] else r.overridden_fields end,
        overridden_at = case when p_overwrite_corrections then null else r.overridden_at end,
        overridden_by = case when p_overwrite_corrections then null else r.overridden_by end,
        updated_at = now()
    where g.id = r.id
    returning * into v_after;

    -- A kept correction that now matches the section is no longer a correction.
    if cardinality(v_after.overridden_fields) > 0 then
      update public.greenhouse_rows g
      -- (keeps the fields in their original order, so an unchanged row
      -- compares equal and writes no history)
      set overridden_fields = array(select f from unnest(v_after.overridden_fields) with ordinality as u(f, i)
                                    where f = any(public.greenhouse_row_differing_fields(
                                      v_after.slab_count, v_after.plants_per_slab, v_after.stems_per_plant, v_after.width_meters, v_after.length_meters,
                                      v_slabs, v_pps, v_stems, v_width, v_length))
                                    order by i)
      where g.id = v_after.id
      returning * into v_after;
    end if;

    if public.greenhouse_row_values(r) is distinct from public.greenhouse_row_values(v_after) then
      insert into public.greenhouse_row_changes (organization_id, group_id, row_number, row_id, section_id, source, changed_by, before_values, after_values)
      values (p_org, v_group, r.row_number, r.id, v_section, 'section_save', p_actor, public.greenhouse_row_values(r), public.greenhouse_row_values(v_after));
    end if;
  end loop;

  return jsonb_build_object('section_id', v_section, 'plan', v_plan);
end;
$$;

-- ---------------------------------------------------------------------------
-- Section delete
-- ---------------------------------------------------------------------------

create or replace function public.greenhouse_section_delete_plan(p_org uuid, p_section_id uuid)
returns jsonb
language sql stable
as $$
  with rows_in as (
    select r.row_number, r.id, cardinality(r.overridden_fields) > 0 as corrected,
           (select count(*) from public.daily_yield_samples d where d.row_id = r.id) as yield_samples,
           (select count(*) from public.greenhouse_row_valves v where v.row_id = r.id) as valve_links
    from public.greenhouse_rows r
    where r.organization_id = p_org and r.section_id = p_section_id
  )
  select jsonb_build_object(
    'rows_to_remove', coalesce((select jsonb_agg(row_number order by row_number) from rows_in where yield_samples = 0), '[]'::jsonb),
    'rows_blocked_by_yield', coalesce((select jsonb_agg(row_number order by row_number) from rows_in where yield_samples > 0), '[]'::jsonb),
    'corrected_rows_removed', coalesce((select jsonb_agg(row_number order by row_number) from rows_in where corrected and yield_samples = 0), '[]'::jsonb),
    'valve_links_removed', coalesce((select sum(valve_links) from rows_in where yield_samples = 0), 0)
  );
$$;

create or replace function public.greenhouse_section_delete(
  p_org uuid,
  p_section_id uuid,
  p_confirm jsonb default '{}'::jsonb,
  p_actor uuid default null
) returns jsonb
language plpgsql
as $$
declare
  v_group uuid;
  v_plan jsonb;
  r public.greenhouse_rows;
begin
  select group_id into v_group from public.greenhouse_row_sections where id = p_section_id and organization_id = p_org;
  if v_group is null then
    raise exception 'GREENHOUSE_SECTION_NOT_FOUND';
  end if;
  perform pg_advisory_xact_lock(hashtext('greenhouse_group:' || v_group::text));

  v_plan := public.greenhouse_section_delete_plan(p_org, p_section_id);
  if jsonb_array_length(v_plan -> 'rows_blocked_by_yield') > 0 then
    raise exception 'GREENHOUSE_ROWS_HAVE_YIELD' using detail = (v_plan -> 'rows_blocked_by_yield')::text;
  end if;
  if coalesce((p_confirm ->> 'rows_to_remove')::integer, -1) <> jsonb_array_length(v_plan -> 'rows_to_remove')
     or coalesce((p_confirm ->> 'valve_links_removed')::integer, -1) <> (v_plan ->> 'valve_links_removed')::integer then
    raise exception 'GREENHOUSE_SECTION_CONFIRMATION_REQUIRED' using detail = v_plan::text;
  end if;

  for r in select * from public.greenhouse_rows where organization_id = p_org and section_id = p_section_id loop
    insert into public.greenhouse_row_changes (organization_id, group_id, row_number, row_id, section_id, source, changed_by, before_values, after_values)
    values (p_org, r.group_id, r.row_number, r.id, p_section_id, 'section_delete', p_actor, public.greenhouse_row_values(r), null);
    delete from public.greenhouse_rows where id = r.id;
  end loop;
  delete from public.greenhouse_row_sections where id = p_section_id and organization_id = p_org;
  return v_plan;
end;
$$;

-- ---------------------------------------------------------------------------
-- Single row edit
-- ---------------------------------------------------------------------------

-- p_values: slab_count, plants_per_slab, stems_per_plant, width_meters,
-- length_meters. Values that now differ from the row's section are recorded
-- as corrections, so a later section save keeps them.
create or replace function public.greenhouse_row_update(
  p_org uuid,
  p_row_id uuid,
  p_values jsonb,
  p_actor uuid default null
) returns public.greenhouse_rows
language plpgsql
as $$
declare
  r public.greenhouse_rows;
  v_after public.greenhouse_rows;
  s public.greenhouse_row_sections;
  v_fields text[];
begin
  select * into r from public.greenhouse_rows where id = p_row_id and organization_id = p_org for update;
  if r.id is null then
    raise exception 'GREENHOUSE_ROW_NOT_FOUND';
  end if;
  perform pg_advisory_xact_lock(hashtext('greenhouse_group:' || r.group_id::text));

  update public.greenhouse_rows
  set slab_count = (p_values ->> 'slab_count')::integer,
      plants_per_slab = (p_values ->> 'plants_per_slab')::integer,
      stems_per_plant = (p_values ->> 'stems_per_plant')::numeric,
      width_meters = nullif(p_values ->> 'width_meters', '')::numeric,
      length_meters = nullif(p_values ->> 'length_meters', '')::numeric,
      updated_at = now()
  where id = p_row_id
  returning * into v_after;

  select * into s from public.greenhouse_row_sections where id = v_after.section_id;
  v_fields := case when s.id is null then '{}'::text[]
                   else public.greenhouse_row_differing_fields(
                     v_after.slab_count, v_after.plants_per_slab, v_after.stems_per_plant, v_after.width_meters, v_after.length_meters,
                     s.slab_count, s.plants_per_slab, s.stems_per_plant, s.width_meters, s.length_meters) end;

  update public.greenhouse_rows
  set overridden_fields = v_fields,
      overridden_at = case when cardinality(v_fields) > 0 then now() else null end,
      overridden_by = case when cardinality(v_fields) > 0 then p_actor else null end
  where id = p_row_id
  returning * into v_after;

  if public.greenhouse_row_values(r) is distinct from public.greenhouse_row_values(v_after) then
    insert into public.greenhouse_row_changes (organization_id, group_id, row_number, row_id, section_id, source, changed_by, before_values, after_values)
    values (p_org, r.group_id, r.row_number, r.id, r.section_id, 'row_edit', p_actor, public.greenhouse_row_values(r), public.greenhouse_row_values(v_after));
  end if;
  return v_after;
end;
$$;

-- Server (service role) only.
revoke all on function public.greenhouse_section_plan(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.greenhouse_section_apply(uuid, uuid, jsonb, jsonb, boolean, uuid) from public, anon, authenticated;
revoke all on function public.greenhouse_section_delete_plan(uuid, uuid) from public, anon, authenticated;
revoke all on function public.greenhouse_section_delete(uuid, uuid, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.greenhouse_row_update(uuid, uuid, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.greenhouse_rows_backfill_overrides(uuid) from public, anon, authenticated;
grant execute on function public.greenhouse_section_plan(uuid, uuid, jsonb) to service_role;
grant execute on function public.greenhouse_section_apply(uuid, uuid, jsonb, jsonb, boolean, uuid) to service_role;
grant execute on function public.greenhouse_section_delete_plan(uuid, uuid) to service_role;
grant execute on function public.greenhouse_section_delete(uuid, uuid, jsonb, uuid) to service_role;
grant execute on function public.greenhouse_row_update(uuid, uuid, jsonb, uuid) to service_role;

commit;
