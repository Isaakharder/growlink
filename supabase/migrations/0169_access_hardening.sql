-- Migration 0169: access hardening before per-organization feature access.
--
-- 1. food_safety_h1_logs becomes server-only.
--    0046 granted anon and authenticated full rights on it, and its RLS
--    policies only check organization membership, so any member could read,
--    edit or delete these legacy logs directly through Supabase with no Food
--    Safety permission and no way for a future feature toggle to stop it.
--    Nothing in the app reads or writes the table any more. The other
--    food_safety_* tables already have no anon/authenticated grants.
--
-- 2. memberships and organizations: customers keep SELECT only.
--    0017/0016 granted anon and authenticated ALL. RLS (0019) already allows
--    only "select your own membership / your own organization", but TRUNCATE
--    is not subject to RLS. The browser only ever reads these tables; every
--    write goes through the Express server (service_role). This makes the
--    grants match the policies.
--
-- 3. transfer_organization_ownership(): the one way to make someone an
--    owner. It swaps roles in one transaction (new owner, previous owner
--    becomes admin), so an organization is never left with zero owners or
--    with a half-finished transfer. Callable by the server only.
--
-- No rows are changed. RLS policies are unchanged. One transaction; safe to
-- re-run. Rollback at the bottom.

begin;

-- 1. food_safety_h1_logs ----------------------------------------------------
revoke all on table public.food_safety_h1_logs from anon, authenticated, public;
grant select, insert, update, delete on table public.food_safety_h1_logs to service_role;
alter table public.food_safety_h1_logs enable row level security;

-- 2. memberships / organizations --------------------------------------------
revoke all on table public.memberships from anon;
revoke all on table public.organizations from anon;
revoke insert, update, delete, truncate, trigger, references on table public.memberships from authenticated;
revoke insert, update, delete, truncate, trigger, references on table public.organizations from authenticated;
grant select on table public.memberships to authenticated;
grant select on table public.organizations to authenticated;
grant select, insert, update, delete on table public.memberships to service_role;
grant select, insert, update, delete on table public.organizations to service_role;
alter table public.memberships enable row level security;
alter table public.organizations enable row level security;

-- 3. ownership transfer -----------------------------------------------------
create or replace function public.transfer_organization_ownership(
  p_organization_id uuid,
  p_from_user_id uuid,
  p_to_membership_id uuid
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_from public.memberships%rowtype;
  v_to   public.memberships%rowtype;
begin
  select * into v_from from public.memberships
   where organization_id = p_organization_id and user_id = p_from_user_id
   for update;
  if not found or v_from.role <> 'owner' then
    raise exception 'Only the organization owner can transfer ownership.' using errcode = 'P0001', hint = 'not_owner';
  end if;

  select * into v_to from public.memberships
   where id = p_to_membership_id and organization_id = p_organization_id
   for update;
  if not found then
    raise exception 'User not found in this organization.' using errcode = 'P0001', hint = 'target_not_found';
  end if;
  if v_to.id = v_from.id then
    raise exception 'You already own this organization.' using errcode = 'P0001', hint = 'self';
  end if;
  if v_to.role = 'owner' then
    raise exception 'This user is already an owner.' using errcode = 'P0001', hint = 'already_owner';
  end if;

  update public.memberships set role = 'owner', updated_at = now() where id = v_to.id;
  update public.memberships set role = 'admin', updated_at = now() where id = v_from.id;

  return jsonb_build_object(
    'newOwnerMembershipId', v_to.id,
    'newOwnerUserId', v_to.user_id,
    'previousOwnerMembershipId', v_from.id,
    'previousOwnerRole', 'admin'
  );
end;
$$;

revoke all on function public.transfer_organization_ownership(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.transfer_organization_ownership(uuid, uuid, uuid) to service_role;

commit;

-- Rollback (restores the previous grants and removes the function):
-- begin;
-- grant all on table public.food_safety_h1_logs to anon, authenticated;
-- grant all on table public.memberships to anon, authenticated;
-- grant all on table public.organizations to anon, authenticated;
-- drop function if exists public.transfer_organization_ownership(uuid, uuid, uuid);
-- commit;
