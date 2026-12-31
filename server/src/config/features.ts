// Features GrowLink grants per organization from the owner dashboard.
//
// An organization reaches a feature only when GrowLink has enabled it for
// them (organization_features, migration 0170) AND the user is an
// owner/admin or holds one of its permission keys. Customer admins manage
// permission keys inside enabled features; they can't enable a feature.
//
// To add a feature (IPM is the worked example, not built yet):
//   1. Migration: insert into platform_features (status 'coming_soon', then
//      a later migration sets 'live' when it launches).
//   2. Here: its permission keys, API path prefix and the tables that hold
//      its saved data (used to require name confirmation before a revoke).
//   3. app.ts: requireFeature("<key>") is mounted for every apiPrefix below.
//   4. Client: the same key in client/src/lib/features.ts.
// No other access code is needed.

export type FeatureKey = "food_safety" | "ipm";

export type FeatureDefinition = {
  key: FeatureKey;
  name: string;
  // Every permission key that belongs to the feature. A key of a feature the
  // organization doesn't have counts as not held, even for owners/admins.
  permissionKeys: readonly string[];
  // Express path prefixes under /api, all blocked when the feature is off.
  apiPrefixes: readonly string[];
  // Tables with organization_id that hold the customer's saved records.
  // Any row means "has saved data": revoking then needs name confirmation.
  dataTables: readonly string[];
  // Timestamp columns shown as "last activity" in the owner dashboard.
  activityColumns: readonly { table: string; column: string }[];
};

export const FEATURES: Readonly<Record<FeatureKey, FeatureDefinition>> = {
  food_safety: {
    key: "food_safety",
    name: "Food Safety",
    permissionKeys: ["food_safety:view", "food_safety:edit", "food_safety:delete_reports", "mobile:food_safety"],
    apiPrefixes: ["/food-safety"],
    dataTables: [
      "food_safety_cleaning_locations",
      "food_safety_cleaning_tasks",
      "food_safety_cleaning_checklists",
      "food_safety_cleaning_reports",
      "food_safety_h1_logs"
    ],
    activityColumns: [
      { table: "food_safety_cleaning_reports", column: "completed_at" },
      { table: "food_safety_cleaning_checklists", column: "created_at" }
    ]
  },
  ipm: {
    key: "ipm",
    name: "IPM",
    // Not in the permission catalog until IPM launches, so only owners and
    // admins hold them. routes/ipm.ts (A1) also requires IPM to be enabled
    // for the organization in log mode, so it stays closed while coming soon.
    // pricing:* (A4a) guard negotiated prices and, later, costs.
    permissionKeys: ["ipm:view", "ipm:edit", "mobile:ipm", "pricing:view", "pricing:edit"],
    apiPrefixes: ["/ipm"],
    dataTables: [],
    activityColumns: []
  }
};

export const FEATURE_KEYS = Object.keys(FEATURES) as FeatureKey[];

export function isFeatureKey(value: unknown): value is FeatureKey {
  return typeof value === "string" && (FEATURE_KEYS as string[]).includes(value);
}

const FEATURE_BY_PERMISSION = new Map<string, FeatureKey>(
  FEATURE_KEYS.flatMap((key) => FEATURES[key].permissionKeys.map((perm) => [perm, key] as const))
);

/** The feature a permission key belongs to, or null for keys outside any feature. */
export function featureForPermissionKey(permissionKey: string): FeatureKey | null {
  return FEATURE_BY_PERMISSION.get(permissionKey) ?? null;
}

// ── enforcement mode ─────────────────────────────────────────────────────────
// FEATURE_ACCESS_ENFORCEMENT=enforce  blocks requests for features an
//                                      organization doesn't have.
// anything else (default "log")        allows them and records what WOULD be
//                                      blocked, for the log-only rollout.
// The owner dashboard refuses grant/revoke until it is "enforce", so a
// revoke can never appear to work while requests are still allowed.
export type EnforcementMode = "log" | "enforce";

export function getEnforcementMode(): EnforcementMode {
  return (process.env.FEATURE_ACCESS_ENFORCEMENT ?? "").trim().toLowerCase() === "enforce" ? "enforce" : "log";
}

export const FEATURE_NOT_ENABLED_MESSAGE = "This feature isn't enabled for your organization. Contact GrowLink.";
