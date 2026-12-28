import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { errorBannerStyle, inputStyle, mutedTextStyle, okBannerStyle, primaryButtonStyle, secondaryButtonStyle, tableStyle, tdStyle, thStyle } from "../ownerDashboard/styles";
import { Dialog, DuplicateReview, Field, LibraryShell, Pill, ReasonDialog, formatWhen, gridStyle, useLibrary } from "./LibraryShell";
import { type Candidate, type DirectoryEntry, type DirectoryKind, LibraryError, type Review, libraryApi } from "./libraryApi";

// Manufacturers and suppliers. Changing them needs catalog:manage_directory;
// archiving or restoring also needs MFA. Nothing here is ever deleted, and a
// record a published product refers to can't be archived.

export function LibraryDirectoryPage({ kind }: { kind: DirectoryKind }) {
  const plural = kind === "manufacturer" ? "Manufacturers" : "Suppliers";
  return (
    <LibraryShell title={plural}
      description={kind === "manufacturer"
        ? "Companies that make the products. Similar names are checked before saving; records are never merged automatically."
        : "Distributors that sell the products, by region. No prices are kept here: pricing stays private to each organization."}>
      <Directory kind={kind} />
    </LibraryShell>
  );
}

type Editing = { entry: DirectoryEntry | null };

function Directory({ kind }: { kind: DirectoryKind }) {
  const { can } = useLibrary();
  const [items, setItems] = useState<DirectoryEntry[] | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("active");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [changing, setChanging] = useState<{ entry: DirectoryEntry; action: "archive" | "restore" } | null>(null);

  const load = useCallback(() => {
    libraryApi.directory(kind, q, status).then((r) => setItems(r.items)).catch((e: Error) => setError(e.message));
  }, [kind, q, status]);
  useEffect(() => load(), [load]);
  const manage = can("manage_directory");

  return (
    <>
      {notice ? <p style={okBannerStyle}>{notice}</p> : null}
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.8rem", flexWrap: "wrap" }}>
        <input type="search" aria-label="Search" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} style={{ ...inputStyle, flex: 1, minWidth: 200 }} />
        <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} style={{ ...inputStyle, width: "auto" }}>
          <option value="active">Active</option>
          <option value="archived">Archived</option>
          <option value="all">All</option>
        </select>
        {manage ? <button type="button" onClick={() => setEditing({ entry: null })} style={primaryButtonStyle}>Add {kind}</button> : null}
      </div>
      {!items ? <p style={mutedTextStyle}>Loading…</p> : items.length === 0 ? <p style={mutedTextStyle}>No {kind}s yet.</p> : (
        <div style={{ overflowX: "auto" }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Name</th>
                <th style={thStyle}>Country</th>
                {kind === "supplier" ? <th style={thStyle}>Regions</th> : null}
                <th style={thStyle}>Website</th>
                <th style={thStyle}>Products</th>
                <th style={thStyle}>Status</th>
                <th style={thStyle}>Updated</th>
                {manage ? <th style={thStyle} /> : null}
              </tr>
            </thead>
            <tbody>
              {items.map((m) => (
                <tr key={m.id}>
                  <td style={{ ...tdStyle, fontWeight: 600 }}>{m.name}</td>
                  <td style={tdStyle}>{m.countryCode ?? "—"}</td>
                  {kind === "supplier" ? <td style={tdStyle}>{m.regions.join(", ") || "—"}</td> : null}
                  <td style={tdStyle}>{m.website ? <a href={m.website} target="_blank" rel="noreferrer">{m.website.replace(/^https?:\/\//, "")}</a> : "—"}</td>
                  <td style={tdStyle}>
                    <Link to={`/admin/libraries/chemicals?${kind === "manufacturer" ? "manufacturerId" : "supplierId"}=${m.id}`}>
                      {m.productCount}
                    </Link>
                    {m.publishedProductCount ? <span style={mutedTextStyle}> ({m.publishedProductCount} published)</span> : null}
                  </td>
                  <td style={tdStyle}><Pill kind={m.status} /></td>
                  <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{formatWhen(m.updatedAt)}</td>
                  {manage ? (
                    <td style={{ ...tdStyle, whiteSpace: "nowrap", textAlign: "right" }}>
                      <button type="button" onClick={() => setEditing({ entry: m })} style={secondaryButtonStyle}>Edit</button>{" "}
                      {m.status === "active" ? (
                        <button type="button" onClick={() => setChanging({ entry: m, action: "archive" })} style={secondaryButtonStyle}
                          disabled={m.publishedProductCount > 0} title={m.publishedProductCount > 0 ? "Published products refer to it" : undefined}>Archive</button>
                      ) : (
                        <button type="button" onClick={() => setChanging({ entry: m, action: "restore" })} style={secondaryButtonStyle}>Restore</button>
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing ? (
        <DirectoryForm kind={kind} entry={editing.entry} onClose={() => setEditing(null)}
          onSaved={(msg) => { setEditing(null); setNotice(msg); load(); }} />
      ) : null}
      {changing ? (
        <ReasonDialog
          title={`${changing.action === "archive" ? "Archive" : "Restore"} ${changing.entry.name}`}
          description={changing.action === "archive"
            ? `Archived ${kind}s stay on every product that refers to them, and in the history; they just can't be chosen for new drafts.`
            : `It can be chosen for drafts again.`}
          confirmLabel={changing.action === "archive" ? "Archive" : "Restore"}
          mfa={changing.action === "archive" ? `Archiving a ${kind}` : `Restoring a ${kind}`}
          danger={changing.action === "archive"}
          onClose={() => setChanging(null)}
          onConfirm={async (reason) => {
            await libraryApi.setDirectoryStatus(kind, changing.entry.id, changing.action, reason, changing.entry.version);
            setChanging(null);
            setNotice(`${changing.entry.name} ${changing.action === "archive" ? "archived" : "restored"}.`);
            load();
          }}
        />
      ) : null}
    </>
  );
}

function DirectoryForm({ kind, entry, onClose, onSaved }: { kind: DirectoryKind; entry: DirectoryEntry | null; onClose: () => void; onSaved: (message: string) => void }) {
  const [form, setForm] = useState({
    name: entry?.name ?? "", countryCode: entry?.countryCode ?? "CA", website: entry?.website ?? "", notes: entry?.notes ?? "",
    regions: (entry?.regions ?? []).join(", "), contactEmail: entry?.contactEmail ?? "", contactPhone: entry?.contactPhone ?? ""
  });
  const [reason, setReason] = useState(entry ? "" : `New ${kind}`);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setField = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function save(reviews: Review[] = []) {
    setBusy(true);
    setError(null);
    try {
      const data = { ...form, regions: form.regions.split(",").map((r) => r.trim()).filter(Boolean) };
      await libraryApi.saveDirectory(kind, entry?.id ?? null, { data, reason, expectedVersion: entry?.version, reviews });
      onSaved(`${form.name} saved.`);
    } catch (e) {
      if (e instanceof LibraryError && e.code === "duplicate_review_required") setCandidates(e.duplicates);
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void save();
  }

  return (
    <Dialog title={entry ? `Edit ${entry.name}` : `Add ${kind}`} onClose={onClose}>
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      {candidates.length ? (
        <>
          <p style={{ ...errorBannerStyle, background: "#fff8e6", borderColor: "#f3dca0", color: "#7a5a00" }}>
            A {kind} with a similar name already exists. Check it isn't the same company before saving.
          </p>
          <DuplicateReview candidates={candidates} submitLabel="Save with these decisions" onSubmit={(reviews) => save(reviews)} />
          <button type="button" onClick={() => setCandidates([])} style={{ ...secondaryButtonStyle, marginTop: "0.5rem" }}>Back</button>
        </>
      ) : (
        <form onSubmit={submit}>
          <div style={gridStyle}>
            <Field label="Name" wide><input value={form.name} onChange={(e) => setField("name", e.target.value)} style={inputStyle} required maxLength={200} /></Field>
            <Field label="Country (2 letters)"><input value={form.countryCode} onChange={(e) => setField("countryCode", e.target.value.toUpperCase())} style={inputStyle} maxLength={2} /></Field>
            <Field label="Website"><input value={form.website} onChange={(e) => setField("website", e.target.value)} style={inputStyle} placeholder="https://" /></Field>
            {kind === "supplier" ? (
              <>
                <Field label="Regions served" hint="Comma-separated, e.g. ON, BC"><input value={form.regions} onChange={(e) => setField("regions", e.target.value)} style={inputStyle} /></Field>
                <Field label="Contact email"><input type="email" value={form.contactEmail} onChange={(e) => setField("contactEmail", e.target.value)} style={inputStyle} /></Field>
                <Field label="Contact phone"><input value={form.contactPhone} onChange={(e) => setField("contactPhone", e.target.value)} style={inputStyle} /></Field>
              </>
            ) : null}
            <Field label="Notes" wide><textarea value={form.notes} onChange={(e) => setField("notes", e.target.value)} style={inputStyle} rows={2} /></Field>
            <Field label="Reason (kept in the history)" wide><input value={reason} onChange={(e) => setReason(e.target.value)} style={inputStyle} required minLength={3} /></Field>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem", marginTop: "0.8rem" }}>
            <button type="button" onClick={onClose} style={secondaryButtonStyle}>Cancel</button>
            <button type="submit" disabled={busy} style={primaryButtonStyle}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
