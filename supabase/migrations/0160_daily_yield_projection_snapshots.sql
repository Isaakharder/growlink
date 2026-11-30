-- Migration 0160: Daily Yield projection snapshots and week finalization
--
-- Raw Daily Yield samples are kept only for the current week. Before a past
-- week's samples are deleted, one snapshot per organization, variety and week
-- keeps that week's projection result:
--
--   * the inputs it was calculated from: sample counts, the sum and average of
--     kg per stem, linked stems, and the kg per case / kg per bin used
--   * the outputs: projected kg and cases, and projected kg by size
--   * the harvest the size mix came from (a copy of its size kg and total, so
--     editing that harvest later does not change the snapshot) and the size
--     names used
--   * the calculation version, the time zone and the Monday–Sunday dates
--   * status: ready, preliminary (fewer than 4 sampled rows) or incomplete
--     (no projection could be calculated), with the reasons
--
-- A snapshot holds aggregates only: no per-sample rows are copied, so it is
-- not an archive of raw samples.
--
-- public.daily_yield_finalize_week writes a week's snapshots and deletes that
-- week's samples in ONE transaction: samples are deleted only if every
-- snapshot was written, and nothing is deleted if anything fails. It touches
-- only daily_yield_samples and this table; harvest records (yield_entries,
-- yield_entry_daily_breakdown, yield_piece_entries) are never read or written
-- by it. Every statement is scoped to one organization.
--
-- Safe to run again. Apply BEFORE deploying the server that runs the cleanup.

begin;

create table if not exists public.daily_yield_projection_snapshots (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null references public.organizations(id),
  -- No cascade: like the samples it replaces, a snapshot keeps the variety
  -- from being deleted.
  variety_id            uuid not null references public.varieties(id),
  week_year             integer not null,
  week                  integer not null check (week between 1 and 53),
  week_start            date not null,
  week_end              date not null,
  time_zone             text not null,
  calculation_version   text not null,
  status                text not null check (status in ('ready', 'preliminary', 'incomplete')),
  incomplete_reasons    text[] not null default '{}',
  -- The variety as it was when the snapshot was taken.
  variety_name          text not null,
  variety_color         text,
  product_code          text,
  sample_count          integer not null check (sample_count >= 0),
  valid_sample_count    integer not null check (valid_sample_count >= 0),
  kg_per_stem_sum       double precision not null,
  avg_kg_per_stem       double precision,
  linked_stems          double precision not null,
  cases_basis           text check (cases_basis in ('kg_per_case', 'kg_per_bin')),
  kg_per_case           double precision,
  kg_per_full_bin       double precision,
  cases_per_bin         double precision,
  projected_kg          double precision,
  projected_cases       double precision,
  size_breakdown        jsonb not null,
  source_harvest        jsonb,
  first_sample_date     date,
  last_sample_date      date,
  -- Raised each time the snapshot is written; a writer must name the revision
  -- it read, so two cleanups can't overwrite each other.
  revision              integer not null default 1 check (revision >= 1),
  samples_deleted       integer not null default 0 check (samples_deleted >= 0),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint daily_yield_projection_snapshots_week_range check (week_end = week_start + 6),
  constraint daily_yield_projection_snapshots_org_variety_week_key unique (organization_id, variety_id, week_year, week)
);

create index if not exists daily_yield_projection_snapshots_org_week_idx
  on public.daily_yield_projection_snapshots (organization_id, week_start);

alter table public.daily_yield_projection_snapshots enable row level security;

-- Read and written only by the server (service role); with RLS on and no
-- policy, the anon and authenticated roles see nothing.
revoke all on table public.daily_yield_projection_snapshots from anon, authenticated;
grant select, insert, update, delete on table public.daily_yield_projection_snapshots to service_role;

-- Snapshots count as the variety's history, as its samples did, so a variety
-- whose samples were cleaned up still can't change crop. Same function as
-- 0151, with snapshots added.
create or replace function public.varieties_product_locked_by_history()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.product_code is distinct from old.product_code and (
       exists (select 1 from public.yield_entries e where e.variety_id = old.id)
    or exists (select 1 from public.yield_piece_entries p where p.variety_id = old.id)
    or exists (select 1 from public.daily_yield_samples s where s.variety_id = old.id)
    or exists (select 1 from public.daily_yield_projection_snapshots y where y.variety_id = old.id)
    or exists (select 1 from public.waste_imports w where w.variety_id = old.id)
  ) then
    raise exception 'This variety has recorded harvests, so its product can''t be changed'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

-- p_payload: { "snapshots": [ { <snapshot columns>, "expected_revision": int,
--   "sample_ids": [uuid, ...] }, ... ] }
-- expected_revision is 0 for a new snapshot. sample_ids are the samples the
-- snapshot's counts were built from (new ones only, when adding to an
-- existing snapshot); exactly those are deleted.
create or replace function public.daily_yield_finalize_week(
  p_organization_id uuid,
  p_week_start date,
  p_payload jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_week_end date := p_week_start + 6;
  v_snapshot jsonb;
  v_ids uuid[];
  v_existing integer;
  v_deleted integer;
  v_total_deleted integer := 0;
  v_written integer := 0;
begin
  if extract(isodow from p_week_start) <> 1 then
    raise exception 'week_start % is not a Monday', p_week_start using errcode = 'invalid_parameter_value';
  end if;

  for v_snapshot in select value from jsonb_array_elements(coalesce(p_payload -> 'snapshots', '[]'::jsonb)) loop
    if (v_snapshot ->> 'week_start')::date is distinct from p_week_start then
      raise exception 'snapshot week does not match' using errcode = 'invalid_parameter_value';
    end if;

    -- Organizations stay separate: the variety must be this organization's.
    if not exists (
      select 1 from public.varieties v
       where v.id = (v_snapshot ->> 'variety_id')::uuid and v.organization_id = p_organization_id
    ) then
      raise exception 'variety % is not in this organization', v_snapshot ->> 'variety_id'
        using errcode = 'invalid_parameter_value';
    end if;

    v_ids := array(select jsonb_array_elements_text(coalesce(v_snapshot -> 'sample_ids', '[]'::jsonb))::uuid);

    -- Optimistic concurrency: the snapshot must still be at the revision the
    -- caller read (0 = must not exist yet).
    select revision into v_existing
      from public.daily_yield_projection_snapshots
     where organization_id = p_organization_id
       and variety_id = (v_snapshot ->> 'variety_id')::uuid
       and week_year = (v_snapshot ->> 'week_year')::integer
       and week = (v_snapshot ->> 'week')::integer
     for update;
    if coalesce(v_existing, 0) <> (v_snapshot ->> 'expected_revision')::integer then
      raise exception 'snapshot changed since it was read; retry' using errcode = 'serialization_failure';
    end if;

    -- 1. Save the snapshot.
    insert into public.daily_yield_projection_snapshots as s (
      organization_id, variety_id, week_year, week, week_start, week_end, time_zone, calculation_version,
      status, incomplete_reasons, variety_name, variety_color, product_code,
      sample_count, valid_sample_count, kg_per_stem_sum, avg_kg_per_stem, linked_stems,
      cases_basis, kg_per_case, kg_per_full_bin, cases_per_bin, projected_kg, projected_cases,
      size_breakdown, source_harvest, first_sample_date, last_sample_date, samples_deleted
    ) values (
      p_organization_id,
      (v_snapshot ->> 'variety_id')::uuid,
      (v_snapshot ->> 'week_year')::integer,
      (v_snapshot ->> 'week')::integer,
      p_week_start,
      v_week_end,
      v_snapshot ->> 'time_zone',
      v_snapshot ->> 'calculation_version',
      v_snapshot ->> 'status',
      array(select jsonb_array_elements_text(coalesce(v_snapshot -> 'incomplete_reasons', '[]'::jsonb))),
      v_snapshot ->> 'variety_name',
      v_snapshot ->> 'variety_color',
      v_snapshot ->> 'product_code',
      (v_snapshot ->> 'sample_count')::integer,
      (v_snapshot ->> 'valid_sample_count')::integer,
      (v_snapshot ->> 'kg_per_stem_sum')::double precision,
      (v_snapshot ->> 'avg_kg_per_stem')::double precision,
      (v_snapshot ->> 'linked_stems')::double precision,
      v_snapshot ->> 'cases_basis',
      (v_snapshot ->> 'kg_per_case')::double precision,
      (v_snapshot ->> 'kg_per_full_bin')::double precision,
      (v_snapshot ->> 'cases_per_bin')::double precision,
      (v_snapshot ->> 'projected_kg')::double precision,
      (v_snapshot ->> 'projected_cases')::double precision,
      v_snapshot -> 'size_breakdown',
      case when jsonb_typeof(v_snapshot -> 'source_harvest') = 'object' then v_snapshot -> 'source_harvest' end,
      (v_snapshot ->> 'first_sample_date')::date,
      (v_snapshot ->> 'last_sample_date')::date,
      0
    )
    on conflict on constraint daily_yield_projection_snapshots_org_variety_week_key do update set
      time_zone = excluded.time_zone,
      calculation_version = excluded.calculation_version,
      status = excluded.status,
      incomplete_reasons = excluded.incomplete_reasons,
      variety_name = excluded.variety_name,
      variety_color = excluded.variety_color,
      product_code = excluded.product_code,
      sample_count = excluded.sample_count,
      valid_sample_count = excluded.valid_sample_count,
      kg_per_stem_sum = excluded.kg_per_stem_sum,
      avg_kg_per_stem = excluded.avg_kg_per_stem,
      linked_stems = excluded.linked_stems,
      cases_basis = excluded.cases_basis,
      kg_per_case = excluded.kg_per_case,
      kg_per_full_bin = excluded.kg_per_full_bin,
      cases_per_bin = excluded.cases_per_bin,
      projected_kg = excluded.projected_kg,
      projected_cases = excluded.projected_cases,
      size_breakdown = excluded.size_breakdown,
      source_harvest = excluded.source_harvest,
      first_sample_date = excluded.first_sample_date,
      last_sample_date = excluded.last_sample_date,
      revision = s.revision + 1,
      updated_at = now();
    v_written := v_written + 1;

    -- 2. Delete exactly the samples that snapshot was built from: this
    --    organization, this variety, this week's dates.
    delete from public.daily_yield_samples d
     where d.organization_id = p_organization_id
       and d.variety_id = (v_snapshot ->> 'variety_id')::uuid
       and d.sample_date between p_week_start and v_week_end
       and d.id = any (v_ids);
    get diagnostics v_deleted = row_count;
    if v_deleted <> coalesce(array_length(v_ids, 1), 0) then
      raise exception 'expected to delete % samples, found %; retry', coalesce(array_length(v_ids, 1), 0), v_deleted
        using errcode = 'serialization_failure';
    end if;

    update public.daily_yield_projection_snapshots
       set samples_deleted = samples_deleted + v_deleted
     where organization_id = p_organization_id
       and variety_id = (v_snapshot ->> 'variety_id')::uuid
       and week_year = (v_snapshot ->> 'week_year')::integer
       and week = (v_snapshot ->> 'week')::integer;
    v_total_deleted := v_total_deleted + v_deleted;
  end loop;

  -- 3. A sample added to the week while this ran is not in any snapshot:
  --    undo everything and let the next run pick it up.
  if exists (
    select 1 from public.daily_yield_samples d
     where d.organization_id = p_organization_id
       and d.sample_date between p_week_start and v_week_end
  ) then
    raise exception 'week % still has samples that are not in a snapshot; retry', p_week_start
      using errcode = 'serialization_failure';
  end if;

  return jsonb_build_object('snapshots_written', v_written, 'samples_deleted', v_total_deleted);
end;
$$;

revoke all on function public.daily_yield_finalize_week(uuid, date, jsonb) from public, anon, authenticated;
grant execute on function public.daily_yield_finalize_week(uuid, date, jsonb) to service_role;

commit;

-- Let PostgREST see the new function right away.
notify pgrst, 'reload schema';
