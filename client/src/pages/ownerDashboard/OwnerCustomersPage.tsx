import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { type CustomersResponse, ApiError, formatDate, ownerApi } from "./api";
import { EnforcementBanner, FeaturePill, OwnerShell, PlatformAdminOnly } from "./components";
import { cardStyle, errorBannerStyle, inputStyle, mutedTextStyle, tableStyle, tdStyle, thStyle } from "./styles";

// Every customer organization and the features GrowLink has enabled for it.
function OwnerCustomersView() {
  const [data, setData] = useState<CustomersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    ownerApi
      .customers()
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Couldn't load customers."));
  }, []);

  const rows = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const all = data?.customers ?? [];
    if (!q) return all;
    return all.filter((c) => c.name.toLocaleLowerCase().includes(q) || c.ownerEmails.some((e) => e.toLocaleLowerCase().includes(q)));
  }, [data, query]);

  return (
    <OwnerShell title="Customers" description="Every customer organization and the features GrowLink has enabled for it.">
      {data ? <EnforcementBanner enforcement={data.enforcement} /> : null}
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      <div style={cardStyle}>
        <input
          type="search"
          aria-label="Search customers"
          placeholder="Search customers by name or owner email…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ ...inputStyle, marginBottom: "0.75rem" }}
        />
        {!data && !error ? (
          <p style={mutedTextStyle}>Loading customers…</p>
        ) : rows.length === 0 ? (
          <p style={mutedTextStyle}>{query ? "No customers match your search." : "No customers yet."}</p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={tableStyle}>
              <thead>
                <tr>
                  <th style={thStyle}>Organization</th>
                  <th style={thStyle}>Owner</th>
                  <th style={{ ...thStyle, textAlign: "center" }}>Members</th>
                  {data!.features.map((f) => (
                    <th key={f.key} style={thStyle}>
                      {f.name}
                    </th>
                  ))}
                  <th style={thStyle}>Access changed</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td style={tdStyle}>
                      <Link to={`/admin/access/customers/${c.id}`}>{c.name}</Link>
                    </td>
                    <td style={tdStyle}>{c.ownerEmails.join(", ") || "—"}</td>
                    <td style={{ ...tdStyle, textAlign: "center" }}>{c.memberCount}</td>
                    {data!.features.map((f) => (
                      <td key={f.key} style={tdStyle}>
                        <FeaturePill enabled={c.features[f.key]?.enabled === true} status={f.status} />
                      </td>
                    ))}
                    <td style={tdStyle}>{formatDate(c.lastChangedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </OwnerShell>
  );
}

export function OwnerCustomersPage() {
  return (
    <PlatformAdminOnly>
      <OwnerCustomersView />
    </PlatformAdminOnly>
  );
}
