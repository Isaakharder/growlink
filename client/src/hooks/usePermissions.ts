import { useCallback } from "react";
import { type AccessCheck, useMembership } from "../contexts/MembershipContext";
import { type FeatureKey, featureForPermissionKey } from "../lib/features";

export type PermissionsHook = {
  loading: boolean;
  isOwnerOrAdmin: boolean;
  can: (permission: string) => boolean;
  canAny: (permissions: string[]) => boolean;
  // GrowLink has enabled the feature for the organization (lib/features.ts).
  hasFeature: (feature: FeatureKey) => boolean;
  // Whether the server could be asked (see MembershipContext).
  accessCheck: AccessCheck;
};

export function usePermissions(): PermissionsHook {
  const { loading, role, permissions, availableFeatures, accessCheck } = useMembership();

  const isOwnerOrAdmin = role === "owner" || role === "admin";

  const hasFeature = useCallback((feature: FeatureKey) => availableFeatures.has(feature), [availableFeatures]);

  // A key that belongs to a feature the organization doesn't have is never
  // held — for owners and admins too, and while loading (so a feature the
  // customer hasn't been given never flashes into the menu).
  // Otherwise, while loading we return true so nav items don't flash-disappear
  // on mount. RequirePermission guards the actual page content with an
  // explicit loading check, so this optimistic return does not leak
  // restricted content.
  const can = useCallback(
    (permission: string): boolean => {
      const feature = featureForPermissionKey(permission);
      if (feature && !availableFeatures.has(feature)) return false;
      if (loading) return true;
      if (role === "owner" || role === "admin") return true;
      return permissions[permission] === true;
    },
    [loading, role, permissions, availableFeatures]
  );

  const canAny = useCallback((keys: string[]): boolean => keys.some((k) => can(k)), [can]);

  return { loading, isOwnerOrAdmin, can, canAny, hasFeature, accessCheck: accessCheck ?? "ok" };
}
