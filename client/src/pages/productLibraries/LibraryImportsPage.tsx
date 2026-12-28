import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  cardStyle, disabledStyle, errorBannerStyle, inputStyle, mutedTextStyle, noticeBannerStyle, okBannerStyle, primaryButtonStyle,
  secondaryButtonStyle, sectionTitleStyle, tableStyle, tdStyle, thStyle
} from "../ownerDashboard/styles";
import { Field, LibraryShell, Pill, formatWhen, gridStyle, useLibrary } from "./LibraryShell";
import {
  IMPORT_KIND_LABELS, LibraryError, REASON_LABELS, libraryApi,
  type ImportDetail, type ImportGroup, type ImportGuide, type ImportKind, type ImportRecord
} from "./libraryApi";

// GrowLink Owner · Product Libraries · Imports (A3b-2). Staff upload a CSV,
// see every row checked (errors, exact and possible duplicates) before
// anything is saved, and choose which valid rows to import. Products become
// drafts only; nothing is published or overwritten from a file.

const KINDS: ImportKind[] = ["chemicals", "biologicals", "manufacturers", "suppliers"];
const needs = (kind: ImportKind) => (kind === "chemicals" || kind === "biologicals" ? "edit_drafts" : "manage_directory") as "edit_drafts" | "manage_directory";

const STATUS: Record<ImportGroup["status"], { pill: string; label: string }> = {
  valid: { pill: "verified", label: "Ready" },
  possible_duplicate: { pill: "warning", label: "Possible duplicate" },
  exact_duplicate: { pill: "archived", label: "Already in the library" },
  error: { pill: "error", label: "Needs fixing" }
};
const IMPORT_STATUS: Record<ImportRecord["status"], { pill: string; label: string }> = {
  previewed: { pill: "draft", label: "Preview" },
  committed: { pill: "published", label: "Imported" },
  cancelled: { pill: "archived", label: "Cancelled" }
};

function downloadTemplate(kind: ImportKind, guide: ImportGuide) {
  const columns = guide.kinds.find((k) => k.kind === kind)?.columns ?? [];
  const blob = new Blob([columns.map((c) => c.name).join(",") + "\r\n"], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `growlink-${kind}-template.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const bytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function SummaryLine({ s }: { s: ImportRecord["summary"] }) {
  return (
    <span>
      {s.records} {s.records === 1 ? "record" : "records"} from {s.rows} {s.rows === 1 ? "row" : "rows"}: {s.valid} ready
      {s.possibleDuplicates ? `, ${s.possibleDuplicates} possible ${s.possibleDuplicates === 1 ? "duplicate" : "duplicates"}` : ""}
      {s.exactDuplicates ? `, ${s.exactDuplicates} already in the library` : ""}
      {s.errors ? `, ${s.errors} to fix` : ""}
    </span>
  );
}

// ── list and upload ──────────────────────────────────────────────────────────

export function LibraryImportsPage() {
  return (
    <LibraryShell
      title="Imports"
      description="Bring in many records at once from a CSV file. Every row is checked before anything is saved; products always arrive as drafts."
    >
      <UploadCard />
      <ImportHistory />
    </LibraryShell>
  );
}

function UploadCard() {
  const { can } = useLibrary();
  const navigate = useNavigate();
  const allowed = KINDS.filter((k) => can(needs(k)));
  const [kind, setKind] = useState<ImportKind | "">(allowed[0] ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [guide, setGuide] = useState<ImportGuide | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showColumns, setShowColumns] = useState(false);

  useEffect(() => {
    libraryApi.importGuide().then(setGuide).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    if (!kind && allowed[0]) setKind(allowed[0]);
  }, [allowed, kind]);

  if (allowed.length === 0) {
    return (
      <div style={cardStyle}>
        <p style={mutedTextStyle}>You can see past imports. Importing needs permission to edit drafts (products) or manage the directory (manufacturers and suppliers).</p>
      </div>
    );
  }
  const columns = kind && guide ? guide.kinds.find((k) => k.kind === kind)?.columns ?? [] : [];
  const upload = async () => {
    if (!kind || !file) return;
    setBusy(true);
    setError(null);
    try {
      const detail = await libraryApi.previewImport(kind, file);
      navigate(`/admin/libraries/imports/${detail.id}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ ...cardStyle, marginBottom: "1rem" }}>
      <h2 style={sectionTitleStyle}>New import</h2>
      <div style={gridStyle}>
        <Field label="The file contains">
          <select aria-label="The file contains" value={kind} onChange={(e) => setKind(e.target.value as ImportKind)} style={inputStyle}>
            {allowed.map((k) => <option key={k} value={k}>{IMPORT_KIND_LABELS[k]}</option>)}
          </select>
        </Field>
        <Field label="CSV file" hint={guide ? `UTF-8 CSV, up to ${bytes(guide.limits.maxBytes)} and ${guide.limits.maxRows.toLocaleString()} rows.` : undefined}>
          <input aria-label="CSV file" type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} style={inputStyle} />
        </Field>
      </div>
      {kind === "chemicals" || kind === "biologicals" ? (
        <p style={mutedTextStyle}>
          Rows with the same <code>product_ref</code> are one product; add a row for each extra ingredient, organism, package or supplier. Manufacturers and
          suppliers must already be in the directory: product imports never create them. Prices are never imported.
        </p>
      ) : kind ? (
        <p style={mutedTextStyle}>One {kind === "manufacturers" ? "manufacturer" : "supplier"} per row. Existing records are never changed.</p>
      ) : null}
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.6rem" }}>
        <button type="button" onClick={upload} disabled={!file || !kind || busy} style={{ ...primaryButtonStyle, ...(!file || !kind || busy ? disabledStyle : {}) }}>{busy ? "Checking…" : "Check file"}</button>
        <button type="button" onClick={() => kind && guide && downloadTemplate(kind, guide)} disabled={!kind || !guide} style={secondaryButtonStyle}>
          Download {kind ? IMPORT_KIND_LABELS[kind].toLowerCase() : ""} template
        </button>
        <button type="button" onClick={() => setShowColumns(!showColumns)} disabled={!guide} style={secondaryButtonStyle} aria-expanded={showColumns}>
          {showColumns ? "Hide columns" : "Show columns"}
        </button>
      </div>
      {showColumns && columns.length ? (
        <div style={{ overflowX: "auto", marginTop: "0.75rem" }}>
          <table style={tableStyle}>
            <thead>
              <tr><th style={thStyle}>Column</th><th style={thStyle}>Applies to</th><th style={thStyle}>What to enter</th></tr>
            </thead>
            <tbody>
              {columns.map((c) => (
                <tr key={c.name}>
                  <td style={{ ...tdStyle, whiteSpace: "nowrap" }}><code>{c.name}</code>{c.required ? " (required)" : ""}</td>
                  <td style={tdStyle}>{c.level === "item" ? "One per row" : c.level === "product" ? "The product" : "The record"}</td>
                  <td style={tdStyle}>
                    {c.description}
                    {c.options ? <span style={{ display: "block", color: "var(--text-muted)" }}>Allowed: {c.options.join(", ")}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

function ImportHistory() {
  const [data, setData] = useState<{ total: number; imports: ImportRecord[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    libraryApi.imports({ limit: 100 }).then(setData).catch((e: Error) => setError(e.message));
  }, []);
  return (
    <div style={cardStyle}>
      <h2 style={sectionTitleStyle}>Import history</h2>
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      {!data ? <p style={mutedTextStyle}>Loading…</p> : data.imports.length === 0 ? <p style={mutedTextStyle}>No imports yet.</p> : (
        <div style={{ overflowX: "auto" }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Checked</th><th style={thStyle}>File</th><th style={thStyle}>Contains</th><th style={thStyle}>Status</th>
                <th style={thStyle}>Results</th><th style={thStyle}>By</th>
              </tr>
            </thead>
            <tbody>
              {data.imports.map((i) => (
                <tr key={i.id}>
                  <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{formatWhen(i.createdAt)}</td>
                  <td style={tdStyle}><Link to={`/admin/libraries/imports/${i.id}`}>{i.fileName}</Link></td>
                  <td style={tdStyle}>{IMPORT_KIND_LABELS[i.kind]}</td>
                  <td style={tdStyle}><Pill kind={IMPORT_STATUS[i.status].pill}>{IMPORT_STATUS[i.status].label}</Pill></td>
                  <td style={tdStyle}>{i.result ? `${i.result.imported} imported` : <SummaryLine s={i.summary} />}</td>
                  <td style={tdStyle}>{i.committedBy ?? i.createdBy ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── one import: preview, choose rows, import ────────────────────────────────

const FILTERS: { value: string; label: string }[] = [
  { value: "all", label: "All" },
  { value: "valid", label: "Ready" },
  { value: "possible_duplicate", label: "Possible duplicates" },
  { value: "exact_duplicate", label: "Already in the library" },
  { value: "error", label: "Needs fixing" }
];

export function LibraryImportPage() {
  const { importId = "" } = useParams();
  return (
    <LibraryShell title="Import" description="Check every row before importing. Rows that need fixing or are already in the library can't be imported.">
      <ImportDetailView importId={importId} />
    </LibraryShell>
  );
}

function contentSummary(kind: ImportKind, g: ImportGroup): string {
  const d = g.payload?.draft as Record<string, unknown[]> | undefined;
  if (!d) return "";
  const parts: string[] = [];
  const n = (list: unknown[] | undefined, one: string, many: string) => (list && list.length ? `${list.length} ${list.length === 1 ? one : many}` : null);
  if (kind === "chemicals") {
    parts.push(n(d.actives, "active ingredient", "active ingredients") ?? "", n(d.registrations, "registration", "registrations") ?? "");
  } else {
    parts.push(n(d.organisms, "organism", "organisms") ?? "", n(d.targets, "target", "targets") ?? "");
  }
  parts.push(n(d.packages, "package", "packages") ?? "", n(g.payload?.suppliers as unknown[], "supplier", "suppliers") ?? "", n(d.names, "alternate name", "alternate names") ?? "");
  return parts.filter(Boolean).join(" · ");
}

function ImportDetailView({ importId }: { importId: string }) {
  const { can } = useLibrary();
  const [detail, setDetail] = useState<ImportDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<{ key: string; message: string }[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("all");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [confirmRepeat, setConfirmRepeat] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = (d: ImportDetail) => {
    setDetail(d);
    setChosen(new Set(d.status === "previewed" ? d.groups.filter((g) => g.status === "valid").map((g) => g.key) : []));
  };
  useEffect(() => {
    libraryApi.importDetail(importId).then(load).catch((e: Error) => setError(e.message));
  }, [importId]);

  const groups = useMemo(() => (detail ? detail.groups.filter((g) => filter === "all" || g.status === filter) : []), [detail, filter]);
  if (error && !detail) return <p role="alert" style={errorBannerStyle}>{error}</p>;
  if (!detail) return <p style={mutedTextStyle}>Loading…</p>;

  const editable = detail.status === "previewed" && can(needs(detail.kind)) && new Date(detail.expiresAt).getTime() > Date.now();
  const selectable = (g: ImportGroup) => editable && (g.status === "valid" || g.status === "possible_duplicate");
  const chosenGroups = detail.groups.filter((g) => chosen.has(g.key));
  const chosenPossible = chosenGroups.filter((g) => g.status === "possible_duplicate");
  const unexplained = chosenPossible.some((g) => (notes[g.key] ?? "").trim().length < 10);
  const repeated = detail.previousImports.length > 0;
  const products = detail.kind === "chemicals" || detail.kind === "biologicals";
  const toggle = (key: string) => {
    const next = new Set(chosen);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setChosen(next);
  };
  const commit = async () => {
    setBusy(true);
    setError(null);
    setProblems([]);
    try {
      const duplicateNotes = Object.fromEntries(chosenPossible.map((g) => [g.key, (notes[g.key] ?? "").trim()]));
      load(await libraryApi.commitImport(detail.id, { keys: Array.from(chosen), duplicateNotes, confirmRepeat }));
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof LibraryError && Array.isArray(e.body.problems)) setProblems(e.body.problems as { key: string; message: string }[]);
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    setBusy(true);
    try {
      load(await libraryApi.cancelImport(detail.id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const linkFor = (g: ImportGroup) =>
    g.entityType === "product" ? `/admin/libraries/products/${g.entityId}` : g.entityType === "manufacturer" ? "/admin/libraries/manufacturers" : "/admin/libraries/suppliers";
  const blocked = chosen.size === 0 || unexplained || (repeated && !confirmRepeat) || busy;
  const original = async () => {
    try {
      window.open((await libraryApi.importFileLink(detail.id)).url, "_blank", "noopener,noreferrer");
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <>
      <div style={{ ...cardStyle, marginBottom: "1rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <h2 style={{ ...sectionTitleStyle, marginBottom: "0.2rem" }}>{detail.fileName}</h2>
            <p style={mutedTextStyle}>
              {IMPORT_KIND_LABELS[detail.kind]} · {bytes(detail.fileSizeBytes)} · SHA-256 <code title={detail.fileSha256}>{detail.fileSha256.slice(0, 12)}…</code>
            </p>
            <p style={mutedTextStyle}>Checked {formatWhen(detail.createdAt)} by {detail.createdBy ?? "—"}</p>
            {detail.committedAt ? <p style={mutedTextStyle}>Imported {formatWhen(detail.committedAt)} by {detail.committedBy ?? "—"}</p> : null}
            {detail.cancelledAt ? <p style={mutedTextStyle}>Cancelled {formatWhen(detail.cancelledAt)} by {detail.cancelledBy ?? "—"}</p> : null}
          </div>
          <div style={{ display: "grid", gap: "0.4rem", justifyItems: "end", alignContent: "start" }}>
            <Pill kind={IMPORT_STATUS[detail.status].pill}>{IMPORT_STATUS[detail.status].label}</Pill>
            {can(needs(detail.kind)) ? <button type="button" onClick={original} style={secondaryButtonStyle}>Download original file</button> : null}
          </div>
        </div>
        <p style={{ margin: "0.5rem 0 0" }}><SummaryLine s={detail.summary} /></p>
        {detail.result ? (
          <p style={{ ...okBannerStyle, marginTop: "0.6rem" }}>
            {detail.result.imported} imported{products ? " as drafts" : ""}. {products ? "Each draft still needs its verified label and a duplicate review before it can be published." : ""}
          </p>
        ) : null}
        {detail.status === "previewed" && !editable && new Date(detail.expiresAt).getTime() <= Date.now() ? (
          <p style={noticeBannerStyle}>This preview has expired. Upload the file again to import it.</p>
        ) : null}
        {repeated ? (
          <p style={{ ...noticeBannerStyle, marginTop: "0.6rem" }}>
            This file was imported before ({detail.previousImports.map((p) => `${formatWhen(p.committedAt)} by ${p.committedBy ?? "—"}`).join("; ")}). Rows already in the
            library show as such and can't be imported again.
          </p>
        ) : null}
      </div>

      <div style={cardStyle}>
        <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", marginBottom: "0.6rem" }}>
          {FILTERS.map((f) => (
            <button key={f.value} type="button" onClick={() => setFilter(f.value)} aria-pressed={filter === f.value}
              style={{ ...secondaryButtonStyle, ...(filter === f.value ? { background: "var(--brand)", color: "#fff", borderColor: "var(--brand)" } : {}) }}>
              {f.label}
            </button>
          ))}
        </div>
        <div style={{ overflowX: "auto" }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                {editable ? <th style={thStyle}>Import</th> : null}
                <th style={thStyle}>Rows</th>
                <th style={thStyle}>{products ? "Product" : "Name"}</th>
                <th style={thStyle}>Check</th>
                <th style={thStyle}>Details</th>
                {detail.status === "committed" ? <th style={thStyle}>Result</th> : null}
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.key}>
                  {editable ? (
                    <td style={tdStyle}>
                      <input type="checkbox" aria-label={`Import ${g.name ?? g.key}`} disabled={!selectable(g)} checked={chosen.has(g.key)} onChange={() => toggle(g.key)} />
                    </td>
                  ) : null}
                  <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{g.rows.join(", ")}</td>
                  <td style={tdStyle}>
                    <strong>{g.name ?? "—"}</strong>
                    {products ? <span style={{ display: "block", color: "var(--text-muted)", fontSize: "0.78rem" }}>product_ref {g.key}</span> : null}
                    {products && g.payload ? <span style={{ display: "block", color: "var(--text-muted)", fontSize: "0.78rem" }}>{contentSummary(detail.kind, g)}</span> : null}
                  </td>
                  <td style={tdStyle}><Pill kind={STATUS[g.status].pill}>{STATUS[g.status].label}</Pill></td>
                  <td style={tdStyle}>
                    {g.messages.map((m, i) => (
                      <span key={i} style={issueStyle}>
                        {m.row ? `Row ${m.row}` : "File"}{m.column ? ` · ${m.column}` : ""}: {m.message}
                      </span>
                    ))}
                    {g.duplicates.map((d, i) => (
                      <span key={`d${i}`} style={issueStyle}>
                        {REASON_LABELS[d.reason] ?? d.reason}:{" "}
                        {d.id && products ? <Link to={`/admin/libraries/products/${d.id}`}>{d.name}</Link> : d.name}
                        {d.status ? ` (${d.status})` : ""}{d.key && !d.id ? ` (product_ref ${d.key})` : ""}
                      </span>
                    ))}
                    {problems.filter((p) => p.key === g.key).map((p, i) => <span key={`p${i}`} style={{ ...issueStyle, color: "#b42318" }}>{p.message}</span>)}
                    {editable && g.status === "possible_duplicate" && chosen.has(g.key) ? (
                      <label style={{ display: "block", marginTop: "0.35rem" }}>
                        <span style={{ ...issueStyle, fontWeight: 600 }}>Why is this a different {products ? "product" : "record"}? (required)</span>
                        <textarea
                          aria-label={`Reason for importing ${g.name ?? g.key}`}
                          value={notes[g.key] ?? ""}
                          onChange={(e) => setNotes({ ...notes, [g.key]: e.target.value })}
                          rows={2}
                          maxLength={1000}
                          style={{ ...inputStyle, width: "100%", resize: "vertical" }}
                        />
                      </label>
                    ) : null}
                    {g.duplicateNote ? <span style={issueStyle}><strong>Import reason:</strong> {g.duplicateNote}</span> : null}
                  </td>
                  {detail.status === "committed" ? (
                    <td style={tdStyle}>
                      {g.outcome === "imported" ? (
                        <Link to={linkFor(g)}>{products ? `Draft${g.entityStatus && g.entityStatus !== "draft" ? ` (now ${g.entityStatus})` : ""}` : "Created"}</Link>
                      ) : "Not imported"}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {editable ? (
          <div style={{ marginTop: "0.9rem", display: "grid", gap: "0.5rem" }}>
            {chosenPossible.length ? (
              <p style={mutedTextStyle}>
                Each chosen possible duplicate needs a reason (at least 10 characters), kept with the import.
                {products ? " It doesn't replace the duplicate review each product needs before publishing." : " It is recorded as the \"not a duplicate\" decision."}
              </p>
            ) : null}
            {repeated ? (
              <label style={confirmStyle}>
                <input type="checkbox" checked={confirmRepeat} onChange={(e) => setConfirmRepeat(e.target.checked)} />
                <span>Import from this file again.</span>
              </label>
            ) : null}
            {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
            <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
              <button type="button" onClick={commit} disabled={blocked} style={{ ...primaryButtonStyle, ...(blocked ? disabledStyle : {}) }}>
                {busy ? "Importing…" : `Import ${chosen.size} ${chosen.size === 1 ? "row" : "rows"}${products ? " as drafts" : ""}`}
              </button>
              <button type="button" onClick={cancel} disabled={busy} style={secondaryButtonStyle}>Cancel import</button>
            </div>
          </div>
        ) : error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      </div>
    </>
  );
}

const issueStyle: CSSProperties = { display: "block", fontSize: "0.8rem", marginBottom: "0.15rem" };
const confirmStyle: CSSProperties = { display: "flex", gap: "0.5rem", alignItems: "flex-start", fontSize: "0.85rem" };
