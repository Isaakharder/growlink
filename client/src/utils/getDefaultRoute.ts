import { MAINTENANCE_ACCESS_PERMISSIONS } from "../pages/maintenance/access";
import { type FeatureKey, LEGACY_AVAILABLE_FEATURES, withoutUnavailableFeatureKeys } from "../lib/features";

// Desktop permission keys — any one of these means the user has web/dashboard access.
const DESKTOP_PERMISSIONS = [
  "yield:view",
  "yield:edit",
  "irrigation:view",
  "irrigation:edit",
  "pest:view",
  "pest:edit",
  "quality:view",
  "quality:edit",
  "greenhouse_setup:view",
  "greenhouse_setup:edit",
  "cases:view",
  "cases:edit",
  "food_safety:view",
  "food_safety:edit",
  "plant_stages:view",
  "plant_stages:edit",
];

// Mobile permission keys — any one of these means the user has mobile access.
// mobile:access is the master gate enforced by MobileLayout.
//
// The Maintenance keys come from MAINTENANCE_ACCESS_PERMISSIONS (not
// written out here) because there is no desktop Maintenance page yet — the
// module is mobile-only in v1, so holding only those keys must land a
// member on /mobile, not "/" — and sourcing them from the same constant
// the route guards and Mobile Home card use means this list can't drift
// out of sync with who can actually reach /mobile/maintenance.
const MOBILE_PERMISSIONS = [
  "mobile:access",
  "mobile:daily_yield",
  "mobile:irrigation",
  "mobile:pest",
  "mobile:quality",
  "mobile:food_safety",
  "mobile:plant_stages",
  ...MAINTENANCE_ACCESS_PERMISSIONS,
];

/**
 * Returns the correct landing route for a user based on their role and permissions.
 *
 * Rules:
 *   owner | admin           → "/"         (full access, no permission check needed)
 *   member with any desktop → "/"         (desktop wins even if mobile is also present)
 *   member with only mobile → "/mobile"
 *   member with nothing     → "/no-access"
 *
 * On the native iOS build, "/" isn't a dead end for an owner/admin — the
 * native router (router/nativeRoutes.tsx) redirects its own bare "/" to
 * "/mobile", since there's no desktop dashboard to send them to natively.
 * That redirect lives in the router, not here, so this function doesn't
 * need to know which build it's running under.
 *
 * Keys of features GrowLink hasn't enabled for the organization don't count
 * (a member holding only Food Safety keys while Food Safety is off has no
 * access). Without availableFeatures, every live feature is assumed.
 */
export function getDefaultRoute(
  role: string | null,
  rawPermissions: Record<string, boolean>,
  availableFeatures: ReadonlySet<FeatureKey> = new Set(LEGACY_AVAILABLE_FEATURES)
): string {
  // Owners and admins bypass all permission checks; always send to dashboard.
  if (role === "owner" || role === "admin") return "/";

  const permissions = withoutUnavailableFeatureKeys(rawPermissions, availableFeatures);

  // Any desktop permission → dashboard.
  if (DESKTOP_PERMISSIONS.some((k) => permissions[k] === true)) return "/";

  // Only mobile permissions left → mobile landing.
  if (MOBILE_PERMISSIONS.some((k) => permissions[k] === true)) return "/mobile";

  return "/no-access";
}
