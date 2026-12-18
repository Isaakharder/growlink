// GrowLink Owner and platform staff permissions (A3a, migration 0178).
//
// Platform permissions cover GrowLink's own central libraries (the chemical
// and biological catalog). They are unrelated to organization roles: an
// organization's owner or admin, and any organization permission key, grant
// none of them. Nothing here reads memberships.
//
// GrowLink Owner is the user (or users) named by PLATFORM_OWNER_USER_IDS. It is
// never stored in the database and can't be granted. There is deliberately no
// fallback to ADMIN_USER_IDS: if the setting is missing or holds anything but
// user ids, every /api/platform route fails closed (503). Existing platform
// admin routes (requireAdminUser, ADMIN_USER_IDS) are unaffected either way.
//
// The list below must match public.platform_permissions (0178); a test checks.

export type PlatformPermissionKey =
  | "catalog:view_drafts"
  | "catalog:edit_drafts"
  | "catalog:publish"
  | "catalog:archive"
  | "catalog:review_requests"
  | "catalog:manage_directory";

export type PlatformPermission = {
  key: PlatformPermissionKey;
  name: string;
  description: string;
  /** Permissions that must be granted with this one. */
  requires: PlatformPermissionKey[];
  /** The caller's session must have passed multi-factor authentication (aal2). */
  requiresMfa: boolean;
};

export const PLATFORM_PERMISSIONS: PlatformPermission[] = [
  {
    key: "catalog:view_drafts",
    name: "View drafts",
    description: "See unpublished catalog products and their changes.",
    requires: [],
    requiresMfa: false
  },
  {
    key: "catalog:edit_drafts",
    name: "Edit drafts",
    description: "Create and edit unpublished catalog products.",
    requires: ["catalog:view_drafts"],
    requiresMfa: false
  },
  {
    key: "catalog:publish",
    name: "Publish",
    description: "Make catalog products available to customers.",
    requires: ["catalog:view_drafts"],
    requiresMfa: true
  },
  {
    key: "catalog:archive",
    name: "Archive",
    description: "Withdraw catalog products from customers.",
    requires: ["catalog:view_drafts"],
    requiresMfa: true
  },
  {
    key: "catalog:review_requests",
    name: "Review product requests",
    description: "Review products customers ask to add to the catalog.",
    requires: ["catalog:view_drafts"],
    requiresMfa: false
  },
  {
    key: "catalog:manage_directory",
    name: "Manage directory",
    description: "Manage the suppliers and manufacturers the catalog refers to.",
    requires: ["catalog:view_drafts"],
    requiresMfa: false
  }
];

const BY_KEY = new Map<string, PlatformPermission>(PLATFORM_PERMISSIONS.map((p) => [p.key, p]));

export function isPlatformPermissionKey(key: unknown): key is PlatformPermissionKey {
  return typeof key === "string" && BY_KEY.has(key);
}

export function platformPermission(key: PlatformPermissionKey): PlatformPermission {
  return BY_KEY.get(key) as PlatformPermission;
}

export type PermissionSetProblem =
  | { code: "unknown_permission"; message: string }
  | { code: "duplicate_permission"; message: string }
  | { code: "missing_requirement"; message: string };

/** Checks a requested permission set; null when it is valid. */
export function checkPermissionSet(keys: unknown[]): PermissionSetProblem | null {
  const seen = new Set<string>();
  for (const key of keys) {
    if (!isPlatformPermissionKey(key)) {
      return { code: "unknown_permission", message: `Unknown platform permission: ${String(key).slice(0, 60)}.` };
    }
    if (seen.has(key)) return { code: "duplicate_permission", message: `${key} is listed twice.` };
    seen.add(key);
  }
  for (const key of seen) {
    for (const required of platformPermission(key as PlatformPermissionKey).requires) {
      if (!seen.has(required)) {
        return {
          code: "missing_requirement",
          message: `${platformPermission(key as PlatformPermissionKey).name} requires ${platformPermission(required).name}.`
        };
      }
    }
  }
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OwnerConfig = { ok: true; ownerIds: Set<string> } | { ok: false; problem: "missing" | "invalid" };

/**
 * Reads PLATFORM_OWNER_USER_IDS on every call, so a change of the setting (or
 * its removal) applies to the next request. Missing, empty, or containing
 * anything that isn't a user id: not configured, and the caller fails closed.
 */
export function platformOwnerConfig(env: NodeJS.ProcessEnv = process.env): OwnerConfig {
  const raw = env.PLATFORM_OWNER_USER_IDS;
  if (raw === undefined || raw.trim() === "") return { ok: false, problem: "missing" };
  const ids = raw.split(",").map((part) => part.trim());
  if (ids.some((id) => !UUID.test(id))) return { ok: false, problem: "invalid" };
  return { ok: true, ownerIds: new Set(ids.map((id) => id.toLowerCase())) };
}

export type Aal = "aal1" | "aal2";

export type PlatformAccess = {
  userId: string;
  isOwner: boolean;
  /** Owner: every permission. Staff: their active, unexpired grant. Others: none. */
  permissions: Set<PlatformPermissionKey>;
  /** Authenticator assurance level of this session (aal2 = passed MFA). */
  aal: Aal;
};
