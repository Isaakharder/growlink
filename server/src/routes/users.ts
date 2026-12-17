import { Router, Request, Response } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requirePermission } from "../middleware/requirePermission";
import { featurePermissionLock } from "../lib/featureAccess";
import {
  type Actor,
  type TargetMembership,
  canManageMembership,
  checkRoleChange,
  isMemberRole,
  isPlainObject,
  mergePermissions,
  samePermissions
} from "../lib/membershipPolicy";

type MembershipRow = {
  id: string;
  user_id: string;
  role: string;
  position: string | null;
  permissions: unknown;
  created_at: string;
};

const usersRouter = Router();

// requirePermission("admin:invite_users") short-circuits for owner/admin,
// then checks permissions["admin:invite_users"] === true for members.
// Reusing the same gate as invite management — user managers need the same access.
const canManageUsers = requirePermission("admin:invite_users");

// GET /api/users — list all members in the current organization
usersRouter.get("/users", canManageUsers, async (req: Request, res: Response) => {
  const { organizationId } = req;

  const { data: memberships, error: membershipError } = await supabase
    .from("memberships")
    .select("id, user_id, role, position, permissions, created_at")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true });

  if (membershipError) {
    return sendSafeError(res, 500, "Failed to load users.", "Users fetch error:", membershipError);
  }

  if (!memberships || memberships.length === 0) {
    return res.json({ users: [] });
  }

  // Fetch auth user data (email, display name) for each member individually.
  // Org membership lists are small so N calls is acceptable and avoids leaking
  // other orgs' user data that listUsers() would include.
  const authResults = await Promise.all(
    (memberships as MembershipRow[]).map(async (m) => {
      const { data } = await supabase.auth.admin.getUserById(m.user_id);
      return {
        userId: m.user_id,
        email: data.user?.email ?? null,
        displayName:
          typeof data.user?.user_metadata?.full_name === "string" &&
          data.user.user_metadata.full_name.trim()
            ? data.user.user_metadata.full_name.trim()
            : null,
      };
    })
  );

  const authMap = new Map(authResults.map((r) => [r.userId, r]));

  const users = (memberships as MembershipRow[]).map((m) => {
    const auth = authMap.get(m.user_id);
    return {
      membershipId: m.id,
      userId: m.user_id,
      email: auth?.email ?? null,
      displayName: auth?.displayName ?? null,
      role: m.role,
      position: m.position ?? null,
      permissions: isPlainObject(m.permissions) ? m.permissions : {},
      createdAt: m.created_at,
    };
  });

  return res.json({ users });
});

// Loads the requester's own role. requirePermission has already let them in
// (owner/admin, or a member holding admin:invite_users).
async function loadActor(req: Request): Promise<Actor | null> {
  const { data, error } = await supabase
    .from("memberships")
    .select("role")
    .eq("user_id", req.userId)
    .eq("organization_id", req.organizationId)
    .maybeSingle();
  if (error || !data) return null;
  const role = (data as { role: unknown }).role;
  return isMemberRole(role) ? { userId: req.userId as string, role } : null;
}

// PATCH /api/users/:membershipId — update role, position, or permissions.
// Role and permission rules live in lib/membershipPolicy.ts.
usersRouter.patch("/users/:membershipId", canManageUsers, async (req: Request, res: Response) => {
  const { organizationId } = req;
  const membershipId = req.params.membershipId as string;
  const body = (isPlainObject(req.body) ? req.body : {}) as Record<string, unknown>;

  const actor = await loadActor(req);
  if (!actor) {
    return res.status(403).json({ message: "You do not have permission to access this resource." });
  }

  const { data: membership, error: fetchError } = await supabase
    .from("memberships")
    .select("id, user_id, role, permissions")
    .eq("id", membershipId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (fetchError) {
    return sendSafeError(res, 500, "Failed to load membership.", "Users PATCH fetch error:", fetchError);
  }
  if (!membership) {
    return res.status(404).json({ message: "User not found in this organization." });
  }

  const mem = membership as { id: string; user_id: string; role: string; permissions: unknown };
  if (!isMemberRole(mem.role)) {
    return res.status(409).json({ message: "This membership has an unexpected role and can't be edited here." });
  }
  const storedPermissions = isPlainObject(mem.permissions) ? mem.permissions : {};
  const target: TargetMembership = { userId: mem.user_id, role: mem.role, permissions: storedPermissions };

  const manage = canManageMembership(actor, target);
  if (!manage.ok) return res.status(manage.status).json({ message: manage.message, code: manage.code });

  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };

  if ("role" in body) {
    if (!isMemberRole(body.role)) {
      return res.status(400).json({ message: "role must be owner, admin, or member." });
    }
    const roleCheck = checkRoleChange(actor, target, body.role);
    if (!roleCheck.ok) return res.status(roleCheck.status).json({ message: roleCheck.message, code: roleCheck.code });
    if (body.role !== target.role) updates.role = body.role;
  }

  if ("position" in body) {
    updates.position =
      typeof body.position === "string" && body.position.trim()
        ? body.position.trim()
        : null;
  }

  if ("permissions" in body) {
    const merged = mergePermissions(actor, storedPermissions, body.permissions, await featurePermissionLock(req));
    if (!merged.ok) return res.status(merged.status).json({ message: merged.message, code: merged.code });
    if (actor.userId === target.userId && !samePermissions(merged.value, storedPermissions)) {
      return res.status(403).json({ message: "You can't change your own permissions.", code: "self_change" });
    }
    updates.permissions = merged.value;
  }

  const { data, error: updateError } = await supabase
    .from("memberships")
    .update(updates)
    .eq("id", membershipId)
    .eq("organization_id", organizationId)
    .select("id, user_id, role, position, permissions, created_at")
    .single();

  if (updateError) {
    return sendSafeError(res, 500, "Failed to update user.", "Users PATCH update error:", updateError);
  }

  return res.json({ membership: data });
});

// POST /api/users/:membershipId/transfer-ownership — the only way to make
// someone an owner. Owner only; the previous owner becomes an admin. Body
// must carry { confirm: true } so it can't happen as a side effect of an edit.
usersRouter.post("/users/:membershipId/transfer-ownership", canManageUsers, async (req: Request, res: Response) => {
  const { organizationId } = req;
  const membershipId = req.params.membershipId as string;
  const body = (isPlainObject(req.body) ? req.body : {}) as Record<string, unknown>;

  if (body.confirm !== true) {
    return res.status(400).json({ message: "Confirm the ownership transfer to continue." });
  }

  const actor = await loadActor(req);
  if (!actor || actor.role !== "owner") {
    return res.status(403).json({ message: "Only the organization owner can transfer ownership.", code: "owner_required" });
  }

  const { data, error } = await supabase.rpc("transfer_organization_ownership", {
    p_organization_id: organizationId,
    p_from_user_id: actor.userId,
    p_to_membership_id: membershipId
  });

  if (error) {
    const known: Record<string, number> = {
      "Only the organization owner can transfer ownership.": 403,
      "User not found in this organization.": 404,
      "You already own this organization.": 400,
      "This user is already an owner.": 409
    };
    const status = known[error.message];
    if (status) return res.status(status).json({ message: error.message });
    return sendSafeError(res, 500, "Failed to transfer ownership.", "Users transfer-ownership error:", error);
  }

  console.log("[users:transfer-ownership] org=%s from=%s to-membership=%s", organizationId, actor.userId, membershipId);
  return res.json({ transfer: data });
});

// DELETE /api/users/:membershipId — remove a member from the organization
usersRouter.delete("/users/:membershipId", canManageUsers, async (req: Request, res: Response) => {
  const { organizationId, userId: requestingUserId } = req;
  const membershipId = req.params.membershipId as string;

  const { data: membership, error: fetchError } = await supabase
    .from("memberships")
    .select("id, user_id, role")
    .eq("id", membershipId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (fetchError) {
    return sendSafeError(res, 500, "Failed to load membership.", "Users DELETE fetch error:", fetchError);
  }
  if (!membership) {
    return res.status(404).json({ message: "User not found in this organization." });
  }

  const mem = membership as { id: string; user_id: string; role: string };

  const actor = await loadActor(req);
  if (!actor) {
    return res.status(403).json({ message: "You do not have permission to access this resource." });
  }
  if (isMemberRole(mem.role)) {
    const manage = canManageMembership(actor, { userId: mem.user_id, role: mem.role, permissions: {} });
    if (!manage.ok) return res.status(manage.status).json({ message: manage.message, code: manage.code });
  }

  // Self-removal: blocked server-side regardless of frontend behaviour.
  if (mem.user_id === requestingUserId) {
    return res.status(403).json({ message: "You cannot remove yourself from the organization." });
  }

  // Last-owner protection: block deleting the only remaining owner.
  if (mem.role === "owner") {
    const { count, error: countError } = await supabase
      .from("memberships")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .eq("role", "owner");
    if (countError) {
      return sendSafeError(res, 500, "Failed to verify owner count.", "Users owner count error:", countError);
    }
    if ((count ?? 0) <= 1) {
      return res.status(409).json({ message: "Cannot remove the last owner of the organization." });
    }
  }

  const { error: deleteError } = await supabase
    .from("memberships")
    .delete()
    .eq("id", membershipId)
    .eq("organization_id", organizationId);

  if (deleteError) {
    return sendSafeError(res, 500, "Failed to remove user.", "Users DELETE error:", deleteError);
  }

  return res.json({ success: true });
});

export { usersRouter };
