-- Migration 0178: GrowLink Owner delegation (A3a): platform staff and permissions
--
-- Platform permissions let GrowLink Owner delegate work on GrowLink's own
-- central libraries (the chemical and biological catalog, A3b) to named
-- people. They are separate from organization roles: nothing here reads
-- memberships, and no organization role or organization permission grants a
-- platform permission.
--
--   platform_permissions     the fixed list of delegable permissions and
--                            what each requires (changed only by migration)
--   platform_staff           one row per delegate: status, permissions,
--                            optional expiry, version
--   platform_staff_events    append-only history of every change
--   platform_staff_set(...)  the only writer: validates, changes the staff
--                            row and records the event in one transaction
--   platform_staff_effective_permissions(user)
--                            what a user may do now (active, not expired)
--
-- Trust boundary. GrowLink Owner is NOT stored in the database. The Owner is
-- the user named by the server's PLATFORM_OWNER_USER_IDS setting; the server
-- verifies the caller's Supabase session (and its MFA level), decides whether
-- the caller is Owner, and only then calls platform_staff_set as service_role.
-- The database cannot verify that setting, and it does not treat
-- p_actor_user_id or p_actor_aal as proof of anything: they are recorded for
-- the history and checked for consistency (a missing actor, a self-change or
-- a call without MFA is refused, so a server bug can't skip those rules), but
-- whoever holds the service-role key can supply any value. What the database
-- does guarantee, for every caller including the server:
--   - customers (anon, authenticated) can't read or change any of this;
--   - service_role can only read the tables; every change goes through
--     platform_staff_set, so no change can skip its validation or its event;
--   - only the fixed permissions can be stored, with their requirements met;
--   - the history can't be updated, deleted or truncated, even by the owner
--     of the tables;
--   - a change based on an out-of-date version is refused, never merged.
--
-- Expiry is evaluated at the time of each request (no cache): a grant past its
-- expires_at gives nothing. The expiry is recorded in the grant's event.
--
-- Rollback (removes delegation and its history; nothing else changes):
-- begin;
-- drop function if exists public.platform_staff_set(uuid, text, uuid, text[], timestamptz, integer, text);
-- drop function if exists public.platform_staff_effective_permissions(uuid);
-- drop table if exists public.platform_staff_events, public.platform_staff, public.platform_permissions;
-- drop function if exists public.platform_staff_validate();
-- drop function if exists public.platform_staff_events_append_only();
-- drop function if exists public.platform_permissions_valid(text[]);
-- commit;

begin;

-- ── the fixed permission list ────────────────────────────────────────────────
create table if not exists public.platform_permissions (
  key           text primary key check (key ~ '^[a-z_]+:[a-z_]+$'),
  name          text not null,
  description   text not null,
  requires      text[] not null default '{}',
  requires_mfa  boolean not null default false,
  sort_order    integer not null
);

insert into public.platform_permissions (key, name, description, requires, requires_mfa, sort_order) values
  ('catalog:view_drafts',      'View drafts',              'See unpublished catalog products and their changes.',                        '{}', false, 10),
  ('catalog:edit_drafts',      'Edit drafts',              'Create and edit unpublished catalog products.',                              '{catalog:view_drafts}', false, 20),
  ('catalog:publish',          'Publish',                  'Make catalog products available to customers.',                              '{catalog:view_drafts}', true, 30),
  ('catalog:archive',          'Archive',                  'Withdraw catalog products from customers.',                                  '{catalog:view_drafts}', true, 40),
  ('catalog:review_requests',  'Review product requests',  'Review products customers ask to add to the catalog.',                       '{catalog:view_drafts}', false, 50),
  ('catalog:manage_directory', 'Manage directory',         'Manage the suppliers and manufacturers the catalog refers to.',              '{catalog:view_drafts}', false, 60)
on conflict (key) do update
  set name = excluded.name, description = excluded.description, requires = excluded.requires,
      requires_mfa = excluded.requires_mfa, sort_order = excluded.sort_order;

-- Every requirement is itself a permission on the list.
do $$
begin
  if exists (select 1 from public.platform_permissions p, unnest(p.requires) r
              where not exists (select 1 from public.platform_permissions q where q.key = r)) then
    raise exception '0178 aborted: a platform permission requires an unknown permission';
  end if;
end $$;

-- True when every key is on the list, none repeats, and each one's
-- requirements are in the set too.
create or replace function public.platform_permissions_valid(p_permissions text[])
returns boolean
language sql
stable
set search_path = public
as $$
  select p_permissions is not null
     and array_position(p_permissions, null) is null
     and cardinality(p_permissions) = (select count(distinct k) from unnest(p_permissions) k)
     and not exists (select 1 from unnest(p_permissions) k
                      where not exists (select 1 from public.platform_permissions p where p.key = k))
     and not exists (select 1 from unnest(p_permissions) k
                       join public.platform_permissions p on p.key = k
                       cross join lateral unnest(p.requires) r
                      where not (r = any (p_permissions)));
$$;

-- ── delegates ────────────────────────────────────────────────────────────────
create table if not exists public.platform_staff (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  status       text not null check (status in ('active', 'revoked')),
  permissions  text[] not null default '{}',
  expires_at   timestamptz,
  version      integer not null default 1 check (version >= 1),
  granted_by   uuid not null,
  updated_by   uuid not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint platform_staff_status_permissions check (
    (status = 'active' and cardinality(permissions) > 0) or
    (status = 'revoked' and cardinality(permissions) = 0)
  ),
  constraint platform_staff_not_self_granted check (granted_by <> user_id and updated_by <> user_id)
);

-- Defence in depth: even a direct write (by the table owner) can't store an
-- unknown permission or one without its requirements.
create or replace function public.platform_staff_validate()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not public.platform_permissions_valid(new.permissions) then
    raise exception 'Platform permissions must be known, unique and include what they require.'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists platform_staff_validate on public.platform_staff;
create trigger platform_staff_validate
  before insert or update on public.platform_staff
  for each row execute function public.platform_staff_validate();

-- ── history ──────────────────────────────────────────────────────────────────
-- No foreign keys: the history outlives the accounts it names.
create table if not exists public.platform_staff_events (
  id                    uuid primary key default gen_random_uuid(),
  staff_user_id         uuid not null,
  actor_user_id         uuid not null,
  actor_aal             text not null check (actor_aal in ('aal1', 'aal2')),
  action                text not null check (action in ('grant', 'update', 'revoke')),
  previous_status       text check (previous_status in ('active', 'revoked')),
  new_status            text not null check (new_status in ('active', 'revoked')),
  previous_permissions  text[] not null,
  new_permissions       text[] not null,
  previous_expires_at   timestamptz,
  new_expires_at        timestamptz,
  staff_version         integer not null,
  reason                text not null check (char_length(reason) between 3 and 500),
  created_at            timestamptz not null default now()
);

create index if not exists platform_staff_events_staff_idx
  on public.platform_staff_events (staff_user_id, created_at desc);
create index if not exists platform_staff_events_created_idx
  on public.platform_staff_events (created_at desc);

create or replace function public.platform_staff_events_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'Platform staff history can''t be changed or deleted.' using errcode = '42501';
end;
$$;

drop trigger if exists platform_staff_events_no_update on public.platform_staff_events;
create trigger platform_staff_events_no_update
  before update or delete on public.platform_staff_events
  for each row execute function public.platform_staff_events_append_only();

-- Guard from 0173.
drop trigger if exists platform_staff_events_no_truncate on public.platform_staff_events;
create trigger platform_staff_events_no_truncate
  before truncate on public.platform_staff_events
  for each statement execute function public.prevent_history_truncate();

-- ── what a user may do now ───────────────────────────────────────────────────
create or replace function public.platform_staff_effective_permissions(p_user_id uuid)
returns text[]
language sql
stable
set search_path = public
as $$
  select coalesce((
    select s.permissions
      from public.platform_staff s
     where s.user_id = p_user_id
       and s.status = 'active'
       and (s.expires_at is null or s.expires_at > now())
  ), '{}'::text[]);
$$;

-- ── the only writer ──────────────────────────────────────────────────────────
-- p_permissions empty = revoke. p_expected_version: null when the person has
-- never been staff, else the version the caller last read.
-- SECURITY DEFINER so service_role needs no write privilege on the tables:
-- every change passes this validation and records its event.
create or replace function public.platform_staff_set(
  p_actor_user_id     uuid,
  p_actor_aal         text,
  p_staff_user_id     uuid,
  p_permissions       text[],
  p_expires_at        timestamptz,
  p_expected_version  integer,
  p_reason            text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_permissions text[];
  v_reason      text := btrim(coalesce(p_reason, ''));
  v_current     public.platform_staff%rowtype;
  v_found       boolean;
  v_status      text;
  v_action      text;
  v_version     integer;
  v_unknown     text;
  v_missing     text;
  v_event_id    uuid;
begin
  if p_actor_user_id is null then
    raise exception 'The person making the change is required.' using errcode = 'P0001', hint = 'actor_required';
  end if;
  if p_actor_aal is distinct from 'aal2' then
    raise exception 'Multi-factor authentication is required.' using errcode = 'P0001', hint = 'mfa_required';
  end if;
  if p_staff_user_id is null then
    raise exception 'User not found.' using errcode = 'P0001', hint = 'user_not_found';
  end if;
  if p_staff_user_id = p_actor_user_id then
    raise exception 'You can''t change your own platform permissions.' using errcode = 'P0001', hint = 'self_change';
  end if;
  if char_length(v_reason) < 3 then
    raise exception 'A reason is required.' using errcode = 'P0001', hint = 'reason_required';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'Keep the reason under 500 characters.' using errcode = 'P0001', hint = 'reason_too_long';
  end if;
  if p_permissions is null or array_position(p_permissions, null) is not null then
    raise exception 'Unknown platform permission.' using errcode = 'P0001', hint = 'unknown_permission';
  end if;

  -- Sorted, without repeats.
  select coalesce(array_agg(distinct k order by k), '{}') into v_permissions from unnest(p_permissions) k;

  select k into v_unknown from unnest(v_permissions) k
   where not exists (select 1 from public.platform_permissions p where p.key = k) limit 1;
  if v_unknown is not null then
    raise exception 'Unknown platform permission.' using errcode = 'P0001', hint = 'unknown_permission', detail = v_unknown;
  end if;
  select p.key || ' requires ' || r into v_missing
    from unnest(v_permissions) k
    join public.platform_permissions p on p.key = k
    cross join lateral unnest(p.requires) r
   where not (r = any (v_permissions))
   order by p.sort_order limit 1;
  if v_missing is not null then
    raise exception 'A permission is missing what it requires.' using errcode = 'P0001', hint = 'missing_requirement', detail = v_missing;
  end if;

  if cardinality(v_permissions) = 0 then
    p_expires_at := null;
  elsif p_expires_at is not null and p_expires_at <= now() then
    raise exception 'The expiry must be in the future.' using errcode = 'P0001', hint = 'expiry_in_past';
  end if;

  if not exists (select 1 from auth.users u where u.id = p_staff_user_id) then
    raise exception 'User not found.' using errcode = 'P0001', hint = 'user_not_found';
  end if;

  -- One change at a time per person, including the first grant.
  perform pg_advisory_xact_lock(hashtext('platform_staff:' || p_staff_user_id::text));

  select * into v_current from public.platform_staff where user_id = p_staff_user_id for update;
  v_found := found;

  if not v_found then
    if p_expected_version is not null then
      raise exception 'This person''s permissions changed since you loaded them.' using errcode = 'P0001', hint = 'version_conflict';
    end if;
    if cardinality(v_permissions) = 0 then
      raise exception 'This person has no platform permissions to revoke.' using errcode = 'P0001', hint = 'nothing_to_revoke';
    end if;
    insert into public.platform_staff (user_id, status, permissions, expires_at, version, granted_by, updated_by)
    values (p_staff_user_id, 'active', v_permissions, p_expires_at, 1, p_actor_user_id, p_actor_user_id);
    v_status := 'active';
    v_action := 'grant';
    v_version := 1;
  else
    if p_expected_version is null or p_expected_version <> v_current.version then
      raise exception 'This person''s permissions changed since you loaded them.' using errcode = 'P0001', hint = 'version_conflict';
    end if;
    v_status := case when cardinality(v_permissions) = 0 then 'revoked' else 'active' end;
    if v_status = v_current.status
       and v_permissions = v_current.permissions
       and p_expires_at is not distinct from v_current.expires_at then
      return jsonb_build_object('changed', false, 'version', v_current.version, 'status', v_current.status,
                                'permissions', to_jsonb(v_current.permissions), 'expiresAt', v_current.expires_at);
    end if;
    v_action := case when v_status = 'revoked' then 'revoke'
                     when v_current.status = 'revoked' then 'grant'
                     else 'update' end;
    v_version := v_current.version + 1;
    update public.platform_staff
       set status = v_status, permissions = v_permissions, expires_at = p_expires_at,
           version = v_version, updated_by = p_actor_user_id, updated_at = now(),
           granted_by = case when v_action = 'grant' then p_actor_user_id else granted_by end
     where user_id = p_staff_user_id;
  end if;

  insert into public.platform_staff_events
    (staff_user_id, actor_user_id, actor_aal, action, previous_status, new_status,
     previous_permissions, new_permissions, previous_expires_at, new_expires_at, staff_version, reason)
  values
    (p_staff_user_id, p_actor_user_id, p_actor_aal, v_action,
     case when v_found then v_current.status end, v_status,
     case when v_found then v_current.permissions else '{}'::text[] end, v_permissions,
     case when v_found then v_current.expires_at end, p_expires_at, v_version, v_reason)
  returning id into v_event_id;

  return jsonb_build_object('changed', true, 'action', v_action, 'version', v_version, 'status', v_status,
                            'permissions', to_jsonb(v_permissions), 'expiresAt', p_expires_at, 'eventId', v_event_id);
end;
$$;

-- ── grants: server reads; only platform_staff_set writes ─────────────────────
alter table public.platform_permissions enable row level security;
alter table public.platform_staff enable row level security;
alter table public.platform_staff_events enable row level security;

revoke all on table public.platform_permissions, public.platform_staff, public.platform_staff_events
  from anon, authenticated, public;
revoke all on table public.platform_permissions, public.platform_staff, public.platform_staff_events
  from service_role;
grant select on table public.platform_permissions, public.platform_staff, public.platform_staff_events
  to service_role;

revoke all on function public.platform_permissions_valid(text[]) from anon, authenticated, public;
revoke all on function public.platform_staff_validate() from anon, authenticated, public;
revoke all on function public.platform_staff_events_append_only() from anon, authenticated, public;
revoke all on function public.platform_staff_effective_permissions(uuid) from anon, authenticated, public;
revoke all on function public.platform_staff_set(uuid, text, uuid, text[], timestamptz, integer, text)
  from anon, authenticated, public;
grant execute on function public.platform_staff_effective_permissions(uuid) to service_role;
grant execute on function public.platform_staff_set(uuid, text, uuid, text[], timestamptz, integer, text) to service_role;

-- ── end state ────────────────────────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array['platform_permissions', 'platform_staff', 'platform_staff_events'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '0178 aborted: row level security is off on public.%', t;
    end if;
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass) then
      raise exception '0178 aborted: unexpected policy on public.%', t;
    end if;
    if has_table_privilege('anon', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger')
       or has_table_privilege('authenticated', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0178 aborted: a customer role can reach public.%', t;
    end if;
    if has_table_privilege('service_role', 'public.' || t, 'insert, update, delete, truncate, references, trigger') then
      raise exception '0178 aborted: service_role can write public.% directly', t;
    end if;
  end loop;
  if has_function_privilege('anon', 'public.platform_staff_set(uuid, text, uuid, text[], timestamptz, integer, text)', 'execute')
     or has_function_privilege('authenticated', 'public.platform_staff_set(uuid, text, uuid, text[], timestamptz, integer, text)', 'execute')
     or has_function_privilege('anon', 'public.platform_staff_effective_permissions(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.platform_staff_effective_permissions(uuid)', 'execute') then
    raise exception '0178 aborted: a customer role can run a platform staff function';
  end if;
  if (select count(*) from public.platform_permissions) <> 6 then
    raise exception '0178 aborted: expected exactly 6 platform permissions';
  end if;
end $$;

commit;
