-- Migration 0173: Database access lockdown
--
-- Principle: customers reach GrowLink data only through the GrowLink server,
-- which runs as service_role and enforces organization and permission checks.
-- The browser and iOS apps (every released version) read exactly two tables
-- directly, both through RLS: their own row in memberships and their
-- organization's name in organizations. Nothing else is needed directly.
--
-- This migration, for the public schema:
--   1. Removes every table, column and sequence privilege from anon,
--      authenticated and PUBLIC, then grants back only:
--        - authenticated: SELECT on memberships and organizations;
--        - anon: column-level SELECT on the columns a quality display reads
--          from quality_checks and quality_employees (temporary; the display
--          moves to a dedicated server endpoint, after which this goes too).
--   2. Removes function EXECUTE from anon, authenticated and PUBLIC, after
--      first granting service_role EXECUTE explicitly on every function it
--      can run today, so the server keeps exactly its current access.
--      authenticated keeps EXECUTE on is_org_member (used by RLS on
--      organizations).
--   3. Drops the customer write policies (insert/update/delete) and the
--      unrestricted payroll policies. Organization-scoped read policies stay
--      as defense in depth; with no privilege behind them they grant nothing.
--   4. Refuses TRUNCATE on append-only history tables, for every role, with a
--      statement trigger, and removes TRUNCATE from service_role there. The
--      server never truncates.
--   5. Changes the default privileges of role postgres so future tables,
--      sequences and functions in public give anon, authenticated and PUBLIC
--      nothing (functions: also globally for PUBLIC), while service_role keeps
--      what migrations grant it today.
--      (Default privileges of other roles, such as supabase_admin, can only be
--      changed by those roles; scripts/security/db-access-audit.sql reports any
--      customer privilege regardless of how it was created.)
--   6. Asserts the end state and aborts (rolling everything back) otherwise.
--
-- service_role's table and sequence privileges are not changed, except
-- TRUNCATE on the history tables in step 4.
--
-- Safe to re-run. Missing tables are skipped.
--
-- Rollback: do not restore broad customer grants. If something needs direct
-- access, grant the single privilege it needs (and add a policy if required).
-- The TRUNCATE guard can be removed per table with
--   drop trigger if exists <table>_no_truncate on public.<table>;

-- ------------------------------------------------------------
-- 0. Truncate guard function (owner-only; fired by triggers)
-- ------------------------------------------------------------
create or replace function public.prevent_history_truncate()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'TRUNCATE is not allowed on %: it holds append-only history.', tg_table_name
    using errcode = '42501';
end;
$$;

do $$
declare
  r record;
  t text;
  pair text[];
begin
  -- ----------------------------------------------------------
  -- 1. Tables, columns and sequences
  -- ----------------------------------------------------------
  for r in
    select c.oid, c.relname, c.relkind
      from pg_class c
     where c.relnamespace = 'public'::regnamespace
       and c.relkind in ('r', 'p', 'v', 'm', 'f')
  loop
    execute format('revoke all on table public.%I from anon, authenticated, public', r.relname);
    -- column-level grants are not removed by a table-level revoke
    if exists (
      select 1 from pg_attribute a
       where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped and a.attacl is not null
    ) then
      execute (
        select format('revoke all (%s) on table public.%I from anon, authenticated, public',
                      string_agg(format('%I', a.attname), ', '), r.relname)
          from pg_attribute a
         where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
      );
    end if;
  end loop;

  for r in
    select c.relname from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
  loop
    execute format('revoke all on sequence public.%I from anon, authenticated, public', r.relname);
  end loop;

  if to_regclass('public.memberships') is not null then
    grant select on table public.memberships to authenticated;
  end if;
  if to_regclass('public.organizations') is not null then
    grant select on table public.organizations to authenticated;
  end if;

  -- Temporary: the quality display's exact columns.
  if to_regclass('public.quality_checks') is not null then
    grant select (employee_id, stems_checked, total_issues, checked_at, organization_id)
      on table public.quality_checks to anon;
  end if;
  if to_regclass('public.quality_employees') is not null then
    grant select (id, name, organization_id, active)
      on table public.quality_employees to anon;
  end if;

  -- ----------------------------------------------------------
  -- 2. Functions
  -- ----------------------------------------------------------
  for r in
    select p.oid from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and has_function_privilege('service_role', p.oid, 'EXECUTE')
  loop
    execute format('grant execute on function %s to service_role', r.oid::regprocedure);
  end loop;

  for r in
    select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace
  loop
    execute format('revoke all on function %s from anon, authenticated, public', r.oid::regprocedure);
  end loop;

  if to_regprocedure('public.is_org_member(uuid)') is not null then
    grant execute on function public.is_org_member(uuid) to authenticated;
  end if;

  -- ----------------------------------------------------------
  -- 3. Customer write policies and unrestricted policies
  -- ----------------------------------------------------------
  foreach pair slice 1 in array array[
    array['color_case_entries', 'color_case_entries_delete_org'],
    array['color_case_entries', 'color_case_entries_insert_org'],
    array['color_case_entries', 'color_case_entries_update_org'],
    array['csv_import_source_files', 'csv_import_source_files_delete_org'],
    array['csv_import_source_files', 'csv_import_source_files_insert_org'],
    array['csv_mapping_templates', 'csv_mapping_templates_delete_org'],
    array['csv_mapping_templates', 'csv_mapping_templates_insert_org'],
    array['csv_mapping_templates', 'csv_mapping_templates_update_org'],
    array['csv_source_value_overrides', 'csv_source_value_overrides_delete_org'],
    array['csv_source_value_overrides', 'csv_source_value_overrides_insert_org'],
    array['csv_source_value_overrides', 'csv_source_value_overrides_update_org'],
    array['daily_light_logs', 'daily_light_logs_delete'],
    array['daily_light_logs', 'daily_light_logs_insert'],
    array['daily_light_logs', 'daily_light_logs_update'],
    array['daily_yield_bin_settings', 'daily_yield_bin_settings_delete_org'],
    array['daily_yield_bin_settings', 'daily_yield_bin_settings_insert_org'],
    array['daily_yield_bin_settings', 'daily_yield_bin_settings_update_org'],
    array['daily_yield_samples', 'daily_yield_samples_delete_org'],
    array['daily_yield_samples', 'daily_yield_samples_insert_org'],
    array['daily_yield_samples', 'daily_yield_samples_update_org'],
    array['employees', 'employees_delete_org'],
    array['employees', 'employees_insert_org'],
    array['employees', 'employees_update_org'],
    array['flowmaster_size_rules', 'flowmaster_size_rules_delete_org'],
    array['flowmaster_size_rules', 'flowmaster_size_rules_insert_org'],
    array['flowmaster_size_rules', 'flowmaster_size_rules_update_org'],
    array['food_safety_cleaning_checklist_items', 'food_safety_cleaning_checklist_items_insert_org'],
    array['food_safety_cleaning_checklist_items', 'food_safety_cleaning_checklist_items_update_org'],
    array['food_safety_cleaning_checklists', 'food_safety_cleaning_checklists_insert_org'],
    array['food_safety_cleaning_checklists', 'food_safety_cleaning_checklists_update_org'],
    array['food_safety_cleaning_locations', 'food_safety_cleaning_locations_delete_org'],
    array['food_safety_cleaning_locations', 'food_safety_cleaning_locations_insert_org'],
    array['food_safety_cleaning_locations', 'food_safety_cleaning_locations_update_org'],
    array['food_safety_cleaning_report_items', 'food_safety_cleaning_report_items_insert_org'],
    array['food_safety_cleaning_reports', 'food_safety_cleaning_reports_insert_org'],
    array['food_safety_cleaning_tasks', 'food_safety_cleaning_tasks_delete_org'],
    array['food_safety_cleaning_tasks', 'food_safety_cleaning_tasks_insert_org'],
    array['food_safety_cleaning_tasks', 'food_safety_cleaning_tasks_update_org'],
    array['food_safety_h1_logs', 'h1_logs_delete_org'],
    array['food_safety_h1_logs', 'h1_logs_insert_org'],
    array['food_safety_h1_logs', 'h1_logs_update_org'],
    array['greenhouse_groups', 'greenhouse_groups_delete_org'],
    array['greenhouse_groups', 'greenhouse_groups_insert_org'],
    array['greenhouse_groups', 'greenhouse_groups_update_org'],
    array['greenhouse_row_sections', 'greenhouse_row_sections_delete_org'],
    array['greenhouse_row_sections', 'greenhouse_row_sections_insert_org'],
    array['greenhouse_row_sections', 'greenhouse_row_sections_update_org'],
    array['greenhouse_row_valves', 'greenhouse_row_valves_delete_org'],
    array['greenhouse_row_valves', 'greenhouse_row_valves_insert_org'],
    array['greenhouse_row_valves', 'greenhouse_row_valves_update_org'],
    array['greenhouse_rows', 'greenhouse_rows_delete_org'],
    array['greenhouse_rows', 'greenhouse_rows_insert_org'],
    array['greenhouse_rows', 'greenhouse_rows_update_org'],
    array['greenhouse_variety_assignments', 'greenhouse_assignments_delete_org'],
    array['greenhouse_variety_assignments', 'greenhouse_assignments_insert_org'],
    array['greenhouse_variety_assignments', 'greenhouse_assignments_update_org'],
    array['irrigation_drain_buckets', 'irrigation_drain_buckets_delete_org'],
    array['irrigation_drain_buckets', 'irrigation_drain_buckets_insert_org'],
    array['irrigation_drain_buckets', 'irrigation_drain_buckets_update_org'],
    array['irrigation_feed_valves', 'irrigation_feed_valves_delete_org'],
    array['irrigation_feed_valves', 'irrigation_feed_valves_insert_org'],
    array['irrigation_feed_valves', 'irrigation_feed_valves_update_org'],
    array['irrigation_groups', 'irrigation_groups_delete_org'],
    array['irrigation_groups', 'irrigation_groups_insert_org'],
    array['irrigation_groups', 'irrigation_groups_update_org'],
    array['maintenance_categories', 'maintenance_categories_delete_org'],
    array['maintenance_categories', 'maintenance_categories_insert_org'],
    array['maintenance_categories', 'maintenance_categories_update_org'],
    array['maintenance_equipment', 'maintenance_equipment_delete_org'],
    array['maintenance_equipment', 'maintenance_equipment_insert_org'],
    array['maintenance_equipment', 'maintenance_equipment_update_org'],
    array['maintenance_inventory_items', 'maintenance_inventory_items_delete_org'],
    array['maintenance_inventory_items', 'maintenance_inventory_items_insert_org'],
    array['maintenance_inventory_items', 'maintenance_inventory_items_update_org'],
    array['maintenance_inventory_transactions', 'maintenance_inventory_transactions_insert_org'],
    array['maintenance_locations', 'maintenance_locations_delete_org'],
    array['maintenance_locations', 'maintenance_locations_insert_org'],
    array['maintenance_locations', 'maintenance_locations_update_org'],
    array['maintenance_meter_readings', 'maintenance_meter_readings_insert_org'],
    array['maintenance_part_types', 'maintenance_part_types_delete_org'],
    array['maintenance_part_types', 'maintenance_part_types_insert_org'],
    array['maintenance_part_types', 'maintenance_part_types_update_org'],
    array['maintenance_restock_request_lines', 'maintenance_restock_request_lines_delete_org'],
    array['maintenance_restock_request_lines', 'maintenance_restock_request_lines_insert_org'],
    array['maintenance_restock_request_lines', 'maintenance_restock_request_lines_update_org'],
    array['maintenance_restock_requests', 'maintenance_restock_requests_delete_org'],
    array['maintenance_restock_requests', 'maintenance_restock_requests_insert_org'],
    array['maintenance_restock_requests', 'maintenance_restock_requests_update_org'],
    array['maintenance_schedule_checklist_items', 'maintenance_schedule_checklist_items_delete_org'],
    array['maintenance_schedule_checklist_items', 'maintenance_schedule_checklist_items_insert_org'],
    array['maintenance_schedule_checklist_items', 'maintenance_schedule_checklist_items_update_org'],
    array['maintenance_schedule_completions', 'maintenance_schedule_completions_insert_org'],
    array['maintenance_schedules', 'maintenance_schedules_delete_org'],
    array['maintenance_schedules', 'maintenance_schedules_insert_org'],
    array['maintenance_schedules', 'maintenance_schedules_update_org'],
    array['maintenance_stock_count_lines', 'maintenance_stock_count_lines_delete_org'],
    array['maintenance_stock_count_lines', 'maintenance_stock_count_lines_insert_org'],
    array['maintenance_stock_count_lines', 'maintenance_stock_count_lines_update_org'],
    array['maintenance_stock_count_sessions', 'maintenance_stock_count_sessions_delete_org'],
    array['maintenance_stock_count_sessions', 'maintenance_stock_count_sessions_insert_org'],
    array['maintenance_stock_count_sessions', 'maintenance_stock_count_sessions_update_org'],
    array['maintenance_work_logs', 'maintenance_work_logs_insert_org'],
    array['mobile_irrigation_logs', 'mobile_irrigation_logs_delete_org'],
    array['mobile_irrigation_logs', 'mobile_irrigation_logs_insert_org'],
    array['mobile_irrigation_logs', 'mobile_irrigation_logs_update_org'],
    array['payroll_employees', 'payroll_employees_delete'],
    array['payroll_employees', 'payroll_employees_insert'],
    array['payroll_employees', 'payroll_employees_select'],
    array['payroll_employees', 'payroll_employees_update'],
    array['payroll_settings', 'payroll_settings_delete'],
    array['payroll_settings', 'payroll_settings_insert'],
    array['payroll_settings', 'payroll_settings_select'],
    array['payroll_settings', 'payroll_settings_update'],
    array['payroll_time_logs', 'payroll_time_logs_delete'],
    array['payroll_time_logs', 'payroll_time_logs_insert'],
    array['payroll_time_logs', 'payroll_time_logs_select'],
    array['payroll_time_logs', 'payroll_time_logs_update'],
    array['pest_bogaerts_nozzle_types', 'pest_bogaerts_nozzle_types_delete_org'],
    array['pest_bogaerts_nozzle_types', 'pest_bogaerts_nozzle_types_insert_org'],
    array['pest_bogaerts_nozzle_types', 'pest_bogaerts_nozzle_types_update_org'],
    array['pest_bogaerts_robots', 'pest_bogaerts_robots_delete_org'],
    array['pest_bogaerts_robots', 'pest_bogaerts_robots_insert_org'],
    array['pest_bogaerts_robots', 'pest_bogaerts_robots_update_org'],
    array['pest_calibration_devices', 'pest_calibration_devices_delete_org'],
    array['pest_calibration_devices', 'pest_calibration_devices_insert_org'],
    array['pest_calibration_devices', 'pest_calibration_devices_update_org'],
    array['pest_calibration_record_answers', 'pest_calibration_record_answers_insert_org'],
    array['pest_calibration_record_repeating_answers', 'pest_calibration_record_repeating_answers_insert_org'],
    array['pest_calibration_record_repeating_rows', 'pest_calibration_record_repeating_rows_insert_org'],
    array['pest_calibration_records', 'pest_calibration_records_insert_org'],
    array['pest_calibration_tasks', 'pest_calibration_tasks_delete_org'],
    array['pest_calibration_tasks', 'pest_calibration_tasks_insert_org'],
    array['pest_calibration_tasks', 'pest_calibration_tasks_update_org'],
    array['pest_calibration_template_fields', 'pest_calibration_template_fields_delete_org'],
    array['pest_calibration_template_fields', 'pest_calibration_template_fields_insert_org'],
    array['pest_calibration_template_fields', 'pest_calibration_template_fields_update_org'],
    array['pest_calibration_templates', 'pest_calibration_templates_delete_org'],
    array['pest_calibration_templates', 'pest_calibration_templates_insert_org'],
    array['pest_calibration_templates', 'pest_calibration_templates_update_org'],
    array['pest_chemicals', 'pest_chemicals_delete_org'],
    array['pest_chemicals', 'pest_chemicals_insert_org'],
    array['pest_chemicals', 'pest_chemicals_update_org'],
    array['pest_control_records', 'pest_control_records_delete_org'],
    array['pest_control_records', 'pest_control_records_insert_org'],
    array['pest_control_records', 'pest_control_records_update_org'],
    array['pest_control_todos', 'pest_control_todos_delete_org'],
    array['pest_control_todos', 'pest_control_todos_insert_org'],
    array['pest_control_todos', 'pest_control_todos_update_org'],
    array['pest_sprayer_calibrations', 'pest_sprayer_calibrations_delete_org'],
    array['pest_sprayer_calibrations', 'pest_sprayer_calibrations_insert_org'],
    array['pest_sprayer_calibrations', 'pest_sprayer_calibrations_update_org'],
    array['pest_sprayers', 'pest_sprayers_delete_org'],
    array['pest_sprayers', 'pest_sprayers_insert_org'],
    array['pest_sprayers', 'pest_sprayers_update_org'],
    array['pest_tanks', 'pest_tanks_delete_org'],
    array['pest_tanks', 'pest_tanks_insert_org'],
    array['pest_tanks', 'pest_tanks_update_org'],
    array['quality_bonus_adjustment_settings', 'quality_bonus_adjustment_settings_insert'],
    array['quality_bonus_adjustment_settings', 'quality_bonus_adjustment_settings_update'],
    array['quality_bonus_entries', 'quality_bonus_entries_delete'],
    array['quality_bonus_entries', 'quality_bonus_entries_insert'],
    array['quality_bonus_entries', 'quality_bonus_entries_update'],
    array['quality_bonus_multiplier_points', 'quality_bonus_multiplier_points_delete'],
    array['quality_bonus_multiplier_points', 'quality_bonus_multiplier_points_insert'],
    array['quality_bonus_multiplier_points', 'quality_bonus_multiplier_points_update'],
    array['quality_bonus_tiers', 'quality_bonus_tiers_delete'],
    array['quality_bonus_tiers', 'quality_bonus_tiers_insert'],
    array['quality_bonus_tiers', 'quality_bonus_tiers_update'],
    array['quality_bonus_workload_levels', 'quality_bonus_workload_levels_insert'],
    array['quality_bonus_workload_levels', 'quality_bonus_workload_levels_update'],
    array['quality_checks', 'quality_checks_insert'],
    array['quality_employees', 'quality_employees_insert'],
    array['quality_employees', 'quality_employees_update'],
    array['quality_metrics', 'quality_metrics_insert'],
    array['quality_metrics', 'quality_metrics_update'],
    array['quality_thresholds', 'quality_thresholds_insert'],
    array['quality_thresholds', 'quality_thresholds_update'],
    array['varieties', 'varieties_delete_org'],
    array['varieties', 'varieties_insert_org'],
    array['varieties', 'varieties_update_org'],
    array['yield_entries', 'yield_entries_delete_org'],
    array['yield_entries', 'yield_entries_insert_org'],
    array['yield_entries', 'yield_entries_update_org'],
    array['yield_entry_daily_breakdown', 'yield_entry_daily_breakdown_delete_org'],
    array['yield_entry_daily_breakdown', 'yield_entry_daily_breakdown_insert_org'],
    array['yield_entry_daily_breakdown', 'yield_entry_daily_breakdown_update_org'],
    array['yield_sizes', 'yield_sizes_delete_org'],
    array['yield_sizes', 'yield_sizes_insert_org'],
    array['yield_sizes', 'yield_sizes_update_org']
  ]::text[][] loop
    if to_regclass('public.' || pair[1]) is not null then
      execute format('drop policy if exists %I on public.%I', pair[2], pair[1]);
    end if;
  end loop;

  -- ----------------------------------------------------------
  -- 4. Append-only history: no TRUNCATE
  -- ----------------------------------------------------------
  foreach t in array array[
    'food_safety_cleaning_reports',
    'food_safety_cleaning_report_items',
    'food_safety_report_deletions',
    'maintenance_inventory_transactions',
    'maintenance_meter_readings',
    'maintenance_schedule_completions',
    'maintenance_work_logs',
    'maintenance_stock_count_lines',
    'pest_calibration_records',
    'pest_calibration_record_answers',
    'pest_calibration_record_repeating_rows',
    'pest_calibration_record_repeating_answers',
    'pest_control_records',
    'pest_job_mix_revisions',
    'organization_feature_events',
    'yield_entry_revisions'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('revoke truncate on table public.%I from service_role', t);
      execute format(
        'create or replace trigger %I before truncate on public.%I for each statement execute function public.prevent_history_truncate()',
        t || '_no_truncate', t);
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------
-- 5. Default privileges for future objects created by postgres
-- ------------------------------------------------------------
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated, public;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated, public;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated, public;
-- PUBLIC's EXECUTE on new functions is a global default; a per-schema entry
-- cannot remove it, so it is revoked globally for functions created by postgres.
alter default privileges for role postgres
  revoke execute on functions from public;
alter default privileges for role postgres in schema public
  grant select, insert, update, delete on tables to service_role;
alter default privileges for role postgres in schema public
  grant usage, select, update on sequences to service_role;
alter default privileges for role postgres in schema public
  grant execute on functions to service_role;

-- ------------------------------------------------------------
-- 6. Assertions
-- ------------------------------------------------------------
do $$
declare
  problems text;
  role_name text;
begin
  -- 6a. Table-level privileges: only SELECT on memberships/organizations for authenticated.
  select string_agg(format('%s:%s:%s', g.role_name, c.relname, g.priv), ', ')
    into problems
    from pg_class c
    cross join (values ('anon'), ('authenticated'), ('public')) as rl(role_name)
    cross join lateral (
      select rl.role_name, p as priv
        from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
       where exists (
         select 1 from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
          where a.privilege_type = p
            and a.grantee = case when rl.role_name = 'public' then 0 else rl.role_name::regrole::oid end
       )
    ) g
   where c.relnamespace = 'public'::regnamespace
     and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and not (g.role_name = 'authenticated' and g.priv = 'SELECT' and c.relname in ('memberships', 'organizations'));
  if problems is not null then
    raise exception '0173: customer table privileges remain: %', problems;
  end if;

  -- 6b. Column-level privileges: only the quality display columns, for anon.
  select string_agg(format('%s:%s.%s:%s', pg_get_userbyid(a.grantee), c.relname, att.attname, a.privilege_type), ', ')
    into problems
    from pg_class c
    join pg_attribute att on att.attrelid = c.oid and att.attnum > 0 and not att.attisdropped and att.attacl is not null
    cross join lateral aclexplode(att.attacl) a
   where c.relnamespace = 'public'::regnamespace
     and (a.grantee = 0 or a.grantee in ('anon'::regrole, 'authenticated'::regrole))
     and not (
       a.grantee = 'anon'::regrole and a.privilege_type = 'SELECT'
       and (
         (c.relname = 'quality_checks' and att.attname in ('employee_id','stems_checked','total_issues','checked_at','organization_id'))
         or (c.relname = 'quality_employees' and att.attname in ('id','name','organization_id','active'))
       )
     );
  if problems is not null then
    raise exception '0173: customer column privileges remain: %', problems;
  end if;

  -- 6c. Sequences.
  select string_agg(c.relname, ', ') into problems
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
     and exists (
       select 1 from aclexplode(coalesce(c.relacl, acldefault('s', c.relowner))) a
        where a.grantee = 0 or a.grantee in ('anon'::regrole, 'authenticated'::regrole)
     );
  if problems is not null then
    raise exception '0173: customer sequence privileges remain: %', problems;
  end if;

  -- 6d. Functions: nothing for anon/PUBLIC; authenticated only is_org_member.
  select string_agg(p.oid::regprocedure::text, ', ') into problems
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and exists (
       select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where a.grantee = 0 or a.grantee = 'anon'::regrole
           or (a.grantee = 'authenticated'::regrole and p.oid <> coalesce(to_regprocedure('public.is_org_member(uuid)')::oid, 0))
     );
  if problems is not null then
    raise exception '0173: customer function privileges remain: %', problems;
  end if;

  -- 6e. No customer write policies.
  select string_agg(format('%s.%s', c.relname, pol.polname), ', ') into problems
    from pg_policy pol join pg_class c on c.oid = pol.polrelid
   where c.relnamespace = 'public'::regnamespace
     and pol.polcmd <> 'r'
     and (0::oid = any(pol.polroles)
          or 'anon'::regrole = any(pol.polroles)
          or 'authenticated'::regrole = any(pol.polroles));
  if problems is not null then
    raise exception '0173: customer write policies remain: %', problems;
  end if;

  -- 6f. Default privileges of postgres in public give customers nothing.
  select string_agg(d.defaclobjtype::text, ', ') into problems
    from pg_default_acl d
    cross join lateral aclexplode(d.defaclacl) a
   where d.defaclrole = 'postgres'::regrole
     and d.defaclnamespace = 'public'::regnamespace
     and (a.grantee = 0 or a.grantee in ('anon'::regrole, 'authenticated'::regrole));
  if problems is not null then
    raise exception '0173: default privileges still grant customers: %', problems;
  end if;
  if not exists (
    select 1 from pg_default_acl d
     where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 0 and d.defaclobjtype = 'f'
       and not exists (select 1 from aclexplode(d.defaclacl) a where a.grantee = 0)
  ) then
    raise exception '0173: new functions would still be executable by PUBLIC';
  end if;
end $$;
