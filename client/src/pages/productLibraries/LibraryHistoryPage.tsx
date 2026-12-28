import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { cardStyle, errorBannerStyle, inputStyle, mutedTextStyle, secondaryButtonStyle, tableStyle, tdStyle, thStyle } from "../ownerDashboard/styles";
import { LibraryShell, Pill, formatWhen, humanize } from "./LibraryShell";
import { type LibraryEvent, libraryApi } from "./libraryApi";

const PAGE = 100;

export function LibraryHistoryPage() {
  return (
    <LibraryShell title="History" description="Every change to the libraries: who made it, whether they had verified with MFA, and why. The history can't be edited or deleted.">
      <HistoryList />
    </LibraryShell>
  );
}

export function HistoryTable({ events, showRecord = true }: { events: LibraryEvent[]; showRecord?: boolean }) {
  if (events.length === 0) return <p style={mutedTextStyle}>No changes yet.</p>;
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={tableStyle}>
        <thead>
          <tr>
            <th style={thStyle}>When</th>
            {showRecord ? <th style={thStyle}>Record</th> : null}
            <th style={thStyle}>Change</th>
            <th style={thStyle}>By</th>
            <th style={thStyle}>Reason</th>
          </tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.id}>
              <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{formatWhen(e.createdAt)}</td>
              {showRecord ? (
                <td style={tdStyle}>
                  {e.productId ? <Link to={`/admin/libraries/products/${e.productId}`}>{e.recordName ?? "Untitled product"}</Link>
                    : <span>{humanize(e.entityType)}{e.recordName ? `: ${e.recordName}` : ""}</span>}
                </td>
              ) : null}
              <td style={tdStyle}>{humanize(e.action)}</td>
              <td style={tdStyle}>
                {e.actorEmail ?? "—"} {e.actorMfa ? <Pill kind="verified">MFA</Pill> : null}
              </td>
              <td style={tdStyle}>{e.reason ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HistoryList() {
  const [type, setType] = useState("");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<{ total: number; events: LibraryEvent[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    libraryApi.history({ entityType: type || undefined, limit: PAGE, offset }).then(setData).catch((e: Error) => setError(e.message));
  }, [type, offset]);
  return (
    <div style={cardStyle}>
      <select aria-label="Record type" value={type} onChange={(e) => { setType(e.target.value); setOffset(0); }} style={{ ...inputStyle, width: "auto", marginBottom: "0.6rem" }}>
        <option value="">All records</option>
        <option value="product">Products</option>
        <option value="document">Documents</option>
        <option value="manufacturer">Manufacturers</option>
        <option value="supplier">Suppliers</option>
        <option value="duplicate_review">Duplicate reviews</option>
      </select>
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      {!data ? <p style={mutedTextStyle}>Loading…</p> : <HistoryTable events={data.events} />}
      {data && data.total > PAGE ? (
        <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.6rem" }}>
          <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))} style={secondaryButtonStyle}>Newer</button>
          <button type="button" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)} style={secondaryButtonStyle}>Older</button>
        </div>
      ) : null}
    </div>
  );
}

export function LibraryImportsPage() {
  return (
    <LibraryShell title="Imports" description="Bring in many products at once from a spreadsheet.">
      <div style={cardStyle}>
        <p style={{ margin: 0, fontWeight: 600 }}>CSV import arrives in the next phase (A3b-2).</p>
        <p style={mutedTextStyle}>
          Imported rows will always become drafts: each one is checked against its verified label or product sheet, reviewed for
          duplicates and published individually. Nothing is published straight from a file.
        </p>
      </div>
    </LibraryShell>
  );
}
