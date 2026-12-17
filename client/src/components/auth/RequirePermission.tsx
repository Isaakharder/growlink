import { useState, type ReactNode } from "react";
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
// old Food Safety link), else Unauthorized if access is denied. When the
// server couldn't be asked (MembershipContext accessCheck), shows a retry
// state instead, so a server error never looks like lost access.
export function RequirePermission({ permission, children }: Props) {
  const { loading, can, canAny, hasFeature } = usePermissions();
  const { accessCheck } = useMembership();

  if (loading) return null;
  if (accessCheck === "unavailable") return <AccessCheckFailed />;
  const keys = Array.isArray(permission) ? permission : [permission];
  if (accessCheck === "unverified" && keys.every((key) => featureForPermissionKey(key) !== null)) {
    return <AccessCheckFailed />;
  }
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

// The server couldn't confirm access (an error, not a decision). Nothing is
// taken away; the user can retry, and access is also re-read on focus.
export function AccessCheckFailed() {
  const { refresh } = useMembership();
  const [retrying, setRetrying] = useState(false);
  async function retry() {
    setRetrying(true);
    try {
      await refresh();
    } finally {
      setRetrying(false);
    }
  }
  return (
    <div role="alert" style={noticeStyle}>
      <p style={noticeTitleStyle}>We couldn't check your access right now.</p>
      <p style={noticeTextStyle}>Nothing has changed on your account. Please try again in a moment.</p>
      <button type="button" onClick={() => void retry()} disabled={retrying} style={{ ...homeLinkStyle, border: "none", cursor: "pointer" }}>
        {retrying ? "Trying again…" : "Try again"}
      </button>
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

const noticeTextStyle = {
  margin: 0,
  fontSize: "0.88rem",
  color: "var(--text-muted)",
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
