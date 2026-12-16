// GET /api/me/access — what the signed-in user can reach, for the app's
// menus, route guards and offline sync. The server enforces the same rules
// on every request (requireFeature / requirePermission); this only lets the
// app hide what would be refused.
//
//   features[].enabled    GrowLink has turned the feature on for the org
//   features[].available  the app should treat it as on: in log mode every
//                         live feature (nothing is blocked yet), in enforce
//                         mode only enabled ones; never a coming-soon feature
import { Router, type Request, type Response } from "express";
import { supabase } from "../config/supabase";
import { FEATURES, FEATURE_KEYS, getEnforcementMode, isFeatureKey, type FeatureKey } from "../config/features";
import { getRequestFeatures } from "../lib/featureAccess";
import { sendSafeError } from "../utils/safeError";

const accessRouter = Router();

type CatalogRow = { key: FeatureKey; name: string; status: "live" | "coming_soon"; sort_order: number };

accessRouter.get("/me/access", async (req: Request, res: Response) => {
  const mode = getEnforcementMode();

  const { data: membership, error: membershipError } = await supabase
    .from("memberships")
    .select("role, position, permissions")
    .eq("user_id", req.userId)
    .eq("organization_id", req.organizationId)
    .maybeSingle();
  if (membershipError) {
    return sendSafeError(res, 500, "Failed to load your access.", "me/access membership error:", membershipError);
  }
  if (!membership) {
    return res.status(403).json({ message: "User is not assigned to an organization." });
  }

  const { data: org } = await supabase.from("organizations").select("name").eq("id", req.organizationId).maybeSingle();

  // Catalog from the database; if it can't be read, fall back to the code
  // registry (log mode only: enforce mode must not guess).
  let catalog: CatalogRow[];
  const catalogResult = await supabase.from("platform_features").select("key, name, status, sort_order").order("sort_order");
  if (catalogResult.error) {
    if (mode === "enforce") {
      return res.status(503).json({ code: "FEATURE_CHECK_FAILED", message: "Couldn't check feature access. Please try again." });
    }
    catalog = FEATURE_KEYS.map((key, i) => ({ key, name: FEATURES[key].name, status: key === "food_safety" ? "live" : "coming_soon", sort_order: i }));
  } else {
    catalog = ((catalogResult.data ?? []) as CatalogRow[]).filter((row) => isFeatureKey(row.key));
  }

  const orgFeatures = await getRequestFeatures(req);
  if (!orgFeatures.ok && mode === "enforce") {
    return res.status(503).json({ code: "FEATURE_CHECK_FAILED", message: "Couldn't check feature access. Please try again." });
  }
  const enabled = orgFeatures.ok ? orgFeatures.enabled : new Set<FeatureKey>();

  const features = catalog.map((row) => {
    const isEnabled = enabled.has(row.key);
    const available = row.status === "live" && (mode === "enforce" ? isEnabled : true);
    return {
      key: row.key,
      name: row.name,
      status: row.status,
      enabled: isEnabled,
      available,
      permissionKeys: FEATURES[row.key].permissionKeys
    };
  });

  const m = membership as { role: string; position: string | null; permissions: unknown };
  const permissions =
    m.permissions !== null && typeof m.permissions === "object" && !Array.isArray(m.permissions)
      ? (m.permissions as Record<string, unknown>)
      : {};

  return res.json({
    userId: req.userId,
    organizationId: req.organizationId,
    organizationName: (org as { name?: string } | null)?.name ?? null,
    role: m.role,
    position: m.position ?? null,
    permissions,
    enforcement: mode,
    features,
    availableFeatures: features.filter((f) => f.available).map((f) => f.key)
  });
});

export { accessRouter };
