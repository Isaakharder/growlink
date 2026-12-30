import { createContext, useCallback, useContext, useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { usePlatformAccess } from "../../hooks/usePlatformAccess";
import { MfaGate } from "../ownerDashboard/MfaGate";
import {
  cardStyle,
  descriptionStyle,
  errorBannerStyle,
  inputStyle,
  mutedTextStyle,
  pageStyle,
  primaryButtonStyle,
  secondaryButtonStyle,
  titleStyle
} from "../ownerDashboard/styles";
import { type Candidate, type LibraryOptions, type Review, REASON_LABELS, libraryApi } from "./libraryApi";

// GrowLink Owner · Product Libraries. Shown to GrowLink Owner and to staff
// Owner granted catalog:view_drafts (from /api/platform/me); organization
// roles never count. The navigation is only a convenience: the server checks
// the permission, and MFA where needed, on every request, so a revoked
// delegate is refused on their next request whatever this page last loaded.

export type LibraryAccess = {
  can: (permission: "view_drafts" | "edit_drafts" | "publish" | "archive" | "manage_directory" | "review_requests") => boolean;
  options: LibraryOptions | null;
};
const AccessContext = createContext<LibraryAccess>({ can: () => false, options: null });
export const useLibrary = () => useContext(AccessContext);

const TABS = [
  { to: "/admin/libraries", label: "Overview", end: true },
  { to: "/admin/libraries/chemicals", label: "Chemicals" },
  { to: "/admin/libraries/biologicals", label: "Biologicals" },
  { to: "/admin/libraries/manufacturers", label: "Manufacturers" },
  { to: "/admin/libraries/suppliers", label: "Suppliers" },
  { to: "/admin/libraries/imports", label: "Imports" },
  { to: "/admin/libraries/requests", label: "Requests", permission: "catalog:review_requests" },
  { to: "/admin/libraries/history", label: "History" }
];

export function LibraryShell({ title, description, actions, children }: { title: string; description?: string; actions?: ReactNode; children: ReactNode }) {
  const access = usePlatformAccess();
  const [options, setOptions] = useState<LibraryOptions | null>(null);
  const allowed = access.permissions.includes("catalog:view_drafts");

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    libraryApi.options().then((o) => !cancelled && setOptions(o)).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [allowed]);

  if (access.loading) return null;
  if (!allowed) {
    return (
      <div style={pageStyle}>
        <p style={mutedTextStyle}>Product Libraries are only available to GrowLink staff with library access.</p>
      </div>
    );
  }
  const can: LibraryAccess["can"] = (p) => access.permissions.includes(`catalog:${p}`);

  return (
    <AccessContext.Provider value={{ can, options }}>
      <div style={{ ...pageStyle, maxWidth: 1180 }}>
        <p style={{ ...descriptionStyle, margin: "0 0 0.2rem", fontWeight: 600, letterSpacing: "0.02em" }}>GrowLink Owner · Product Libraries</p>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <h1 style={titleStyle}>{title}</h1>
            {description ? <p style={descriptionStyle}>{description}</p> : null}
          </div>
          {actions ? <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>{actions}</div> : null}
        </div>
        <nav aria-label="Product Libraries" style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", margin: "0.9rem 0 1rem" }}>
          {TABS.filter((tab) => !tab.permission || access.permissions.includes(tab.permission)).map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              end={tab.end}
              style={({ isActive }) => ({
                ...secondaryButtonStyle,
                textDecoration: "none",
                ...(isActive ? { background: "var(--brand)", color: "#fff", borderColor: "var(--brand)" } : {})
              })}
            >
              {tab.label}
            </NavLink>
          ))}
        </nav>
        {children}
      </div>
    </AccessContext.Provider>
  );
}

// ── small shared pieces ──────────────────────────────────────────────────────

const PILL: Record<string, CSSProperties> = {
  published: { background: "#e8f8ef", color: "#1f7a42", border: "1px solid #bfe9cf" },
  active: { background: "#e8f8ef", color: "#1f7a42", border: "1px solid #bfe9cf" },
  draft: { background: "#eef2ff", color: "#3730a3", border: "1px solid #c7d2fe" },
  archived: { background: "var(--surface-soft)", color: "var(--text-muted)", border: "1px solid var(--border)" },
  superseded: { background: "var(--surface-soft)", color: "var(--text-muted)", border: "1px solid var(--border)" },
  discarded: { background: "var(--surface-soft)", color: "var(--text-muted)", border: "1px solid var(--border)" },
  warning: { background: "#fff8e6", color: "#7a5a00", border: "1px solid #f3dca0" },
  verified: { background: "#e8f8ef", color: "#1f7a42", border: "1px solid #bfe9cf" },
  error: { background: "#fef3f2", color: "#b42318", border: "1px solid #fecdca" }
};
export function Pill({ kind, children }: { kind: string; children?: ReactNode }) {
  return (
    <span
      style={{
        display: "inline-block", borderRadius: 999, padding: "0.1rem 0.5rem", fontSize: "0.74rem", fontWeight: 600, whiteSpace: "nowrap",
        ...(PILL[kind] ?? PILL.archived)
      }}
    >
      {children ?? kind.charAt(0).toUpperCase() + kind.slice(1)}
    </span>
  );
}

export const labelStyle: CSSProperties = { display: "block", fontSize: "0.78rem", fontWeight: 600, color: "var(--text-muted)", margin: "0 0 0.25rem" };

export function Field({ label, hint, children, wide }: { label: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return (
    <label style={{ display: "block", gridColumn: wide ? "1 / -1" : undefined }}>
      <span style={labelStyle}>{label}</span>
      {children}
      {hint ? <span style={{ ...mutedTextStyle, display: "block", fontSize: "0.75rem" }}>{hint}</span> : null}
    </label>
  );
}

export const gridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: "0.65rem 0.8rem" };

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div role="dialog" aria-modal="true" aria-label={title}
      style={{ position: "fixed", inset: 0, background: "rgba(15, 23, 42, 0.35)", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "5vh 1rem", zIndex: 50, overflowY: "auto" }}>
      <div style={{ ...cardStyle, width: "100%", maxWidth: 560, marginBottom: 0 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.5rem" }}>
          <h2 style={{ fontSize: "1rem", margin: 0 }}>{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" style={{ ...secondaryButtonStyle, padding: "0.2rem 0.5rem" }}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/**
 * Asks for a reason and runs the action. With mfa, the action only shows once
 * the session is verified (aal2); the server checks again regardless.
 */
export function ReasonDialog({
  title, description, confirmLabel, mfa, danger, onClose, onConfirm
}: {
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  mfa?: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
      setBusy(false);
    }
  }

  const form = (
    <form onSubmit={(e) => void submit(e)}>
      {description ? <div style={{ ...descriptionStyle, marginBottom: "0.6rem" }}>{description}</div> : null}
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      <Field label="Reason (kept in the history)">
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} style={inputStyle} required minLength={3} />
      </Field>
      <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end", marginTop: "0.75rem" }}>
        <button type="button" onClick={onClose} style={secondaryButtonStyle}>Cancel</button>
        <button type="submit" disabled={busy || reason.trim().length < 3}
          style={{ ...primaryButtonStyle, ...(danger ? { background: "#b42318" } : {}), ...(busy || reason.trim().length < 3 ? { opacity: 0.55 } : {}) }}>
          {busy ? "Working…" : confirmLabel}
        </button>
      </div>
    </form>
  );
  return (
    <Dialog title={title} onClose={onClose}>
      {mfa ? <MfaGate purpose={mfa}>{form}</MfaGate> : form}
    </Dialog>
  );
}

/** Possible duplicates with a documented decision for each; nothing is merged. */
export function DuplicateReview({
  candidates, onSubmit, linkFor, busyLabel = "Saving…", submitLabel = "Record decisions"
}: {
  candidates: Candidate[];
  onSubmit: (reviews: Review[]) => Promise<void>;
  linkFor?: (c: Candidate) => string | null;
  busyLabel?: string;
  submitLabel?: string;
}) {
  const [notes, setNotes] = useState<Record<string, { decision: Review["decision"]; note: string }>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = candidates.filter((c) => c.decision !== "not_duplicate");
  const ready = pending.every((c) => (notes[c.id]?.note ?? "").trim().length >= 3);

  const submit = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(pending.map((c) => ({ otherId: c.id, decision: notes[c.id]?.decision ?? "not_duplicate", note: notes[c.id].note.trim() })));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save the decisions.");
    } finally {
      setBusy(false);
    }
  }, [notes, onSubmit, pending]);

  if (candidates.length === 0) return <p style={mutedTextStyle}>No possible duplicates found.</p>;
  return (
    <div>
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      <p style={{ ...mutedTextStyle, marginBottom: "0.6rem" }}>
        Records are never merged automatically. Record why each one is or isn't the same product; the decision is kept in the history.
      </p>
      {candidates.map((c) => {
        const href = linkFor?.(c);
        const decided = c.decision === "not_duplicate";
        return (
          <div key={c.id} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "0.6rem", marginBottom: "0.5rem" }}>
            <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
              {href ? <a href={href} target="_blank" rel="noreferrer" style={{ fontWeight: 600 }}>{c.name}</a> : <strong>{c.name}</strong>}
              <Pill kind={c.status} />
              {c.reasons.map((r) => <Pill key={r} kind="warning">{REASON_LABELS[r] ?? r}</Pill>)}
              {decided ? <Pill kind="verified">Reviewed: not a duplicate</Pill> : c.decision === "duplicate" ? <Pill kind="warning">Marked as duplicate</Pill> : null}
            </div>
            {!decided ? (
              <div style={{ display: "grid", gridTemplateColumns: "180px 1fr", gap: "0.5rem", marginTop: "0.5rem" }}>
                <select aria-label={`Decision for ${c.name}`} value={notes[c.id]?.decision ?? "not_duplicate"} style={inputStyle}
                  onChange={(e) => setNotes((n) => ({ ...n, [c.id]: { note: n[c.id]?.note ?? "", decision: e.target.value as Review["decision"] } }))}>
                  <option value="not_duplicate">Not a duplicate</option>
                  <option value="duplicate">Is a duplicate</option>
                </select>
                <input aria-label={`Why, for ${c.name}`} placeholder="Why (for example: different registration and active ingredient)"
                  value={notes[c.id]?.note ?? ""} style={inputStyle} maxLength={1000}
                  onChange={(e) => setNotes((n) => ({ ...n, [c.id]: { decision: n[c.id]?.decision ?? "not_duplicate", note: e.target.value } }))} />
              </div>
            ) : null}
          </div>
        );
      })}
      {pending.length ? (
        <button type="button" disabled={busy || !ready} onClick={() => void submit()} style={{ ...primaryButtonStyle, ...(busy || !ready ? { opacity: 0.55 } : {}) }}>
          {busy ? busyLabel : submitLabel}
        </button>
      ) : null}
    </div>
  );
}

export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function humanize(code: string): string {
  const s = code.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
