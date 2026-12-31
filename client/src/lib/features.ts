// Features GrowLink grants per organization (server: config/features.ts,
// migration 0170). A user reaches a feature only when their organization has
// it AND they are an owner/admin or hold one of its permission keys. The
// server enforces this on every request; the app hides what would be refused.
// Keep in step with server/src/config/features.ts (a server test checks).

export type FeatureKey = "food_safety" | "ipm";

export const FEATURE_PERMISSION_KEYS: Readonly<Record<FeatureKey, readonly string[]>> = {
  food_safety: ["food_safety:view", "food_safety:edit", "food_safety:delete_reports", "mobile:food_safety"],
  ipm: ["ipm:view", "ipm:edit", "mobile:ipm", "pricing:view", "pricing:edit"]
};

export const FEATURE_NAMES: Readonly<Record<FeatureKey, string>> = {
  food_safety: "Food Safety",
  ipm: "IPM"
};

// What the app assumes when it can't ask the server (an older server, or a
// first launch offline): every live feature, as before feature access existed.
// The server still refuses anything the organization doesn't have.
export const LEGACY_AVAILABLE_FEATURES: readonly FeatureKey[] = ["food_safety"];

export const FEATURE_NOT_ENABLED_MESSAGE = "This feature isn't enabled for your organization. Contact GrowLink.";

// Dispatched when the server answers FEATURE_NOT_ENABLED, so the app re-reads
// its access right away instead of waiting for the next focus or resume.
export const FEATURE_ACCESS_CHANGED_EVENT = "growlink:feature-access-changed";

const FEATURE_BY_PERMISSION = new Map<string, FeatureKey>(
  (Object.keys(FEATURE_PERMISSION_KEYS) as FeatureKey[]).flatMap((feature) =>
    FEATURE_PERMISSION_KEYS[feature].map((key) => [key, feature] as const)
  )
);

export function featureForPermissionKey(permissionKey: string): FeatureKey | null {
  return FEATURE_BY_PERMISSION.get(permissionKey) ?? null;
}

export function isFeatureKey(value: unknown): value is FeatureKey {
  return value === "food_safety" || value === "ipm";
}

export function isFeatureNotEnabledBody(body: unknown): body is { code: "FEATURE_NOT_ENABLED"; feature?: string; message?: string } {
  return !!body && typeof body === "object" && (body as { code?: unknown }).code === "FEATURE_NOT_ENABLED";
}

/** Keys of features that aren't available are dropped (for landing-page and menu decisions). */
export function withoutUnavailableFeatureKeys(
  permissions: Record<string, boolean>,
  available: ReadonlySet<FeatureKey>
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(permissions)) {
    const feature = featureForPermissionKey(key);
    if (feature && !available.has(feature)) continue;
    out[key] = value;
  }
  return out;
}
