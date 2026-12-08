-- Migration 0164: let the server run the dated-planting helper functions
--
-- 0162 revoked the default PUBLIC execute on its helper functions and granted
-- execute only on the functions the server calls by name. Three helpers run
-- as the caller (security invoker), so when the server (service_role) calls
-- create_planting_with_rows, set_planting_rows, set_planting_rows_pull_out or
-- plantings_on, the helper call inside is refused:
--
--   42501 permission denied for function plantings_lock_organization
--   42501 permission denied for function planting_row_end
--
-- In production (0162 applied 2026-12-07) this made Save planting fail with
-- "Failed to add the planting." and the Plants "in the ground on" view fail.
-- Nothing was written by those failed calls.
--
-- The triggers (plantings_check, planting_rows_check) are security definer
-- and were never affected. anon and authenticated stay without access.

begin;

grant execute on function public.plantings_lock_organization(uuid) to service_role;
grant execute on function public.planting_row_end(date, date) to service_role;
grant execute on function public.planting_first_clash(uuid, date, date) to service_role;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.plantings_lock_organization(uuid)',
    'public.planting_row_end(date, date)',
    'public.planting_first_clash(uuid, date, date)',
    'public.create_planting_with_rows(uuid, uuid, jsonb, date, date, text, jsonb, uuid)',
    'public.set_planting_rows(uuid, uuid, jsonb, uuid)',
    'public.set_planting_rows_pull_out(uuid, uuid, jsonb, date, uuid)',
    'public.plantings_on(uuid, date)',
    'public.copy_row_measurements_from_setup(uuid, uuid)',
    'public.row_measurements_on(uuid, date)',
    'public.record_row_measurements(uuid, jsonb, date, date, uuid)',
    'public.add_measured_rows(uuid, uuid, jsonb, date, date, uuid)'
  ] loop
    if not has_function_privilege('service_role', f, 'execute') then
      raise exception '0164 aborted: service_role cannot execute %', f;
    end if;
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then
      raise exception '0164 aborted: anon or authenticated can execute %', f;
    end if;
  end loop;
end $$;

commit;

-- Rollback (only if 0164 must be undone; brings the Save planting failure back):
-- revoke execute on function public.plantings_lock_organization(uuid) from service_role;
-- revoke execute on function public.planting_row_end(date, date) from service_role;
-- revoke execute on function public.planting_first_clash(uuid, date, date) from service_role;
