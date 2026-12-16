import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { usePermissions } from "../../hooks/usePermissions";
import { useMembership } from "../../contexts/MembershipContext";
import { getDefaultRoute } from "../../utils/getDefaultRoute";
import { featureForPermissionKey, FEATURE_NOT_ENABLED_MESSAGE } from "../../lib/features";

type Props = {
  // A single required permission, or a list where holding ANY one of them
  // grants access (mirrors the server's requireAnyPermission/canAny pattern
  // — e.g. mobile irrigation access is granted by mobile:irrigation OR
  // irrigation:view OR irrigation:edit).
  permission: string | string[];
  children: ReactNode;
};

// Renders children when the current user holds the required permission(s).
// Returns null while membership is loading to avoid a flash of restricted
// content; once loaded, shows FeatureNotEnabled when every required key
// belongs to a feature GrowLink hasn't enabled for the organization (e.g. an
// old Food Safety link), else Unauthorized if access is denied.
export function RequirePermission({ permission, children }: Props) {
  const { loading, can, canAny, hasFeature } = usePermissions();

  if (loading) return null;
  const keys = Array.isArray(permission) ? permission : [permission];
  const allowed = Array.isArray(permission) ? canAny(permission) : can(permission);
  if (!allowed) {
    const featureOff = keys.every((key) => {
      const feature = featureForPermissionKey(key);
      return feature !== null && !hasFeature(feature);
    });
    return featureOff ? <FeatureNotEnabled /> : <Unauthorized />;
  }
  return <>{children}</>;
}

function useHomeRoute() {
  const { role, permissions, availableFeatures } = useMembership();
  return getDefaultRoute(role, permissions, availableFeatures);
}

// Shown for any page of a feature GrowLink hasn't enabled for the
// organization — including old links and deep links into the mobile apps.
export function FeatureNotEnabled() {
  const home = useHomeRoute();
  return (
    <div role="status" style={noticeStyle}>
      <p style={noticeTitleStyle}>{FEATURE_NOT_ENABLED_MESSAGE}</p>
      <Link to={home} style={homeLinkStyle}>
        Go to Home
      </Link>
    </div>
  );
}

const noticeStyle = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  padding: "3.5rem 1.5rem",
  textAlign: "center",
  gap: "0.55rem",
} as const;

const noticeTitleStyle = {
  margin: 0,
  fontSize: "1.05rem",
  fontWeight: 600,
  color: "var(--text)",
} as const;

const homeLinkStyle = {
  marginTop: "0.5rem",
  display: "inline-block",
  padding: "0.48rem 1.1rem",
  background: "var(--brand)",
  color: "#fff",
  borderRadius: 8,
  textDecoration: "none",
  fontSize: "0.875rem",
  fontWeight: 600,
} as const;

export function Unauthorized() {
  const home = useHomeRoute();

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: "3.5rem 1.5rem",
        textAlign: "center",
        gap: "0.55rem",
      }}
    >
      <p
        style={{
          margin: 0,
          fontSize: "1.05rem",
          fontWeight: 600,
          color: "var(--text)",
        }}
      >
        You don't have access to this page.
      </p>
      <p
        style={{
          margin: 0,
          fontSize: "0.88rem",
          color: "var(--text-muted)",
        }}
      >
        Contact your organization owner to request access.
      </p>
      <Link
        to={home}
        style={{
          marginTop: "0.5rem",
          display: "inline-block",
          padding: "0.48rem 1.1rem",
          background: "var(--brand)",
          color: "#fff",
          borderRadius: 8,
          textDecoration: "none",
          fontSize: "0.875rem",
          fontWeight: 600,
        }}
      >
        Go to Home
      </Link>
    </div>
  );
}
