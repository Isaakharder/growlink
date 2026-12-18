-- Migration 0175: Remove the last anonymous database access.
--
-- Until now one TV display read quality data straight from the database with
-- the public (anon) key: migration 0173 kept column-level SELECT for anon on
-- quality_checks(employee_id, stems_checked, total_issues, checked_at,
-- organization_id) and quality_employees(id, name, organization_id, active),
-- behind anon RLS policies limited to one organization.
--
-- Displays now read GET /api/display/quality-summary on the server with a
-- display key (migration 0174). Apply this only once every display has
-- switched to it. Afterwards anon holds nothing in the public schema: no
-- table, column, sequence or function privilege and no RLS policy.
--
-- Rollback (only to reconnect a display that was not switched; prefer
-- issuing it a display key):
--   grant select (employee_id, stems_checked, total_issues, checked_at, organization_id)
--     on table public.quality_checks to anon;
--   grant select (id, name, organization_id, active) on table public.quality_employees to anon;
--   plus one "for select to anon using (organization_id = '<org id>'::uuid)" policy per table.

do $$
declare
  r record;
begin
  -- 1. Every RLS policy in public that applies to anon or PUBLIC.
  for r in
    select c.relname, pol.polname
      from pg_policy pol
      join pg_class c on c.oid = pol.polrelid
     where c.relnamespace = 'public'::regnamespace
       and ('anon'::regrole = any(pol.polroles) or 0::oid = any(pol.polroles))
  loop
    execute format('drop policy %I on public.%I', r.polname, r.relname);
  end loop;

  -- 2. Every column-level privilege held by anon or PUBLIC in public.
  for r in
    select distinct c.relname, a.attname
      from pg_class c
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attacl is not null
      cross join lateral aclexplode(a.attacl) x
     where c.relnamespace = 'public'::regnamespace
       and (x.grantee = 'anon'::regrole or x.grantee = 0)
  loop
    execute format('revoke all (%I) on table public.%I from anon, public', r.attname, r.relname);
  end loop;
end $$;

-- 3. Assertions: anon now holds nothing in public.
do $$
declare
  n bigint;
begin
  select count(*) into n
    from pg_policy pol join pg_class c on c.oid = pol.polrelid
   where c.relnamespace = 'public'::regnamespace
     and ('anon'::regrole = any(pol.polroles) or 0::oid = any(pol.polroles));
  if n > 0 then raise exception '0175: % anon/PUBLIC policies remain', n; end if;

  select count(*) into n
    from pg_class c
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attacl is not null
    cross join lateral aclexplode(a.attacl) x
   where c.relnamespace = 'public'::regnamespace and (x.grantee = 'anon'::regrole or x.grantee = 0);
  if n > 0 then raise exception '0175: % anon/PUBLIC column privileges remain', n; end if;

  select count(*) into n
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and (has_table_privilege('anon', c.oid, 'SELECT') or has_table_privilege('anon', c.oid, 'INSERT')
       or has_table_privilege('anon', c.oid, 'UPDATE') or has_table_privilege('anon', c.oid, 'DELETE')
       or has_any_column_privilege('anon', c.oid, 'SELECT'));
  if n > 0 then raise exception '0175: anon can still read or write % tables', n; end if;

  select count(*) into n
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'EXECUTE');
  if n > 0 then raise exception '0175: anon can still execute % functions', n; end if;
end $$;
