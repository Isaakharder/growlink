import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { usePermissions } from "../../hooks/usePermissions";
import {
  cardStyle, descriptionStyle, disabledStyle, errorBannerStyle, inputStyle, mutedTextStyle, noticeBannerStyle, okBannerStyle,
  pageStyle, primaryButtonStyle, secondaryButtonStyle, sectionTitleStyle, tableStyle, tdStyle, thStyle, titleStyle
} from "../ownerDashboard/styles";
import { Field, Pill, formatWhen, gridStyle } from "../productLibraries/LibraryShell";
import { catalogTabs } from "./CatalogPage";
import { catalogApi } from "./catalogApi";
import {
  FILE_ACCEPT, KIND_LABELS, MAX_FILES, OPEN_STATUSES, STATUS_LABELS, STATUS_PILL, checkFiles, eventLabel, packageLabel, requestsApi,
  type NewRequest, type RequestDetail, type RequestKind, type RequestSummary
} from "./requestsApi";

// Pest Control → Products → Requests. An organization asks GrowLink to add
// something missing from the catalog, or to correct it. Only this
// organization's requests are listed. GrowLink reviews every request; an
// added product still has to be enabled by the organization itself.

const textareaStyle: CSSProperties = { ...inputStyle, minHeight: 90, resize: "vertical", fontFamily: "inherit" };
const unreadDot = <span aria-label="Updated" title="Updated" style={{ display: "inline-block", width: 8, height: 8, borderRadius: 999, background: "var(--brand, #1f7a42)", marginRight: 6 }} />;

function statusPill(status: RequestSummary["status"]) {
  return <Pill kind={STATUS_PILL[status]}>{STATUS_LABELS[status]}</Pill>;
}

export function CatalogRequestsPage() {
  const { can } = usePermissions();
  const [status, setStatus] = useState("open");
  const [result, setResult] = useState<{ total: number; unread: number; items: RequestSummary[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setResult(null);
    requestsApi.list(status).then(setResult).catch((e) => setError(e instanceof Error ? e.message : "Couldn't load requests."));
  }, [status]);

  return (
    <div style={pageStyle}>
      <h1 style={titleStyle}>Products</h1>
      <p style={descriptionStyle}>
        Ask GrowLink to add a missing product, manufacturer, supplier or package size, or to correct product information.
        Only your organization sees your requests.
      </p>
      {catalogTabs}
      <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap", marginBottom: "0.8rem" }}>
        <select aria-label="Show" value={status} onChange={(e) => setStatus(e.target.value)} style={{ ...inputStyle, width: "auto" }}>
          <option value="open">Open requests</option>
          <option value="closed">Closed requests</option>
          <option value="all">All requests</option>
        </select>
        <span style={{ flex: 1 }} />
        {can("ipm:edit") ? <Link to="/pest-control/products/requests/new" style={{ ...primaryButtonStyle, textDecoration: "none" }}>New request</Link> : null}
      </div>
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      <section style={cardStyle}>
        {!result ? <p style={mutedTextStyle}>Loading…</p> : result.items.length === 0 ? (
          <p style={mutedTextStyle}>{status === "open" ? "No open requests." : "No requests yet."}</p>
        ) : (
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Request</th>
                <th style={thStyle}>Type</th>
                <th style={thStyle}>Status</th>
                <th style={thStyle}>Sent</th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((r) => (
                <tr key={r.id}>
                  <td style={tdStyle}>
                    {r.unread ? unreadDot : null}
                    <Link to={`/pest-control/products/requests/${r.id}`} style={{ fontWeight: 600 }}>{r.subject}</Link>
                    {r.product ? <div style={{ ...mutedTextStyle, margin: 0, fontSize: "0.78rem" }}>{r.product.tradeName}</div> : null}
                    {r.availableProduct ? (
                      <div style={{ fontSize: "0.78rem" }}>
                        Now in the catalog: <Link to={`/pest-control/products/${r.availableProduct.id}`}>{r.availableProduct.tradeName}</Link>
                      </div>
                    ) : null}
                  </td>
                  <td style={tdStyle}>{KIND_LABELS[r.kind]}</td>
                  <td style={tdStyle}>{statusPill(r.status)}</td>
                  <td style={tdStyle}>{formatWhen(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

// ── new request ──────────────────────────────────────────────────────────────

const PRODUCT_KINDS: RequestKind[] = ["package_size", "correction"];
const SUBJECT_LABEL: Record<RequestKind, string> = {
  chemical: "Product name", biological: "Product name", manufacturer: "Manufacturer name", supplier: "Supplier name",
  package_size: "Package size you need", correction: "What should be corrected"
};

export function NewCatalogRequestPage() {
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const productId = search.get("productId");
  const initialKind = search.get("kind") as RequestKind | null;
  const [kind, setKind] = useState<RequestKind>(initialKind && initialKind in KIND_LABELS ? initialKind : "chemical");
  const [productName, setProductName] = useState<string | null>(null);
  const [values, setValues] = useState({ subject: "", registrationNumber: "", manufacturerName: "", supplierName: "", website: "", details: "" });
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const needsProduct = PRODUCT_KINDS.includes(kind);

  useEffect(() => {
    if (!productId) return;
    catalogApi.product(productId).then((p) => setProductName(p.mine?.displayName ?? p.current.tradeName)).catch(() => setProductName(null));
  }, [productId]);

  const set = (k: keyof typeof values) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const fileProblem = checkFiles(files);
    if (fileProblem) return setError(fileProblem);
    if (needsProduct && !productId) return setError("Open the product in the catalog and choose “Request a package size” or “Report a correction”.");
    setBusy(true);
    try {
      const body: NewRequest = { kind, ...values, productId: needsProduct ? productId : null };
      const res = await requestsApi.create(body, files);
      navigate(`/pest-control/products/requests/${res.requestId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Your request couldn't be sent.");
    } finally {
      setBusy(false);
    }
  }

  const isProduct = kind === "chemical" || kind === "biological";
  return (
    <div style={pageStyle}>
      <p style={{ ...mutedTextStyle, margin: 0 }}><Link to="/pest-control/products/requests">Requests</Link> ›</p>
      <h1 style={titleStyle}>New request</h1>
      <p style={descriptionStyle}>
        GrowLink checks every request against the official source before anything is added to the catalog.
        Files you attach stay private to your organization and GrowLink.
      </p>
      <form onSubmit={submit} style={{ ...cardStyle, display: "grid", gap: "0.8rem" }}>
        <Field label="What are you requesting?">
          <select value={kind} onChange={(e) => setKind(e.target.value as RequestKind)} style={inputStyle}>
            {(Object.keys(KIND_LABELS) as RequestKind[]).filter((k) => !PRODUCT_KINDS.includes(k) || productId).map((k) => (
              <option key={k} value={k}>{KIND_LABELS[k]}</option>
            ))}
          </select>
        </Field>
        {needsProduct ? (
          <p style={{ ...mutedTextStyle, margin: 0 }}>Product: <strong>{productName ?? "…"}</strong></p>
        ) : null}
        <div style={gridStyle}>
          <Field label={SUBJECT_LABEL[kind]} wide>
            <input required minLength={2} maxLength={200} value={values.subject} onChange={set("subject")} style={inputStyle}
                   placeholder={kind === "package_size" ? "For example: 20 L drum" : undefined} />
          </Field>
          {isProduct || kind === "correction" ? (
            <Field label="Registration number (PCP)" hint="If you know it">
              <input maxLength={40} value={values.registrationNumber} onChange={set("registrationNumber")} style={inputStyle} />
            </Field>
          ) : null}
          {isProduct ? (
            <Field label="Manufacturer">
              <input maxLength={200} value={values.manufacturerName} onChange={set("manufacturerName")} style={inputStyle} />
            </Field>
          ) : null}
          {isProduct || kind === "package_size" ? (
            <Field label="Supplier">
              <input maxLength={200} value={values.supplierName} onChange={set("supplierName")} style={inputStyle} />
            </Field>
          ) : null}
          <Field label="Website" hint="Manufacturer or supplier page, starting with https://">
            <input type="url" maxLength={300} value={values.website} onChange={set("website")} style={inputStyle} />
          </Field>
          <Field label="Notes for GrowLink" wide>
            <textarea maxLength={4000} value={values.details} onChange={set("details")} style={textareaStyle} />
          </Field>
          <Field label="Supporting documents" hint={`Label, product sheet or photo: PDF, JPEG, PNG or WebP, up to 10 MB each and ${MAX_FILES} at a time; 10 files and 25 MB per request.`} wide>
            <input type="file" multiple accept={FILE_ACCEPT} onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
          </Field>
        </div>
        {error ? <p role="alert" style={{ ...errorBannerStyle, margin: 0 }}>{error}</p> : null}
        <div style={{ display: "flex", gap: "0.5rem" }}>
          <button type="submit" disabled={busy} style={{ ...primaryButtonStyle, ...(busy ? disabledStyle : {}) }}>Send request</button>
          <Link to="/pest-control/products/requests" style={{ ...secondaryButtonStyle, textDecoration: "none" }}>Cancel</Link>
        </div>
      </form>
    </div>
  );
}

// ── one request ──────────────────────────────────────────────────────────────

export function CatalogRequestPage() {
  const { requestId = "" } = useParams();
  const { can } = usePermissions();
  const [request, setRequest] = useState<RequestDetail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [fileKey, setFileKey] = useState(0);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setRequest(await requestsApi.detail(requestId));
    } catch (e) {
      if ((e as { status?: number }).status === 404) setNotFound(true);
      else setError(e instanceof Error ? e.message : "Couldn't load this request.");
    }
  }, [requestId]);
  useEffect(() => { void load(); }, [load]);

  async function reply(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(null);
    const fileProblem = checkFiles(files);
    if (fileProblem) return setError(fileProblem);
    if (!message.trim() && files.length === 0) return setError("Write a message or attach a file.");
    setBusy(true);
    try {
      await requestsApi.reply(requestId, message, files);
      setMessage("");
      setFiles([]);
      setFileKey((k) => k + 1);
      setSaved("Sent to GrowLink.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Your reply couldn't be sent.");
    } finally {
      setBusy(false);
    }
  }

  async function openFile(fileId: string) {
    const tab = window.open("", "_blank");
    try {
      const { url } = await requestsApi.fileLink(fileId);
      if (tab) tab.location.href = url;
      else window.location.href = url;
    } catch (e) {
      tab?.close();
      setError(e instanceof Error ? e.message : "The file isn't available right now.");
    }
  }

  if (notFound) {
    return (
      <div style={pageStyle}>
        <h1 style={titleStyle}>Request not found</h1>
        <p style={descriptionStyle}><Link to="/pest-control/products/requests">Back to requests</Link></p>
      </div>
    );
  }
  if (!request) return <div style={pageStyle}>{error ? <p role="alert" style={errorBannerStyle}>{error}</p> : <p style={mutedTextStyle}>Loading…</p>}</div>;

  const open = OPEN_STATUSES.includes(request.status);
  const facts: [string, string | null][] = [
    ["Type", KIND_LABELS[request.kind]],
    ["Product", request.product?.tradeName ?? null],
    ["Registration number", request.registrationNumber],
    ["Manufacturer", request.manufacturerName],
    ["Supplier", request.supplierName],
    ["Website", request.website],
    ["Sent", formatWhen(request.createdAt)]
  ];

  return (
    <div style={pageStyle}>
      <p style={{ ...mutedTextStyle, margin: 0 }}><Link to="/pest-control/products/requests">Requests</Link> ›</p>
      <h1 style={titleStyle}>{request.subject}</h1>
      <div style={{ marginBottom: "0.8rem" }}>{statusPill(request.status)}</div>

      {request.availableProduct ? (
        <p style={okBannerStyle}>
          <strong>{request.availableProduct.tradeName}</strong> is now in the Global Catalog.{" "}
          <Link to={`/pest-control/products/${request.availableProduct.id}`}>Open the product</Link>
          {request.availableProduct.enabled ? " (already in My Products)." : " to review it and enable it for your organization. GrowLink doesn't enable products for you."}
        </p>
      ) : null}
      {request.availableDirectoryName ? (
        <p style={okBannerStyle}><strong>{request.availableDirectoryName}</strong> is now in GrowLink's directory.</p>
      ) : null}
      {request.availablePackage && request.product ? (
        <p style={okBannerStyle}>
          The <strong>{packageLabel(request.availablePackage)}</strong> of {request.product.tradeName} is in the Global Catalog.{" "}
          <Link to={`/pest-control/products/${request.product.id}`}>Open the product</Link>
        </p>
      ) : null}
      {request.status === "needs_info" ? <p style={noticeBannerStyle}>GrowLink needs more information. Reply below.</p> : null}
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      {saved ? <p role="status" style={okBannerStyle}>{saved}</p> : null}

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
            <h3 style={{ ...sectionTitleStyle, fontSize: "0.9rem", marginTop: "0.9rem" }}>Files</h3>
            <ul style={{ margin: 0, paddingLeft: "1.1rem" }}>
              {request.files.map((f) => (
                <li key={f.id}>
                  <button type="button" onClick={() => openFile(f.id)} style={{ background: "none", border: 0, padding: 0, color: "var(--link, #1f5fbf)", cursor: "pointer" }}>
                    {f.filename}
                  </button>{" "}
                  <span style={mutedTextStyle}>· not verified</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </section>

      <section style={cardStyle}>
        <h2 style={sectionTitleStyle}>History</h2>
        <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "0.6rem" }}>
          {request.events.map((e, i) => (
            <li key={i} style={{ borderLeft: `3px solid ${e.side === "staff" ? "var(--brand, #1f7a42)" : "var(--border)"}`, paddingLeft: "0.6rem" }}>
              <div style={{ fontWeight: 600, fontSize: "0.86rem" }}>{eventLabel(e, "customer")}</div>
              <div style={{ ...mutedTextStyle, margin: 0, fontSize: "0.76rem" }}>{formatWhen(e.createdAt)}</div>
              {e.message ? <p style={{ margin: "0.25rem 0 0", whiteSpace: "pre-wrap" }}>{e.message}</p> : null}
            </li>
          ))}
        </ol>
      </section>

      {open && can("ipm:edit") ? (
        <form onSubmit={reply} style={cardStyle}>
          <h2 style={sectionTitleStyle}>Add information</h2>
          <textarea aria-label="Message to GrowLink" maxLength={4000} value={message} onChange={(e) => setMessage(e.target.value)} style={textareaStyle} />
          <div style={{ display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap", marginTop: "0.5rem" }}>
            <input key={fileKey} type="file" multiple accept={FILE_ACCEPT} aria-label="Attach files" onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
            <button type="submit" disabled={busy} style={{ ...primaryButtonStyle, ...(busy ? disabledStyle : {}) }}>Send</button>
          </div>
        </form>
      ) : !open ? (
        <p style={mutedTextStyle}>This request is closed. <Link to="/pest-control/products/requests/new">Start a new request</Link> if you need anything else.</p>
      ) : null}
    </div>
  );
}
