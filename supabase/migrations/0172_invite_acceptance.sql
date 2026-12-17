-- Migration 0172: Accept an organization invite in one transaction.
--
-- public.accept_organization_invite(token_hash, user_id, user_email) marks the
-- invite accepted and creates the member's membership together, or does
-- neither. The server calls it only after verifying, with Supabase Auth, that
-- the caller is signed in as user_id and that user_email is that account's
-- confirmed email address; this function then requires the invite to be
-- addressed to that same email.
--
--   - The invite row is locked, so two concurrent acceptances of the same
--     invite cannot both succeed; an accepted invite cannot be used again.
--   - Expired invites, invites for another email address, and users who
--     already belong to an organization are refused, and nothing changes.
--   - organization_invites.accepted_by records which account accepted.
--
-- Errors are raised with a stable message ('invite_not_found',
-- 'invite_already_accepted', 'invite_expired', 'invite_email_mismatch',
-- 'already_member') that the server maps to a response.
--
-- Only the server (service role) may call it.
--
-- Additive and safe to re-run. Rollback:
--   drop function if exists public.accept_organization_invite(text, uuid, text);
--   alter table public.organization_invites drop column if exists accepted_by;

alter table public.organization_invites
  add column if not exists accepted_by uuid references auth.users(id) on delete set null;

create or replace function public.accept_organization_invite(
  p_token_hash text,
  p_user_id    uuid,
  p_user_email text
)
returns table (invite_id uuid, organization_id uuid, membership_id uuid)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_invite     public.organization_invites%rowtype;
  v_membership uuid;
begin
  if p_token_hash is null or p_user_id is null or p_user_email is null then
    raise exception 'invite_not_found';
  end if;

  select * into v_invite
    from public.organization_invites
   where token_hash = p_token_hash
   for update;

  if not found then
    raise exception 'invite_not_found';
  end if;
  if v_invite.accepted_at is not null then
    raise exception 'invite_already_accepted';
  end if;
  if v_invite.expires_at <= now() then
    raise exception 'invite_expired';
  end if;
  if lower(btrim(v_invite.email)) <> lower(btrim(p_user_email)) then
    raise exception 'invite_email_mismatch';
  end if;
  if exists (select 1 from public.memberships m where m.user_id = p_user_id) then
    raise exception 'already_member';
  end if;

  insert into public.memberships (organization_id, user_id, role, position, permissions)
  values (
    v_invite.organization_id,
    p_user_id,
    'member',
    v_invite.position,
    case when jsonb_typeof(v_invite.permissions) = 'object' then v_invite.permissions else '{}'::jsonb end
  )
  returning id into v_membership;

  update public.organization_invites
     set accepted_at = now(),
         accepted_by = p_user_id,
         updated_at  = now()
   where id = v_invite.id;

  return query select v_invite.id, v_invite.organization_id, v_membership;
exception
  when unique_violation then
    -- A concurrent acceptance created this user's membership first.
    raise exception 'already_member';
end;
$$;

revoke all on function public.accept_organization_invite(text, uuid, text) from public, anon, authenticated;
grant execute on function public.accept_organization_invite(text, uuid, text) to service_role;
