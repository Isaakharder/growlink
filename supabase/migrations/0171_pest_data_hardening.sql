-- Migration 0171: Pest Control data hardening
--
-- 1. Customers can no longer change Pest Control data directly.
--    0028–0039 and 0126 granted anon and authenticated full access to the
--    Pest Control tables, with RLS policies that only check organization
--    membership. Any signed-in member, with or without pest permissions,
--    could therefore insert, change or delete their organization's
--    chemicals, sprayers, tanks, sprayer calibrations, spray jobs and
--    completed spray records directly through the Supabase REST API,
--    bypassing the server's pest:* checks and the job-completion rules.
--    Other organizations' rows were never reachable.
--
--    Production's default privileges also gave anon and authenticated
--    TRUNCATE, REFERENCES, TRIGGER and MAINTAIN on every Pest Control table,
--    including the Pest Calibration tables (where TRUNCATE would bypass the
--    records' immutability triggers) and the mix tables.
--
--    The app never writes these tables directly, in any version: every write
--    goes through the Express API with the service role, and every pest
--    function is already server-only (0109, 0158). After this migration
--    customers hold exactly:
--      - SELECT on the jobs/chemicals/equipment tables and the mix tables
--        (RLS still limits it to their own organization), as before;
--      - nothing on the Pest Calibration tables, as before;
--    and anon holds nothing. The server's privileges on the calibration and
--    mix tables (insert-only on immutable records) are not changed.
--
-- 2. pest_chemicals.rei: the Pest Inventory page has collected a re-entry
--    interval (shown in Pest Planner) but there was no column, so the server
--    discarded it. Free text, like phi.
--
-- Safe to re-run; tables that don't exist are skipped. Rollback (restores
-- the previous, broader access):
--   grant all on table public.<each table in the first list> to anon, authenticated;
--   grant truncate, references, trigger, maintain on table public.<each table in the
--     second and third lists> to anon, authenticated;
--   alter table public.pest_chemicals drop column if exists rei;

do $$
declare
  t text;
begin
  -- Jobs, chemicals and equipment: customers keep SELECT only.
  foreach t in array array[
    'pest_sprayers',
    'pest_sprayer_calibrations',
    'pest_tanks',
    'pest_chemicals',
    'pest_control_todos',
    'pest_control_records',
    'pest_bogaerts_robots',
    'pest_bogaerts_nozzle_types'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('revoke all on table public.%I from anon, authenticated, public', t);
      execute format('grant select on table public.%I to authenticated', t);
      execute format('grant select, insert, update, delete on table public.%I to service_role', t);
    end if;
  end loop;

  -- Mix tables (0158/0159): customers keep SELECT only.
  foreach t in array array[
    'pest_job_mixes',
    'pest_job_mix_revisions'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('revoke all on table public.%I from anon, authenticated, public', t);
      execute format('grant select on table public.%I to authenticated', t);
    end if;
  end loop;

  -- Pest Calibration (0106–0113): server only.
  foreach t in array array[
    'pest_calibration_devices',
    'pest_calibration_tasks',
    'pest_calibration_templates',
    'pest_calibration_template_fields',
    'pest_calibration_records',
    'pest_calibration_record_answers',
    'pest_calibration_record_repeating_rows',
    'pest_calibration_record_repeating_answers'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('revoke all on table public.%I from anon, authenticated, public', t);
    end if;
  end loop;
end $$;

alter table public.pest_chemicals add column if not exists rei text;
