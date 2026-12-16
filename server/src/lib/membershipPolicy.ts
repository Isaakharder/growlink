// Who may change whose role and permissions inside a customer organization.
//
//   owner   may make a member an admin or an admin a member, may grant
//           owner-only keys (admin:invite_users), and may transfer ownership
//           (a separate action: see transfer_organization_ownership, 0169).
//   admin / member with admin:invite_users
//           may manage members only: position and ordinary permissions.
//           They can't touch an owner's or admin's membership, can't change
//           roles, and can't grant or remove owner-only keys.
//   nobody  changes their own role or permissions, and nobody makes someone
//           an owner except through ownership transfer.
//
// Pure functions: routes load the rows and pass them in.
import { isKnownPermissionKey, OWNER_ONLY_PERMISSION_KEYS } from "../config/permissionCatalog";

export type MemberRole = "owner" | "admin" | "member";
export const MEMBER_ROLES: readonly MemberRole[] = ["owner", "admin", "member"];

export type Actor = { userId: string; role: MemberRole };
export type TargetMembership = { userId: string; role: MemberRole; permissions: Record<string, unknown> };

export type PolicyDenial = { ok: false; status: 400 | 403; message: string; code: string };
export type PolicyCheck = { ok: true } | PolicyDenial;
export type PermissionMerge = { ok: true; value: Record<string, unknown> } | PolicyDenial;

// Extra rule a caller can supply: a key the actor may not change for a
// reason other than role (e.g. its feature isn't enabled for the org).
// Return a denial message to lock the key, or null to allow it.
export type KeyLock = (key: string) => { message: string; code: string } | null;

const deny = (status: 400 | 403, code: string, message: string): PolicyDenial => ({ ok: false, status, code, message });

export function isMemberRole(value: unknown): value is MemberRole {
  return typeof value === "string" && (MEMBER_ROLES as readonly string[]).includes(value);
}

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

/** May the actor edit or remove this membership at all? */
export function canManageMembership(actor: Actor, target: TargetMembership): PolicyCheck {
  if (actor.role === "owner") return { ok: true };
  if (target.role === "owner" || target.role === "admin") {
    return deny(403, "owner_required", "Only the organization owner can change or remove an owner or admin.");
  }
  return { ok: true };
}

/** May the actor change the target's role to newRole? (Same role = no change, always fine.) */
export function checkRoleChange(actor: Actor, target: TargetMembership, newRole: MemberRole): PolicyCheck {
  if (newRole === target.role) return { ok: true };
  if (newRole === "owner" || target.role === "owner") {
    return deny(400, "use_ownership_transfer", "Ownership can only change through Transfer ownership.");
  }
  if (actor.userId === target.userId) {
    return deny(403, "self_change", "You can't change your own role.");
  }
  if (actor.role !== "owner") {
    return deny(403, "owner_required", "Only the organization owner can grant or remove admin access.");
  }
  return { ok: true };
}

/**
 * Validates a permissions object sent by a client and merges it with what is
 * stored. The client sends the full set it shows (true keys only; a missing
 * key means "off"), so:
 *   - unknown keys or non-boolean values are refused (400);
 *   - keys the actor may change are replaced by what was sent;
 *   - keys the actor may NOT change (owner-only keys for non-owners, or keys
 *     locked by `lock`) keep their stored value when the request leaves them
 *     out, and are refused (403) when the request tries to change them;
 *   - stored keys outside the catalog are kept untouched.
 * Returns the permissions object to store (true values only, plus any
 * preserved non-catalog entries).
 */
export function mergePermissions(
  actor: Actor,
  stored: Record<string, unknown>,
  incoming: unknown,
  lock: KeyLock = () => null
): PermissionMerge {
  if (!isPlainObject(incoming)) {
    return deny(400, "invalid_permissions", "permissions must be an object.");
  }

  for (const [key, value] of Object.entries(incoming)) {
    if (!isKnownPermissionKey(key)) {
      return deny(400, "unknown_permission", `Unknown permission: ${key}`);
    }
    if (typeof value !== "boolean") {
      return deny(400, "invalid_permissions", `Permission ${key} must be true or false.`);
    }
  }

  const lockFor = (key: string): { message: string; code: string } | null => {
    if (OWNER_ONLY_PERMISSION_KEYS.has(key) && actor.role !== "owner") {
      return { code: "owner_required", message: "Only the organization owner can grant or remove Invite Users." };
    }
    return lock(key);
  };

  const result: Record<string, unknown> = {};

  // Preserve stored entries outside the catalog verbatim.
  for (const [key, value] of Object.entries(stored)) {
    if (!isKnownPermissionKey(key)) result[key] = value;
  }

  const keys = new Set<string>([...Object.keys(stored), ...Object.keys(incoming)].filter(isKnownPermissionKey));
  for (const key of keys) {
    const storedOn = stored[key] === true;
    const sent = key in incoming;
    const wantOn = incoming[key] === true;
    const locked = lockFor(key);

    if (locked) {
      if (sent && wantOn !== storedOn) return deny(403, locked.code, locked.message);
      if (storedOn) result[key] = true;
      continue;
    }
    if (wantOn) result[key] = true;
  }

  return { ok: true, value: result };
}

/** True when two permission objects switch on the same keys. */
export function samePermissions(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const on = (o: Record<string, unknown>) => Object.keys(o).filter((k) => o[k] === true).sort().join(",");
  return on(a) === on(b);
}
