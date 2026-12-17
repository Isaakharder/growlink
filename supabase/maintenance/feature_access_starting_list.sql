-- READ-ONLY. Run immediately before applying migration 0170 and compare the
-- result with the approved starting list. If it differs, stop: don't apply.
--
--   supabase db query --linked -f supabase/maintenance/feature_access_starting_list.sql
--
-- Lists every organization with the reason it would keep Food Safety at
-- launch (same rule as the seed in 0170), and every other organization as
-- "off", so the full picture is visible. Changes nothing.

begin read only;

with fs_keys(key) as (
  values ('food_safety:view'), ('food_safety:edit'), ('food_safety:delete_reports'), ('mobile:food_safety')
),
usage as (
  select o.id, o.name,
    (select count(*) from public.food_safety_cleaning_locations t where t.organization_id = o.id) as locations,
    (select count(*) from public.food_safety_cleaning_tasks t where t.organization_id = o.id) as tasks,
    (select count(*) from public.food_safety_cleaning_checklists t where t.organization_id = o.id) as checklists,
    (select count(*) from public.food_safety_cleaning_reports t where t.organization_id = o.id) as reports,
    (select count(*) from public.food_safety_h1_logs t where t.organization_id = o.id) as h1_logs,
    (select count(*) from public.memberships m
      where m.organization_id = o.id
        and jsonb_typeof(m.permissions) = 'object'
        and exists (select 1 from jsonb_each(m.permissions) p join fs_keys k on k.key = p.key where p.value = 'true'::jsonb)
    ) as members_with_fs_permission
  from public.organizations o
)
select
  case when locations + tasks + checklists + reports + h1_logs + members_with_fs_permission > 0
       then 'ON' else 'off' end as food_safety_at_launch,
  'off' as ipm_at_launch,
  name, id, locations, tasks, checklists, reports, h1_logs, members_with_fs_permission
from usage
order by 1 desc, name;

rollback;
