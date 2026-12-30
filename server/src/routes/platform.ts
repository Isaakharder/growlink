// /api/platform: GrowLink Owner and platform staff (A3a, migration 0178).
//
//   GET  /platform/me                        any signed-in user: their own platform
//                                            access (nothing, for customers)
//   GET  /platform/staff                     Owner + MFA: delegates and the permission list
//   POST /platform/staff                     Owner + MFA: grant to an existing account
//        { email, permissions, expiresAt|null, reason }
//   PUT  /platform/staff/:userId             Owner + MFA: change permissions or expiry
//        { permissions, expiresAt|null, reason, expectedVersion }
//   POST /platform/staff/:userId/revoke      Owner + MFA: { reason, expectedVersion }
//   GET  /platform/staff/events[?userId=]    Owner + MFA: change history
//
// Mounted before requireOrganizationContext; memberships are never read, so no
// organization role reaches any of this. Every change goes through
// platform_staff_set, which validates again, refuses out-of-date versions and
// records the event in the same transaction. Catalog routes (A3b) will use
// requirePlatformPermission and must never read customers' private records.
import { Router, Request, Response } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { PLATFORM_PERMISSIONS, checkPermissionSet, platformOwnerConfig } from "../config/platformAccess";
import { requirePlatformAccess, requirePlatformOwner } from "../middleware/requirePlatformAccess";
import { productLibrariesRouter } from "./productLibraries";
import { productLibraryImportsRouter } from "./productLibraryImports";
import { productLibraryRequestsRouter } from "./productLibraryRequests";

const platformRouter = Router();
platformRouter.use("/platform", requirePlatformAccess);
// Product Libraries (A3b-1): /platform/library/*, after the access check above.
platformRouter.use(productLibrariesRouter);
platformRouter.use(productLibraryImportsRouter);
platformRouter.use(productLibraryRequestsRouter);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type StaffRow = {
  user_id: string;
  status: "active" | "revoked";
  permissions: string[];
  expires_at: string | null;
  version: number;
  granted_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
};

type EventRow = {
  id: string;
  staff_user_id: string;
  actor_user_id: string;
  actor_aal: string;
  action: "grant" | "update" | "revoke";
  previous_status: string | null;
  new_status: string;
  previous_permissions: string[];
  new_permissions: string[];
  previous_expires_at: string | null;
  new_expires_at: string | null;
  staff_version: number;
  reason: string;
  created_at: string;
};

const body = (req: Request) => (req.body !== null && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;

async function emailsFor(ids: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  await Promise.all(
    Array.from(new Set(ids)).map(async (id) => {
      const { data } = await supabase.auth.admin.getUserById(id);
      out.set(id, data?.user?.email ?? null);
    })
  );
  return out;
}

function staffView(row: StaffRow, emails: Map<string, string | null>) {
  const expired = row.expires_at !== null && new Date(row.expires_at).getTime() <= Date.now();
  return {
    userId: row.user_id,
    email: emails.get(row.user_id) ?? null,
    status: row.status,
    effective: row.status === "active" && !expired,
    expired,
    permissions: row.permissions,
    expiresAt: row.expires_at,
    version: row.version,
    grantedByEmail: emails.get(row.granted_by) ?? null,
    updatedByEmail: emails.get(row.updated_by) ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

// ── me ───────────────────────────────────────────────────────────────────────

platformRouter.get("/platform/me", (req: Request, res: Response) => {
  const access = req.platform!;
  return res.json({
    isOwner: access.isOwner,
    permissions: PLATFORM_PERMISSIONS.filter((p) => access.permissions.has(p.key)).map((p) => p.key),
    mfa: { aal: access.aal, verified: access.aal === "aal2" }
  });
});

// ── staff (Owner only) ───────────────────────────────────────────────────────

platformRouter.get("/platform/staff", requirePlatformOwner, async (_req: Request, res: Response) => {
  try {
    const { data, error } = await supabase
      .from("platform_staff")
      .select("user_id, status, permissions, expires_at, version, granted_by, updated_by, created_at, updated_at")
      .order("created_at", { ascending: true });
    if (error) throw error;
    const rows = (data ?? []) as StaffRow[];
    const emails = await emailsFor(rows.flatMap((r) => [r.user_id, r.granted_by, r.updated_by]));
    return res.json({ permissions: PLATFORM_PERMISSIONS, staff: rows.map((r) => staffView(r, emails)) });
  } catch (error) {
    return sendSafeError(res, 500, "Failed to load platform staff.", "Platform staff list error:", error);
  }
});

platformRouter.get("/platform/staff/events", requirePlatformOwner, async (req: Request, res: Response) => {
  const userId = typeof req.query.userId === "string" ? req.query.userId : null;
  if (userId !== null && !UUID.test(userId)) return res.status(400).json({ message: "userId must be a user id." });
  try {
    let query = supabase
      .from("platform_staff_events")
      .select("id, staff_user_id, actor_user_id, actor_aal, action, previous_status, new_status, previous_permissions, new_permissions, previous_expires_at, new_expires_at, staff_version, reason, created_at");
    if (userId) query = query.eq("staff_user_id", userId);
    const { data, error } = await query.order("created_at", { ascending: false }).limit(200);
    if (error) throw error;
    const rows = (data ?? []) as EventRow[];
    const emails = await emailsFor(rows.flatMap((r) => [r.staff_user_id, r.actor_user_id]));
    return res.json({
      events: rows.map((r) => ({
        id: r.id,
        staffUserId: r.staff_user_id,
        staffEmail: emails.get(r.staff_user_id) ?? null,
        actorUserId: r.actor_user_id,
        actorEmail: emails.get(r.actor_user_id) ?? null,
        actorMfa: r.actor_aal === "aal2",
        action: r.action,
        previousStatus: r.previous_status,
        newStatus: r.new_status,
        previousPermissions: r.previous_permissions,
        newPermissions: r.new_permissions,
        previousExpiresAt: r.previous_expires_at,
        newExpiresAt: r.new_expires_at,
        version: r.staff_version,
        reason: r.reason,
        createdAt: r.created_at
      }))
    });
  } catch (error) {
    return sendSafeError(res, 500, "Failed to load platform staff history.", "Platform staff events error:", error);
  }
});

// ── changes ──────────────────────────────────────────────────────────────────

const RPC_ERRORS: Record<string, { status: number; code: string }> = {
  "The person making the change is required.": { status: 400, code: "actor_required" },
  "Multi-factor authentication is required.": { status: 403, code: "mfa_required" },
  "User not found.": { status: 404, code: "user_not_found" },
  "You can't change your own platform permissions.": { status: 400, code: "self_change" },
  "A reason is required.": { status: 400, code: "reason_required" },
  "Keep the reason under 500 characters.": { status: 400, code: "reason_too_long" },
  "Unknown platform permission.": { status: 400, code: "unknown_permission" },
  "A permission is missing what it requires.": { status: 400, code: "missing_requirement" },
  "The expiry must be in the future.": { status: 400, code: "expiry_in_past" },
  "This person's permissions changed since you loaded them.": { status: 409, code: "version_conflict" },
  "This person has no platform permissions to revoke.": { status: 409, code: "nothing_to_revoke" }
};

type ChangeInput = { permissions: string[]; expiresAt: string | null; reason: string; expectedVersion: number | null };

/** Validates the parts of a change every route shares; returns an error response body or the input. */
function readChange(
  raw: Record<string, unknown>,
  opts: { revoke: boolean; expectVersion: boolean }
): { error: { status: number; code: string; message: string } } | { input: ChangeInput } {
  const reason = typeof raw.reason === "string" ? raw.reason.trim() : "";
  if (reason.length < 3) return { error: { status: 400, code: "reason_required", message: "A reason is required." } };
  if (reason.length > 500) return { error: { status: 400, code: "reason_too_long", message: "Keep the reason under 500 characters." } };

  let expectedVersion: number | null = null;
  if (opts.expectVersion) {
    if (typeof raw.expectedVersion !== "number" || !Number.isInteger(raw.expectedVersion) || raw.expectedVersion < 1) {
      return { error: { status: 400, code: "version_required", message: "expectedVersion is required." } };
    }
    expectedVersion = raw.expectedVersion;
  }

  if (opts.revoke) return { input: { permissions: [], expiresAt: null, reason, expectedVersion } };

  if (!Array.isArray(raw.permissions) || raw.permissions.length === 0) {
    return { error: { status: 400, code: "permissions_required", message: "Choose at least one permission. To remove every permission, revoke instead." } };
  }
  const problem = checkPermissionSet(raw.permissions);
  if (problem) return { error: { status: 400, ...problem } };

  let expiresAt: string | null = null;
  if (raw.expiresAt !== undefined && raw.expiresAt !== null) {
    const when = typeof raw.expiresAt === "string" ? new Date(raw.expiresAt) : null;
    if (!when || Number.isNaN(when.getTime())) {
      return { error: { status: 400, code: "invalid_expiry", message: "expiresAt must be a date and time, or null for no expiry." } };
    }
    if (when.getTime() <= Date.now()) {
      return { error: { status: 400, code: "expiry_in_past", message: "The expiry must be in the future." } };
    }
    expiresAt = when.toISOString();
  }
  return { input: { permissions: raw.permissions as string[], expiresAt, reason, expectedVersion } };
}

async function applyChange(req: Request, res: Response, staffUserId: string, input: ChangeInput) {
  const access = req.platform!;
  if (staffUserId.toLowerCase() === access.userId.toLowerCase()) {
    return res.status(400).json({ code: "self_change", message: "You can't change your own platform permissions." });
  }
  const config = platformOwnerConfig();
  if (config.ok && config.ownerIds.has(staffUserId.toLowerCase())) {
    return res.status(400).json({ code: "target_is_owner", message: "GrowLink Owner already has every platform permission." });
  }

  const { data, error } = await supabase.rpc("platform_staff_set", {
    p_actor_user_id: access.userId,
    p_actor_aal: access.aal,
    p_staff_user_id: staffUserId,
    p_permissions: input.permissions,
    p_expires_at: input.expiresAt,
    p_expected_version: input.expectedVersion,
    p_reason: input.reason
  });
  if (error) {
    const known = RPC_ERRORS[error.message];
    if (known) return res.status(known.status).json({ code: known.code, message: error.message });
    return sendSafeError(res, 500, "Failed to change platform permissions.", "Platform staff change error:", error);
  }
  const result = data as { changed: boolean; action?: string; version: number };
  console.log(
    "[platform:staff] staff=%s action=%s changed=%s version=%s by=%s",
    staffUserId,
    result?.action ?? "none",
    result?.changed,
    result?.version,
    access.userId
  );
  return res.json({ result });
}

platformRouter.post("/platform/staff", requirePlatformOwner, async (req: Request, res: Response) => {
  const raw = body(req);
  const email = typeof raw.email === "string" ? raw.email.trim().toLowerCase() : "";
  if (!EMAIL.test(email) || email.length > 320) {
    return res.status(400).json({ code: "email_required", message: "Enter the email address of an existing GrowLink account." });
  }
  const parsed = readChange(raw, { revoke: false, expectVersion: false });
  if ("error" in parsed) return res.status(parsed.error.status).json({ code: parsed.error.code, message: parsed.error.message });

  try {
    const { data, error } = await supabase.auth.admin.listUsers({ perPage: 1000 });
    if (error) throw error;
    const user = (data?.users ?? []).find((u: { email?: string | null }) => (u.email ?? "").toLowerCase() === email);
    if (!user) {
      return res.status(404).json({ code: "user_not_found", message: "No GrowLink account uses that email address." });
    }
    return await applyChange(req, res, (user as { id: string }).id, parsed.input);
  } catch (error) {
    return sendSafeError(res, 500, "Failed to change platform permissions.", "Platform staff grant error:", error);
  }
});

platformRouter.put("/platform/staff/:userId", requirePlatformOwner, async (req: Request, res: Response) => {
  const userId = String(req.params.userId);
  if (!UUID.test(userId)) return res.status(404).json({ code: "user_not_found", message: "User not found." });
  const parsed = readChange(body(req), { revoke: false, expectVersion: true });
  if ("error" in parsed) return res.status(parsed.error.status).json({ code: parsed.error.code, message: parsed.error.message });
  try {
    return await applyChange(req, res, userId, parsed.input);
  } catch (error) {
    return sendSafeError(res, 500, "Failed to change platform permissions.", "Platform staff update error:", error);
  }
});

platformRouter.post("/platform/staff/:userId/revoke", requirePlatformOwner, async (req: Request, res: Response) => {
  const userId = String(req.params.userId);
  if (!UUID.test(userId)) return res.status(404).json({ code: "user_not_found", message: "User not found." });
  const parsed = readChange(body(req), { revoke: true, expectVersion: true });
  if ("error" in parsed) return res.status(parsed.error.status).json({ code: parsed.error.code, message: parsed.error.message });
  try {
    return await applyChange(req, res, userId, parsed.input);
  } catch (error) {
    return sendSafeError(res, 500, "Failed to revoke platform permissions.", "Platform staff revoke error:", error);
  }
});

export { platformRouter };
