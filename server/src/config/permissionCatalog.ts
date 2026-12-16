// Every permission key a customer can hold in memberships.permissions or put
// on an invite. The server refuses any other key, so a crafted request can't
// store keys the app never shows. Keep in step with PERMISSION_GROUPS in
// client/src/pages/SettingsPage.tsx (a test checks they match).

export const PERMISSION_KEYS = [
  "yield:view",
  "yield:edit",
  "irrigation:view",
  "irrigation:edit",
  "pest:view",
  "pest:edit",
  "quality:view",
  "quality:edit",
  "quality:bonuses_view",
  "quality:bonuses_edit",
  "greenhouse_setup:view",
  "greenhouse_setup:edit",
  "cases:view",
  "cases:edit",
  "food_safety:view",
  "food_safety:edit",
  "food_safety:delete_reports",
  "calibration:view",
  "calibration:edit",
  "calibration:delete_records",
  "maintenance:view",
  "maintenance:edit",
  "plant_stages:view",
  "plant_stages:edit",
  "mobile:access",
  "mobile:daily_yield",
  "mobile:irrigation",
  "mobile:pest",
  "mobile:quality",
  "mobile:food_safety",
  "mobile:calibration",
  "mobile:maintenance",
  "mobile:plant_stages",
  "admin:invite_users"
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];

const KNOWN = new Set<string>(PERMISSION_KEYS);

export function isKnownPermissionKey(key: string): key is PermissionKey {
  return KNOWN.has(key);
}

// Keys that hand out user-management power. Only an owner may grant or remove
// them, the same as the admin role itself.
export const OWNER_ONLY_PERMISSION_KEYS: ReadonlySet<string> = new Set(["admin:invite_users"]);
