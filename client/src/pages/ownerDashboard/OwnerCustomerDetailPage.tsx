import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { type CustomerDetailResponse, ApiError, formatDate, ownerApi } from "./api";
import { type AccessChange, AccessButton, AccessChangeDialog, EnforcementBanner, FeaturePill, HistoryTable, OwnerShell, PlatformAdminOnly } from "./components";
import { cardStyle, errorBannerStyle, mutedTextStyle, sectionTitleStyle, tableStyle, tdStyle, thStyle } from "./styles";

// One customer: its features (with who can use them and what data they hold),
// grant/revoke, and the history of every change.
function OwnerCustomerDetailView() {
  const { organizationId = "" } = useParams();
  const [data, setData] = useState<CustomerDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [change, setChange] = useState<AccessChange | null>(null);

  const load = useCallback(() => {
    ownerApi
      .customer(organizationId)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Couldn't load this customer."));
  }, [organizationId]);

  useEffect(load, [load]);

  const featureNames = Object.fromEntries((data?.features ?? []).map((f) => [f.key, f.name]));

  return (
    <OwnerShell title={data?.organization.name ?? "Customer"} description={data ? `${data.organization.memberCount} member(s) · owner ${data.organization.ownerEmails.join(", ") || "—"} · customer since ${formatDate(data.organization.createdAt)}` : undefined}>
      {data ? <EnforcementBanner enforcement={data.enforcement} /> : null}
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      {!data && !error ? <p style={mutedTextStyle}>Loading…</p> : null}
      {data ? (
        <>
          <section style={cardStyle} aria-label="Features">
            <h2 style={sectionTitleStyle}>Features</h2>
            <table style={tableStyle}>
              <thead>
                <tr>
                  <th style={thStyle}>Feature</th>
                  <th style={thStyle}>Access</th>
                  <th style={thStyle}>Users with access</th>
                  <th style={thStyle}>Saved data</th>
                  <th style={thStyle}>Last activity</th>
                  <th style={thStyle}>Since</th>
                  <th style={thStyle} />
                </tr>
              </thead>
              <tbody>
                {data.features.map((f) => (
                  <tr key={f.key}>
                    <td style={tdStyle}>{f.name}</td>
                    <td style={tdStyle}>
                      <FeaturePill enabled={f.enabled} status={f.status} />
                    </td>
                    <td style={tdStyle}>{f.enabled ? f.usersWithAccess : "—"}</td>
                    <td style={tdStyle}>{f.usage.hasSavedData ? `${f.usage.totalRecords.toLocaleString()} records` : "None"}</td>
                    <td style={tdStyle}>{formatDate(f.usage.lastActivityAt)}</td>
                    <td style={tdStyle}>{f.enabled ? formatDate(f.updatedAt) : "—"}</td>
                    <td style={{ ...tdStyle, textAlign: "right" }}>
                      <AccessButton
                        feature={f}
                        enabled={f.enabled}
                        changesAllowed={data.changesAllowed}
                        onClick={() =>
                          setChange({
                            organizationId: data.organization.id,
                            organizationName: data.organization.name,
                            feature: { key: f.key, name: f.name },
                            enable: !f.enabled,
                            usersWithAccess: f.usersWithAccess,
                            usersWithStoredPermissions: f.usersWithStoredPermissions,
                            hasSavedData: f.usage.hasSavedData
                          })
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section style={cardStyle} aria-label="Change history">
            <h2 style={sectionTitleStyle}>Change history</h2>
            <HistoryTable events={data.history} featureNames={featureNames} showCustomer={false} />
          </section>
        </>
      ) : null}

      {change ? (
        <AccessChangeDialog
          change={change}
          onClose={() => setChange(null)}
          onDone={() => {
            setChange(null);
            load();
          }}
        />
      ) : null}
    </OwnerShell>
  );
}

export function OwnerCustomerDetailPage() {
  return (
    <PlatformAdminOnly>
      <OwnerCustomerDetailView />
    </PlatformAdminOnly>
  );
}
