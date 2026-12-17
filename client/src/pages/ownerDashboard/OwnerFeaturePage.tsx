import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { type CustomerRow, type FeatureCustomersResponse, ApiError, CHANGES_DISABLED_REASON, formatDate, ownerApi } from "./api";
import { type AccessChange, AccessChangeDialog, EnforcementBanner, OwnerShell, PlatformAdminOnly } from "./components";
import {
  cardStyle,
  disabledStyle,
  errorBannerStyle,
  inputStyle,
  mutedTextStyle,
  pillStyle,
  primaryButtonStyle,
  sectionTitleStyle,
  tableStyle,
  tdStyle,
  thStyle
} from "./styles";

// Feature-first: "Who has Food Safety?" / "Who has IPM?"
function OwnerFeatureView() {
  const { featureKey = "" } = useParams();
  const [data, setData] = useState<FeatureCustomersResponse | null>(null);
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [grantTo, setGrantTo] = useState("");
  const [change, setChange] = useState<AccessChange | null>(null);

  const load = useCallback(() => {
    Promise.all([ownerApi.feature(featureKey), ownerApi.customers()])
      .then(([feature, list]) => {
        setData(feature);
        setCustomers(list.customers);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Couldn't load this feature."));
  }, [featureKey]);

  useEffect(load, [load]);

  const comingSoon = data?.feature.status === "coming_soon";
  const without = customers.filter((c) => !c.features[featureKey]?.enabled);
  const grantLocked = !data?.changesAllowed || comingSoon || !grantTo;

  function openGrant() {
    const org = customers.find((c) => c.id === grantTo);
    if (!org || !data) return;
    setChange({
      organizationId: org.id,
      organizationName: org.name,
      feature: { key: data.feature.key, name: data.feature.name },
      enable: true,
      usersWithAccess: 0,
      usersWithStoredPermissions: 0,
      hasSavedData: false
    });
  }

  const title = data ? `Who has ${data.feature.name}?` : "Feature";
  return (
    <OwnerShell title={title}>
      {data ? <EnforcementBanner enforcement={data.enforcement} /> : null}
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      {!data && !error ? <p style={mutedTextStyle}>Loading…</p> : null}
      {data ? (
        <>
          <section style={cardStyle} aria-label="Customers with this feature">
            <h2 style={sectionTitleStyle}>
              {data.feature.name}
              {comingSoon ? <span style={pillStyle("soon")}>Coming soon</span> : null}
              <span style={{ ...mutedTextStyle, margin: 0 }}>
                {data.organizations.length} of {data.totalOrganizations} customers
              </span>
            </h2>
            {comingSoon ? (
              <p style={mutedTextStyle}>{data.feature.name} hasn't launched. Granting unlocks when it does; every customer starts with it off.</p>
            ) : null}
            {data.organizations.length === 0 ? (
              <p style={mutedTextStyle}>No customers have {data.feature.name}.</p>
            ) : (
              <table style={tableStyle}>
                <thead>
                  <tr>
                    <th style={thStyle}>Customer</th>
                    <th style={thStyle}>Since</th>
                    <th style={thStyle}>Users with access</th>
                    <th style={thStyle}>Last activity</th>
                    <th style={thStyle}>Saved data</th>
                  </tr>
                </thead>
                <tbody>
                  {data.organizations.map((o) => (
                    <tr key={o.id}>
                      <td style={tdStyle}>
                        <Link to={`/admin/access/customers/${o.id}`}>{o.name}</Link>
                      </td>
                      <td style={tdStyle}>{formatDate(o.enabledSince)}</td>
                      <td style={tdStyle}>{o.usersWithAccess}</td>
                      <td style={tdStyle}>{formatDate(o.lastActivityAt)}</td>
                      <td style={tdStyle}>{o.hasSavedData ? "Yes" : "None"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section style={cardStyle} aria-label={`Grant ${data.feature.name}`}>
            <h2 style={sectionTitleStyle}>Grant to a customer</h2>
            <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
              <select
                aria-label="Customer"
                value={grantTo}
                onChange={(e) => setGrantTo(e.target.value)}
                disabled={!data.changesAllowed || comingSoon}
                style={{ ...inputStyle, maxWidth: 360 }}
              >
                <option value="">Choose a customer without {data.feature.name}…</option>
                {without.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={openGrant}
                disabled={grantLocked}
                title={comingSoon ? `${data.feature.name} hasn't launched yet.` : !data.changesAllowed ? CHANGES_DISABLED_REASON : undefined}
                style={{ ...primaryButtonStyle, ...(grantLocked ? disabledStyle : {}) }}
              >
                Grant…
              </button>
            </div>
            <p style={{ ...mutedTextStyle, marginTop: "0.5rem" }}>To revoke, open the customer.</p>
          </section>
        </>
      ) : null}

      {change ? (
        <AccessChangeDialog
          change={change}
          onClose={() => setChange(null)}
          onDone={() => {
            setChange(null);
            setGrantTo("");
            load();
          }}
        />
      ) : null}
    </OwnerShell>
  );
}

export function OwnerFeaturePage() {
  return (
    <PlatformAdminOnly>
      <OwnerFeatureView />
    </PlatformAdminOnly>
  );
}
