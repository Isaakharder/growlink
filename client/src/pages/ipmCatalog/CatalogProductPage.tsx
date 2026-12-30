import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { usePermissions } from "../../hooks/usePermissions";
import {
  cardStyle, descriptionStyle, disabledStyle, errorBannerStyle, inputStyle, mutedTextStyle, noticeBannerStyle, okBannerStyle,
  pageStyle, primaryButtonStyle, secondaryButtonStyle, sectionTitleStyle, tableStyle, tdStyle, thStyle, titleStyle
} from "../ownerDashboard/styles";
import { Dialog, Field, Pill, formatWhen, gridStyle } from "../productLibraries/LibraryShell";
import { ProductView } from "../productLibraries/ProductView";
import { labelFor, type LibraryOptions, type Package, type Version } from "../productLibraries/libraryApi";
import { catalogTabs, updateBadge } from "./CatalogPage";
import {
  CHANGE_LABELS, DOCUMENT_ROLE_LABELS, catalogApi, type CatalogFilters, type CatalogProduct, type CatalogVersion, type OptionInput
} from "./catalogApi";

// One published product for the organization: GrowLink's verified details
// (read-only), its documents, and the organization's own private settings.
// A new version GrowLink publishes is shown as an update until someone in the
// organization reviews and acknowledges it; nothing is acknowledged for them.

function Card({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section style={cardStyle}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "0.5rem", flexWrap: "wrap" }}>
        <h2 style={sectionTitleStyle}>{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

const rowActions: CSSProperties = { display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" };

export function packageName(options: LibraryOptions | null, k: Pick<Package, "sizeValue" | "sizeUnit" | "containerType"> | undefined): string {
  if (!k) return "Package no longer listed";
  const size = k.sizeValue === null ? "Size not stated" : `${k.sizeValue} ${labelFor(options?.sizeUnits, k.sizeUnit)}`;
  return k.containerType ? `${size} ${k.containerType.toLowerCase()}` : size;
}

const ACTION_LABELS: Record<string, string> = {
  enabled: "Enabled", re_enabled: "Enabled again", disabled: "Disabled", settings_changed: "Changed name or notes",
  options_changed: "Changed suppliers and packages", acknowledged: "Reviewed a version", supplier_account_changed: "Changed supplier account details"
};

function asVersion(v: CatalogVersion): Version {
  return { ...v, documents: v.documents.map((d) => ({ documentId: d.documentId, role: d.role })) } as unknown as Version;
}

export function CatalogProductPage() {
  const { productId = "" } = useParams();
  const [search, setSearch] = useSearchParams();
  const versionParam = search.get("version");
  const { can } = usePermissions();
  const canEdit = can("ipm:edit");
  const [options, setOptions] = useState<LibraryOptions | null>(null);
  const [filters, setFilters] = useState<CatalogFilters | null>(null);
  const [product, setProduct] = useState<CatalogProduct | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [accountFor, setAccountFor] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setProduct(await catalogApi.product(productId, versionParam));
      setNotFound(false);
    } catch (e) {
      if ((e as { status?: number }).status === 404) setNotFound(true);
      else setError(e instanceof Error ? e.message : "Couldn't load this product.");
    }
  }, [productId, versionParam]);

  useEffect(() => {
    catalogApi.options().then(setOptions).catch(() => setOptions(null));
    catalogApi.filters().then(setFilters).catch(() => setFilters(null));
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      await action();
      await load();
      setSaved(done);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work. Please try again.");
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (notFound) {
    return (
      <div style={pageStyle}>
        <h1 style={titleStyle}>Product not found</h1>
        <p style={descriptionStyle}>It isn't in GrowLink's published catalog. <Link to="/pest-control/products">Back to the catalog</Link></p>
      </div>
    );
  }
  if (!product) {
    return <div style={pageStyle}>{error ? <p role="alert" style={errorBannerStyle}>{error}</p> : <p style={mutedTextStyle}>Loading…</p>}</div>;
  }

  const mine = product.mine;
  const shown = product.viewing ?? product.current;
  const archived = product.status === "archived";
  const change = mine?.changeSinceAcknowledged ?? null;
  const name = mine?.displayName ?? product.current.tradeName;

  return (
    <div style={pageStyle}>
      <p style={{ ...mutedTextStyle, margin: 0 }}>
        <Link to={mine ? "/pest-control/products/mine" : "/pest-control/products"}>{mine ? "My Products" : "Global Catalog"}</Link> ›
      </p>
      <div style={{ display: "flex", justifyContent: "space-between", gap: "0.8rem", flexWrap: "wrap", alignItems: "start" }}>
        <div>
          <h1 style={titleStyle}>{name}</h1>
          <p style={descriptionStyle}>
            {mine?.displayName ? `${product.current.tradeName} · ` : ""}{product.current.manufacturerName ?? "—"} ·{" "}
            {product.library === "biological" ? "Biological" : labelFor(options?.categories, product.current.category)} · version {product.current.versionNumber}
          </p>
          <div style={{ ...rowActions, marginTop: "0.4rem" }}>
            {archived ? <Pill kind="archived">Archived by GrowLink</Pill> : <Pill kind="published">Published</Pill>}
            {mine?.status === "enabled" ? <Pill kind="active">In My Products</Pill> : null}
            {mine?.status === "disabled" ? <Pill kind="archived">Disabled</Pill> : null}
            {updateBadge(change)}
          </div>
          {canEdit ? (
            <p style={{ ...mutedTextStyle, margin: "0.5rem 0 0", fontSize: "0.82rem" }}>
              Missing a package size, or something wrong?{" "}
              <Link to={`/pest-control/products/requests/new?kind=package_size&productId=${product.id}`}>Request a package size</Link> ·{" "}
              <Link to={`/pest-control/products/requests/new?kind=correction&productId=${product.id}`}>Report a correction</Link>
            </p>
          ) : null}
        </div>
        {canEdit ? (
          <div style={rowActions}>
            {!archived && mine?.status !== "enabled" ? (
              <button type="button" style={{ ...primaryButtonStyle, ...(busy ? disabledStyle : {}) }} disabled={busy}
                      onClick={() => run(() => catalogApi.enable(product.id), "Added to My Products.")}>
                {mine ? "Enable again" : "Enable for my organization"}
              </button>
            ) : null}
            {mine?.status === "enabled" ? (
              <button type="button" style={{ ...secondaryButtonStyle, ...(busy ? disabledStyle : {}) }} disabled={busy}
                      onClick={() => run(() => catalogApi.disable(product.id, mine.version), "Disabled. Its settings and history are kept.")}>
                Disable
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {catalogTabs}

      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      {saved ? <p role="status" style={okBannerStyle}>{saved}</p> : null}
      {archived ? (
        <p style={noticeBannerStyle}>
          GrowLink archived this product{product.archivedAt ? ` on ${formatWhen(product.archivedAt)}` : ""}. It stays in your records with your
          settings, but it can't be enabled again or given new suppliers or packages.
        </p>
      ) : null}
      {mine && change ? (
        <div style={{ ...noticeBannerStyle, display: "flex", justifyContent: "space-between", gap: "0.6rem", flexWrap: "wrap", alignItems: "center" }}>
          <span>
            {change === "not_acknowledged"
              ? `Nobody in your organization has reviewed this product's label yet (version ${product.current.versionNumber}).`
              : change === "label"
                ? `GrowLink published a new label (version ${product.current.versionNumber}) since you last reviewed version ${mine.acknowledgedVersionNumber}.`
                : change === "documents"
                  ? `GrowLink updated the product sheet or safety data sheet (version ${product.current.versionNumber}) since you reviewed version ${mine.acknowledgedVersionNumber}. The label is unchanged.`
                  : `GrowLink updated the product information (version ${product.current.versionNumber}) since you reviewed version ${mine.acknowledgedVersionNumber}. The label and documents are unchanged.`}
          </span>
          {canEdit ? <button type="button" style={secondaryButtonStyle} onClick={() => setReviewing(true)}>Review version {product.current.versionNumber}</button> : null}
        </div>
      ) : null}
      {product.viewing ? (
        <p style={noticeBannerStyle}>
          You're viewing version {product.viewing.versionNumber}, published {formatWhen(product.viewing.publishedAt)}, which has been replaced.{" "}
          <button type="button" style={{ ...secondaryButtonStyle, padding: "0.2rem 0.6rem" }} onClick={() => setSearch({})}>Show the current version</button>
        </p>
      ) : null}

      <Documents version={shown} />

      {mine ? (
        <MySettingsCard product={product} options={options} filters={filters} canEdit={canEdit} busy={busy} run={run}
                        onAccount={(supplierId) => setAccountFor(supplierId)} />
      ) : (
        <Card title="Your settings">
          <p style={mutedTextStyle}>
            {archived ? "Archived products can't be enabled." : "Enable this product to keep your own name, notes, suppliers and package sizes for it. Enabling doesn't add inventory or prices."}
          </p>
        </Card>
      )}

      {product.suppliers.length ? (
        <Card title="Suppliers GrowLink lists">
          <table style={tableStyle}>
            <thead><tr><th style={thStyle}>Supplier</th><th style={thStyle}>Package</th><th style={thStyle}>Supplier SKU</th><th style={thStyle}>Website</th></tr></thead>
            <tbody>
              {product.suppliers.map((s, i) => (
                <tr key={`${s.supplierId}-${s.packageKey}-${i}`}>
                  <td style={tdStyle}>{s.supplierName}</td>
                  <td style={tdStyle}>{s.packageKey ? packageName(options, product.current.packages.find((k) => k.packageKey === s.packageKey)) : "Any package"}</td>
                  <td style={tdStyle}>{s.supplierSku ?? "—"}</td>
                  <td style={tdStyle}>{s.website ? <a href={s.website} target="_blank" rel="noopener noreferrer">{s.website.replace(/^https?:\/\//, "")}</a> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      <ProductView
        version={asVersion(shown)}
        library={product.library}
        options={options}
        documents={shown.documents.map((d) => ({ id: d.documentId, title: d.title ?? DOCUMENT_ROLE_LABELS[d.role], originalFilename: DOCUMENT_ROLE_LABELS[d.role] }))}
      />

      <Card title="Versions">
        <table style={tableStyle}>
          <thead><tr><th style={thStyle}>Version</th><th style={thStyle}>Published</th><th style={thStyle}>What changed</th><th style={thStyle}></th></tr></thead>
          <tbody>
            {product.versions.map((v) => (
              <tr key={v.id}>
                <td style={tdStyle}>
                  {v.versionNumber}{v.current ? " (current)" : ""}
                  {mine?.acknowledgedVersionId === v.id ? <> <Pill kind="verified">Reviewed by you</Pill></> : null}
                </td>
                <td style={tdStyle}>{formatWhen(v.publishedAt)}</td>
                <td style={tdStyle}>{v.changeFromPrevious ? CHANGE_LABELS[v.changeFromPrevious] : "First version"}</td>
                <td style={tdStyle}>
                  {shown.id === v.id ? <span style={mutedTextStyle}>Showing</span> : (
                    <button type="button" style={{ ...secondaryButtonStyle, padding: "0.2rem 0.6rem" }}
                            onClick={() => setSearch(v.current ? {} : { version: v.id })}>View</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      {mine ? (
        <Card title="Your history">
          {product.history.length === 0 ? <p style={mutedTextStyle}>No changes yet.</p> : (
            <table style={tableStyle}>
              <thead><tr><th style={thStyle}>When</th><th style={thStyle}>Who</th><th style={thStyle}>What</th></tr></thead>
              <tbody>
                {product.history.map((h, i) => (
                  <tr key={i}>
                    <td style={tdStyle}>{formatWhen(h.createdAt)}</td>
                    <td style={tdStyle}>{product.emails[h.actorUserId] ?? "—"}</td>
                    <td style={tdStyle}>
                      {ACTION_LABELS[h.action] ?? h.action}
                      {h.action === "acknowledged" && h.details.versionNumber ? ` (version ${h.details.versionNumber})` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      ) : null}

      {reviewing && mine ? (
        <ReviewDialog product={product} onClose={() => setReviewing(false)}
                      onConfirm={() => run(() => catalogApi.acknowledge(product.id, product.current.id), `Version ${product.current.versionNumber} marked as reviewed.`).then(() => setReviewing(false))} />
      ) : null}
      {accountFor && filters ? (
        <AccountDialog supplier={filters.suppliers.find((s) => s.id === accountFor) ?? null} supplierId={accountFor}
                       onClose={() => setAccountFor(null)}
                       onSaved={async () => { setAccountFor(null); setFilters(await catalogApi.filters()); await load(); setSaved("Supplier account details saved."); }} />
      ) : null}
    </div>
  );
}

function Documents({ version }: { version: CatalogVersion }) {
  const [error, setError] = useState<string | null>(null);
  async function open(documentId: string) {
    setError(null);
    const win = window.open("", "_blank");
    try {
      const { url } = await catalogApi.documentLink(documentId);
      if (win) {
        win.opener = null;
        win.location.href = url;
      } else window.location.assign(url);
    } catch (e) {
      win?.close();
      setError(e instanceof Error ? e.message : "Couldn't open the document.");
    }
  }
  return (
    <Card title="Labels and documents">
      <p style={{ ...mutedTextStyle, marginTop: 0 }}>Verified by GrowLink against the official source. Always follow the label.</p>
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      {version.documents.length === 0 ? <p style={mutedTextStyle}>No verified documents for this version.</p> : (
        <table style={tableStyle}>
          <thead><tr><th style={thStyle}>Document</th><th style={thStyle}>Type</th><th style={thStyle}>Dated</th><th style={thStyle}>Verified</th><th style={thStyle}></th></tr></thead>
          <tbody>
            {version.documents.map((d) => (
              <tr key={d.documentId}>
                <td style={tdStyle}>{d.title ?? DOCUMENT_ROLE_LABELS[d.role]}</td>
                <td style={tdStyle}>{DOCUMENT_ROLE_LABELS[d.role]}</td>
                <td style={tdStyle}>{d.documentDate ?? "—"}</td>
                <td style={tdStyle}><Pill kind="verified">Verified {formatWhen(d.verifiedAt).split(",")[0]}</Pill></td>
                <td style={tdStyle}><button type="button" style={{ ...secondaryButtonStyle, padding: "0.2rem 0.6rem" }} onClick={() => open(d.documentId)}>Open</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

type Row = OptionInput & { key: string };
let rowKeys = 0;

function MySettingsCard({ product, options, filters, canEdit, busy, run, onAccount }: {
  product: CatalogProduct; options: LibraryOptions | null; filters: CatalogFilters | null; canEdit: boolean; busy: boolean;
  run: (action: () => Promise<unknown>, done: string) => Promise<void>; onAccount: (supplierId: string) => void;
}) {
  const mine = product.mine!;
  const archived = product.status === "archived";
  const [displayName, setDisplayName] = useState(mine.displayName ?? "");
  const [notes, setNotes] = useState(mine.notes ?? "");
  const toRows = () => mine.options.map((o) => ({
    key: `r${rowKeys++}`, supplierId: o.supplierId, packageKey: o.packageKey, supplierProductCode: o.supplierProductCode, notes: o.notes, preferred: o.preferred
  }));
  const [rows, setRows] = useState<Row[]>(toRows);
  useEffect(() => {
    setDisplayName(mine.displayName ?? "");
    setNotes(mine.notes ?? "");
    setRows(toRows());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine.version]);

  const existing = useMemo(() => new Map(mine.options.map((o) => [`${o.supplierId}|${o.packageKey}`, o])), [mine.options]);
  const suppliers = filters?.suppliers ?? [];
  const settingsChanged = displayName.trim() !== (mine.displayName ?? "") || notes.trim() !== (mine.notes ?? "");
  const set = (key: string, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : patch.preferred ? { ...r, preferred: false } : r)));
  const rowsInvalid = rows.some((r) => !r.supplierId && !r.packageKey);
  const supplierName = (id: string | null) =>
    mine.options.find((o) => o.supplierId === id)?.supplierName ?? suppliers.find((s) => s.id === id)?.name ?? "—";

  return (
    <Card title="Your settings" actions={<span style={mutedTextStyle}>Private to your organization</span>}>
      <div style={gridStyle}>
        <Field label="Your name for it" hint="Shown in your lists instead of the trade name.">
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} disabled={!canEdit} maxLength={200} style={inputStyle} />
        </Field>
        <Field label="Notes" wide>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} disabled={!canEdit} maxLength={4000} rows={2} style={inputStyle} />
        </Field>
      </div>
      {canEdit ? (
        <div style={{ ...rowActions, margin: "0.5rem 0 1rem" }}>
          <button type="button" style={{ ...primaryButtonStyle, ...(!settingsChanged || busy ? disabledStyle : {}) }} disabled={!settingsChanged || busy}
                  onClick={() => run(() => catalogApi.saveSettings(product.id, mine.version, displayName, notes), "Name and notes saved.")}>
            Save name and notes
          </button>
        </div>
      ) : null}

      <h3 style={{ ...sectionTitleStyle, fontSize: "0.95rem" }}>Suppliers and package sizes</h3>
      <p style={{ ...mutedTextStyle, marginTop: 0 }}>
        Optional. List each way you buy this product; mark one as preferred. Suppliers come from GrowLink's directory.
      </p>
      {rows.length === 0 ? <p style={mutedTextStyle}>None chosen.</p> : (
        <table style={tableStyle}>
          <thead>
            <tr><th style={thStyle}>Supplier</th><th style={thStyle}>Package</th><th style={thStyle}>Supplier product code</th><th style={thStyle}>Notes</th><th style={thStyle}>Preferred</th><th style={thStyle}></th></tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const kept = existing.get(`${r.supplierId}|${r.packageKey}`);
              const locked = Boolean(kept) || !canEdit;
              return (
                <tr key={r.key}>
                  <td style={tdStyle}>
                    {locked ? (
                      <>
                        {r.supplierId ? supplierName(r.supplierId) : <span style={mutedTextStyle}>Any supplier</span>}
                        {kept?.supplierActive === false ? <> <Pill kind="archived">No longer in directory</Pill></> : null}
                        {r.supplierId ? (
                          <div style={{ fontSize: "0.78rem" }}>
                            {kept?.accountReference ? <span style={mutedTextStyle}>Account {kept.accountReference} · </span> : null}
                            {canEdit ? <button type="button" onClick={() => onAccount(r.supplierId!)} style={{ background: "none", border: 0, padding: 0, color: "var(--accent, #1f7a42)", cursor: "pointer", fontSize: "0.78rem" }}>Account details</button> : null}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <select aria-label={`Supplier ${i + 1}`} value={r.supplierId ?? ""} onChange={(e) => set(r.key, { supplierId: e.target.value || null })} style={inputStyle}>
                        <option value="">Any supplier</option>
                        {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                    )}
                  </td>
                  <td style={tdStyle}>
                    {locked ? (
                      <>
                        {r.packageKey ? packageName(options, product.current.packages.find((k) => k.packageKey === r.packageKey)) : <span style={mutedTextStyle}>Any package</span>}
                        {kept && !kept.packageListed ? <> <Pill kind="warning">Not in the current version</Pill></> : null}
                      </>
                    ) : (
                      <select aria-label={`Package ${i + 1}`} value={r.packageKey ?? ""} onChange={(e) => set(r.key, { packageKey: e.target.value || null })} style={inputStyle}>
                        <option value="">Any package</option>
                        {product.current.packages.map((k) => <option key={k.packageKey ?? ""} value={k.packageKey ?? ""}>{packageName(options, k)}</option>)}
                      </select>
                    )}
                  </td>
                  <td style={tdStyle}>
                    <input aria-label={`Supplier product code ${i + 1}`} value={r.supplierProductCode ?? ""} disabled={!canEdit} maxLength={80}
                           onChange={(e) => set(r.key, { supplierProductCode: e.target.value })} style={inputStyle} />
                  </td>
                  <td style={tdStyle}>
                    <input aria-label={`Notes ${i + 1}`} value={r.notes ?? ""} disabled={!canEdit} maxLength={1000}
                           onChange={(e) => set(r.key, { notes: e.target.value })} style={inputStyle} />
                  </td>
                  <td style={tdStyle}>
                    <input type="radio" name="preferred" aria-label={`Preferred ${i + 1}`} checked={r.preferred} disabled={!canEdit}
                           onChange={() => set(r.key, { preferred: true })} />
                  </td>
                  <td style={tdStyle}>
                    {canEdit ? <button type="button" style={{ ...secondaryButtonStyle, padding: "0.2rem 0.6rem" }} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>Remove</button> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {canEdit ? (
        <div style={{ ...rowActions, marginTop: "0.6rem" }}>
          {!archived ? (
            <button type="button" style={secondaryButtonStyle}
                    onClick={() => setRows((rs) => [...rs, { key: `r${rowKeys++}`, supplierId: null, packageKey: null, supplierProductCode: null, notes: null, preferred: rs.length === 0 }])}>
              Add supplier or package
            </button>
          ) : <span style={mutedTextStyle}>Archived: you can keep or remove what's listed, but not add more.</span>}
          {rows.some((r) => r.preferred) ? (
            <button type="button" style={secondaryButtonStyle} onClick={() => setRows((rs) => rs.map((r) => ({ ...r, preferred: false })))}>No preferred</button>
          ) : null}
          <button type="button" style={{ ...primaryButtonStyle, ...(rowsInvalid || busy ? disabledStyle : {}) }} disabled={rowsInvalid || busy}
                  onClick={() => run(() => catalogApi.saveOptions(product.id, mine.version, rows.map(({ key: _k, ...o }) => o)), "Suppliers and packages saved.")}>
            Save suppliers and packages
          </button>
          {rowsInvalid ? <span style={mutedTextStyle}>Choose a supplier, a package or both on each line.</span> : null}
        </div>
      ) : null}
    </Card>
  );
}

function ReviewDialog({ product, onClose, onConfirm }: { product: CatalogProduct; onClose: () => void; onConfirm: () => void }) {
  const [checked, setChecked] = useState(false);
  const v = product.current;
  const labels = v.documents.filter((d) => d.role === "label");
  return (
    <Dialog title={`Review version ${v.versionNumber}`} onClose={onClose}>
      <p style={{ marginTop: 0 }}>
        Open and read the current documents before confirming. This records that you reviewed version {v.versionNumber} for your organization.
      </p>
      <ul>
        {v.documents.map((d) => <li key={d.documentId}>{d.title ?? DOCUMENT_ROLE_LABELS[d.role]} ({DOCUMENT_ROLE_LABELS[d.role].toLowerCase()})</li>)}
      </ul>
      {labels.length === 0 ? <p style={mutedTextStyle}>This version has no label document (manufacturer's product sheet only).</p> : null}
      <label style={{ display: "flex", gap: "0.45rem", alignItems: "start", margin: "0.6rem 0" }}>
        <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        <span>I've reviewed the label and documents of version {v.versionNumber}.</span>
      </label>
      <div style={rowActions}>
        <button type="button" style={{ ...primaryButtonStyle, ...(!checked ? disabledStyle : {}) }} disabled={!checked} onClick={onConfirm}>Mark as reviewed</button>
        <button type="button" style={secondaryButtonStyle} onClick={onClose}>Cancel</button>
      </div>
    </Dialog>
  );
}

function AccountDialog({ supplier, supplierId, onClose, onSaved }: {
  supplier: CatalogFilters["suppliers"][number] | null; supplierId: string; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const [reference, setReference] = useState(supplier?.accountReference ?? "");
  const [notes, setNotes] = useState(supplier?.accountNotes ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await catalogApi.saveSupplierAccount(supplierId, supplier?.accountVersion ?? null, reference, notes);
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={`Your account with ${supplier?.name ?? "this supplier"}`} onClose={onClose}>
      <p style={{ ...mutedTextStyle, marginTop: 0 }}>Private to your organization; used for every product you buy from this supplier.</p>
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      <div style={gridStyle}>
        <Field label="Account reference"><input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} style={inputStyle} /></Field>
        <Field label="Notes" wide><textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={2} style={inputStyle} /></Field>
      </div>
      <div style={{ ...rowActions, marginTop: "0.6rem" }}>
        <button type="button" style={{ ...primaryButtonStyle, ...(busy ? disabledStyle : {}) }} disabled={busy} onClick={save}>Save</button>
        <button type="button" style={secondaryButtonStyle} onClick={onClose}>Cancel</button>
      </div>
    </Dialog>
  );
}
