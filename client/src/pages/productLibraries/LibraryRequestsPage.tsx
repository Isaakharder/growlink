import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  cardStyle, disabledStyle, errorBannerStyle, inputStyle, mutedTextStyle, okBannerStyle, primaryButtonStyle, secondaryButtonStyle,
  sectionTitleStyle, tableStyle, tdStyle, thStyle
} from "../ownerDashboard/styles";
import {
  KIND_LABELS, OPEN_STATUSES, STATUS_LABELS, STATUS_PILL, eventLabel, packageLabel, staffRequestsApi,
  type QueueItem, type RequestKind, type RequestStatus, type StaffChange, type StaffRequest
} from "../ipmCatalog/requestsApi";
import { usePlatformAccess } from "../../hooks/usePlatformAccess";
import { Field, LibraryShell, Pill, formatWhen } from "./LibraryShell";
import { libraryApi, type DirectoryEntry, type ProductRow } from "./libraryApi";

// GrowLink Owner · Product Libraries · Requests: what customer organizations
// asked GrowLink to add or correct (catalog:review_requests). Working a
// request never changes the catalog: products are still added as drafts,
// verified, checked for duplicates and published (with MFA) as usual. A
// request can be marked "Approved and added" or "Already available" once it
// is linked to the published product or active directory record.
// Customer files are unverified and never become library documents.

const small: CSSProperties = { ...inputStyle, width: "auto", minWidth: 150 };
const textareaStyle: CSSProperties = { ...inputStyle, minHeight: 80, resize: "vertical", fontFamily: "inherit" };

function statusPill(s: RequestStatus) {
  return <Pill kind={STATUS_PILL[s]}>{STATUS_LABELS[s]}</Pill>;
}

export function LibraryRequestsPage() {
  const [search, setSearch] = useSearchParams();
  const status = search.get("status") ?? "open";
  const kind = search.get("kind") ?? "";
  const linkedProductId = search.get("linkedProductId") ?? "";
  const [q, setQ] = useState(search.get("q") ?? "");
  const [result, setResult] = useState<{ total: number; counts: Partial<Record<RequestStatus, number>>; items: QueueItem[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const set = (k: string, v: string) => {
    const next = new URLSearchParams(search);
    if (v) next.set(k, v);
    else next.delete(k);
    setSearch(next, { replace: true });
  };

  useEffect(() => {
    setResult(null);
    setError(null);
    staffRequestsApi.queue({ status, kind, q: search.get("q") ?? "", linkedProductId })
      .then(setResult).catch((e) => setError(e instanceof Error ? e.message : "Couldn't load requests."));
  }, [status, kind, linkedProductId, search]);

  const openCount = OPEN_STATUSES.reduce((n, s) => n + (result?.counts[s] ?? 0), 0);
  return (
    <LibraryShell title="Requests" description="Products, companies, package sizes and corrections customers asked for. Customers see only their own requests.">
      <form role="search" onSubmit={(e) => { e.preventDefault(); set("q", q.trim()); }}
            style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "end", marginBottom: "0.8rem" }}>
        <input aria-label="Search requests" placeholder="Name, organization or registration number" value={q} onChange={(e) => setQ(e.target.value)}
               style={{ ...inputStyle, flex: "1 1 260px" }} />
        <button type="submit" style={secondaryButtonStyle}>Search</button>
        <select aria-label="Status" value={status} onChange={(e) => set("status", e.target.value)} style={small}>
          <option value="open">Open ({openCount})</option>
          {(Object.keys(STATUS_LABELS) as RequestStatus[]).map((s) => (
            <option key={s} value={s}>{STATUS_LABELS[s]} ({result?.counts[s] ?? 0})</option>
          ))}
          <option value="all">All</option>
        </select>
        <select aria-label="Type" value={kind} onChange={(e) => set("kind", e.target.value)} style={small}>
          <option value="">All types</option>
          {(Object.keys(KIND_LABELS) as RequestKind[]).map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
        </select>
        {linkedProductId ? <button type="button" style={secondaryButtonStyle} onClick={() => set("linkedProductId", "")}>Clear product filter</button> : null}
      </form>
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      <section style={cardStyle}>
        {!result ? <p style={mutedTextStyle}>Loading…</p> : result.items.length === 0 ? <p style={mutedTextStyle}>No requests match.</p> : (
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Request</th>
                <th style={thStyle}>Type</th>
                <th style={thStyle}>Organization</th>
                <th style={thStyle}>Status</th>
                <th style={thStyle}>Received</th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((r) => (
                <tr key={r.id}>
                  <td style={tdStyle}>
                    <Link to={`/admin/libraries/requests/${r.id}`} style={{ fontWeight: 600 }}>{r.subject}</Link>
                    <div style={{ ...mutedTextStyle, margin: 0, fontSize: "0.78rem" }}>
                      {[r.registrationNumber ? `PCP ${r.registrationNumber}` : null, r.fileCount ? `${r.fileCount} file${r.fileCount === 1 ? "" : "s"}` : null].filter(Boolean).join(" · ")}
                    </div>
                  </td>
                  <td style={tdStyle}>{KIND_LABELS[r.kind]}</td>
                  <td style={tdStyle}>{r.organizationName}</td>
                  <td style={tdStyle}>
                    <span style={{ display: "inline-flex", gap: "0.3rem", flexWrap: "wrap" }}>
                      {statusPill(r.status)}
                      {r.awaitingStaff && OPEN_STATUSES.includes(r.status) ? <Pill kind="warning">Customer replied</Pill> : null}
                    </span>
                  </td>
                  <td style={tdStyle}>{formatWhen(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {result && result.total > result.items.length ? <p style={mutedTextStyle}>Showing the first {result.items.length} of {result.total}. Narrow the filters to see more.</p> : null}
      </section>
    </LibraryShell>
  );
}

// ── one request ──────────────────────────────────────────────────────────────

type LinkTarget = { id: string; name: string; status: string };

function LinkPicker({ kind, onPick }: { kind: RequestKind; onPick: (t: LinkTarget) => void }) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<LinkTarget[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function find(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      if (kind === "chemical" || kind === "biological") {
        const res = await libraryApi.products({ library: kind === "chemical" ? "crop_protection" : "biological", q: q.trim(), limit: 20 });
        setItems(res.items.map((p: ProductRow) => ({ id: p.id, name: p.tradeName, status: p.status })));
      } else {
        const res = await libraryApi.directory(kind === "manufacturer" ? "manufacturer" : "supplier", q.trim());
        setItems(res.items.slice(0, 20).map((d: DirectoryEntry) => ({ id: d.id, name: d.name, status: d.status })));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed.");
    }
  }
  return (
    <div>
      <form onSubmit={find} style={{ display: "flex", gap: "0.4rem" }}>
        <input aria-label="Find a catalog record" value={q} onChange={(e) => setQ(e.target.value)} style={inputStyle}
               placeholder={kind === "manufacturer" ? "Manufacturer name" : kind === "supplier" ? "Supplier name" : "Product name or PCP number"} />
        <button type="submit" style={secondaryButtonStyle}>Find</button>
      </form>
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      {items ? (
        items.length === 0 ? <p style={mutedTextStyle}>Nothing found. Add it as a draft or directory entry first.</p> : (
          <ul style={{ listStyle: "none", padding: 0, margin: "0.4rem 0 0", display: "grid", gap: "0.3rem" }}>
            {items.map((t) => (
              <li key={t.id} style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
                <button type="button" style={{ ...secondaryButtonStyle, padding: "0.2rem 0.6rem" }} onClick={() => onPick(t)}>Link</button>
                {t.name} <Pill kind={t.status} />
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}

export function LibraryRequestPage() {
  const { requestId = "" } = useParams();
  const access = usePlatformAccess();
  const [request, setRequest] = useState<StaffRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [status, setStatus] = useState<RequestStatus | "">("");
  const [message, setMessage] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await staffRequestsApi.detail(requestId);
      setRequest(r);
      setStatus(r.status);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load this request.");
    }
  }, [requestId]);
  useEffect(() => { void load(); }, [load]);

  async function apply(change: Omit<StaffChange, "expectedVersion">, done: string) {
    if (!request) return;
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      await staffRequestsApi.update(request.id, { expectedVersion: request.version, ...change });
      setMessage("");
      setNote("");
      setSaved(done);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The change wasn't saved.");
    } finally {
      setBusy(false);
      await load();
    }
  }

  async function openFile(fileId: string) {
    const tab = window.open("", "_blank");
    try {
      const { url } = await staffRequestsApi.fileLink(fileId);
      if (tab) tab.location.href = url;
      else window.location.href = url;
    } catch (e) {
      tab?.close();
      setError(e instanceof Error ? e.message : "The file isn't available right now.");
    }
  }

  if (!request) {
    return <LibraryShell title="Request">{error ? <p role="alert" style={errorBannerStyle}>{error}</p> : <p style={mutedTextStyle}>Loading…</p>}</LibraryShell>;
  }
  const allowed = access.permissions.includes("catalog:review_requests");
  const linked: LinkTarget | null = request.linkedProduct ? { id: request.linkedProduct.id, name: request.linkedProduct.tradeName, status: request.linkedProduct.status }
    : request.linkedManufacturer ?? request.linkedSupplier ?? null;
  const linkKey = request.kind === "manufacturer" ? "manufacturerId" : request.kind === "supplier" ? "supplierId" : "productId";
  const linkable = !["package_size", "correction"].includes(request.kind);
  const facts: [string, string | null][] = [
    ["Organization", request.organizationName],
    ["Sent by", request.createdByEmail],
    ["Type", KIND_LABELS[request.kind]],
    ["Product", request.product ? `${request.product.tradeName} (${request.product.status})` : null],
    ["Registration number", request.registrationNumber],
    ["Manufacturer", request.manufacturerName],
    ["Supplier", request.supplierName],
    ["Website", request.website],
    ["Received", formatWhen(request.createdAt)]
  ];

  return (
    <LibraryShell title={request.subject} description={`${KIND_LABELS[request.kind]} · ${request.organizationName}`}>
      <p style={{ ...mutedTextStyle, marginTop: 0 }}><Link to="/admin/libraries/requests">All requests</Link> · {statusPill(request.status)}</p>
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      {saved ? <p role="status" style={okBannerStyle}>{saved}</p> : null}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 3fr) minmax(0, 2fr)", gap: "1rem", alignItems: "start" }}>
        <div>
          <section style={cardStyle}>
            <h2 style={sectionTitleStyle}>Request</h2>
            <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "0.3rem 1rem", margin: 0 }}>
              {facts.filter(([, v]) => v).map(([k, v]) => (
                <div key={k} style={{ display: "contents" }}>
                  <dt style={{ ...mutedTextStyle, margin: 0 }}>{k}</dt>
                  <dd style={{ margin: 0, overflowWrap: "anywhere" }}>{v}</dd>
                </div>
              ))}
            </dl>
            {request.details ? <p style={{ whiteSpace: "pre-wrap", marginBottom: 0 }}>{request.details}</p> : null}
            {request.files.length ? (
              <>
                <h3 style={{ ...sectionTitleStyle, fontSize: "0.9rem", marginTop: "0.9rem" }}>Customer files (unverified)</h3>
                <ul style={{ margin: 0, paddingLeft: "1.1rem" }}>
                  {request.files.map((f) => (
                    <li key={f.id}>
                      <button type="button" onClick={() => openFile(f.id)} style={{ background: "none", border: 0, padding: 0, color: "var(--link, #1f5fbf)", cursor: "pointer" }}>
                        {f.filename}
                      </button>{" "}
                      <span style={mutedTextStyle}>· {Math.max(1, Math.round(f.sizeBytes / 1024))} KB · {formatWhen(f.createdAt)}</span>
                    </li>
                  ))}
                </ul>
                <p style={{ ...mutedTextStyle, fontSize: "0.78rem" }}>
                  Use these as leads only. Library documents come from the official source and are verified on the product.
                </p>
              </>
            ) : null}
          </section>

          <section style={cardStyle}>
            <h2 style={sectionTitleStyle}>History</h2>
            <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "0.6rem" }}>
              {request.events.map((e, i) => (
                <li key={e.id ?? i} style={{
                  borderLeft: `3px solid ${e.action === "internal_note" ? "#f3dca0" : e.side === "staff" ? "var(--brand, #1f7a42)" : "var(--border)"}`, paddingLeft: "0.6rem"
                }}>
                  <div style={{ fontWeight: 600, fontSize: "0.86rem" }}>{eventLabel(e, "staff")}</div>
                  <div style={{ ...mutedTextStyle, margin: 0, fontSize: "0.76rem" }}>{formatWhen(e.createdAt)}{e.actorEmail ? ` · ${e.actorEmail}` : ""}</div>
                  {e.message ? <p style={{ margin: "0.25rem 0 0", whiteSpace: "pre-wrap" }}>{e.message}</p> : null}
                </li>
              ))}
            </ol>
          </section>
        </div>

        <div>
          {allowed ? (
            <section style={cardStyle}>
              <h2 style={sectionTitleStyle}>Respond</h2>
              <form onSubmit={(e) => {
                e.preventDefault();
                void apply({ status: status && status !== request.status ? status : null, message: message || null, internalNote: note || null }, "Saved.");
              }} style={{ display: "grid", gap: "0.6rem" }}>
                <Field label="Status">
                  <select value={status} onChange={(e) => setStatus(e.target.value as RequestStatus)} style={inputStyle}>
                    {(Object.keys(STATUS_LABELS) as RequestStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
                  </select>
                </Field>
                <Field label="Reply to the customer" hint="Required for More information, Approved and added, Already available and Declined.">
                  <textarea maxLength={4000} value={message} onChange={(e) => setMessage(e.target.value)} style={textareaStyle} />
                </Field>
                <Field label="Internal note" hint="GrowLink only. The customer never sees it.">
                  <textarea maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} style={textareaStyle} />
                </Field>
                <button type="submit" disabled={busy} style={{ ...primaryButtonStyle, ...(busy ? disabledStyle : {}) }}>Save</button>
              </form>
            </section>
          ) : null}

          {linkable ? (
            <section style={cardStyle}>
              <h2 style={sectionTitleStyle}>Catalog record</h2>
              {linked ? (
                <p style={{ margin: "0 0 0.5rem" }}>
                  {request.linkedProduct ? <Link to={`/admin/libraries/products/${linked.id}`}>{linked.name}</Link> : linked.name} <Pill kind={linked.status} />
                  {request.linkedProduct ? <> · <Link to={`/admin/libraries/requests?status=all&linkedProductId=${linked.id}`}>All requests for it</Link></> : null}
                </p>
              ) : (
                <p style={mutedTextStyle}>Not linked. Link the draft or published record so every requester is told when it becomes available.</p>
              )}
              {allowed ? (
                <>
                  <LinkPicker kind={request.kind} onPick={(t) => void apply({ link: { [linkKey]: t.id } as StaffChange["link"] }, `Linked to ${t.name}.`)} />
                  {linked ? (
                    <button type="button" style={{ ...secondaryButtonStyle, marginTop: "0.5rem" }} disabled={busy}
                            onClick={() => void apply({ link: { [linkKey]: null } as StaffChange["link"] }, "Link removed.")}>Remove link</button>
                  ) : null}
                </>
              ) : null}
            </section>
          ) : null}

          {request.kind === "package_size" ? (
            <section style={cardStyle}>
              <h2 style={sectionTitleStyle}>Package</h2>
              <p style={{ ...mutedTextStyle, marginTop: 0 }}>
                Packages in the published version of {request.product?.tradeName ?? "the product"}. Add a new package through a new version of the
                product; once it's published, choose it here. Approved and added needs a package that's new since the request.
              </p>
              {(request.packages ?? []).length === 0 ? <p style={mutedTextStyle}>The product has no published packages.</p> : (
                <table style={tableStyle}>
                  <tbody>
                    {(request.packages ?? []).map((k) => (
                      <tr key={k.packageKey}>
                        <td style={tdStyle}>{packageLabel(k)}{k.newSinceRequest ? <> <Pill kind="active">New since the request</Pill></> : null}</td>
                        <td style={{ ...tdStyle, textAlign: "right" }}>
                          {request.linkedPackageKey === k.packageKey ? <strong>Chosen</strong> : allowed ? (
                            <button type="button" style={secondaryButtonStyle} disabled={busy}
                                    onClick={() => void apply({ link: { packageKey: k.packageKey } }, `Chose the ${packageLabel(k)}.`)}>Choose</button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          ) : null}
          {request.kind === "correction" ? (
            <section style={cardStyle}>
              <h2 style={sectionTitleStyle}>Product</h2>
              <p style={{ margin: 0 }}>
                {request.product ? <Link to={`/admin/libraries/products/${request.product.id}`}>{request.product.tradeName}</Link> : "The product"}:{" "}
                {request.productUpdatedSinceRequest
                  ? "a newer version has been published since the request."
                  : "unchanged since the request. Publish the corrected version before marking it Approved and added, or decline it with an explanation."}
              </p>
            </section>
          ) : null}

          <section style={cardStyle}>
            <h2 style={sectionTitleStyle}>Related requests</h2>
            {request.related.length === 0 ? <p style={mutedTextStyle}>No other organization has asked for this.</p> : (
              <table style={tableStyle}>
                <tbody>
                  {request.related.map((r) => (
                    <tr key={r.id}>
                      <td style={tdStyle}><Link to={`/admin/libraries/requests/${r.id}`}>{r.subject}</Link><div style={{ ...mutedTextStyle, margin: 0, fontSize: "0.76rem" }}>{r.organizationName}</div></td>
                      <td style={tdStyle}>{statusPill(r.status)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p style={{ ...mutedTextStyle, fontSize: "0.76rem", marginBottom: 0 }}>Visible to GrowLink only. Customers never see other organizations' requests.</p>
          </section>
        </div>
      </div>
    </LibraryShell>
  );
}
