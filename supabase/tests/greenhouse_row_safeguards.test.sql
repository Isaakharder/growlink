-- Tests for 0156_greenhouse_row_overrides.sql (section saves must never
-- silently overwrite individually corrected rows).
--
-- LOCAL TEST DATABASE ONLY. Refuses to run unless the session sets
-- growlink.test_db = yes, e.g.:
--   PGOPTIONS='-c growlink.test_db=yes' psql -v ON_ERROR_STOP=1 -d <local db> -f supabase/tests/greenhouse_row_safeguards.test.sql
-- Everything runs in one transaction that is rolled back at the end.
--
-- The fixture reproduces First Light's real layout (read from production,
-- read-only, 2026-11-23): Phase 1 rows 1-470 with rows 79/81 empty and 83 half
-- planted; Phase 2's overlapping sections (501-613 odd, 502-572 all, 578-614,
-- 615-644) with the 35 odd rows 503-571 corrected back to 300 ft / 498 plants
-- (and 535 at 91.43 m); Phase 3 with row 701's double trough (780 plants).

\set ON_ERROR_STOP on

do $$
begin
  if coalesce(current_setting('growlink.test_db', true), '') <> 'yes' then
    raise exception 'Refusing to run: set growlink.test_db = yes (local test database only)';
  end if;
end $$;

begin;

create temp table t_ids (k text primary key, id uuid not null) on commit drop;
create temp table t_results (n serial, ok boolean, label text) on commit drop;

create or replace function pg_temp.check(p_ok boolean, p_label text) returns void language plpgsql as $$
begin
  insert into t_results (ok, label) values (coalesce(p_ok, false), p_label);
  if not coalesce(p_ok, false) then raise notice 'FAIL: %', p_label; end if;
end $$;

create or replace function pg_temp.id(p_k text) returns uuid language sql as $$ select id from t_ids where k = p_k $$;

create or replace function pg_temp.plants(p_group text) returns bigint language sql as $$
  select coalesce(sum(slab_count * plants_per_slab), 0) from public.greenhouse_rows where group_id = pg_temp.id(p_group)
$$;

create or replace function pg_temp.row(p_group text, p_n integer) returns public.greenhouse_rows language sql as $$
  select * from public.greenhouse_rows where group_id = pg_temp.id(p_group) and row_number = p_n
$$;

create or replace function pg_temp.payload(p_section text) returns jsonb language sql as $$
  select jsonb_build_object(
    'group_id', s.group_id, 'start_row', s.start_row, 'end_row', s.end_row,
    'row_pattern', case when s.row_pattern = 'all' then 'all' else 'every_other' end,
    'slab_count', s.slab_count, 'plants_per_slab', s.plants_per_slab, 'stems_per_plant', s.stems_per_plant,
    'width_meters', s.width_meters, 'length_meters', s.length_meters)
  from public.greenhouse_row_sections s where s.id = pg_temp.id(p_section)
$$;

-- Expect fn to raise an exception whose message starts with p_code; the
-- attempt's changes are rolled back (plpgsql subtransaction).
create or replace function pg_temp.expect_error(p_sql text, p_code text, p_label text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
    perform pg_temp.check(false, p_label || ' (no error raised)');
  exception when others then
    perform pg_temp.check(sqlerrm like p_code || '%', p_label || ' [' || sqlerrm || ']');
  end;
end $$;

-- ---------------------------------------------------------------------------
-- Fixture
-- ---------------------------------------------------------------------------
do $$
declare
  v_org uuid; v_g1 uuid; v_g2 uuid; v_g3 uuid; v_s uuid; v_var uuid; v_ig uuid; v_valve uuid;
begin
  insert into public.organizations (name) values ('QA row safeguards') returning id into v_org;
  insert into t_ids values ('org', v_org);
  insert into public.organization_products (organization_id, product_code, default_unit_code) values (v_org, 'bell_pepper', 'kg') on conflict do nothing;
  insert into public.varieties (organization_id, name, product_code, color) values (v_org, 'QA Silverstone', 'bell_pepper', 'orange') returning id into v_var;
  insert into t_ids values ('variety', v_var);
  insert into public.irrigation_groups (organization_id, type, name) values (v_org, 'phase', 'QA irrigation') returning id into v_ig;
  insert into public.irrigation_feed_valves (organization_id, group_id, name) values (v_org, v_ig, 'QA valve') returning id into v_valve;
  insert into t_ids values ('valve', v_valve);

  insert into public.greenhouse_groups (organization_id, type, name) values (v_org, 'phase', 'Phase 1') returning id into v_g1;
  insert into public.greenhouse_groups (organization_id, type, name) values (v_org, 'phase', 'Phase 2') returning id into v_g2;
  insert into public.greenhouse_groups (organization_id, type, name) values (v_org, 'phase', 'Phase 3') returning id into v_g3;
  insert into t_ids values ('g1', v_g1), ('g2', v_g2), ('g3', v_g3);

  -- Phase 1: 1-36 (1.57 m wide) and 37-470 (1.61 m), 106 x 3, 58.52 m.
  insert into public.greenhouse_row_sections (organization_id, group_id, start_row, end_row, row_pattern, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  values (v_org, v_g1, 1, 36, 'all', 106, 3, 2, 1.57, 58.52) returning id into v_s;
  insert into t_ids values ('p1a', v_s);
  insert into public.greenhouse_rows (organization_id, group_id, section_id, row_number, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  select v_org, v_g1, v_s, n, 106, 3, 2, 1.57, 58.52 from generate_series(1, 36) n;
  insert into public.greenhouse_row_sections (organization_id, group_id, start_row, end_row, row_pattern, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  values (v_org, v_g1, 37, 470, 'all', 106, 3, 2, 1.61, 58.52) returning id into v_s;
  insert into t_ids values ('p1b', v_s);
  insert into public.greenhouse_rows (organization_id, group_id, section_id, row_number, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  select v_org, v_g1, v_s, n, case n when 79 then 0 when 81 then 0 when 83 then 53 else 106 end, 3, 2, 1.61, 58.52 from generate_series(37, 470) n;

  -- Phase 2: the four real (overlapping) sections.
  insert into public.greenhouse_row_sections (organization_id, group_id, start_row, end_row, row_pattern, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  values (v_org, v_g2, 501, 613, 'odd', 166, 3, 2, 1.6, 91.44) returning id into v_s;
  insert into t_ids values ('p2odd', v_s);
  insert into public.greenhouse_rows (organization_id, group_id, section_id, row_number, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  select v_org, v_g2, v_s, n, 166, 3, 2, 1.6, 91.44 from unnest(array[501, 573, 575, 577]) n;
  insert into public.greenhouse_row_sections (organization_id, group_id, start_row, end_row, row_pattern, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  values (v_org, v_g2, 502, 572, 'all', 182, 3, 2, 1.6, 100.58) returning id into v_s;
  insert into t_ids values ('p2long', v_s);
  insert into public.greenhouse_rows (organization_id, group_id, section_id, row_number, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  select v_org, v_g2, v_s, n,
         case when n % 2 = 0 then 182 else 166 end, 3, 2, 1.6,
         case when n % 2 = 0 then 100.58 when n = 535 then 91.43 else 91.44 end
  from generate_series(502, 572) n;
  insert into public.greenhouse_row_sections (organization_id, group_id, start_row, end_row, row_pattern, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  values (v_org, v_g2, 578, 614, 'all', 166, 3, 2, 1.6, 91.44) returning id into v_s;
  insert into t_ids values ('p2_578', v_s);
  insert into public.greenhouse_rows (organization_id, group_id, section_id, row_number, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  select v_org, v_g2, v_s, n, 166, 3, 2, 1.6, 91.44 from generate_series(578, 614) n;
  insert into public.greenhouse_row_sections (organization_id, group_id, start_row, end_row, row_pattern, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  values (v_org, v_g2, 615, 644, 'all', 166, 3, 2, 1.6, 91.44) returning id into v_s;
  insert into t_ids values ('p2_615', v_s);
  insert into public.greenhouse_rows (organization_id, group_id, section_id, row_number, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  select v_org, v_g2, v_s, n, 166, 3, 2, 1.6, 91.44 from generate_series(615, 644) n;

  -- Phase 3: 701-772, 65 x 6, 73.15 m; row 701 has two troughs (130 slabs).
  insert into public.greenhouse_row_sections (organization_id, group_id, start_row, end_row, row_pattern, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  values (v_org, v_g3, 701, 772, 'all', 65, 6, 2, 1.57, 73.15) returning id into v_s;
  insert into t_ids values ('p3', v_s);
  insert into public.greenhouse_rows (organization_id, group_id, section_id, row_number, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
  select v_org, v_g3, v_s, n, case when n = 701 then 130 else 65 end, 6, 2, 1.57, 73.15 from generate_series(701, 772) n;
end $$;

-- The fixture matches production's totals.
select pg_temp.check(pg_temp.plants('g1') = 148665, 'fixture: Phase 1 = 148,665 plants (production figure)');
select pg_temp.check(pg_temp.plants('g2') = 72444, 'fixture: Phase 2 = 72,444 plants (production figure)');
select pg_temp.check(pg_temp.plants('g3') = 28470, 'fixture: Phase 3 = 28,470 plants (production figure)');
select pg_temp.check((select count(*) from public.greenhouse_rows where group_id = pg_temp.id('g2')) = 142, 'fixture: Phase 2 has 142 rows (no 574/576)');

-- ---------------------------------------------------------------------------
-- 1. Backfill marks exactly the corrected rows
-- ---------------------------------------------------------------------------
select pg_temp.check(public.greenhouse_rows_backfill_overrides(pg_temp.id('org')) = 39, 'backfill: 39 corrected rows (35 Phase 2 + 79/81/83 + 701)');
select pg_temp.check((pg_temp.row('g2', 503)).overridden_fields = array['slab_count', 'length_meters'], 'backfill: row 503 corrected slab_count and length');
select pg_temp.check((pg_temp.row('g2', 534)).overridden_fields = '{}', 'backfill: row 534 (330 ft, matches its section) not marked');
select pg_temp.check((pg_temp.row('g1', 79)).overridden_fields = array['slab_count'], 'backfill: row 79 (no slabs) marked');
select pg_temp.check((pg_temp.row('g3', 701)).overridden_fields = array['slab_count'], 'backfill: row 701 (two troughs) marked');
select pg_temp.check(public.greenhouse_rows_backfill_overrides(pg_temp.id('org')) = 0, 'backfill: running again marks nothing');
select pg_temp.check(pg_temp.plants('g2') = 72444, 'backfill: no row value changed');

-- ---------------------------------------------------------------------------
-- 2. Re-saving Phase 2 section 502-572 unchanged keeps the 35 corrections
-- ---------------------------------------------------------------------------
do $$
declare v_plan jsonb := public.greenhouse_section_plan(pg_temp.id('org'), pg_temp.id('p2long'), pg_temp.payload('p2long'));
begin
  perform pg_temp.check(jsonb_array_length(v_plan -> 'corrected_rows') = 35, 'plan 502-572: shows the 35 corrected rows that will be kept');
  perform pg_temp.check(jsonb_array_length(v_plan -> 'rows_to_remove') = 0 and jsonb_array_length(v_plan -> 'conflicts') = 0
                        and jsonb_array_length(v_plan -> 'rows_to_create') = 0, 'plan 502-572: nothing removed, created or in conflict');
end $$;
select public.greenhouse_section_apply(pg_temp.id('org'), pg_temp.id('p2long'), pg_temp.payload('p2long'));
select pg_temp.check(pg_temp.plants('g2') = 72444, 'save 502-572 unchanged: Phase 2 still 72,444 (corrections kept; previously this would add 1,680)');
select pg_temp.check((pg_temp.row('g2', 567)).length_meters = 91.44 and (pg_temp.row('g2', 567)).slab_count = 166, 'save 502-572: row 567 stays 300 ft / 166 slabs');
select pg_temp.check((pg_temp.row('g2', 535)).length_meters = 91.43, 'save 502-572: row 535 keeps its own value');
select pg_temp.check((pg_temp.row('g2', 534)).length_meters = 100.58 and (pg_temp.row('g2', 534)).slab_count = 182, 'save 502-572: row 534 stays 330 ft / 182 slabs');
select pg_temp.check(not exists (select 1 from public.greenhouse_row_changes where organization_id = pg_temp.id('org')), 'save 502-572 unchanged: no row changed, no history written');

-- ---------------------------------------------------------------------------
-- 3. Overwriting corrections needs a confirmation with the exact count
-- ---------------------------------------------------------------------------
select pg_temp.expect_error(
  format('select public.greenhouse_section_apply(%L, %L, %L::jsonb, %L::jsonb, true)', pg_temp.id('org'), pg_temp.id('p2long'), pg_temp.payload('p2long'), '{}'),
  'GREENHOUSE_SECTION_CONFIRMATION_REQUIRED', 'overwrite corrections without confirmation: refused');
select pg_temp.expect_error(
  format('select public.greenhouse_section_apply(%L, %L, %L::jsonb, %L::jsonb, true)', pg_temp.id('org'), pg_temp.id('p2long'), pg_temp.payload('p2long'),
         '{"rows_to_remove":0,"valve_links_removed":0,"corrected_rows_overwritten":34}'),
  'GREENHOUSE_SECTION_CONFIRMATION_REQUIRED', 'overwrite corrections with a wrong count: refused');
select pg_temp.check(pg_temp.plants('g2') = 72444, 'refused overwrites changed nothing');
-- Scenario run and undone inside a block, so its results survive the undo.
do $$
declare v_results jsonb;
begin
  begin
    perform public.greenhouse_section_apply(pg_temp.id('org'), pg_temp.id('p2long'), pg_temp.payload('p2long'),
      '{"rows_to_remove":0,"valve_links_removed":0,"corrected_rows_overwritten":35}', true, pg_temp.id('org'));
    v_results := jsonb_build_array(
      jsonb_build_array(pg_temp.plants('g2') = 72444 + 35 * 48, 'confirmed overwrite of 35 rows: applied exactly as confirmed'),
      jsonb_build_array((pg_temp.row('g2', 567)).overridden_fields = '{}', 'confirmed overwrite: corrections cleared'),
      jsonb_build_array((select count(*) from public.greenhouse_row_changes where organization_id = pg_temp.id('org') and source = 'section_save') = 35,
                        'confirmed overwrite: 35 history entries with before/after values'));
    raise exception 'UNDO_SCENARIO';
  exception when others then
    if sqlerrm <> 'UNDO_SCENARIO' then raise; end if;
  end;
  perform pg_temp.check((x ->> 0)::boolean, x ->> 1) from jsonb_array_elements(v_results) x;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Overlapping sections are refused (re-saving 501-613 odd)
-- ---------------------------------------------------------------------------
do $$
declare v_plan jsonb := public.greenhouse_section_plan(pg_temp.id('org'), pg_temp.id('p2odd'), pg_temp.payload('p2odd'));
begin
  perform pg_temp.check(jsonb_array_length(v_plan -> 'conflicts') = 35 + 18, 'plan 501-613 odd: 53 rows owned by other sections (503-571, 579-613)');
end $$;
select pg_temp.expect_error(
  format('select public.greenhouse_section_apply(%L, %L, %L::jsonb)', pg_temp.id('org'), pg_temp.id('p2odd'), pg_temp.payload('p2odd')),
  'GREENHOUSE_SECTION_OVERLAP', 'save 501-613 odd: refused (would take over other sections'' rows)');
select pg_temp.check((select (start_row, end_row, row_pattern, slab_count) = (501, 613, 'odd', 166) from public.greenhouse_row_sections where id = pg_temp.id('p2odd'))
                     and pg_temp.plants('g2') = 72444, 'refused save: section and rows left as they were');
select pg_temp.expect_error(
  format('select public.greenhouse_section_apply(%L, null, %L::jsonb)', pg_temp.id('org'),
         jsonb_build_object('group_id', pg_temp.id('g2'), 'start_row', 600, 'end_row', 610, 'row_pattern', 'all',
                            'slab_count', 166, 'plants_per_slab', 3, 'stems_per_plant', 2, 'width_meters', 1.6, 'length_meters', 91.44)),
  'GREENHOUSE_SECTION_OVERLAP', 'new section over rows of another section: refused');
select pg_temp.check((select count(*) from public.greenhouse_row_sections where group_id = pg_temp.id('g2')) = 4, 'refused new section: not created');

-- ---------------------------------------------------------------------------
-- 5. Shrinking a section: removals need confirmation; valves counted; yield blocks
-- ---------------------------------------------------------------------------
insert into public.greenhouse_row_valves (organization_id, valve_id, row_id)
values (pg_temp.id('org'), pg_temp.id('valve'), (pg_temp.row('g2', 503)).id);
do $$
declare v_plan jsonb := public.greenhouse_section_plan(pg_temp.id('org'), pg_temp.id('p2long'),
  pg_temp.payload('p2long') || '{"row_pattern":"every_other"}');
begin
  perform pg_temp.check(jsonb_array_length(v_plan -> 'rows_to_remove') = 35 and (v_plan ->> 'valve_links_removed')::int = 1,
                        'plan 502-572 even only: would remove the 35 odd rows and 1 valve link');
end $$;
select pg_temp.expect_error(
  format('select public.greenhouse_section_apply(%L, %L, %L::jsonb)', pg_temp.id('org'), pg_temp.id('p2long'), pg_temp.payload('p2long') || '{"row_pattern":"every_other"}'),
  'GREENHOUSE_SECTION_CONFIRMATION_REQUIRED', 'removing rows without confirmation: refused (previously deleted silently)');
select pg_temp.check((select count(*) from public.greenhouse_rows where group_id = pg_temp.id('g2')) = 142, 'refused removal: all 142 rows still there');
insert into public.daily_yield_samples (organization_id, variety_id, row_id, bin_fill_percent)
values (pg_temp.id('org'), pg_temp.id('variety'), (pg_temp.row('g2', 505)).id, 50);
select pg_temp.expect_error(
  format('select public.greenhouse_section_apply(%L, %L, %L::jsonb, %L::jsonb)', pg_temp.id('org'), pg_temp.id('p2long'), pg_temp.payload('p2long') || '{"row_pattern":"every_other"}',
         '{"rows_to_remove":34,"valve_links_removed":1,"corrected_rows_overwritten":0}'),
  'GREENHOUSE_ROWS_HAVE_YIELD', 'rows with yield samples are never removed, even when confirmed');
select pg_temp.check((select count(*) from public.greenhouse_rows where group_id = pg_temp.id('g2')) = 142
                     and (select count(*) from public.greenhouse_row_valves where organization_id = pg_temp.id('org')) = 1,
                     'blocked save: nothing removed, valve link kept (one transaction)');
delete from public.daily_yield_samples where organization_id = pg_temp.id('org');
do $$
declare v_results jsonb;
begin
  begin
    perform public.greenhouse_section_apply(pg_temp.id('org'), pg_temp.id('p2long'), pg_temp.payload('p2long') || '{"row_pattern":"every_other"}',
      '{"rows_to_remove":35,"valve_links_removed":1,"corrected_rows_overwritten":0}');
    v_results := jsonb_build_array(
      jsonb_build_array((select count(*) from public.greenhouse_rows where group_id = pg_temp.id('g2')) = 107, 'confirmed removal: exactly the 35 rows removed'),
      jsonb_build_array((select count(*) from public.greenhouse_row_changes where organization_id = pg_temp.id('org') and after_values is null) = 35,
                        'confirmed removal: each removed row kept in history'));
    raise exception 'UNDO_SCENARIO';
  exception when others then
    if sqlerrm <> 'UNDO_SCENARIO' then raise; end if;
  end;
  perform pg_temp.check((x ->> 0)::boolean, x ->> 1) from jsonb_array_elements(v_results) x;
end $$;
delete from public.greenhouse_row_valves where organization_id = pg_temp.id('org');

-- ---------------------------------------------------------------------------
-- 6. Phase 1 and Phase 3: section saves keep rows 79/81/83, 701 and edits
-- ---------------------------------------------------------------------------
select public.greenhouse_section_apply(pg_temp.id('org'), pg_temp.id('p1b'), pg_temp.payload('p1b'));
select pg_temp.check(pg_temp.plants('g1') = 148665 and (pg_temp.row('g1', 83)).slab_count = 53, 'save Phase 1 37-470: rows 79/81 stay empty, 83 half planted (148,665)');

-- Row edit: rows 735/736 to 180 ft (54.86 m), slabs unchanged (pending confirmation).
select public.greenhouse_row_update(pg_temp.id('org'), (pg_temp.row('g3', 735)).id,
  jsonb_build_object('slab_count', 65, 'plants_per_slab', 6, 'stems_per_plant', 2, 'width_meters', 1.57, 'length_meters', 54.86), pg_temp.id('org'));
select pg_temp.check((pg_temp.row('g3', 735)).overridden_fields = array['length_meters'], 'row edit 735 to 54.86 m: recorded as a length correction');
select pg_temp.check((select count(*) from public.greenhouse_row_changes where source = 'row_edit' and organization_id = pg_temp.id('org')) = 1, 'row edit: history entry written');
select public.greenhouse_section_apply(pg_temp.id('org'), pg_temp.id('p3'), pg_temp.payload('p3'));
select pg_temp.check((pg_temp.row('g3', 735)).length_meters = 54.86 and (pg_temp.row('g3', 701)).slab_count = 130 and pg_temp.plants('g3') = 28470,
                     'save Phase 3 section: 735 keeps 180 ft, 701 keeps 780 plants, total 28,470');

-- Changing a section value updates only rows without that correction.
select public.greenhouse_section_apply(pg_temp.id('org'), pg_temp.id('p3'), pg_temp.payload('p3') || '{"width_meters":1.6}');
select pg_temp.check((pg_temp.row('g3', 702)).width_meters = 1.6 and (pg_temp.row('g3', 735)).width_meters = 1.6 and (pg_temp.row('g3', 735)).length_meters = 54.86,
                     'section width change: applied to every row, 735 keeps its corrected length');

-- Editing a row back to the section values clears the correction.
select public.greenhouse_row_update(pg_temp.id('org'), (pg_temp.row('g3', 735)).id,
  jsonb_build_object('slab_count', 65, 'plants_per_slab', 6, 'stems_per_plant', 2, 'width_meters', 1.6, 'length_meters', 73.15));
select pg_temp.check((pg_temp.row('g3', 735)).overridden_fields = '{}', 'row edited back to section values: no longer a correction');

-- ---------------------------------------------------------------------------
-- 7. Deleting a section needs confirmation with the exact counts
-- ---------------------------------------------------------------------------
select pg_temp.check((public.greenhouse_section_delete_plan(pg_temp.id('org'), pg_temp.id('p2_615')) -> 'rows_to_remove') = (select jsonb_agg(n) from generate_series(615, 644) n),
                     'delete plan 615-644: lists its 30 rows');
select pg_temp.expect_error(format('select public.greenhouse_section_delete(%L, %L)', pg_temp.id('org'), pg_temp.id('p2_615')),
  'GREENHOUSE_SECTION_CONFIRMATION_REQUIRED', 'delete section without confirmation: refused');
select pg_temp.check((select count(*) from public.greenhouse_rows where group_id = pg_temp.id('g2')) = 142, 'refused delete: rows kept');
select public.greenhouse_section_delete(pg_temp.id('org'), pg_temp.id('p2_615'), '{"rows_to_remove":30,"valve_links_removed":0}');
select pg_temp.check((select count(*) from public.greenhouse_rows where group_id = pg_temp.id('g2')) = 112
                     and not exists (select 1 from public.greenhouse_row_sections where id = pg_temp.id('p2_615')),
                     'confirmed delete: section and its 30 rows removed');
select pg_temp.check((select count(*) from public.greenhouse_row_changes where source = 'section_delete' and organization_id = pg_temp.id('org')) = 30, 'confirmed delete: 30 rows kept in history');

-- ---------------------------------------------------------------------------
-- 8. Organization isolation
-- ---------------------------------------------------------------------------
select pg_temp.expect_error(format('select public.greenhouse_section_apply(%L, %L, %L::jsonb)', gen_random_uuid(), pg_temp.id('p3'), pg_temp.payload('p3')),
  'GREENHOUSE_GROUP_NOT_FOUND', 'another organization cannot save this organization''s section');
select pg_temp.expect_error(format('select public.greenhouse_row_update(%L, %L, %L::jsonb)', gen_random_uuid(), (pg_temp.row('g3', 702)).id, '{"slab_count":1,"plants_per_slab":1,"stems_per_plant":1}'),
  'GREENHOUSE_ROW_NOT_FOUND', 'another organization cannot edit this organization''s row');

-- ---------------------------------------------------------------------------
select string_agg(case when ok then 'PASS' else 'FAIL' end || ': ' || label, E'\n' order by n) as results from t_results;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from t_results;
do $$ begin
  if exists (select 1 from t_results where not ok) then raise exception 'greenhouse_row_safeguards: % test(s) failed', (select count(*) from t_results where not ok); end if;
end $$;

rollback;
