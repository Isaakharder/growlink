// Blocks every request under a feature's API prefixes when GrowLink hasn't
// enabled the feature for the request's organization. Applies to owners and
// admins too. Mount after requireOrganizationContext (app.ts), once per
// prefix in config/features.ts, so routes added later are covered.
//
// In log mode (FEATURE_ACCESS_ENFORCEMENT unset or "log") nothing is
// blocked; would-be blocks are recorded for the rollout check.
import type { NextFunction, Request, Response } from "express";
import { type FeatureKey, FEATURE_NOT_ENABLED_MESSAGE } from "../config/features";
import { decideFeature } from "../lib/featureAccess";

export function featureNotEnabled(res: Response, feature: FeatureKey) {
  return res.status(403).json({ code: "FEATURE_NOT_ENABLED", feature, message: FEATURE_NOT_ENABLED_MESSAGE });
}

export function featureCheckFailed(res: Response) {
  return res.status(503).json({ code: "FEATURE_CHECK_FAILED", message: "Couldn't check feature access. Please try again." });
}

export function requireFeature(feature: FeatureKey) {
  return async function featureMiddleware(req: Request, res: Response, next: NextFunction) {
    if (!req.organizationId) {
      return res.status(401).json({ message: "Authentication is required." });
    }
    const decision = await decideFeature(req, feature);
    if (decision === "allow") return next();
    if (decision === "error") return featureCheckFailed(res);
    return featureNotEnabled(res, feature);
  };
}
