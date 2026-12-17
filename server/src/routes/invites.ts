import crypto from "crypto";
import { Router, Request, Response } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requirePermission } from "../middleware/requirePermission";
import { isMemberRole, mergePermissions } from "../lib/membershipPolicy";
import { featurePermissionLock } from "../lib/featureAccess";

// ── helpers ──────────────────────────────────────────────────────────────────

function generateToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

function normalizedOrigin(input: string | undefined): string | null {
  if (!input) return null;

  try {
    const parsed = new URL(input.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

function firstConfiguredCorsOrigin(): string | null {
  const raw = process.env.CORS_ORIGINS ?? "";
  for (const piece of raw.split(",")) {
    const candidate = normalizedOrigin(piece);
    if (candidate) return candidate;
  }
  return null;
}

export function isProductionEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "production" || env.RAILWAY_ENVIRONMENT_NAME === "production";
}

/**
 * The app address invite links point at. Only server configuration is
 * trusted, never anything from the request. In production APP_URL (or
 * SUPABASE_INVITE_REDIRECT_TO) must be set; without it invites are refused.
 */
export function inviteAppBaseUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = normalizedOrigin(env.APP_URL) ?? normalizedOrigin(env.SUPABASE_INVITE_REDIRECT_TO);
  if (configured) return configured;
  if (isProductionEnvironment(env)) return null;
  return firstConfiguredCorsOrigin() ?? "http://localhost:5173";
}

function buildInviteUrl(baseUrl: string, token: string): string {
  return `${baseUrl}/invite/accept?token=${encodeURIComponent(token)}`;
}

function inviteLinksNotConfigured(res: Response) {
  console.error("[invite] APP_URL is not configured; refusing to create invite links.");
  return res.status(503).json({ message: "Invites are not available right now. Please contact GrowLink support." });
}

function bearerToken(req: Request): string | null {
  const match = /^Bearer\s+(.+)$/i.exec(req.get("authorization") ?? "");
  return match ? match[1].trim() : null;
}

/** Supabase Auth says this email already has an account. */
function isAlreadyRegisteredError(error: { message?: string; code?: string; status?: number } | null): boolean {
  if (!error) return false;
  if (error.code === "email_exists" || error.code === "user_already_exists") return true;
  const msg = (error.message ?? "").toLowerCase();
  return msg.includes("already been registered") || msg.includes("already registered") || msg.includes("already exists");
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

// ── authorization ─────────────────────────────────────────────────────────────

async function canManageInvites(
  userId: string,
  organizationId: string
): Promise<boolean> {
  // Step 1: query only `role` — this column is guaranteed to exist (migration 0017).
  // Combining it with `permissions` in one select would silently return null if
  // the permissions column doesn't exist yet (migration 0042 not yet applied to
  // the remote DB), which would incorrectly deny owners and admins.
  const { data: roleData, error: roleError } = await supabase
    .from("memberships")
    .select("role")
    .eq("user_id", userId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (roleError) {
    console.error("canManageInvites: role lookup error uid=%s org=%s", userId, organizationId, roleError);
    return false;
  }

  if (!roleData) {
    console.warn("canManageInvites: no membership found uid=%s org=%s", userId, organizationId);
    return false;
  }

  const role = (roleData as { role: string }).role;
  console.log("canManageInvites: uid=%s org=%s role=%s", userId, organizationId, role);

  if (role === "owner" || role === "admin") return true;

  // Step 2: for members, check the permissions JSONB column.
  // Query separately so a missing column (migration not yet applied) returns an
  // error we can handle gracefully rather than blocking the role check above.
  const { data: permData, error: permError } = await supabase
    .from("memberships")
    .select("permissions")
    .eq("user_id", userId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (permError) {
    // permissions column likely not applied to this deployment yet — deny non-owners.
    console.warn("canManageInvites: permissions lookup error (column may be missing):", permError.message);
    return false;
  }

  const perms = (permData as { permissions?: unknown } | null)?.permissions;
  return isPlainObject(perms) && perms["admin:invite_users"] === true;
}

// ── public router ─────────────────────────────────────────────────────────────
// Mounted BEFORE requireOrganizationContext in app.ts so no auth is required.

const invitesPublicRouter = Router();

// GET /api/invites/validate?token=...
// Verifies a token is valid and returns safe invite info (no token_hash).
invitesPublicRouter.get("/invites/validate", async (req: Request, res: Response) => {
  const raw = req.query.token;

  if (typeof raw !== "string" || raw.trim().length === 0) {
    return res.status(400).json({ message: "token query parameter is required." });
  }

  const tokenHash = hashToken(raw.trim());

  const { data: invite, error } = await supabase
    .from("organization_invites")
    .select("email, position, expires_at, accepted_at, organization_id")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (error) {
    return sendSafeError(res, 500, "Failed to validate invite.", "Invite validate error:", error);
  }

  if (!invite) {
    return res.status(404).json({ message: "Invite not found or already used." });
  }

  const inv = invite as {
    email: string;
    position: string | null;
    expires_at: string;
    accepted_at: string | null;
    organization_id: string;
  };

  if (inv.accepted_at) {
    return res.status(409).json({ message: "This invite has already been accepted." });
  }

  if (new Date(inv.expires_at) < new Date()) {
    return res.status(410).json({ message: "This invite has expired." });
  }

  const { data: org } = await supabase
    .from("organizations")
    .select("name")
    .eq("id", inv.organization_id)
    .maybeSingle();

  return res.json({
    email: inv.email,
    position: inv.position,
    organizationName: (org as { name: string } | null)?.name ?? null,
  });
});

// POST /api/invites/accept
// The caller must be signed in (Authorization: Bearer) as the account whose
// confirmed email address the invite was sent to. Proving that is Supabase
// Auth's job (the invite email's link, an emailed sign-in link, or a password
// sign-in); this route never creates, confirms or changes an account. The
// invite is consumed and the membership created in one transaction
// (accept_organization_invite, migration 0172).
const ACCEPT_ERRORS: Record<string, { status: number; code: string; message: string }> = {
  invite_not_found: { status: 404, code: "invite_not_found", message: "Invite not found or already used." },
  invite_already_accepted: { status: 409, code: "invite_already_accepted", message: "This invite has already been accepted." },
  invite_expired: { status: 410, code: "invite_expired", message: "This invite has expired. Ask your administrator to send a new one." },
  invite_email_mismatch: {
    status: 403,
    code: "invite_email_mismatch",
    message: "This invite was sent to a different email address. Sign in with the invited email address."
  },
  already_member: {
    status: 409,
    code: "already_member",
    message: "This account already belongs to an organization on GrowLink."
  }
};

invitesPublicRouter.post("/invites/accept", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const token = body.token;

  if (typeof token !== "string" || token.trim().length === 0) {
    return res.status(400).json({ message: "token is required." });
  }

  const jwt = bearerToken(req);
  if (!jwt) {
    return res.status(401).json({
      code: "sign_in_required",
      message: "Please reload this page and confirm your email address to accept the invite."
    });
  }

  const { data: authData, error: authError } = await supabase.auth.getUser(jwt);
  const user = authData?.user;
  if (authError || !user) {
    return res.status(401).json({
      code: "sign_in_required",
      message: "Your sign-in has expired. Please reload this page and try again."
    });
  }

  if (!user.email || !user.email_confirmed_at) {
    return res.status(403).json({
      code: "email_not_confirmed",
      message: "Confirm your email address before accepting the invite."
    });
  }

  const { data, error } = await supabase.rpc("accept_organization_invite", {
    p_token_hash: hashToken(token.trim()),
    p_user_id: user.id,
    p_user_email: user.email
  });

  if (error) {
    const known = ACCEPT_ERRORS[(error.message ?? "").trim()];
    if (known) {
      return res.status(known.status).json({ code: known.code, message: known.message });
    }
    return sendSafeError(res, 500, "Failed to accept invite.", "Invite accept error:", error);
  }

  const row = (Array.isArray(data) ? data[0] : data) as { invite_id?: string; organization_id?: string } | null;
  console.log(`Invite accepted: inviteId=${row?.invite_id ?? "?"} org=${row?.organization_id ?? "?"} userId=${user.id}`);

  return res.status(201).json({ success: true });
});

// ── protected router ──────────────────────────────────────────────────────────
// Mounted AFTER requireOrganizationContext in app.ts — organizationId is guaranteed.

const invitesRouter = Router();

// POST /api/invites — create a new invite
invitesRouter.post("/invites", async (req: Request, res: Response) => {
  const { organizationId } = req;

  console.log("[invite:create] request received", {
    path: req.path,
    method: req.method,
    organizationId,
    userId: req.userId ?? null,
  });

  if (!req.userId) {
    console.warn("[invite:create] blocked: missing authenticated user");
    return res.status(401).json({ message: "Authentication required." });
  }
  const userId = req.userId;

  if (!await canManageInvites(userId, organizationId)) {
    console.warn("[invite:create] blocked: insufficient permissions", {
      organizationId,
      userId,
    });
    return res.status(403).json({ message: "You do not have permission to invite users." });
  }

  const body = req.body as Record<string, unknown>;
  const { email, position, permissions } = body;

  if (typeof email !== "string" || !isValidEmail(email.trim())) {
    console.warn("[invite:create] validation failed: invalid email", {
      organizationId,
      userId,
      emailType: typeof email,
    });
    return res.status(400).json({ message: "A valid email address is required." });
  }

  const normalizedEmail = email.trim().toLowerCase();

  const safePosition =
    typeof position === "string" && position.trim().length > 0
      ? position.trim()
      : null;

  // Same rules as editing a member (lib/membershipPolicy.ts): known keys only,
  // and only an owner may hand out owner-only keys such as Invite Users.
  const { data: actorRow } = await supabase
    .from("memberships")
    .select("role")
    .eq("user_id", userId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  const actorRole = (actorRow as { role?: unknown } | null)?.role;
  if (!isMemberRole(actorRole)) {
    return res.status(403).json({ message: "You do not have permission to invite users." });
  }
  const merged = mergePermissions(
    { userId, role: actorRole },
    {},
    permissions == null ? {} : permissions,
    await featurePermissionLock(req)
  );
  if (!merged.ok) {
    return res.status(merged.status).json({ message: merged.message, code: merged.code });
  }
  const safePermissions = merged.value;

  const baseUrl = inviteAppBaseUrl();
  if (!baseUrl) return inviteLinksNotConfigured(res);

  const token = generateToken();
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SEVEN_DAYS_MS).toISOString();
  const inviteUrl = buildInviteUrl(baseUrl, token);

  console.log("[invite:create] normalized payload", {
    organizationId,
    userId,
    email: normalizedEmail,
    role: "member",
    hasPosition: safePosition !== null,
    permissionCount: Object.keys(safePermissions).length,
    expiresAt,
  });

  // Never put the invite token (or link) in account metadata or logs.
  const inviteDataPayload = {
    growlinkInviteType: "organization",
    mustSetPassword: true,
  };

  console.log("[invite:create] email send attempted", {
    provider: "supabase.auth.admin.inviteUserByEmail",
    attempted: true,
    email: normalizedEmail,
  });

  const { data: emailInviteData, error: emailInviteError } = await supabase.auth.admin.inviteUserByEmail(
    normalizedEmail,
    {
      redirectTo: inviteUrl,
      data: inviteDataPayload,
    }
  );

  // An address that already has a GrowLink account gets no Supabase invite
  // email; the inviter shares the link, and the person signs in with their
  // existing account to accept it.
  const existingAccount = Boolean(emailInviteError) && isAlreadyRegisteredError(emailInviteError);

  if (!existingAccount && (emailInviteError || !emailInviteData?.user)) {
    console.error("[invite:create] email provider failed", {
      organizationId,
      userId,
      email: normalizedEmail,
      status: emailInviteError?.status,
      code: emailInviteError?.code,
      message: emailInviteError?.message,
      details: (emailInviteError as { details?: unknown } | null)?.details,
    });
    return sendSafeError(
      res,
      500,
      "Failed to send invite email.",
      "Invite email provider error:",
      emailInviteError
    );
  }

  const invitedUserId = emailInviteData?.user?.id ?? null;
  const emailSent = !existingAccount;

  const { data: invite, error } = await supabase
    .from("organization_invites")
    .insert({
      organization_id: organizationId,
      email: normalizedEmail,
      token_hash: tokenHash,
      position: safePosition,
      permissions: safePermissions,
      invited_by: userId,
      expires_at: expiresAt,
    })
    .select("id, email, position, expires_at, created_at")
    .single();

  if (error) {
    console.error("[invite:create] invite insert failed", {
      organizationId,
      userId,
      email: normalizedEmail,
      code: error.code,
      message: error.message,
      details: error.details,
    });
    // 23505 = unique_violation; token collision is astronomically unlikely
    // but the email+org combination could appear if already invited.
    if (error.code === "23505") {
      return res.status(409).json({
        message: "A pending invite for this email address may already exist.",
      });
    }
    return sendSafeError(res, 500, "Failed to create invite.", "Invite insert error:", error);
  }

  console.log("[invite:create] invite record created", {
    inviteId: (invite as { id?: string } | null)?.id ?? null,
    organizationId,
    userId,
    email: normalizedEmail,
    invitedUserId,
    expiresAt,
  });

  console.log(
    `Invite created: org=${organizationId} email=${normalizedEmail} by=${userId} expires=${expiresAt}`
  );

  return res.status(201).json({ success: true, invite, inviteUrl, emailSent });
});

// GET /api/invites — list all invites for the current organization.
invitesRouter.get("/invites", requirePermission("admin:invite_users"), async (req: Request, res: Response) => {
  const { organizationId } = req;

  const { data, error } = await supabase
    .from("organization_invites")
    .select("id, email, position, permissions, invited_by, expires_at, accepted_at, created_at")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false });

  if (error) {
    return sendSafeError(res, 500, "Failed to load invites.", "Invite list error:", error);
  }

  return res.json({ invites: data ?? [] });
});

// DELETE /api/invites/:id — cancel (hard-delete) a pending or expired invite.
invitesRouter.delete("/invites/:id", requirePermission("admin:invite_users"), async (req: Request, res: Response) => {
  const { organizationId } = req;
  const { id } = req.params;

  const { data: invite, error: fetchError } = await supabase
    .from("organization_invites")
    .select("id, accepted_at")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (fetchError) {
    return sendSafeError(res, 500, "Failed to look up invite.", "Invite cancel fetch error:", fetchError);
  }
  if (!invite) {
    return res.status(404).json({ message: "Invite not found." });
  }

  const inv = invite as { id: string; accepted_at: string | null };
  if (inv.accepted_at) {
    return res.status(409).json({ message: "Cannot cancel an already accepted invite." });
  }

  const { error: deleteError } = await supabase
    .from("organization_invites")
    .delete()
    .eq("id", id)
    .eq("organization_id", organizationId);

  if (deleteError) {
    return sendSafeError(res, 500, "Failed to cancel invite.", "Invite delete error:", deleteError);
  }

  console.log(`Invite cancelled: inviteId=${id} org=${organizationId} by=${req.userId ?? "unknown"}`);
  return res.json({ success: true });
});

// POST /api/invites/:id/resend — generate a fresh token/expiry and resend the email.
invitesRouter.post("/invites/:id/resend", requirePermission("admin:invite_users"), async (req: Request, res: Response) => {
  const { organizationId } = req;
  const { id } = req.params;

  const { data: invite, error: fetchError } = await supabase
    .from("organization_invites")
    .select("id, email, position, accepted_at")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (fetchError) {
    return sendSafeError(res, 500, "Failed to look up invite.", "Invite resend fetch error:", fetchError);
  }
  if (!invite) {
    return res.status(404).json({ message: "Invite not found." });
  }

  const inv = invite as { id: string; email: string; position: string | null; accepted_at: string | null };
  if (inv.accepted_at) {
    return res.status(409).json({ message: "Cannot resend an already accepted invite." });
  }

  const baseUrl = inviteAppBaseUrl();
  if (!baseUrl) return inviteLinksNotConfigured(res);

  const token = generateToken();
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SEVEN_DAYS_MS).toISOString();
  const inviteUrl = buildInviteUrl(baseUrl, token);

  const { error: updateError } = await supabase
    .from("organization_invites")
    .update({ token_hash: tokenHash, expires_at: expiresAt })
    .eq("id", id)
    .eq("organization_id", organizationId);

  if (updateError) {
    return sendSafeError(res, 500, "Failed to update invite.", "Invite resend update error:", updateError);
  }

  const { error: emailError } = await supabase.auth.admin.inviteUserByEmail(inv.email, {
    redirectTo: inviteUrl,
    data: {
      growlinkInviteType: "organization",
      mustSetPassword: true,
    },
  });

  const existingAccount = Boolean(emailError) && isAlreadyRegisteredError(emailError);
  if (emailError && !existingAccount) {
    return sendSafeError(res, 500, "Failed to resend invite email.", "Invite resend email error:", emailError);
  }

  console.log(`Invite resent: inviteId=${id} org=${organizationId} by=${req.userId ?? "unknown"} emailSent=${!existingAccount}`);
  return res.json({ success: true, inviteUrl, emailSent: !existingAccount });
});

export { invitesPublicRouter, invitesRouter };
