import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, NavLink, useParams } from "react-router-dom";
import {
  cardStyle, errorBannerStyle, inputStyle, mutedTextStyle, noticeBannerStyle, okBannerStyle, primaryButtonStyle, secondaryButtonStyle,
  sectionTitleStyle, tableStyle, tdStyle, thStyle
} from "../ownerDashboard/styles";
import { DraftEditor, SavedDuplicates } from "./DraftEditor";
import { Dialog, Field, LibraryShell, Pill, ReasonDialog, formatWhen, gridStyle, useLibrary } from "./LibraryShell";
import { HistoryTable } from "./LibraryHistoryPage";
import { ProductView } from "./ProductView";
import {
  type DirectoryEntry, type DocumentRow, type LibraryEvent, type ProductDetail, type Version, LIBRARY_LABELS, LibraryError, libraryApi
} from "./libraryApi";

// One product: its published version, draft revision, documents, suppliers,
// possible duplicates, every version and its history. Tabs are addressable
// (/admin/libraries/products/:id/:tab).

const TABS = [
  { key: "", label: "Product" },
  { key: "edit", label: "Edit draft" },
  { key: "documents", label: "Documents" },
  { key: "suppliers", label: "Suppliers" },
  { key: "duplicates", label: "Duplicates" },
  { key: "versions", label: "Versions" },
  { key: "history", label: "History" }
];

export function LibraryProductPage() {
  const { productId = "", tab = "" } = useParams();
  return <ProductPage key={productId} productId={productId} tab={tab} />;
}

function ProductPage({ productId, tab }: { productId: string; tab: string }) {
  const [product, setProduct] = useState<ProductDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const load = useCallback(() => {
    libraryApi.product(productId).then(setProduct).catch((e: Error) => setError(e.message));
  }, [productId]);
  useEffect(() => load(), [load]);

  const current = product?.draft ?? product?.published ?? null;
  const title = current?.tradeName || "Untitled draft";
  return (
    <LibraryShell title={product ? title : "Product"} description={product ? `${LIBRARY_LABELS[product.library].title} · ${current?.manufacturerName ?? "No manufacturer yet"}` : undefined}
      actions={product ? <ProductActions product={product} onChanged={(msg) => { setNotice(msg); load(); }} /> : null}>
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      {notice ? <p style={okBannerStyle}>{notice}</p> : null}
      {!product ? (error ? null : <p style={mutedTextStyle}>Loading…</p>) : (
        <>
          <StatusLine product={product} />
          <nav aria-label="Product" style={{ display: "flex", gap: "0.3rem", flexWrap: "wrap", margin: "0.2rem 0 1rem", borderBottom: "1px solid var(--border)" }}>
            {TABS.map((t) => (
              <NavLink key={t.key} end to={`/admin/libraries/products/${productId}${t.key ? `/${t.key}` : ""}`}
                style={() => ({
                  padding: "0.45rem 0.7rem", fontSize: "0.85rem", textDecoration: "none", color: tab === t.key ? "var(--brand)" : "var(--text-muted)",
                  borderBottom: tab === t.key ? "2px solid var(--brand)" : "2px solid transparent", fontWeight: tab === t.key ? 600 : 500
                })}>
                {t.label}
                {t.key === "duplicates" && product.duplicates.some((d) => d.decision !== "not_duplicate") ? " •" : ""}
              </NavLink>
            ))}
          </nav>
          <TabBody tab={tab} product={product} reload={load} setNotice={setNotice} />
        </>
      )}
    </LibraryShell>
  );
}

function StatusLine({ product }: { product: ProductDetail }) {
  const pub = product.versions.find((v) => v.id === product.publishedVersionId);
  return (
    <div style={{ display: "flex", gap: "0.4rem", alignItems: "center", flexWrap: "wrap", marginBottom: "0.6rem" }}>
      <Pill kind={product.status} />
      {pub ? <span style={mutedTextStyle}>Published version {pub.versionNumber}, {formatWhen(pub.publishedAt)}</span> : null}
      {product.draft && product.published ? <Pill kind="draft">Draft revision in progress</Pill> : null}
      {product.status !== "archived" && product.draft && product.readiness.length ? (
        <Pill kind="warning">{product.readiness.length} item{product.readiness.length === 1 ? "" : "s"} before publishing</Pill>
      ) : null}
    </div>
  );
}

function ProductActions({ product, onChanged }: { product: ProductDetail; onChanged: (message: string) => void }) {
  const { can } = useLibrary();
  const [dialog, setDialog] = useState<null | "publish" | "archive" | "restore" | "discard">(null);
  const [archiveKind, setArchiveKind] = useState<"commercial" | "regulatory" | null>(null);
  const [blocked, setBlocked] = useState<LibraryError | null>(null);
  const hasDraft = Boolean(product.draft);
  const run = async (fn: () => Promise<unknown>, message: string) => {
    try {
      await fn();
      setDialog(null);
      onChanged(message);
    } catch (e) {
      if (e instanceof LibraryError && e.code === "not_ready") {
        setDialog(null);
        setBlocked(e);
        return;
      }
      throw e;
    }
  };
  return (
    <>
      {hasDraft && can("publish") && product.status !== "archived" ? (
        <button type="button" onClick={() => setDialog("publish")} style={primaryButtonStyle}>Publish{product.published ? " revision" : ""}</button>
      ) : null}
      {hasDraft && can("edit_drafts") && product.status !== "archived" ? (
        <button type="button" onClick={() => setDialog("discard")} style={secondaryButtonStyle}>Discard draft</button>
      ) : null}
      {product.status === "published" && can("archive") ? <button type="button" onClick={() => setDialog("archive")} style={secondaryButtonStyle}>Archive</button> : null}
      {product.status === "archived" && product.publishedVersionId && can("publish") ? <button type="button" onClick={() => setDialog("restore")} style={secondaryButtonStyle}>Restore</button> : null}

      {dialog === "publish" ? (
        <ReasonDialog title="Publish" confirmLabel="Publish" mfa="Publishing a product" onClose={() => setDialog(null)}
          description={product.published
            ? "This revision becomes the published version. The current published version is kept, unchanged, in the version history."
            : "The product becomes visible in the library. Its published version can't be changed afterwards; later edits start a new revision."}
          onConfirm={(reason) => run(() => libraryApi.publish(product.id, reason, product.version), "Published.")} />
      ) : null}
      {dialog === "discard" ? (
        <ReasonDialog title="Discard draft" confirmLabel="Discard" danger onClose={() => setDialog(null)}
          description={product.published ? "The draft revision is set aside; the published version stays as it is." : "This product was never published, so it moves to Archived. The draft is kept in its history."}
          onConfirm={(reason) => run(() => libraryApi.discard(product.id, reason, product.version), "Draft discarded.")} />
      ) : null}
      {dialog === "archive" ? (
        <ReasonDialog title="Archive product" confirmLabel="Archive" danger mfa="Archiving a product" onClose={() => { setDialog(null); setArchiveKind(null); }}
          description={
            <>
              <p style={{ margin: "0 0 0.5rem" }}>
                Archived products stay in the library with every version, so records that refer to them keep working. They can be restored.
              </p>
              <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
                <legend style={{ fontWeight: 600, fontSize: "0.85rem" }}>Why is it archived?</legend>
                <label style={{ display: "block" }}>
                  <input type="radio" name="archive-kind" checked={archiveKind === "commercial"} onChange={() => setArchiveKind("commercial")} />{" "}
                  No longer sold. Growers&apos; linked chemicals stay usable while the product is still registered in their country.
                </label>
                <label style={{ display: "block" }}>
                  <input type="radio" name="archive-kind" checked={archiveKind === "regulatory"} onChange={() => setArchiveKind("regulatory")} />{" "}
                  A regulatory reason. Linked chemicals can&apos;t be used on new jobs.
                </label>
              </fieldset>
            </>
          }
          onConfirm={async (reason) => {
            if (!archiveKind) throw new Error("Say whether the product is archived for commercial or regulatory reasons.");
            await run(() => libraryApi.archive(product.id, reason, product.version, archiveKind), "Archived.");
          }} />
      ) : null}
      {dialog === "restore" ? (
        <ReasonDialog title="Restore product" confirmLabel="Restore" mfa="Restoring a product" onClose={() => setDialog(null)}
          description="The product's last published version becomes current again."
          onConfirm={(reason) => run(() => libraryApi.restore(product.id, reason, product.version), "Restored.")} />
      ) : null}
      {blocked ? (
        <Dialog title="Not ready to publish" onClose={() => setBlocked(null)}>
          <ul style={{ margin: 0, paddingLeft: "1.1rem", fontSize: "0.88rem" }}>
            {blocked.problems.map((p) => <li key={p.code + p.message}>{p.message}</li>)}
          </ul>
        </Dialog>
      ) : null}
    </>
  );
}

function TabBody({ tab, product, reload, setNotice }: { tab: string; product: ProductDetail; reload: () => void; setNotice: (m: string) => void }) {
  if (tab === "edit") return <EditTab product={product} reload={reload} setNotice={setNotice} />;
  if (tab === "documents") return <DocumentsTab product={product} reload={reload} />;
  if (tab === "suppliers") return <SuppliersTab product={product} reload={reload} setNotice={setNotice} />;
  if (tab === "duplicates") {
    return (
      <section style={cardStyle}>
        <h3 style={sectionTitleStyle}>Possible duplicates</h3>
        <SavedDuplicates productId={product.id} candidates={product.duplicates} onDone={() => { setNotice("Decisions recorded."); reload(); }} />
      </section>
    );
  }
  if (tab === "versions") return <VersionsTab product={product} />;
  if (tab === "history") return <ProductHistory productId={product.id} />;
  return <SummaryTab product={product} />;
}

function SummaryTab({ product }: { product: ProductDetail }) {
  const shown = product.published ?? product.draft;
  return (
    <>
      {product.draft && product.status !== "archived" && product.readiness.length ? (
        <section style={{ ...cardStyle, borderColor: "#f3dca0" }}>
          <h3 style={sectionTitleStyle}>Before publishing</h3>
          <ul style={{ margin: 0, paddingLeft: "1.1rem", fontSize: "0.86rem" }}>
            {product.readiness.map((p) => <li key={p.code + p.message}>{p.message}</li>)}
          </ul>
        </section>
      ) : null}
      {product.published && product.draft ? (
        <p style={noticeBannerStyle}>Showing the published version. A draft revision is in progress on the Edit draft tab.</p>
      ) : !product.published ? (
        <p style={noticeBannerStyle}>Not published yet. Showing the draft.</p>
      ) : null}
      {shown ? <ProductView version={shown} library={product.library} documents={product.documents} /> : <p style={mutedTextStyle}>No version to show.</p>}
    </>
  );
}

function EditTab({ product, reload, setNotice }: { product: ProductDetail; reload: () => void; setNotice: (m: string) => void }) {
  const { can } = useLibrary();
  const [makers, setMakers] = useState<DirectoryEntry[]>([]);
  const [dups, setDups] = useState<ReturnType<() => ProductDetail["duplicates"]>>([]);
  useEffect(() => {
    libraryApi.directory("manufacturer").then((r) => setMakers(r.items)).catch(() => undefined);
  }, []);
  if (!can("edit_drafts")) return <p style={mutedTextStyle}>You can view this product but not edit it.</p>;
  if (product.status === "archived") return <p style={noticeBannerStyle}>Restore this product before editing it.</p>;
  const start: Version | null = product.draft ?? product.published;
  return (
    <>
      {dups.some((d) => d.decision !== "not_duplicate") ? (
        <section style={{ ...cardStyle, borderColor: "#f3dca0" }}>
          <h3 style={sectionTitleStyle}>Saved. Check these possible duplicates</h3>
          <SavedDuplicates productId={product.id} candidates={dups} onDone={(c) => setDups(c)} />
        </section>
      ) : null}
      <DraftEditor key={`${product.version}`} productId={product.id} library={product.library} version={product.version} start={start}
        documents={product.documents} makers={makers}
        onSaved={(d) => { setDups(d); setNotice("Draft saved."); reload(); }} />
    </>
  );
}

const KIND_ACCEPT: Record<string, string> = {
  label: "application/pdf", product_sheet: "application/pdf", safety_data_sheet: "application/pdf",
  product_photo: "image/jpeg,image/png,image/webp", package_photo: "image/jpeg,image/png,image/webp", other: "application/pdf,image/jpeg,image/png,image/webp"
};

function DocumentsTab({ product, reload }: { product: ProductDetail; reload: () => void }) {
  const { can, options } = useLibrary();
  const [uploading, setUploading] = useState(false);
  const [verifying, setVerifying] = useState<DocumentRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = async (id: string) => {
    try {
      window.open((await libraryApi.documentLink(id)).url, "_blank", "noopener");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const verifiable = (d: DocumentRow) => ["label", "product_sheet", "safety_data_sheet"].includes(d.kind);
  return (
    <section style={cardStyle}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.5rem" }}>
        <h3 style={{ ...sectionTitleStyle, margin: 0 }}>Documents and photos</h3>
        {can("edit_drafts") ? <button type="button" onClick={() => setUploading(true)} style={primaryButtonStyle}>Upload</button> : null}
      </div>
      <p style={{ ...mutedTextStyle, marginTop: 0 }}>
        Files are kept exactly as uploaded and never replaced. A document used by a published version stays available for as long as that version exists.
      </p>
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      {product.documents.length === 0 ? <p style={mutedTextStyle}>No documents yet.</p> : (
        <table style={tableStyle}>
          <thead><tr><th style={thStyle}>Document</th><th style={thStyle}>Type</th><th style={thStyle}>Dated</th><th style={thStyle}>Verification</th><th style={thStyle} /></tr></thead>
          <tbody>
            {product.documents.map((d) => (
              <tr key={d.id}>
                <td style={tdStyle}>
                  <div style={{ fontWeight: 600 }}>{d.title ?? d.originalFilename}</div>
                  <div style={{ ...mutedTextStyle, margin: 0, fontSize: "0.75rem" }}>{d.originalFilename} · {(d.sizeBytes / 1024).toFixed(0)} KB{d.usedByPublished ? " · in a published version" : ""}</div>
                </td>
                <td style={tdStyle}>{options?.documentKinds.find((k) => k.value === d.kind)?.label ?? d.kind}</td>
                <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{d.documentDate ?? "—"}</td>
                <td style={tdStyle}>
                  {d.verifiedAt ? (
                    <>
                      <Pill kind="verified">Verified</Pill>
                      <div style={{ ...mutedTextStyle, margin: "0.15rem 0 0", fontSize: "0.75rem" }}>
                        {product.emails[d.verifiedBy ?? ""] ?? "—"}, {formatWhen(d.verifiedAt)}: {d.verificationNote}
                      </div>
                    </>
                  ) : verifiable(d) ? <Pill kind="warning">Not verified</Pill> : <span style={mutedTextStyle}>—</span>}
                </td>
                <td style={{ ...tdStyle, whiteSpace: "nowrap", textAlign: "right" }}>
                  <button type="button" onClick={() => void open(d.id)} style={secondaryButtonStyle}>Open</button>{" "}
                  {!d.verifiedAt && verifiable(d) && can("edit_drafts") ? <button type="button" onClick={() => setVerifying(d)} style={secondaryButtonStyle}>Verify</button> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {uploading ? <UploadDialog productId={product.id} onClose={() => setUploading(false)} onDone={() => { setUploading(false); reload(); }} /> : null}
      {verifying ? <VerifyDialog doc={verifying} onClose={() => setVerifying(null)} onDone={() => { setVerifying(null); reload(); }} /> : null}
    </section>
  );
}

function UploadDialog({ productId, onClose, onDone }: { productId: string; onClose: () => void; onDone: () => void }) {
  const { options } = useLibrary();
  const [kind, setKind] = useState("label");
  const [file, setFile] = useState<File | null>(null);
  const [fields, setFields] = useState({ title: "", sourceUrl: "", documentDate: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      await libraryApi.uploadDocument(productId, { kind, ...fields, reason: "Document added" }, file);
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog title="Upload a document or photo" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        {error ? <p style={errorBannerStyle}>{error}</p> : null}
        <div style={gridStyle}>
          <Field label="Type">
            <select value={kind} onChange={(e) => setKind(e.target.value)} style={inputStyle}>
              {options?.documentKinds.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
            </select>
          </Field>
          <Field label="File" hint="Labels and sheets: PDF. Photos: JPEG, PNG or WebP. Up to 25 MB." wide>
            <input type="file" accept={KIND_ACCEPT[kind]} onChange={(e) => setFile(e.target.files?.[0] ?? null)} required />
          </Field>
          <Field label="Title"><input value={fields.title} onChange={(e) => setFields({ ...fields, title: e.target.value })} style={inputStyle} placeholder="e.g. 2026 label" /></Field>
          <Field label="Document date"><input type="date" value={fields.documentDate} onChange={(e) => setFields({ ...fields, documentDate: e.target.value })} style={inputStyle} /></Field>
          <Field label="Source link" wide><input value={fields.sourceUrl} onChange={(e) => setFields({ ...fields, sourceUrl: e.target.value })} style={inputStyle} placeholder="https://" /></Field>
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem", marginTop: "0.8rem" }}>
          <button type="button" onClick={onClose} style={secondaryButtonStyle}>Cancel</button>
          <button type="submit" disabled={busy || !file} style={primaryButtonStyle}>{busy ? "Uploading…" : "Upload"}</button>
        </div>
      </form>
    </Dialog>
  );
}

function VerifyDialog({ doc, onClose, onDone }: { doc: DocumentRow; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [sourceUrl, setSourceUrl] = useState(doc.sourceUrl ?? "");
  const [documentDate, setDocumentDate] = useState(doc.documentDate ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await libraryApi.verifyDocument(doc.id, { note, sourceUrl, documentDate });
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog title={`Verify ${doc.title ?? doc.originalFilename}`} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        <p style={{ ...mutedTextStyle, marginTop: 0 }}>
          Confirm this is the authority's or manufacturer's current document. Verification is recorded with your name and can't be changed;
          a newer label is uploaded as a new document.
        </p>
        {error ? <p style={errorBannerStyle}>{error}</p> : null}
        <div style={gridStyle}>
          <Field label="Source link" wide><input value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} style={inputStyle} placeholder="https://" required /></Field>
          <Field label="Document date"><input type="date" value={documentDate} onChange={(e) => setDocumentDate(e.target.value)} style={inputStyle} /></Field>
          <Field label="How you verified it" wide>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} style={inputStyle} required minLength={3}
              placeholder="e.g. Matches the label on the PMRA label search, dated …" />
          </Field>
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem", marginTop: "0.8rem" }}>
          <button type="button" onClick={onClose} style={secondaryButtonStyle}>Cancel</button>
          <button type="submit" disabled={busy || note.trim().length < 3 || !sourceUrl.trim()} style={primaryButtonStyle}>{busy ? "Saving…" : "Mark verified"}</button>
        </div>
      </form>
    </Dialog>
  );
}

function SuppliersTab({ product, reload, setNotice }: { product: ProductDetail; reload: () => void; setNotice: (m: string) => void }) {
  const { can } = useLibrary();
  const [all, setAll] = useState<DirectoryEntry[]>([]);
  const [links, setLinks] = useState(product.suppliers.filter((s) => s.status === "active").map((s) => ({ supplierId: s.supplierId, packageKey: s.packageKey, supplierSku: s.supplierSku ?? "", notes: s.notes ?? "" })));
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    libraryApi.directory("supplier", "", "active").then((r) => setAll(r.items)).catch(() => undefined);
  }, []);
  const packages = (product.draft ?? product.published)?.packages ?? [];
  const editable = can("edit_drafts") && product.status !== "archived";
  async function save() {
    setError(null);
    try {
      await libraryApi.setSuppliers(product.id, links.map((l) => ({ ...l, supplierSku: l.supplierSku || null, notes: l.notes || null })), reason, product.version);
      setReason("");
      setNotice("Suppliers saved.");
      reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <section style={cardStyle}>
      <h3 style={sectionTitleStyle}>Where it's sold</h3>
      <p style={{ ...mutedTextStyle, marginTop: 0 }}>Suppliers that carry this product, optionally per package. No prices are kept here.</p>
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      {links.length === 0 ? <p style={mutedTextStyle}>No suppliers yet.</p> : links.map((l, i) => (
        <div key={i} style={{ ...gridStyle, marginBottom: "0.5rem" }}>
          <select aria-label="Supplier" value={l.supplierId} disabled={!editable} style={inputStyle}
            onChange={(e) => setLinks(links.map((x, j) => (j === i ? { ...x, supplierId: e.target.value } : x)))}>
            <option value="">Choose supplier</option>
            {all.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            {product.suppliers.filter((s) => !all.some((a) => a.id === s.supplierId)).map((s) => <option key={s.supplierId} value={s.supplierId}>{s.supplierName} (archived)</option>)}
          </select>
          <select aria-label="Package" value={l.packageKey ?? ""} disabled={!editable} style={inputStyle}
            onChange={(e) => setLinks(links.map((x, j) => (j === i ? { ...x, packageKey: e.target.value || null } : x)))}>
            <option value="">All packages</option>
            {packages.filter((k) => k.packageKey).map((k) => <option key={k.packageKey!} value={k.packageKey!}>{k.sizeValue ?? "?"} {k.sizeUnit ?? ""} {k.containerType ?? ""}</option>)}
          </select>
          <input aria-label="Supplier SKU" placeholder="Supplier SKU" value={l.supplierSku} disabled={!editable} style={inputStyle}
            onChange={(e) => setLinks(links.map((x, j) => (j === i ? { ...x, supplierSku: e.target.value } : x)))} />
          {editable ? <button type="button" onClick={() => setLinks(links.filter((_, j) => j !== i))} style={secondaryButtonStyle}>Remove</button> : null}
        </div>
      ))}
      {editable ? (
        <>
          <button type="button" onClick={() => setLinks([...links, { supplierId: "", packageKey: null, supplierSku: "", notes: "" }])} style={secondaryButtonStyle}>Add supplier</button>
          <div style={{ display: "flex", gap: "0.5rem", alignItems: "flex-end", marginTop: "0.8rem" }}>
            <div style={{ flex: 1 }}><Field label="Reason (kept in the history)"><input value={reason} onChange={(e) => setReason(e.target.value)} style={inputStyle} /></Field></div>
            <button type="button" onClick={() => void save()} disabled={reason.trim().length < 3 || links.some((l) => !l.supplierId)} style={primaryButtonStyle}>Save suppliers</button>
          </div>
        </>
      ) : null}
    </section>
  );
}

function VersionsTab({ product }: { product: ProductDetail }) {
  const [shown, setShown] = useState<Version | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <section style={cardStyle}>
        <h3 style={sectionTitleStyle}>Versions</h3>
        <p style={{ ...mutedTextStyle, marginTop: 0 }}>Published versions never change. Each later edit became a new version; earlier ones are kept here.</p>
        {error ? <p style={errorBannerStyle}>{error}</p> : null}
        <table style={tableStyle}>
          <thead><tr><th style={thStyle}>Version</th><th style={thStyle}>State</th><th style={thStyle}>Trade name</th><th style={thStyle}>Published</th><th style={thStyle}>Reason</th><th style={thStyle} /></tr></thead>
          <tbody>
            {product.versions.map((v) => (
              <tr key={v.id}>
                <td style={tdStyle}>{v.versionNumber ? `v${v.versionNumber}` : "—"}</td>
                <td style={tdStyle}><Pill kind={v.state} /></td>
                <td style={tdStyle}>{v.tradeName || "—"}</td>
                <td style={tdStyle}>{v.publishedAt ? `${formatWhen(v.publishedAt)} · ${product.emails[v.publishedBy ?? ""] ?? "—"}` : "—"}</td>
                <td style={tdStyle}>{v.publishReason ?? "—"}</td>
                <td style={{ ...tdStyle, textAlign: "right" }}>
                  <button type="button" style={secondaryButtonStyle}
                    onClick={() => libraryApi.version(product.id, v.id).then(setShown).catch((e: Error) => setError(e.message))}>View</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {shown ? (
        <>
          <p style={noticeBannerStyle}>Viewing {shown.versionNumber ? `version ${shown.versionNumber}` : "the draft"} ({shown.state}).</p>
          <ProductView version={shown} library={product.library} documents={product.documents} />
        </>
      ) : null}
    </>
  );
}

function ProductHistory({ productId }: { productId: string }) {
  const [events, setEvents] = useState<LibraryEvent[] | null>(null);
  useEffect(() => {
    libraryApi.history({ productId }).then((r) => setEvents(r.events)).catch(() => setEvents([]));
  }, [productId]);
  return (
    <section style={cardStyle}>
      <h3 style={sectionTitleStyle}>History</h3>
      {!events ? <p style={mutedTextStyle}>Loading…</p> : <HistoryTable events={events} showRecord={false} />}
      <p style={{ ...mutedTextStyle, marginBottom: 0 }}><Link to="/admin/libraries/history">All library history</Link></p>
    </section>
  );
}
