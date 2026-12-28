import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { cardStyle, errorBannerStyle, mutedTextStyle, sectionTitleStyle } from "../ownerDashboard/styles";
import { LibraryShell } from "./LibraryShell";
import { type Library, type Overview, LIBRARY_LABELS, libraryApi } from "./libraryApi";

function Stat({ label, value, to, tone }: { label: string; value: number | string; to?: string; tone?: "warn" }) {
  const body: ReactNode = (
    <>
      <div style={{ fontSize: "1.6rem", fontWeight: 700, color: tone === "warn" && Number(value) > 0 ? "#a15c00" : "var(--text)" }}>{value}</div>
      <div style={{ ...mutedTextStyle, margin: 0 }}>{label}</div>
    </>
  );
  const style = { ...cardStyle, marginBottom: 0, display: "block", textDecoration: "none", color: "inherit" };
  return to ? <Link to={to} style={style}>{body}</Link> : <div style={style}>{body}</div>;
}

export function LibraryOverviewPage() {
  return (
    <LibraryShell title="Product Libraries" description="GrowLink's central, verified crop protection and biological product libraries. No prices: customer pricing stays private to each organization.">
      <OverviewBody />
    </LibraryShell>
  );
}

function OverviewBody() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    libraryApi.overview().then(setData).catch((e: Error) => setError(e.message));
  }, []);

  if (error) return <p style={errorBannerStyle}>{error}</p>;
  if (!data) return <p style={mutedTextStyle}>Loading…</p>;
  const count = (library: Library, status: string) => data.counts.find((c) => c.library === library && c.status === status)?.count ?? 0;
  const total = data.counts.reduce((n, c) => n + c.count, 0);

  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "0.75rem", marginBottom: "1.2rem" }}>
        <Stat label="Drafts to review" value={data.draftsToReview} tone="warn" to="/admin/libraries/chemicals?status=needs_review" />
        <Stat label="Missing verified documentation" value={data.missingDocumentation} tone="warn" to="/admin/libraries/chemicals?missingDocumentation=true" />
        <Stat label="Possible duplicates" value={data.possibleDuplicates} tone="warn" />
        <Stat label="Products in all libraries" value={total} />
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: "0.75rem" }}>
        {(["crop_protection", "biological"] as Library[]).map((library) => (
          <section key={library} style={cardStyle}>
            <h2 style={sectionTitleStyle}>
              <Link to={LIBRARY_LABELS[library].path}>{LIBRARY_LABELS[library].title}</Link>
            </h2>
            <p style={{ ...mutedTextStyle, marginTop: 0 }}>
              {library === "crop_protection"
                ? "Registered pest control products, including microbial pesticides, with their PMRA registration, verified label and approved uses."
                : "Beneficial insects, mites and nematodes, with organisms, targets and the manufacturer's release recommendations."}
            </p>
            <table style={{ width: "100%", fontSize: "0.85rem", borderCollapse: "collapse" }}>
              <tbody>
                {(["published", "draft", "archived"] as const).map((status) => (
                  <tr key={status}>
                    <td style={{ padding: "0.3rem 0", color: "var(--text-muted)" }}>{status.charAt(0).toUpperCase() + status.slice(1)}</td>
                    <td style={{ padding: "0.3rem 0", textAlign: "right", fontWeight: 600 }}>
                      <Link to={`${LIBRARY_LABELS[library].path}?status=${status}`}>{count(library, status)}</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
        <section style={cardStyle}>
          <h2 style={sectionTitleStyle}>Directory</h2>
          <table style={{ width: "100%", fontSize: "0.85rem", borderCollapse: "collapse" }}>
            <tbody>
              <tr>
                <td style={{ padding: "0.3rem 0", color: "var(--text-muted)" }}><Link to="/admin/libraries/manufacturers">Manufacturers</Link></td>
                <td style={{ padding: "0.3rem 0", textAlign: "right", fontWeight: 600 }}>{data.manufacturers.active} active · {data.manufacturers.archived} archived</td>
              </tr>
              <tr>
                <td style={{ padding: "0.3rem 0", color: "var(--text-muted)" }}><Link to="/admin/libraries/suppliers">Suppliers</Link></td>
                <td style={{ padding: "0.3rem 0", textAlign: "right", fontWeight: 600 }}>{data.suppliers.active} active · {data.suppliers.archived} archived</td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>
      {total === 0 ? (
        <p style={{ ...mutedTextStyle, marginTop: "0.5rem" }}>
          The libraries are empty. Products are added from a manufacturer's verified label or product sheet; nothing is published until it has been checked.
        </p>
      ) : null}
    </>
  );
}
