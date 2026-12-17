import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { usePlatformAdmin } from "../../hooks/usePlatformAdmin";
import {
  type AccessEvent,
  type CatalogFeature,
  type Enforcement,
  ApiError,
  CHANGES_DISABLED_REASON,
  formatDateTime,
  ownerApi
} from "./api";
import {
  cardStyle,
  dangerButtonStyle,
  descriptionStyle,
  disabledStyle,
  errorBannerStyle,
  inputStyle,
  mutedTextStyle,
  noticeBannerStyle,
  okBannerStyle,
  pageStyle,
  pillStyle,
  primaryButtonStyle,
  secondaryButtonStyle,
  tableStyle,
  tdStyle,
  thStyle,
  titleStyle
} from "./styles";

// ── shell ────────────────────────────────────────────────────────────────────

const TABS = [
  { to: "/admin/access", label: "Customers", end: true },
  { to: "/admin/access/features/food_safety", label: "Who has Food Safety?" },
  { to: "/admin/access/features/ipm", label: "Who has IPM?" },
  { to: "/admin/access/history", label: "Change history" }
];

/**
 * GrowLink platform admins only (ADMIN_USER_IDS, via /api/admin/check). A
 * customer's owner or admin role doesn't count. The page isn't rendered, so
 * it requests nothing, until the check passes. The server refuses everyone
 * else regardless: every /api/admin/feature-access route uses
 * requireAdminUser.
 */
export function PlatformAdminOnly({ children }: { children: ReactNode }) {
  const { loading, isPlatformAdmin } = usePlatformAdmin();
  if (loading) return null;
  if (!isPlatformAdmin) {
    return (
      <div style={pageStyle}>
        <p style={mutedTextStyle}>This page is only available to GrowLink platform admins.</p>
      </div>
    );
  }
  return <>{children}</>;
}

/** Title, description and the dashboard's tabs. */
export function OwnerShell({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <div style={pageStyle}>
      <p style={{ ...descriptionStyle, margin: "0 0 0.2rem", fontWeight: 600, letterSpacing: "0.02em" }}>GrowLink Owner · Feature access</p>
      <h1 style={titleStyle}>{title}</h1>
      {description ? <p style={descriptionStyle}>{description}</p> : null}
      <nav aria-label="Feature access" style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", margin: "0.9rem 0 1rem" }}>
        {TABS.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            end={tab.end}
            style={({ isActive }) => ({
              ...secondaryButtonStyle,
              textDecoration: "none",
              ...(isActive ? { background: "var(--brand)", color: "#fff", borderColor: "var(--brand)" } : {})
            })}
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
      {children}
    </div>
  );
}

/** Log-only rollout status: what enforcement would block, and why changes are locked. */
export function EnforcementBanner({ enforcement }: { enforcement: Enforcement }) {
  const [report, setReport] = useState<Awaited<ReturnType<typeof ownerApi.status>> | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});

  useEffect(() => {
    if (enforcement !== "log") return;
    let cancelled = false;
    void Promise.all([ownerApi.status(), ownerApi.customers()])
      .then(([status, customers]) => {
        if (cancelled) return;
        setReport(status);
        setNames(Object.fromEntries(customers.customers.map((c) => [c.id, c.name])));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [enforcement]);

  if (enforcement === "enforce") {
    return <p style={okBannerStyle}>Server enforcement is on. Changes here apply to the customer's next request.</p>;
  }
  const blocks = report?.rollout.wouldBlock ?? [];
  return (
    <div style={noticeBannerStyle} role="status">
      <strong>Log-only mode.</strong> Nothing is blocked yet, and grant/revoke stay locked until server enforcement is on.
      {report ? (
        <>
          {" "}
          Since {formatDateTime(report.rollout.trackingSince)}:{" "}
          {blocks.length === 0 ? (
            <strong>no requests would have been blocked.</strong>
          ) : (
            <>
              requests that would have been blocked:
              <ul style={{ margin: "0.3rem 0 0", paddingLeft: "1.1rem" }}>
                {blocks.map((b) => (
                  <li key={`${b.organizationId}|${b.feature}`}>
                    {names[b.organizationId] ?? b.organizationId}, {b.feature}: {b.count} (last {b.lastMethod} {b.lastPath},{" "}
                    {formatDateTime(b.lastAt)})
                  </li>
                ))}
              </ul>
            </>
          )}
          {report.rollout.lookupErrors.count > 0 ? (
            <> Feature lookups failed {report.rollout.lookupErrors.count} time(s), last {formatDateTime(report.rollout.lookupErrors.lastAt)}.</>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function FeaturePill({ enabled, status }: { enabled: boolean; status: CatalogFeature["status"] }) {
  if (status === "coming_soon" && !enabled) return <span style={pillStyle("soon")}>Coming soon</span>;
  return enabled ? <span style={pillStyle("on")}>● On</span> : <span style={pillStyle("off")}>○ Off</span>;
}

// ── history ──────────────────────────────────────────────────────────────────

export function HistoryTable({ events, featureNames, showCustomer }: { events: AccessEvent[]; featureNames: Record<string, string>; showCustomer: boolean }) {
  if (events.length === 0) return <p style={mutedTextStyle}>No access changes yet.</p>;
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={tableStyle}>
        <thead>
          <tr>
            <th style={thStyle}>When</th>
            {showCustomer ? <th style={thStyle}>Customer</th> : null}
            <th style={thStyle}>Feature</th>
            <th style={thStyle}>Change</th>
            <th style={thStyle}>By</th>
            <th style={thStyle}>Reason</th>
          </tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.id}>
              <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{formatDateTime(e.createdAt)}</td>
              {showCustomer ? (
                <td style={tdStyle}>
                  <NavLink to={`/admin/access/customers/${e.organizationId}`}>{e.organizationName}</NavLink>
                </td>
              ) : null}
              <td style={tdStyle}>{featureNames[e.feature] ?? e.feature}</td>
              <td style={tdStyle}>{e.enabled ? "Granted" : "Revoked"}</td>
              <td style={tdStyle}>{e.source === "rollout_seed" ? "Launch (kept existing use)" : (e.actorEmail ?? e.actorUserId ?? "—")}</td>
              <td style={tdStyle}>{e.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── grant / revoke ───────────────────────────────────────────────────────────

export type AccessChange = {
  organizationId: string;
  organizationName: string;
  feature: { key: string; name: string };
  enable: boolean;
  usersWithAccess: number;
  usersWithStoredPermissions: number;
  hasSavedData: boolean;
};

/**
 * Confirms a grant or revoke. Every change needs a reason. Revoking a
 * feature the customer has saved data in also needs their name typed.
 * Nothing is deleted either way.
 */
export function AccessChangeDialog({ change, onClose, onDone }: { change: AccessChange; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [typedName, setTypedName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsName = !change.enable && change.hasSavedData;
  const nameMatches = typedName.trim().toLocaleLowerCase() === change.organizationName.trim().toLocaleLowerCase();
  const canSubmit = reason.trim().length >= 3 && (!needsName || nameMatches) && !saving;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      await ownerApi.setAccess(change.organizationId, change.feature.key, {
        enabled: change.enable,
        reason: reason.trim(),
        ...(needsName ? { confirmOrganizationName: typedName.trim() } : {})
      });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't change access. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const verb = change.enable ? "Grant" : "Revoke";
  return (
    <div role="dialog" aria-modal="true" aria-label={`${verb} ${change.feature.name} for ${change.organizationName}`} style={overlayStyle}>
      <form onSubmit={submit} style={{ ...cardStyle, maxWidth: 520, width: "100%", margin: 0 }}>
        <h2 style={{ ...titleStyle, fontSize: "1.1rem" }}>
          {verb} {change.feature.name} for {change.organizationName}?
        </h2>
        {change.enable ? (
          <p style={descriptionStyle}>
            Owners and admins get it right away; members need its permissions, which their admins can then grant.
            {change.usersWithStoredPermissions > 0
              ? ` ${change.usersWithStoredPermissions} member(s) already hold ${change.feature.name} permissions and regain access.`
              : ""}{" "}
            Any earlier records become visible again.
          </p>
        ) : (
          <p style={descriptionStyle}>
            {change.usersWithAccess} user(s) lose access on their next request. No records, settings or user permissions are
            deleted; granting it again restores everything. Unsent entries on their devices wait until access returns.
          </p>
        )}

        <label style={{ display: "block", margin: "0.9rem 0 0.3rem", fontSize: "0.85rem", fontWeight: 600 }} htmlFor="access-reason">
          Reason (required)
        </label>
        <textarea
          id="access-reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          maxLength={500}
          style={inputStyle}
          placeholder={change.enable ? "e.g. Signed Food Safety add-on, contract 2027-01" : "e.g. Contract ended"}
        />

        {needsName ? (
          <>
            <label style={{ display: "block", margin: "0.9rem 0 0.3rem", fontSize: "0.85rem", fontWeight: 600 }} htmlFor="access-confirm-name">
              This customer has saved {change.feature.name} data. Type "{change.organizationName}" to confirm.
            </label>
            <input id="access-confirm-name" value={typedName} onChange={(e) => setTypedName(e.target.value)} style={inputStyle} autoComplete="off" />
          </>
        ) : null}

        {error ? <p style={{ ...errorBannerStyle, marginTop: "0.8rem" }}>{error}</p> : null}

        <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end", marginTop: "1rem" }}>
          <button type="button" onClick={onClose} style={secondaryButtonStyle}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            style={{ ...(change.enable ? primaryButtonStyle : dangerButtonStyle), ...(canSubmit ? {} : disabledStyle) }}
          >
            {saving ? "Saving…" : `${verb} access`}
          </button>
        </div>
      </form>
    </div>
  );
}

/** The grant/revoke button: locked until enforcement is on, and for coming-soon features. */
export function AccessButton({
  feature,
  enabled,
  changesAllowed,
  onClick
}: {
  feature: CatalogFeature;
  enabled: boolean;
  changesAllowed: boolean;
  onClick: () => void;
}) {
  const comingSoon = feature.status === "coming_soon";
  const locked = !changesAllowed || (comingSoon && !enabled);
  const title = comingSoon && !enabled ? `${feature.name} hasn't launched yet.` : !changesAllowed ? CHANGES_DISABLED_REASON : undefined;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={locked}
      title={title}
      style={{ ...(enabled ? secondaryButtonStyle : primaryButtonStyle), ...(locked ? disabledStyle : {}) }}
    >
      {enabled ? "Revoke…" : comingSoon ? "Coming soon" : "Grant…"}
    </button>
  );
}

const overlayStyle = {
  position: "fixed",
  inset: 0,
  background: "rgba(15, 23, 20, 0.45)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "1rem",
  zIndex: 1000
} as const;
