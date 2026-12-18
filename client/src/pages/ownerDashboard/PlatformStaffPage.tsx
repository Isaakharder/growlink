import { useCallback, useEffect, useState, type FormEvent } from "react";
import { usePlatformAccess } from "../../hooks/usePlatformAccess";
import { ApiError, formatDate, formatDateTime } from "./api";
import { MfaGate } from "./MfaGate";
import {
  type PlatformPermission,
  type StaffEvent,
  type StaffMember,
  platformStaffApi,
  withRequirements,
  withoutDependents
} from "./platformStaffApi";
import {
  cardStyle,
  dangerButtonStyle,
  descriptionStyle,
  errorBannerStyle,
  inputStyle,
  mutedTextStyle,
  okBannerStyle,
  pageStyle,
  pillStyle,
  primaryButtonStyle,
  secondaryButtonStyle,
  tableStyle,
  tdStyle,
  thStyle,
  titleStyle
} from "./styles";

// GrowLink Owner only: who may work on GrowLink's central catalog, and what
// they may do. Organization owners and admins have no access to this page or
// to anything it grants. Server: server/src/routes/platform.ts.

type Editing =
  | { mode: "grant" }
  | { mode: "edit"; member: StaffMember }
  | { mode: "revoke"; member: StaffMember };

/** End of the chosen day, local time. */
function endOfDay(date: string): string {
  return new Date(`${date}T23:59:59`).toISOString();
}
function toDateInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function StaffForm({
  editing,
  catalog,
  onDone,
  onCancel
}: {
  editing: Editing;
  catalog: PlatformPermission[];
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const member = editing.mode === "grant" ? null : editing.member;
  const [email, setEmail] = useState("");
  const [permissions, setPermissions] = useState<string[]>(member?.status === "active" ? member.permissions : []);
  const [temporary, setTemporary] = useState(Boolean(member?.expiresAt && !member.expired));
  const [expiryDate, setExpiryDate] = useState(member?.expired ? "" : toDateInput(member?.expiresAt ?? null));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggle(key: string, checked: boolean) {
    setPermissions((current) => (checked ? withRequirements([...current, key], catalog) : withoutDependents(current, key, catalog)));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const expiresAt = temporary && expiryDate ? endOfDay(expiryDate) : null;
      if (editing.mode === "grant") {
        await platformStaffApi.grant({ email: email.trim(), permissions, expiresAt, reason: reason.trim() });
        onDone(`Granted to ${email.trim()}.`);
      } else if (editing.mode === "edit") {
        await platformStaffApi.update(editing.member.userId, { permissions, expiresAt, reason: reason.trim(), expectedVersion: editing.member.version });
        onDone(`Updated ${editing.member.email ?? "the account"}.`);
      } else {
        await platformStaffApi.revoke(editing.member.userId, { reason: reason.trim(), expectedVersion: editing.member.version });
        onDone(`Revoked every platform permission of ${editing.member.email ?? "the account"}.`);
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "version_conflict") {
        setError("Someone changed this person's permissions since you opened the form. Close it and try again with the current permissions.");
      } else {
        setError(err instanceof ApiError ? err.message : "Couldn't save the change.");
      }
    } finally {
      setBusy(false);
    }
  }

  const title =
    editing.mode === "grant" ? "Grant platform permissions" : editing.mode === "edit" ? `Change ${member?.email ?? "permissions"}` : `Revoke ${member?.email ?? "permissions"}`;
  const canSubmit =
    reason.trim().length >= 3 &&
    (editing.mode === "revoke" || (permissions.length > 0 && (!temporary || expiryDate !== ""))) &&
    (editing.mode !== "grant" || email.trim() !== "");

  return (
    <form onSubmit={(e) => void submit(e)} style={{ ...cardStyle, marginTop: "1rem" }} aria-label={title}>
      <h2 style={{ fontSize: "1rem", margin: "0 0 0.5rem" }}>{title}</h2>
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      {editing.mode === "grant" ? (
        <label style={{ display: "block", marginBottom: "0.75rem" }}>
          <span style={mutedTextStyle}>Email of an existing GrowLink account</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} style={inputStyle} required />
        </label>
      ) : null}
      {editing.mode !== "revoke" ? (
        <>
          <fieldset style={{ border: "none", padding: 0, margin: "0 0 0.75rem" }}>
            <legend style={{ ...mutedTextStyle, marginBottom: "0.25rem" }}>Permissions</legend>
            {catalog.map((p) => {
              const requiredBy = catalog.filter((q) => q.requires.includes(p.key) && permissions.includes(q.key)).map((q) => q.name);
              return (
                <label key={p.key} style={{ display: "flex", gap: "0.5rem", alignItems: "flex-start", margin: "0.35rem 0" }}>
                  <input type="checkbox" checked={permissions.includes(p.key)} onChange={(e) => toggle(p.key, e.target.checked)} />
                  <span>
                    <strong>{p.name}</strong>
                    {p.requiresMfa ? <span style={{ ...pillStyle, marginLeft: "0.4rem" }}>needs MFA</span> : null}
                    <br />
                    <span style={mutedTextStyle}>
                      {p.description}
                      {requiredBy.length ? ` Needed by ${requiredBy.join(", ")}.` : ""}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          <div style={{ display: "flex", gap: "1rem", alignItems: "center", flexWrap: "wrap", marginBottom: "0.75rem" }}>
            <label>
              <input type="radio" name="expiry" checked={!temporary} onChange={() => setTemporary(false)} /> Permanent
            </label>
            <label>
              <input type="radio" name="expiry" checked={temporary} onChange={() => setTemporary(true)} /> Until
            </label>
            {temporary ? (
              <input
                type="date"
                aria-label="Expiry date"
                value={expiryDate}
                min={toDateInput(new Date().toISOString())}
                onChange={(e) => setExpiryDate(e.target.value)}
                style={{ ...inputStyle, maxWidth: 180 }}
              />
            ) : null}
          </div>
        </>
      ) : (
        <p style={descriptionStyle}>Every platform permission of this person ends with their next request. Their organization access is not affected.</p>
      )}
      <label style={{ display: "block", marginBottom: "0.75rem" }}>
        <span style={mutedTextStyle}>Reason (kept in the history)</span>
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} style={inputStyle} />
      </label>
      <div style={{ display: "flex", gap: "0.5rem" }}>
        <button type="submit" disabled={busy || !canSubmit} style={editing.mode === "revoke" ? dangerButtonStyle : primaryButtonStyle}>
          {busy ? "Saving…" : editing.mode === "revoke" ? "Revoke" : "Save"}
        </button>
        <button type="button" onClick={onCancel} style={secondaryButtonStyle}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function StaffView() {
  const [catalog, setCatalog] = useState<PlatformPermission[]>([]);
  const [staff, setStaff] = useState<StaffMember[] | null>(null);
  const [events, setEvents] = useState<StaffEvent[]>([]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, e] = await Promise.all([platformStaffApi.staff(), platformStaffApi.events()]);
      setCatalog(s.permissions);
      setStaff(s.staff);
      setEvents(e.events);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't load platform staff.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const names = Object.fromEntries(catalog.map((p) => [p.key, p.name]));
  const list = (keys: string[]) => (keys.length ? keys.map((k) => names[k] ?? k).join(", ") : "None");

  return (
    <>
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      {notice ? <p style={okBannerStyle}>{notice}</p> : null}
      <div style={cardStyle}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
          <h2 style={{ fontSize: "1rem", margin: 0 }}>Staff</h2>
          <button type="button" onClick={() => { setNotice(null); setEditing({ mode: "grant" }); }} style={primaryButtonStyle}>
            Grant permissions
          </button>
        </div>
        {staff === null && !error ? <p style={mutedTextStyle}>Loading…</p> : null}
        {staff !== null && staff.length === 0 ? <p style={mutedTextStyle}>No one has platform permissions. GrowLink Owner has all of them.</p> : null}
        {staff !== null && staff.length > 0 ? (
          <table style={{ ...tableStyle, marginTop: "0.75rem" }}>
            <thead>
              <tr>
                <th style={thStyle}>Account</th>
                <th style={thStyle}>Permissions</th>
                <th style={thStyle}>Status</th>
                <th style={thStyle}>Expires</th>
                <th style={thStyle} />
              </tr>
            </thead>
            <tbody>
              {staff.map((m) => (
                <tr key={m.userId}>
                  <td style={tdStyle}>{m.email ?? m.userId}</td>
                  <td style={tdStyle}>{list(m.permissions)}</td>
                  <td style={tdStyle}>{m.status === "revoked" ? "Revoked" : m.expired ? "Expired" : "Active"}</td>
                  <td style={tdStyle}>{m.expiresAt ? formatDate(m.expiresAt) : m.status === "active" ? "Never" : "—"}</td>
                  <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>
                    <button type="button" onClick={() => { setNotice(null); setEditing({ mode: "edit", member: m }); }} style={secondaryButtonStyle}>
                      {m.status === "revoked" ? "Grant again" : "Change"}
                    </button>{" "}
                    {m.status === "active" ? (
                      <button type="button" onClick={() => { setNotice(null); setEditing({ mode: "revoke", member: m }); }} style={secondaryButtonStyle}>
                        Revoke
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>

      {editing ? (
        <StaffForm
          key={editing.mode === "grant" ? "grant" : `${editing.mode}-${editing.member.userId}-${editing.member.version}`}
          editing={editing}
          catalog={catalog}
          onCancel={() => { setEditing(null); void load(); }}
          onDone={(message) => {
            setEditing(null);
            setNotice(message);
            void load();
          }}
        />
      ) : null}

      <div style={{ ...cardStyle, marginTop: "1rem" }}>
        <h2 style={{ fontSize: "1rem", margin: "0 0 0.5rem" }}>History</h2>
        {events.length === 0 ? <p style={mutedTextStyle}>No changes yet.</p> : null}
        {events.length > 0 ? (
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>When</th>
                <th style={thStyle}>Account</th>
                <th style={thStyle}>Change</th>
                <th style={thStyle}>By</th>
                <th style={thStyle}>Reason</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id}>
                  <td style={tdStyle}>{formatDateTime(e.createdAt)}</td>
                  <td style={tdStyle}>{e.staffEmail ?? e.staffUserId}</td>
                  <td style={tdStyle}>
                    <strong>{e.action === "grant" ? "Granted" : e.action === "revoke" ? "Revoked" : "Changed"}</strong>
                    <br />
                    <span style={mutedTextStyle}>
                      {list(e.previousPermissions)} → {list(e.newPermissions)}
                      {e.newExpiresAt ? ` (until ${formatDate(e.newExpiresAt)})` : ""}
                    </span>
                  </td>
                  <td style={tdStyle}>{e.actorEmail ?? "—"}</td>
                  <td style={tdStyle}>{e.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    </>
  );
}

export function PlatformStaffPage() {
  const { loading, isOwner } = usePlatformAccess();
  if (loading) return null;
  return (
    <div style={pageStyle}>
      <p style={{ ...descriptionStyle, margin: "0 0 0.2rem", fontWeight: 600, letterSpacing: "0.02em" }}>GrowLink Owner · Staff &amp; delegation</p>
      <h1 style={titleStyle}>Platform staff</h1>
      {!isOwner ? (
        <p style={mutedTextStyle}>This page is only available to GrowLink Owner.</p>
      ) : (
        <>
          <p style={descriptionStyle}>
            Who may work on GrowLink's central chemical and biological catalog. Organization owners and admins get none of this
            from their organization role. Every change is recorded and can't be edited.
          </p>
          <div style={{ marginTop: "1rem" }}>
            <MfaGate>
              <StaffView />
            </MfaGate>
          </div>
        </>
      )}
    </div>
  );
}
