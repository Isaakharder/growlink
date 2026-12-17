-- Migration 0171: Pest Control data hardening
--
-- 1. Customers can no longer write Pest Control tables directly.
--    0028–0039 and 0126 granted anon and authenticated full access to the
--    Pest Control tables, with RLS policies that only check organization
--    membership. Any signed-in member, with or without pest permissions,
--    could therefore insert, change or delete their organization's
--    chemicals, sprayers, tanks, calibrations, spray jobs and completed spray
--    records directly through the Supabase REST API, bypassing the server's
--    pest:* checks and the job-completion rules. Other organizations' rows
--    were never reachable.
--
--    The app never writes these tables directly: every write goes through
--    the Express API with the service role. Signed-in users keep SELECT
--    (still limited to their own organization by RLS), matching 0159 for the
--    mix tables; anon loses everything. The existing RLS policies stay; with
--    no write privilege they no longer matter for writes.
--
-- 2. pest_chemicals.rei: the Pest Inventory page has collected a re-entry
--    interval (shown in Pest Planner) but there was no column, so the server
--    discarded it. Free text, like phi.
--
-- Safe to re-run. Rollback (restores the previous, broader access):
--   grant all on table public.<table> to anon, authenticated;   -- each table below
--   alter table public.pest_chemicals drop column if exists rei;

do $$
declare
  t text;
begin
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
    execute format('revoke all on table public.%I from anon', t);
    execute format('revoke all on table public.%I from public', t);
    execute format('revoke insert, update, delete, truncate, references, trigger on table public.%I from authenticated', t);
    execute format('grant select on table public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end $$;

alter table public.pest_chemicals add column if not exists rei text;
