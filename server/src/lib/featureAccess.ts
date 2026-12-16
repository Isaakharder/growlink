// Per-organization feature access (organization_features, migration 0170).
//
// One indexed lookup per request, shared by requireFeature and
// requirePermission through req.featureAccess. No cross-request cache, so a
// revoke from the owner dashboard applies to the very next request.
import type { Request } from "express";
import { supabase } from "../config/supabase";
import { type FeatureKey, FEATURES, featureForPermissionKey, getEnforcementMode, isFeatureKey } from "../config/features";
import type { KeyLock } from "./membershipPolicy";

export type OrganizationFeatures = { ok: true; enabled: ReadonlySet<FeatureKey> } | { ok: false; error: unknown };

export async function loadOrganizationFeatures(organizationId: string): Promise<OrganizationFeatures> {
  const { data, error } = await supabase
    .from("organization_features")
    .select("feature_key")
    .eq("organization_id", organizationId)
    .eq("enabled", true);
  if (error) return { ok: false, error };
  const enabled = new Set<FeatureKey>();
  for (const row of (data ?? []) as { feature_key: unknown }[]) {
    if (isFeatureKey(row.feature_key)) enabled.add(row.feature_key);
  }
  return { ok: true, enabled };
}

/** The organization's features, loaded at most once per request. */
export function getRequestFeatures(req: Request): Promise<OrganizationFeatures> {
  if (!req.featureAccess) req.featureAccess = loadOrganizationFeatures(req.organizationId);
  return req.featureAccess;
}

// ── log-only rollout: what enforcement would have blocked ───────────────────

type WouldBlock = {
  organizationId: string;
  feature: FeatureKey;
  count: number;
  firstAt: string;
  lastAt: string;
  lastPath: string;
  lastMethod: string;
  roles: string[];
};

const wouldBlock = new Map<string, WouldBlock>();
const trackingSince = new Date().toISOString();
const lookupErrors = { count: 0, lastAt: null as string | null };

export function recordWouldBlock(req: Request, feature: FeatureKey, role: string | null) {
  const now = new Date().toISOString();
  const key = `${req.organizationId}|${feature}`;
  const entry = wouldBlock.get(key) ?? {
    organizationId: req.organizationId,
    feature,
    count: 0,
    firstAt: now,
    lastAt: now,
    lastPath: "",
    lastMethod: "",
    roles: []
  };
  entry.count += 1;
  entry.lastAt = now;
  entry.lastPath = req.originalUrl.split("?")[0];
  entry.lastMethod = req.method;
  if (role && !entry.roles.includes(role)) entry.roles.push(role);
  wouldBlock.set(key, entry);
  console.warn(
    "[feature-access] would block (log mode) org=%s feature=%s user=%s role=%s %s %s",
    req.organizationId,
    feature,
    req.userId ?? "-",
    role ?? "-",
    req.method,
    entry.lastPath
  );
}

export function recordLookupError(req: Request, error: unknown) {
  lookupErrors.count += 1;
  lookupErrors.lastAt = new Date().toISOString();
  console.error("[feature-access] feature lookup failed org=%s %s %s", req.organizationId, req.method, req.originalUrl.split("?")[0], error);
}

export function getRolloutReport() {
  return {
    trackingSince,
    lookupErrors: { ...lookupErrors },
    wouldBlock: Array.from(wouldBlock.values()).sort((a, b) => b.lastAt.localeCompare(a.lastAt))
  };
}

/** Test hook: forget what has been recorded. */
export function resetRolloutReport() {
  wouldBlock.clear();
  lookupErrors.count = 0;
  lookupErrors.lastAt = null;
}

// ── decisions ────────────────────────────────────────────────────────────────

export type FeatureDecision = "allow" | "block" | "error";

/**
 * Whether the request's organization may use the feature right now.
 * In log mode this never blocks: a would-be block is recorded and allowed,
 * and a lookup error is recorded and allowed.
 */
export async function decideFeature(req: Request, feature: FeatureKey, role: string | null = null): Promise<FeatureDecision> {
  const features = await getRequestFeatures(req);
  const enforce = getEnforcementMode() === "enforce";
  if (!features.ok) {
    recordLookupError(req, features.error);
    return enforce ? "error" : "allow";
  }
  if (features.enabled.has(feature)) return "allow";
  if (!enforce) {
    recordWouldBlock(req, feature, role);
    return "allow";
  }
  return "block";
}

export function featureName(feature: FeatureKey): string {
  return FEATURES[feature].name;
}

/**
 * For user edits and invites: locks the permission keys of features the
 * organization doesn't have, so a customer admin can't grant them. Stored
 * keys of a disabled feature are kept (lib/membershipPolicy.mergePermissions)
 * and work again when GrowLink re-enables the feature. Not applied in log
 * mode. If the lookup fails, every feature key is locked.
 */
export async function featurePermissionLock(req: Request): Promise<KeyLock> {
  if (getEnforcementMode() !== "enforce") return () => null;
  const features = await getRequestFeatures(req);
  return (key) => {
    const feature = featureForPermissionKey(key);
    if (!feature) return null;
    if (features.ok && features.enabled.has(feature)) return null;
    return { code: "feature_not_enabled", message: `${FEATURES[feature].name} isn't enabled for your organization.` };
  };
}
