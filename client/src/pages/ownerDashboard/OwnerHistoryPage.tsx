import { useEffect, useState } from "react";
import { type AccessEvent, type CatalogFeature, type CustomerRow, ApiError, ownerApi } from "./api";
import { HistoryTable, OwnerShell, PlatformAdminOnly } from "./components";
import { cardStyle, errorBannerStyle, inputStyle, mutedTextStyle } from "./styles";

// Every access change: who, when, what and why. Filter by customer or feature.
function OwnerHistoryView() {
  const [events, setEvents] = useState<AccessEvent[] | null>(null);
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [features, setFeatures] = useState<CatalogFeature[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [feature, setFeature] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    ownerApi
      .customers()
      .then((d) => {
        setCustomers(d.customers);
        setFeatures(d.features);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    setEvents(null);
    ownerApi
      .events({ organizationId: organizationId || undefined, feature: feature || undefined })
      .then((d) => {
        setEvents(d.events);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Couldn't load the history."));
  }, [organizationId, feature]);

  const featureNames = Object.fromEntries(features.map((f) => [f.key, f.name]));

  return (
    <OwnerShell title="Change history" description="Every grant and revoke, with who made it, when and why. History can't be edited or deleted.">
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      <div style={cardStyle}>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "0.75rem" }}>
          <select aria-label="Filter by customer" value={organizationId} onChange={(e) => setOrganizationId(e.target.value)} style={{ ...inputStyle, maxWidth: 320 }}>
            <option value="">All customers</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select aria-label="Filter by feature" value={feature} onChange={(e) => setFeature(e.target.value)} style={{ ...inputStyle, maxWidth: 220 }}>
            <option value="">All features</option>
            {features.map((f) => (
              <option key={f.key} value={f.key}>
                {f.name}
              </option>
            ))}
          </select>
        </div>
        {events === null && !error ? <p style={mutedTextStyle}>Loading…</p> : null}
        {events ? <HistoryTable events={events} featureNames={featureNames} showCustomer /> : null}
      </div>
    </OwnerShell>
  );
}

export function OwnerHistoryPage() {
  return (
    <PlatformAdminOnly>
      <OwnerHistoryView />
    </PlatformAdminOnly>
  );
}
