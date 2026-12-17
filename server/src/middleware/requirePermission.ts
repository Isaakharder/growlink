import { type NextFunction, type Request, type Response } from "express";
import { supabase } from "../config/supabase";
import { type FeatureKey, featureForPermissionKey } from "../config/features";
import { decideFeature } from "../lib/featureAccess";
import { featureCheckFailed, featureNotEnabled } from "./requireFeature";

// ── internal helpers ──────────────────────────────────────────────────────────

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

// Queries only `role` — exists since migration 0017, always safe.
async function fetchRole(
  userId: string,
  organizationId: string
): Promise<string | null> {
  const { data, error } = await supabase
    .from("memberships")
    .select("role")
    .eq("user_id", userId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (error) {
    console.error("requirePermission: role lookup error uid=%s org=%s", userId, organizationId, error);
    return null;
  }
  if (!data) {
    console.warn("requirePermission: no membership found uid=%s org=%s", userId, organizationId);
    return null;
  }
  return (data as { role: string }).role;
}

// Queries `permissions` separately — added in migration 0042.
// Returns {} if the column is missing (unapplied migration) so the role
// check above is never blocked by a missing column.
async function fetchPermissions(
  userId: string,
  organizationId: string
): Promise<Record<string, unknown>> {
  const { data, error } = await supabase
    .from("memberships")
    .select("permissions")
    .eq("user_id", userId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (error) {
    // Column likely doesn't exist yet — treat as empty, not as a hard failure.
    console.warn("requirePermission: permissions lookup unavailable uid=%s org=%s — %s", userId, organizationId, error.message);
    return {};
  }

  const raw = (data as { permissions?: unknown } | null)?.permissions;
  return isPlainObject(raw) ? raw : {};
}

type PermissionDecision =
  | { kind: "allow" }
  | { kind: "deny" }
  | { kind: "feature_off"; feature: FeatureKey }
  | { kind: "error" };

// Core check.
//  1. Feature gate: a key that belongs to a feature the organization doesn't
//     have (config/features.ts) is dropped, for every role. If nothing is
//     left, the answer is "feature not enabled". In log mode nothing is
//     dropped; would-be blocks are recorded instead.
//  2. Owner/admin bypass for the keys that remain.
//  3. Members: permissions[key] === true for any remaining key.
async function decide(req: Request, permissionKeys: string[]): Promise<PermissionDecision> {
  const userId = req.userId as string;
  const organizationId = req.organizationId;
  const role = await fetchRole(userId, organizationId);

  if (!role) return { kind: "deny" };

  const usable: string[] = [];
  let offFeature: FeatureKey | null = null;
  let lookupFailed = false;
  for (const key of permissionKeys) {
    const feature = featureForPermissionKey(key);
    if (!feature) {
      usable.push(key);
      continue;
    }
    const decision = await decideFeature(req, feature, role);
    if (decision === "allow") usable.push(key);
    else if (decision === "error") lookupFailed = true;
    else offFeature ??= feature;
  }
  if (usable.length === 0) {
    if (lookupFailed) return { kind: "error" };
    if (offFeature) return { kind: "feature_off", feature: offFeature };
    return { kind: "deny" };
  }

  if (role === "owner" || role === "admin") return { kind: "allow" };

  // Only hit the DB a second time for regular members.
  const permissions = await fetchPermissions(userId, organizationId);
  const granted = usable.some((key) => permissions[key] === true);

  console.log(
    "requirePermission: uid=%s org=%s role=%s keys=%s granted=%s",
    userId,
    organizationId,
    role,
    permissionKeys.join(","),
    granted
  );

  return granted ? { kind: "allow" } : { kind: "deny" };
}

function respond(decision: PermissionDecision, res: Response, next: NextFunction) {
  if (decision.kind === "allow") return next();
  if (decision.kind === "feature_off") return featureNotEnabled(res, decision.feature);
  if (decision.kind === "error") return featureCheckFailed(res);
  return res.status(403).json({ message: "You do not have permission to access this resource." });
}

// ── exported middleware factories ─────────────────────────────────────────────

/**
 * Express middleware factory. Must run after requireOrganizationContext so
 * req.userId and req.organizationId are already set.
 *
 * The key's feature (if any) must be enabled for the organization — this
 * applies to everyone. Then owners and admins pass; members need
 * memberships.permissions[permissionKey] === true.
 *
 * Usage in a route file:
 *   router.get("/foo", requirePermission("yield:view"), handler);
 */
export function requirePermission(permissionKey: string) {
  return async function permissionMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ) {
    if (!req.userId) {
      return res.status(401).json({ message: "Authentication required." });
    }

    return respond(await decide(req, [permissionKey]), res, next);
  };
}

/**
 * Same as requirePermission but accepts multiple keys — passes if the user
 * holds *any* of them (OR logic). Useful for routes where either a view or
 * edit permission grants access.
 *
 * Usage:
 *   router.get("/foo", requireAnyPermission(["yield:view", "yield:edit"]), handler);
 */
export function requireAnyPermission(permissionKeys: string[]) {
  return async function anyPermissionMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ) {
    if (!req.userId) {
      return res.status(401).json({ message: "Authentication required." });
    }

    return respond(await decide(req, permissionKeys), res, next);
  };
}
