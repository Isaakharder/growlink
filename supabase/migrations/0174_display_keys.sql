-- Migration 0174: Display keys and the quality display summary.
--
-- A display key lets one TV display read one organization's display data
-- through the GrowLink server (GET /api/display/quality-summary), instead of
-- reading tables directly. A key:
--   - belongs to exactly one organization and carries explicit scopes
--     (only 'quality-summary:read' exists);
--   - is stored only as a SHA-256 hash (the raw key is shown once, when a
--     GrowLink platform administrator creates it), with a short prefix kept
--     for recognising it in lists;
--   - can be revoked; rotating = create a new key, then revoke the old one.
-- Display keys grant no other API access.
--
-- quality_display_summary(org, from, to) returns, for checks whose
-- checked_at falls in [from, to) (UTC dates), each quality employee's name
-- and their summed stems checked and issues, for employees with at least one
-- stem checked. Nothing else (no ids, notes, rows or other employees).
--
-- Only the server (service role) can use either. Safe to re-run. Rollback:
--   drop function if exists public.quality_display_summary(uuid, date, date);
--   drop table if exists public.organization_display_keys;

create table if not exists public.organization_display_keys (
  id               uuid        primary key default gen_random_uuid(),
  organization_id  uuid        not null references public.organizations(id) on delete cascade,
  label            text        not null check (length(btrim(label)) between 1 and 100),
  key_hash         text        not null unique,
  key_prefix       text        not null,
  scopes           text[]      not null default array['quality-summary:read']::text[]
                               check (cardinality(scopes) > 0 and scopes <@ array['quality-summary:read']::text[]),
  status           text        not null default 'active' check (status in ('active', 'revoked')),
  created_by       uuid        references auth.users(id) on delete set null,
  created_at       timestamptz not null default now(),
  last_used_at     timestamptz,
  revoked_at       timestamptz,
  revoked_by       uuid        references auth.users(id) on delete set null,
  check ((status = 'revoked') = (revoked_at is not null))
);

create index if not exists organization_display_keys_organization_id_idx
  on public.organization_display_keys (organization_id);

alter table public.organization_display_keys enable row level security;

revoke all on table public.organization_display_keys from public, anon, authenticated;
grant select, insert, update, delete on table public.organization_display_keys to service_role;

create or replace function public.quality_display_summary(
  p_organization_id uuid,
  p_from            date,
  p_to              date
)
returns table (employee_name text, stems_checked bigint, total_issues bigint)
language sql
stable
security invoker
set search_path = public
as $$
  select e.name, sum(c.stems_checked)::bigint, sum(c.total_issues)::bigint
    from public.quality_checks c
    join public.quality_employees e
      on e.id = c.employee_id
     and e.organization_id = c.organization_id
   where c.organization_id = p_organization_id
     and c.checked_at >= (p_from::timestamp at time zone 'UTC')
     and c.checked_at <  (p_to::timestamp at time zone 'UTC')
     and e.name is not null
   group by e.id, e.name
  having sum(c.stems_checked) > 0
   order by e.name;
$$;

revoke all on function public.quality_display_summary(uuid, date, date) from public, anon, authenticated;
grant execute on function public.quality_display_summary(uuid, date, date) to service_role;
