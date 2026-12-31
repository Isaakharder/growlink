-- 0183: Pest Control chemicals are deactivated, never deleted.
--
-- Until now DELETE /pest/chemicals/:id removed a chemical permanently: open
-- jobs blocked it, but completed spray records (which keep the chemical's id
-- and a snapshot, without a foreign key) and job mixes were left pointing at
-- an id that no longer existed. From here on:
--
--   * A chemical can't be deleted or truncated, by anyone, at the database
--     level (trigger), and the server can no longer DELETE or TRUNCATE the
--     table. Its id, stock, spray records, jobs and mixes are kept as they are.
--   * A chemical is deactivated or reactivated only through
--     pest_chemical_set_active, which records who, when and why in the
--     append-only pest_chemical_status_events. Editing a chemical can't
--     change its status; a new chemical always starts active.
--   * Deactivation is refused while an open job (pending or in progress) uses
--     the chemical, so an open job is never disrupted.
--   * An inactive chemical can't be put on a new job, moved onto an existing
--     job, or used by a cancelled job that is reopened (trigger on
--     pest_control_todos). Completed jobs, records, mixes and stock are not
--     touched; stock stays as it was and comes back with reactivation.
--
-- Nothing is deactivated by this migration. Existing rows are not changed.
--
-- pest_chemicals keeps its access model (customers hold nothing since 0173;
-- the server reads and writes); only DELETE and TRUNCATE are taken from the
-- server. The only code that deleted chemicals was that route.
-- pest_chemical_status_events follows the 0179–0182 model: RLS on, no
-- policies, customers hold nothing, service_role may only SELECT.
--
-- Rollback (restores permanent deletion; only if this must be undone):
--   drop trigger pest_control_todos_chemical_active on public.pest_control_todos;
--   drop trigger pest_chemicals_guard on public.pest_chemicals;
--   drop trigger pest_chemicals_no_truncate on public.pest_chemicals;
--   grant delete, truncate on table public.pest_chemicals to service_role;
--   drop function public.pest_chemical_set_active(uuid, uuid, boolean, text, uuid, text);
-- (pest_chemical_status_events and its history are kept.)

begin;

-- ── history ──────────────────────────────────────────────────────────────────

-- Lets history rows (and later links) require the chemical's own organization.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'pest_chemicals_id_org_key') then
    alter table public.pest_chemicals add constraint pest_chemicals_id_org_key unique (id, organization_id);
  end if;
end $$;

create table if not exists public.pest_chemical_status_events (
  id               uuid primary key default gen_random_uuid(),
  seq              bigint generated always as identity,
  organization_id  uuid not null references public.organizations(id) on delete restrict,
  chemical_id      uuid not null,
  action           text not null check (action in ('deactivated', 'reactivated')),
  reason           text not null check (char_length(btrim(reason)) between 3 and 500),
  actor_user_id    uuid not null,
  actor_name       text not null check (char_length(actor_name) between 1 and 200),
  created_at       timestamptz not null default clock_timestamp(),
  constraint pest_chemical_status_events_chemical_fkey foreign key (chemical_id, organization_id)
    references public.pest_chemicals (id, organization_id) on delete restrict
);
create index if not exists pest_chemical_status_events_chemical_idx
  on public.pest_chemical_status_events (organization_id, chemical_id, seq);

alter table public.pest_chemical_status_events enable row level security;
revoke all on table public.pest_chemical_status_events from public, anon, authenticated, service_role;
grant select on table public.pest_chemical_status_events to service_role;

create or replace function public.pest_chemical_status_events_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'Chemical status history can''t be changed or deleted.' using errcode = '42501';
end;
$$;
drop trigger if exists pest_chemical_status_events_no_update on public.pest_chemical_status_events;
create trigger pest_chemical_status_events_no_update before update or delete on public.pest_chemical_status_events
  for each row execute function public.pest_chemical_status_events_guard();
drop trigger if exists pest_chemical_status_events_no_truncate on public.pest_chemical_status_events;
create trigger pest_chemical_status_events_no_truncate before truncate on public.pest_chemical_status_events
  for each statement execute function public.prevent_history_truncate();

-- ── chemicals: no deletes, status only through pest_chemical_set_active ─────

create or replace function public.pest_chemicals_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Chemicals can''t be deleted. Deactivate it instead.' using errcode = 'GL409';
  end if;
  if tg_op = 'INSERT' then
    if not new.active then
      raise exception 'A new chemical starts active.' using errcode = 'GL422';
    end if;
    return new;
  end if;
  if new.id is distinct from old.id or new.organization_id is distinct from old.organization_id then
    raise exception 'A chemical''s id and organization can''t be changed.' using errcode = '42501';
  end if;
  if new.active is distinct from old.active
     and coalesce(current_setting('growlink.pest_chemical_status_change', true), '') <> 'on' then
    raise exception 'Use Deactivate or Reactivate to change a chemical''s status.' using errcode = 'GL422';
  end if;
  return new;
end;
$$;
drop trigger if exists pest_chemicals_guard on public.pest_chemicals;
create trigger pest_chemicals_guard before insert or update or delete on public.pest_chemicals
  for each row execute function public.pest_chemicals_guard();
drop trigger if exists pest_chemicals_no_truncate on public.pest_chemicals;
create trigger pest_chemicals_no_truncate before truncate on public.pest_chemicals
  for each statement execute function public.prevent_history_truncate();

revoke delete, truncate on table public.pest_chemicals from public, anon, authenticated, service_role;

-- ── open jobs only use active chemicals ──────────────────────────────────────

-- Runs when a job is created, its chemical changes, or it becomes open again
-- (for example a cancelled job set back to in progress). It locks the
-- chemical (FOR SHARE) so it can't be deactivated at the same moment;
-- pest_chemical_set_active locks it FOR UPDATE before looking for open jobs.
create or replace function public.pest_control_todos_chemical_active()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_active boolean;
begin
  if new.chemical_id is null or new.status not in ('pending', 'in_progress') then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.chemical_id is not distinct from old.chemical_id
     and old.status in ('pending', 'in_progress') then
    return new;
  end if;
  select c.active into v_active
    from public.pest_chemicals c
   where c.id = new.chemical_id and c.organization_id = new.organization_id
   for share;
  if not found then
    raise exception 'Chemical not found' using errcode = 'GL404';
  end if;
  if not v_active then
    raise exception 'This chemical is inactive. Reactivate it in Pest Control Inventory to use it on a job.' using errcode = 'GL422';
  end if;
  return new;
end;
$$;
drop trigger if exists pest_control_todos_chemical_active on public.pest_control_todos;
create trigger pest_control_todos_chemical_active before insert or update of chemical_id, status on public.pest_control_todos
  for each row execute function public.pest_control_todos_chemical_active();

-- ── writer ───────────────────────────────────────────────────────────────────

-- Deactivates (p_active false) or reactivates a chemical with a reason, and
-- records it with the person's id and name (as shown at the time). Returns
-- the chemical's row.
create or replace function public.pest_chemical_set_active(p_org uuid, p_chemical uuid, p_active boolean,
                                                           p_reason text, p_user uuid, p_actor_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.pest_chemicals;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if p_org is null or p_chemical is null or p_active is null or p_user is null then
    raise exception 'Missing organization, chemical, status or user' using errcode = 'GL422';
  end if;
  if char_length(v_reason) < 3 then
    raise exception 'Give a reason (at least 3 characters).' using errcode = 'GL422';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'The reason can be at most 500 characters.' using errcode = 'GL422';
  end if;

  select * into c from public.pest_chemicals
   where id = p_chemical and organization_id = p_org
   for update;
  if not found then
    raise exception 'Chemical not found' using errcode = 'GL404';
  end if;
  if c.active = p_active then
    raise exception '%', case when p_active then 'This chemical is already active.' else 'This chemical is already inactive.' end
      using errcode = 'GL409';
  end if;
  if not p_active and exists (
    select 1 from public.pest_control_todos t
     where t.organization_id = p_org and t.chemical_id = p_chemical and t.status in ('pending', 'in_progress')
  ) then
    raise exception 'This chemical is on an open job. Complete or cancel the job before deactivating it.' using errcode = 'GL409';
  end if;

  perform set_config('growlink.pest_chemical_status_change', 'on', true);
  update public.pest_chemicals
     set active = p_active, updated_at = now()
   where id = p_chemical and organization_id = p_org
  returning * into c;
  perform set_config('growlink.pest_chemical_status_change', 'off', true);

  insert into public.pest_chemical_status_events (organization_id, chemical_id, action, reason, actor_user_id, actor_name)
  values (p_org, p_chemical, case when p_active then 'reactivated' else 'deactivated' end, v_reason, p_user,
          left(coalesce(nullif(btrim(p_actor_name), ''), 'Unknown'), 200));

  return to_jsonb(c);
end;
$$;

revoke all on function public.pest_chemical_set_active(uuid, uuid, boolean, text, uuid, text) from public, anon, authenticated;
revoke all on function public.pest_chemicals_guard() from public, anon, authenticated;
revoke all on function public.pest_chemical_status_events_guard() from public, anon, authenticated;
revoke all on function public.pest_control_todos_chemical_active() from public, anon, authenticated;
grant execute on function public.pest_chemical_set_active(uuid, uuid, boolean, text, uuid, text) to service_role;

-- ── end state ────────────────────────────────────────────────────────────────
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.pest_chemical_status_events'::regclass) then
    raise exception '0183 aborted: row level security is off on pest_chemical_status_events';
  end if;
  if exists (select 1 from pg_policy where polrelid = 'public.pest_chemical_status_events'::regclass) then
    raise exception '0183 aborted: unexpected policy on pest_chemical_status_events';
  end if;
  if has_table_privilege('anon', 'public.pest_chemical_status_events', 'select, insert, update, delete, truncate, references, trigger')
     or has_table_privilege('authenticated', 'public.pest_chemical_status_events', 'select, insert, update, delete, truncate, references, trigger') then
    raise exception '0183 aborted: a customer role can reach pest_chemical_status_events';
  end if;
  if has_table_privilege('service_role', 'public.pest_chemical_status_events', 'insert, update, delete, truncate, references, trigger') then
    raise exception '0183 aborted: service_role can write pest_chemical_status_events directly';
  end if;
  if has_table_privilege('service_role', 'public.pest_chemicals', 'delete')
     or has_table_privilege('service_role', 'public.pest_chemicals', 'truncate') then
    raise exception '0183 aborted: service_role can still delete or truncate pest_chemicals';
  end if;
  if has_table_privilege('anon', 'public.pest_chemicals', 'insert, update, delete, truncate')
     or has_table_privilege('authenticated', 'public.pest_chemicals', 'insert, update, delete, truncate') then
    raise exception '0183 aborted: a customer role can write pest_chemicals';
  end if;
  if not (has_table_privilege('service_role', 'public.pest_chemicals', 'select')
          and has_table_privilege('service_role', 'public.pest_chemicals', 'insert')
          and has_table_privilege('service_role', 'public.pest_chemicals', 'update')) then
    raise exception '0183 aborted: the server lost its read or write access to pest_chemicals';
  end if;
  if (select count(*) from pg_trigger
       where not tgisinternal and tgenabled <> 'D'
         and ((tgrelid = 'public.pest_chemicals'::regclass and tgname in ('pest_chemicals_guard', 'pest_chemicals_no_truncate'))
           or (tgrelid = 'public.pest_chemical_status_events'::regclass
               and tgname in ('pest_chemical_status_events_no_update', 'pest_chemical_status_events_no_truncate'))
           or (tgrelid = 'public.pest_control_todos'::regclass and tgname = 'pest_control_todos_chemical_active'))) <> 5 then
    raise exception '0183 aborted: a protection trigger is missing or disabled';
  end if;
  if has_function_privilege('anon', 'public.pest_chemical_set_active(uuid, uuid, boolean, text, uuid, text)', 'execute')
     or has_function_privilege('authenticated', 'public.pest_chemical_set_active(uuid, uuid, boolean, text, uuid, text)', 'execute') then
    raise exception '0183 aborted: a customer role can run pest_chemical_set_active';
  end if;
end $$;

commit;
