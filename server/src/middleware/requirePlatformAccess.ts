// Authorization for /api/platform (A3a). Mounted before requireOrganizationContext
// and never reads memberships: organization roles and organization permission
// keys play no part. See config/platformAccess.ts.
//
//   requirePlatformAccess        verifies the session, resolves Owner (from
//                                PLATFORM_OWNER_USER_IDS) or the caller's staff
//                                grant, fresh on every request (no cache)
//   requirePlatformPermission(k) the caller holds k (Owner holds all); MFA too
//                                when k requires it
//   requirePlatformOwner         Owner only, always with MFA
import { NextFunction, Request, Response } from "express";
import { supabase } from "../config/supabase";
import {
  type Aal,
  type PlatformPermissionKey,
  PLATFORM_PERMISSIONS,
  isPlatformPermissionKey,
  platformOwnerConfig,
  platformPermission
} from "../config/platformAccess";

function bearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  return token.length > 0 ? token : null;
}

/**
 * The session's assurance level from the access token's claims. Only called
 * after supabase.auth.getUser(token) accepted the token (Supabase Auth checks
 * its signature, expiry and session), so the claims are the verified ones. The
 * claims must name the same user; anything unreadable counts as aal1.
 */
export function sessionAal(token: string, userId: string): Aal {
  const parts = token.split(".");
  if (parts.length !== 3) return "aal1";
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { sub?: unknown; aal?: unknown };
    if (claims.sub !== userId) return "aal1";
    return claims.aal === "aal2" ? "aal2" : "aal1";
  } catch {
    return "aal1";
  }
}

export async function requirePlatformAccess(req: Request, res: Response, next: NextFunction) {
  const config = platformOwnerConfig();
  if (!config.ok) {
    console.error("[platform] PLATFORM_OWNER_USER_IDS is %s; platform routes are closed.", config.problem);
    return res.status(503).json({ code: "platform_not_configured", message: "Platform access is not configured on this server." });
  }

  const token = bearerToken(req);
  if (!token) return res.status(401).json({ message: "Authentication is required." });

  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user?.id) {
    return res.status(401).json({ message: "Failed to resolve authenticated user session." });
  }
  const userId = data.user.id;
  const aal = sessionAal(token, userId);
  const isOwner = config.ownerIds.has(userId.toLowerCase());

  let permissions: Set<PlatformPermissionKey>;
  if (isOwner) {
    permissions = new Set(PLATFORM_PERMISSIONS.map((p) => p.key));
  } else {
    const { data: granted, error: grantError } = await supabase.rpc("platform_staff_effective_permissions", { p_user_id: userId });
    if (grantError) {
      console.error("[platform] Failed to read platform permissions:", grantError.message);
      return res.status(503).json({ message: "Platform permissions are unavailable right now." });
    }
    permissions = new Set((Array.isArray(granted) ? granted : []).filter(isPlatformPermissionKey));
  }

  req.userId = userId;
  req.platform = { userId, isOwner, permissions, aal };
  return next();
}

const MFA_REQUIRED = {
  code: "mfa_required",
  message: "Verify with your authenticator app to continue."
};

export function requirePlatformPermission(key: PlatformPermissionKey) {
  return (req: Request, res: Response, next: NextFunction) => {
    const access = req.platform;
    if (!access || !access.permissions.has(key)) {
      return res.status(403).json({ code: "platform_permission_required", message: "Access denied." });
    }
    if (platformPermission(key).requiresMfa && access.aal !== "aal2") {
      return res.status(403).json(MFA_REQUIRED);
    }
    return next();
  };
}

export function requirePlatformOwner(req: Request, res: Response, next: NextFunction) {
  const access = req.platform;
  if (!access || !access.isOwner) {
    return res.status(403).json({ code: "platform_owner_required", message: "Access denied." });
  }
  if (access.aal !== "aal2") return res.status(403).json(MFA_REQUIRED);
  return next();
}
