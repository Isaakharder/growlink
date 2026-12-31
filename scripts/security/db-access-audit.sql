-- Read-only database access audit. Returns one row per violation of the
-- access model set by migrations 0173 and 0175; an empty result means none were found.
--
-- Access model (public schema):
--   anon           nothing (since 0175)
--   authenticated  SELECT on memberships and organizations; EXECUTE on
--                  is_org_member(uuid)
--   PUBLIC         nothing
--   service_role   unrestricted by this audit (the server)
-- Append-only history tables must refuse TRUNCATE (from 0183, pest_chemicals
-- too: chemicals are deactivated, never deleted).
--
-- Run (read-only; nothing is changed):
--   supabase db query --linked -o json -f scripts/security/db-access-audit.sql

begin read only;

with
customer_roles(role_name, role_oid) as (
  values ('anon', 'anon'::regrole::oid),
         ('authenticated', 'authenticated'::regrole::oid),
         ('PUBLIC', 0::oid)
),
history_tables(table_name) as (
  values ('food_safety_cleaning_reports'), ('food_safety_cleaning_report_items'),
         ('food_safety_report_deletions'), ('maintenance_inventory_transactions'),
         ('maintenance_meter_readings'), ('maintenance_schedule_completions'),
         ('maintenance_work_logs'), ('maintenance_stock_count_lines'),
         ('pest_calibration_records'), ('pest_calibration_record_answers'),
         ('pest_calibration_record_repeating_rows'), ('pest_calibration_record_repeating_answers'),
         ('pest_control_records'), ('pest_job_mix_revisions'),
         ('organization_feature_events'), ('yield_entry_revisions'),
         ('organization_settings_events'), ('platform_staff_events'),
         ('input_library_events'), ('input_duplicate_reviews'), ('input_product_versions'),
         ('input_documents'), ('input_registrations'), ('input_imports'), ('input_import_groups'),
         ('organization_input_products'), ('organization_input_product_options'),
         ('organization_input_supplier_accounts'), ('organization_input_product_events'),
         ('organization_input_requests'), ('organization_input_request_files'), ('organization_input_request_events'),
         ('pest_chemicals'), ('pest_chemical_status_events'),
         ('pest_chemical_catalog_links'), ('pest_chemical_catalog_link_events'), ('pest_chemical_catalog_requests'),
         ('organization_input_price_entries'), ('organization_input_price_slots'), ('organization_input_price_confirmations')
),
violations(category, object, detail) as (
  -- Table-level privileges for customers.
  select 'table privilege', c.relname::text, r.role_name || ' has ' || a.privilege_type
    from pg_class c
    cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
    join customer_roles r on r.role_oid = a.grantee
   where c.relnamespace = 'public'::regnamespace
     and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and not (r.role_name = 'authenticated' and a.privilege_type = 'SELECT'
              and c.relname in ('memberships', 'organizations'))

  union all
  -- Column-level privileges for customers.
  select 'column privilege', c.relname || '.' || att.attname, r.role_name || ' has ' || a.privilege_type
    from pg_class c
    join pg_attribute att on att.attrelid = c.oid and att.attnum > 0 and not att.attisdropped and att.attacl is not null
    cross join lateral aclexplode(att.attacl) a
    join customer_roles r on r.role_oid = a.grantee
   where c.relnamespace = 'public'::regnamespace

  union all
  -- Sequences.
  select 'sequence privilege', c.relname::text, r.role_name || ' has ' || a.privilege_type
    from pg_class c
    cross join lateral aclexplode(coalesce(c.relacl, acldefault('s', c.relowner))) a
    join customer_roles r on r.role_oid = a.grantee
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'

  union all
  -- Functions callable by customers.
  select 'function privilege', p.oid::regprocedure::text,
         r.role_name || ' can execute' || case when p.prosecdef then ' (SECURITY DEFINER)' else '' end
    from pg_proc p
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    join customer_roles r on r.role_oid = a.grantee
   where p.pronamespace = 'public'::regnamespace
     and not (r.role_name = 'authenticated' and p.oid = to_regprocedure('public.is_org_member(uuid)'))

  union all
  -- SECURITY DEFINER functions without a fixed search_path.
  select 'security definer search_path', p.oid::regprocedure::text, 'no search_path set'
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.prosecdef
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%')

  union all
  -- Tables without row level security.
  select 'rls disabled', c.relname::text, 'row level security is off'
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relrowsecurity

  union all
  -- Write policies or unrestricted policies for customer roles.
  select 'customer policy', c.relname || '.' || pol.polname,
         case when pol.polcmd <> 'r' then 'write policy (' || pol.polcmd::text || ')' else 'policy is always true' end
    from pg_policy pol
    join pg_class c on c.oid = pol.polrelid
   where c.relnamespace = 'public'::regnamespace
     and (0::oid = any(pol.polroles) or 'anon'::regrole = any(pol.polroles) or 'authenticated'::regrole = any(pol.polroles))
     and (pol.polcmd <> 'r' or coalesce(pg_get_expr(pol.polqual, pol.polrelid), 'true') = 'true')

  union all
  -- Any policy that applies to anon or PUBLIC.
  select 'anon policy', c.relname || '.' || pol.polname, 'policy applies to anon'
    from pg_policy pol
    join pg_class c on c.oid = pol.polrelid
   where c.relnamespace = 'public'::regnamespace
     and ('anon'::regrole = any(pol.polroles) or 0::oid = any(pol.polroles))

  union all
  -- Views that bypass RLS for their callers.
  select 'view', c.relname::text, 'view without security_invoker'
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('v', 'm')
     and not coalesce('security_invoker=true' = any(c.reloptions) or 'security_invoker=on' = any(c.reloptions), false)

  union all
  -- Default privileges (of postgres, the role migrations run as) that hand
  -- customers access to future objects. Other roles' defaults (for example
  -- supabase_admin's) can only be changed by those roles; objects they create
  -- in public are caught by the ownership check below and by the privilege
  -- checks above.
  select 'default privilege',
         'postgres in ' || case when d.defaclnamespace = 0 then '(all schemas)' else d.defaclnamespace::regnamespace::text end,
         r.role_name || ' gets ' || a.privilege_type || ' on new ' ||
           case d.defaclobjtype when 'r' then 'tables' when 'S' then 'sequences' when 'f' then 'functions'
                                else d.defaclobjtype::text end
    from pg_default_acl d
    cross join lateral aclexplode(d.defaclacl) a
    join customer_roles r on r.role_oid = a.grantee
   where d.defaclrole = 'postgres'::regrole
     and (d.defaclnamespace = 'public'::regnamespace or d.defaclnamespace = 0)
     and d.defaclobjtype in ('r', 'S', 'f')

  union all
  -- Objects in public owned by a role other than postgres.
  select 'owner', c.relname::text, 'owned by ' || pg_get_userbyid(c.relowner)
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
     and c.relowner <> 'postgres'::regrole
  union all
  select 'owner', p.oid::regprocedure::text, 'owned by ' || pg_get_userbyid(p.proowner)
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proowner <> 'postgres'::regrole

  union all
  -- New functions created by postgres would be executable by PUBLIC (global default).
  select 'default privilege', 'postgres (all schemas)', 'PUBLIC gets EXECUTE on new functions'
   where not exists (
     select 1 from pg_default_acl d
      where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 0 and d.defaclobjtype = 'f'
        and not exists (select 1 from aclexplode(d.defaclacl) a where a.grantee = 0)
   )

  union all
  -- Append-only history tables must refuse TRUNCATE.
  select 'truncate guard', h.table_name, 'no BEFORE TRUNCATE guard trigger'
    from history_tables h
   where to_regclass('public.' || h.table_name) is not null
     -- pest_chemicals is guarded from 0183 on (its status history marks it).
     and (h.table_name <> 'pest_chemicals' or to_regclass('public.pest_chemical_status_events') is not null)
     and not exists (
       select 1 from pg_trigger tg
        where tg.tgrelid = to_regclass('public.' || h.table_name)
          and not tg.tgisinternal and (tg.tgtype & 32) <> 0 and tg.tgenabled <> 'D'
     )

  union all
  select 'truncate privilege', h.table_name, 'service_role can TRUNCATE'
    from history_tables h
   where to_regclass('public.' || h.table_name) is not null
     -- pest_chemicals is guarded from 0183 on (its status history marks it).
     and (h.table_name <> 'pest_chemicals' or to_regclass('public.pest_chemical_status_events') is not null)
     and has_table_privilege('service_role', to_regclass('public.' || h.table_name), 'TRUNCATE')

  union all
  -- Public storage buckets.
  select 'storage bucket', b.id::text, 'bucket is public'
    from storage.buckets b
   where b.public

  union all
  -- Storage policies for customer roles.
  select 'storage policy', c.relname || '.' || pol.polname, 'storage policy applies to customers'
    from pg_policy pol
    join pg_class c on c.oid = pol.polrelid
   where c.relnamespace = 'storage'::regnamespace
     and (0::oid = any(pol.polroles) or 'anon'::regrole = any(pol.polroles) or 'authenticated'::regrole = any(pol.polroles))
)
select category, object, detail from violations order by category, object, detail;

rollback;
