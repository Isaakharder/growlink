-- Migration 0177: IPM foundation (A1) — sites, row entrances, units and currency
--
-- The layout and settings IPM builds on. Nothing here is visible to customers:
-- the server reaches these tables only through /api/ipm, which is refused
-- unless GrowLink has enabled IPM for the organization (it is "coming soon"
-- and can't be granted yet).
--
--   organization_sites               greenhouse sites of an organization
--   greenhouse_groups.site_id        the site a phase belongs to (optional)
--   greenhouse_phase_entrances       which end of a phase's rows is the entrance
--   greenhouse_row_entrances         per-row exceptions to the phase's entrance
--   organization_settings            currency and measurement units, per org
--   organization_settings_events     append-only history of those settings
--   user_display_preferences         a user's own display units, per org
--
-- Sites build on the existing layout instead of adding a second one: a site
-- groups existing phases (greenhouse_groups of type 'phase'). Rows, sections,
-- zones, plantings and the map are unchanged. Every existing phase starts
-- with no site, which reads as the organization's single greenhouse, so no
-- existing row is copied, moved or rewritten.
--
-- Entrances are compass ends (north, south, east, west). A row's entrance is
-- its own override when set, else its phase's, else unknown. Rows are
-- identified by (group, row number), as plantings, the Crop Planner and the
-- map identify them, so overrides survive rows being regenerated.
--
-- Values are stored in standard units (m, m², L, kg, °C). The unit settings
-- only choose how values are shown: organization defaults, which each user
-- may override for themselves (a null preference follows the organization).
-- An organization with no settings row uses CAD and metric units. Currency is
-- CAD, USD or EUR, set per organization; nothing is converted.
--
-- organization_settings_events records every change of an organization's
-- settings (written by a trigger, so no writer can skip it). It can't be
-- updated, deleted or truncated. Like organization_feature_events (0170) its
-- organization_id has no ON DELETE action: an organization with settings
-- history can't be deleted without deciding what happens to that history.
--
-- Grants: service_role only (select, insert, update, delete; select and
-- insert on the history). anon and authenticated get nothing; RLS is on with
-- no policies.
--
-- Rollback (drops the IPM settings and layout data; nothing else changes):
-- begin;
-- drop table if exists public.user_display_preferences, public.organization_settings_events,
--   public.organization_settings, public.greenhouse_row_entrances, public.greenhouse_phase_entrances;
-- alter table public.greenhouse_groups drop column if exists site_id;
-- drop table if exists public.organization_sites;
-- drop function if exists public.organization_settings_record_event();
-- drop function if exists public.organization_settings_events_append_only();
-- drop function if exists public.greenhouse_entrance_check();
-- drop function if exists public.organization_sites_check();
-- commit;

begin;

-- ── sites ────────────────────────────────────────────────────────────────────
create table if not exists public.organization_sites (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  name             text not null check (char_length(btrim(name)) between 1 and 120),
  status           text not null default 'active' check (status in ('active', 'archived')),
  sort_order       integer not null default 0,
  created_by       uuid null,
  updated_by       uuid null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint organization_sites_id_org_key unique (id, organization_id)
);

create unique index if not exists organization_sites_org_name_key
  on public.organization_sites (organization_id, lower(btrim(name)));

-- The site of a phase. Null: the organization's single greenhouse (every
-- existing phase). The composite key keeps a phase's site in its organization;
-- a site with phases can't be deleted (archive it instead).
alter table public.greenhouse_groups
  add column if not exists site_id uuid null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'greenhouse_groups_site_fkey') then
    alter table public.greenhouse_groups
      add constraint greenhouse_groups_site_fkey
      foreign key (site_id, organization_id) references public.organization_sites (id, organization_id);
  end if;
end $$;

create index if not exists greenhouse_groups_site_idx
  on public.greenhouse_groups (site_id) where site_id is not null;

-- ── entrances ────────────────────────────────────────────────────────────────
create table if not exists public.greenhouse_phase_entrances (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  group_id         uuid not null references public.greenhouse_groups(id) on delete cascade,
  entrance_end     text not null check (entrance_end in ('north', 'south', 'east', 'west')),
  updated_by       uuid null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint greenhouse_phase_entrances_group_key unique (group_id)
);

create table if not exists public.greenhouse_row_entrances (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  group_id         uuid not null references public.greenhouse_groups(id) on delete cascade,
  row_number       integer not null check (row_number >= 1),
  entrance_end     text not null check (entrance_end in ('north', 'south', 'east', 'west')),
  updated_by       uuid null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint greenhouse_row_entrances_group_row_key unique (group_id, row_number)
);

create index if not exists greenhouse_row_entrances_org_idx
  on public.greenhouse_row_entrances (organization_id);

-- An entrance belongs to a phase of its own organization.
create or replace function public.greenhouse_entrance_check()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.greenhouse_groups g
     where g.id = new.group_id and g.organization_id = new.organization_id and g.type = 'phase'
  ) then
    raise exception 'An entrance must be for a phase of its organization' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists greenhouse_phase_entrances_check on public.greenhouse_phase_entrances;
create trigger greenhouse_phase_entrances_check
  before insert or update on public.greenhouse_phase_entrances
  for each row execute function public.greenhouse_entrance_check();

drop trigger if exists greenhouse_row_entrances_check on public.greenhouse_row_entrances;
create trigger greenhouse_row_entrances_check
  before insert or update on public.greenhouse_row_entrances
  for each row execute function public.greenhouse_entrance_check();

-- ── settings ─────────────────────────────────────────────────────────────────
create table if not exists public.organization_settings (
  organization_id   uuid primary key references public.organizations(id) on delete cascade,
  currency          text not null default 'CAD' check (currency in ('CAD', 'USD', 'EUR')),
  length_unit       text not null default 'm'   check (length_unit in ('m', 'ft')),
  area_unit         text not null default 'm2'  check (area_unit in ('m2', 'ft2', 'ha', 'acre')),
  volume_unit       text not null default 'L'   check (volume_unit in ('L', 'US_gal')),
  mass_unit         text not null default 'kg'  check (mass_unit in ('kg', 'lb')),
  temperature_unit  text not null default 'C'   check (temperature_unit in ('C', 'F')),
  updated_by        uuid null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table if not exists public.organization_settings_events (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations(id),
  currency          text not null,
  length_unit       text not null,
  area_unit         text not null,
  volume_unit       text not null,
  mass_unit         text not null,
  temperature_unit  text not null,
  changed_by        uuid null,
  created_at        timestamptz not null default now()
);

create index if not exists organization_settings_events_org_idx
  on public.organization_settings_events (organization_id, created_at desc);

-- Every insert, and every update that changes a setting, is recorded.
create or replace function public.organization_settings_record_event()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE'
     and (new.currency, new.length_unit, new.area_unit, new.volume_unit, new.mass_unit, new.temperature_unit)
         is not distinct from
         (old.currency, old.length_unit, old.area_unit, old.volume_unit, old.mass_unit, old.temperature_unit) then
    return new;
  end if;
  insert into public.organization_settings_events
    (organization_id, currency, length_unit, area_unit, volume_unit, mass_unit, temperature_unit, changed_by)
  values
    (new.organization_id, new.currency, new.length_unit, new.area_unit, new.volume_unit, new.mass_unit, new.temperature_unit, new.updated_by);
  return new;
end;
$$;

drop trigger if exists organization_settings_record_event on public.organization_settings;
create trigger organization_settings_record_event
  after insert or update on public.organization_settings
  for each row execute function public.organization_settings_record_event();

create or replace function public.organization_settings_events_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Settings history can''t be changed or deleted.' using errcode = '42501';
end;
$$;

drop trigger if exists organization_settings_events_no_update on public.organization_settings_events;
create trigger organization_settings_events_no_update
  before update or delete on public.organization_settings_events
  for each row execute function public.organization_settings_events_append_only();

-- prevent_history_truncate() is from 0173.
drop trigger if exists organization_settings_events_no_truncate on public.organization_settings_events;
create trigger organization_settings_events_no_truncate
  before truncate on public.organization_settings_events
  for each statement execute function public.prevent_history_truncate();

create table if not exists public.user_display_preferences (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations(id) on delete cascade,
  user_id           uuid not null,
  length_unit       text null check (length_unit in ('m', 'ft')),
  area_unit         text null check (area_unit in ('m2', 'ft2', 'ha', 'acre')),
  volume_unit       text null check (volume_unit in ('L', 'US_gal')),
  mass_unit         text null check (mass_unit in ('kg', 'lb')),
  temperature_unit  text null check (temperature_unit in ('C', 'F')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint user_display_preferences_org_user_key unique (organization_id, user_id)
);

-- ── grants: server only ──────────────────────────────────────────────────────
alter table public.organization_sites enable row level security;
alter table public.greenhouse_phase_entrances enable row level security;
alter table public.greenhouse_row_entrances enable row level security;
alter table public.organization_settings enable row level security;
alter table public.organization_settings_events enable row level security;
alter table public.user_display_preferences enable row level security;

revoke all on table
  public.organization_sites, public.greenhouse_phase_entrances, public.greenhouse_row_entrances,
  public.organization_settings, public.organization_settings_events, public.user_display_preferences
  from anon, authenticated, public;
revoke all on table
  public.organization_sites, public.greenhouse_phase_entrances, public.greenhouse_row_entrances,
  public.organization_settings, public.organization_settings_events, public.user_display_preferences
  from service_role;

grant select, insert, update, delete on table
  public.organization_sites, public.greenhouse_phase_entrances, public.greenhouse_row_entrances,
  public.organization_settings, public.user_display_preferences
  to service_role;
grant select, insert on table public.organization_settings_events to service_role;

revoke all on function public.greenhouse_entrance_check() from anon, authenticated, public;
revoke all on function public.organization_settings_record_event() from anon, authenticated, public;
revoke all on function public.organization_settings_events_append_only() from anon, authenticated, public;

-- ── end state ────────────────────────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array['organization_sites', 'greenhouse_phase_entrances', 'greenhouse_row_entrances',
                           'organization_settings', 'organization_settings_events', 'user_display_preferences'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '0177 aborted: row level security is off on public.%', t;
    end if;
    if exists (select 1 from pg_policies where schemaname = 'public' and tablename = t) then
      raise exception '0177 aborted: unexpected policy on public.%', t;
    end if;
    if has_table_privilege('anon', ('public.' || t)::regclass, 'select, insert, update, delete, truncate')
       or has_table_privilege('authenticated', ('public.' || t)::regclass, 'select, insert, update, delete, truncate') then
      raise exception '0177 aborted: a customer role can reach public.%', t;
    end if;
  end loop;
  if has_table_privilege('service_role', 'public.organization_settings_events', 'update, delete, truncate') then
    raise exception '0177 aborted: service_role can change settings history';
  end if;
end $$;

commit;
