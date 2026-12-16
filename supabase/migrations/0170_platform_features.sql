-- Migration 0170: per-organization feature access, granted by GrowLink.
--
--   platform_features            the features GrowLink can grant
--                                (food_safety live, ipm coming soon)
--   organization_features        one row per organization and feature;
--                                no row = off. New organizations get no
--                                rows, so every feature starts off.
--   organization_feature_events  append-only history: who changed access,
--                                when, from what to what, and why
--   platform_set_organization_feature()
--                                the only writer: checks the feature is
--                                live and a reason is given, then updates
--                                the row and writes the history entry in one
--                                transaction. Server (service_role) only.
--
-- Customers (anon/authenticated) get no access to any of these: the server
-- reads them with the service role, and the owner dashboard (platform
-- admins only) is the only place access changes.
--
-- Starting access: Food Safety is turned on for every organization that
-- already uses it, chosen by rule (no customer ids in this file):
--   - it has any saved Food Safety records (locations, tasks, checklists,
--     reports or legacy H1 logs), or
--   - one of its members holds a Food Safety permission.
-- Each gets a history entry with source 'rollout_seed'. Before applying,
-- run supabase/maintenance/feature_access_starting_list.sql (read-only)
-- and check it lists exactly the approved organizations.
--
-- Turning a feature off never deletes records, attachments, settings or
-- user permissions; turning it back on restores access to all of it.
--
-- Nothing reads these tables until the server that uses them is deployed,
-- and that server only blocks requests once FEATURE_ACCESS_ENFORCEMENT is
-- "enforce". One transaction. Rollback at the bottom.

begin;

-- ── catalog ──────────────────────────────────────────────────────────────────
create table if not exists public.platform_features (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
  name        text not null,
  description text not null default '',
  status      text not null check (status in ('live', 'coming_soon')),
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now()
);

insert into public.platform_features (key, name, description, status, sort_order) values
  ('food_safety', 'Food Safety', 'Cleaning locations, checklists and reports.', 'live', 10),
  ('ipm', 'IPM', 'Integrated pest management.', 'coming_soon', 20)
on conflict (key) do nothing;

-- ── per-organization access ──────────────────────────────────────────────────
create table if not exists public.organization_features (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations(id) on delete cascade,
  feature_key        text not null references public.platform_features(key),
  enabled            boolean not null,
  updated_at         timestamptz not null default now(),
  updated_by_user_id uuid,
  updated_by_email   text,
  constraint organization_features_org_feature_key unique (organization_id, feature_key)
);

create index if not exists organization_features_feature_idx
  on public.organization_features (feature_key) where enabled;

-- ── history ──────────────────────────────────────────────────────────────────
-- organization_id has no ON DELETE action: an organization with access
-- history can't be deleted without deciding what happens to that history.
create table if not exists public.organization_feature_events (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations(id),
  organization_name text not null,
  feature_key       text not null references public.platform_features(key),
  previous_enabled  boolean not null,
  new_enabled       boolean not null,
  reason            text not null check (char_length(btrim(reason)) between 3 and 500),
  actor_user_id     uuid,
  actor_email       text,
  source            text not null check (source in ('owner_dashboard', 'rollout_seed')),
  created_at        timestamptz not null default now(),
  constraint organization_feature_events_actor_check
    check (source = 'rollout_seed' or actor_user_id is not null)
);

create index if not exists organization_feature_events_org_idx
  on public.organization_feature_events (organization_id, created_at desc);
create index if not exists organization_feature_events_feature_idx
  on public.organization_feature_events (feature_key, created_at desc);

create or replace function public.organization_feature_events_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Feature access history can''t be changed or deleted.';
end;
$$;

drop trigger if exists organization_feature_events_no_update on public.organization_feature_events;
create trigger organization_feature_events_no_update
  before update or delete on public.organization_feature_events
  for each row execute function public.organization_feature_events_append_only();

-- ── grants: server only ──────────────────────────────────────────────────────
alter table public.platform_features enable row level security;
alter table public.organization_features enable row level security;
alter table public.organization_feature_events enable row level security;

revoke all on table public.platform_features from anon, authenticated, public;
revoke all on table public.organization_features from anon, authenticated, public;
revoke all on table public.organization_feature_events from anon, authenticated, public;
revoke truncate, trigger, references on table public.platform_features from service_role;
revoke truncate, trigger, references, delete on table public.organization_features from service_role;
revoke truncate, trigger, references, update, delete on table public.organization_feature_events from service_role;

grant select on table public.platform_features to service_role;
grant select, insert, update on table public.organization_features to service_role;
grant select, insert on table public.organization_feature_events to service_role;

-- ── the only writer ──────────────────────────────────────────────────────────
create or replace function public.platform_set_organization_feature(
  p_organization_id uuid,
  p_feature_key     text,
  p_enabled         boolean,
  p_reason          text,
  p_actor_user_id   uuid,
  p_actor_email     text
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_status   text;
  v_org_name text;
  v_previous boolean;
  v_event_id uuid;
begin
  select status into v_status from public.platform_features where key = p_feature_key;
  if not found then
    raise exception 'Unknown feature.' using errcode = 'P0001', hint = 'unknown_feature';
  end if;
  if v_status <> 'live' then
    raise exception 'This feature has not launched yet.' using errcode = 'P0001', hint = 'feature_coming_soon';
  end if;

  select name into v_org_name from public.organizations where id = p_organization_id;
  if not found then
    raise exception 'Organization not found.' using errcode = 'P0001', hint = 'organization_not_found';
  end if;

  if p_reason is null or char_length(btrim(p_reason)) < 3 then
    raise exception 'A reason is required.' using errcode = 'P0001', hint = 'reason_required';
  end if;
  if char_length(btrim(p_reason)) > 500 then
    raise exception 'Keep the reason under 500 characters.' using errcode = 'P0001', hint = 'reason_too_long';
  end if;
  if p_actor_user_id is null then
    raise exception 'The person making the change is required.' using errcode = 'P0001', hint = 'actor_required';
  end if;

  -- One change at a time per organization and feature.
  perform pg_advisory_xact_lock(hashtext('organization_features:' || p_organization_id::text || ':' || p_feature_key));

  select enabled into v_previous
    from public.organization_features
   where organization_id = p_organization_id and feature_key = p_feature_key;
  v_previous := coalesce(v_previous, false);

  if v_previous = p_enabled then
    return jsonb_build_object('changed', false, 'enabled', p_enabled);
  end if;

  insert into public.organization_features
    (organization_id, feature_key, enabled, updated_at, updated_by_user_id, updated_by_email)
  values
    (p_organization_id, p_feature_key, p_enabled, now(), p_actor_user_id, p_actor_email)
  on conflict (organization_id, feature_key) do update
    set enabled = excluded.enabled,
        updated_at = excluded.updated_at,
        updated_by_user_id = excluded.updated_by_user_id,
        updated_by_email = excluded.updated_by_email;

  insert into public.organization_feature_events
    (organization_id, organization_name, feature_key, previous_enabled, new_enabled, reason, actor_user_id, actor_email, source)
  values
    (p_organization_id, v_org_name, p_feature_key, v_previous, p_enabled, btrim(p_reason), p_actor_user_id, p_actor_email, 'owner_dashboard')
  returning id into v_event_id;

  return jsonb_build_object('changed', true, 'previousEnabled', v_previous, 'enabled', p_enabled, 'eventId', v_event_id);
end;
$$;

revoke all on function public.platform_set_organization_feature(uuid, text, boolean, text, uuid, text) from public, anon, authenticated;
grant execute on function public.platform_set_organization_feature(uuid, text, boolean, text, uuid, text) to service_role;

-- ── starting access: keep Food Safety for organizations that use it ─────────
-- Same rule as supabase/maintenance/feature_access_starting_list.sql.
create temporary table feature_access_seed on commit drop as
select o.id, o.name
  from public.organizations o
 where exists (select 1 from public.food_safety_cleaning_locations t where t.organization_id = o.id)
    or exists (select 1 from public.food_safety_cleaning_tasks t where t.organization_id = o.id)
    or exists (select 1 from public.food_safety_cleaning_checklists t where t.organization_id = o.id)
    or exists (select 1 from public.food_safety_cleaning_reports t where t.organization_id = o.id)
    or exists (select 1 from public.food_safety_h1_logs t where t.organization_id = o.id)
    or exists (
      select 1 from public.memberships m
       where m.organization_id = o.id
         and jsonb_typeof(m.permissions) = 'object'
         and exists (
           select 1 from jsonb_each(m.permissions) p
            where p.key in ('food_safety:view', 'food_safety:edit', 'food_safety:delete_reports', 'mobile:food_safety')
              and p.value = 'true'::jsonb)
    );

insert into public.organization_features (organization_id, feature_key, enabled, updated_by_email)
select s.id, 'food_safety', true, null
  from feature_access_seed s
on conflict (organization_id, feature_key) do nothing;

insert into public.organization_feature_events
  (organization_id, organization_name, feature_key, previous_enabled, new_enabled, reason, actor_user_id, actor_email, source)
select s.id, s.name, 'food_safety', false, true,
       'Kept on at launch: this organization already uses Food Safety.', null, null, 'rollout_seed'
  from feature_access_seed s
 where not exists (
   select 1 from public.organization_feature_events e
    where e.organization_id = s.id and e.feature_key = 'food_safety' and e.source = 'rollout_seed');

do $$
declare
  v_names text;
begin
  select string_agg(name, ', ' order by name) into v_names from feature_access_seed;
  raise notice 'Food Safety kept on for: %', coalesce(v_names, '(none)');
end;
$$;

commit;

-- Rollback (removes feature access entirely; the history goes with it, so
-- prefer setting FEATURE_ACCESS_ENFORCEMENT back to "log" instead):
-- begin;
-- drop function if exists public.platform_set_organization_feature(uuid, text, boolean, text, uuid, text);
-- drop table if exists public.organization_feature_events;
-- drop function if exists public.organization_feature_events_append_only();
-- drop table if exists public.organization_features;
-- drop table if exists public.platform_features;
-- commit;
