import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { usePermissions } from "../../hooks/usePermissions";
import {
  cardStyle, descriptionStyle, errorBannerStyle, inputStyle, mutedTextStyle, noticeBannerStyle, okBannerStyle, pageStyle,
  primaryButtonStyle, secondaryButtonStyle, tableStyle, tdStyle, thStyle, titleStyle
} from "../ownerDashboard/styles";
import { Dialog, Field, Pill, formatWhen } from "../productLibraries/LibraryShell";
import { catalogTabs } from "./CatalogPage";
import {
  amountProblem, formatAmount, money, packageLabel, pricingApi,
  type Currency, type HistoryEntry, type PriceEntry, type PriceItem, type PriceYear
} from "./pricingApi";

// Pest Control → Products → Prices (A4a). What the organization has agreed to
// pay for each supplier/package combination, per calendar year. Nothing is
// costed from these yet. A date with no price shows "No price": an earlier
// year's price is never used and a missing price is never zero.

type Editing =
  | { mode: "add"; item: PriceItem }
  | { mode: "correct"; item: PriceItem; entry: PriceEntry }
  | { mode: "withdraw"; item: PriceItem; entry: PriceEntry };

const UNIT_TEXT: Record<string, string> = { L: "per L", kg: "per kg", item: "per item" };

function dateText(iso: string) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function EntryLine({ entry }: { entry: PriceEntry }) {
  if (entry.kind === "withdrawal") {
    return <span>From {dateText(entry.effectiveFrom)}: <Pill kind="archived">No price (withdrawn)</Pill></span>;
  }
  return (
    <span>
      From {dateText(entry.effectiveFrom)}: <strong>{money(entry.amount, entry.currency)}</strong>
      {entry.perUnit ? <span style={mutedTextStyle}> · {entry.currency} {formatAmount(entry.perUnit.amount)} {UNIT_TEXT[entry.perUnit.unit]}</span> : null}
      {entry.perMillionOrganisms ? <span style={mutedTextStyle}> · {entry.currency} {formatAmount(entry.perMillionOrganisms)} per million organisms</span> : null}
      {!entry.confirmed ? <> <Pill kind="warning">Unconfirmed</Pill></> : null}
      {entry.copiedFrom ? (
        <span style={{ ...mutedTextStyle, display: "block", margin: 0, fontSize: "0.75rem" }}>
          Copied from {entry.copiedFrom.year}: {money(entry.copiedFrom.amount, entry.copiedFrom.currency)} → {money(entry.amount, entry.currency)}
        </span>
      ) : null}
    </span>
  );
}

function PriceForm({ editing, data, onDone, onClose }: { editing: Editing; data: PriceYear; onDone: (message: string) => void; onClose: () => void }) {
  const entry = editing.mode === "add" ? null : editing.entry;
  const [effectiveFrom, setEffectiveFrom] = useState(entry?.effectiveFrom ?? `${data.year}-01-01`);
  const [amount, setAmount] = useState(entry?.amount ?? "");
  const [currency, setCurrency] = useState<Currency>(entry?.currency ?? data.defaultCurrency);
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = editing.item.displayName ?? editing.item.tradeName ?? "Product";

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (editing.mode !== "withdraw") {
      const problem = amountProblem(amount);
      if (problem) return setError(problem);
    }
    if (editing.mode !== "add" && reason.trim().length < 3) return setError("Give a reason (at least 3 characters).");
    setBusy(true);
    try {
      if (editing.mode === "withdraw") {
        await pricingApi.withdraw(editing.entry.id, reason.trim());
        onDone(`The ${dateText(editing.entry.effectiveFrom)} price of ${name} was withdrawn.`);
      } else if (editing.mode === "correct") {
        await pricingApi.save(editing.item.optionId, { effectiveFrom: editing.entry.effectiveFrom, amount: amount.trim(), currency,
          note: note.trim() || null, replacesEntryId: editing.entry.id, reason: reason.trim() });
        onDone(`The ${dateText(editing.entry.effectiveFrom)} price of ${name} was corrected.`);
      } else {
        await pricingApi.save(editing.item.optionId, { effectiveFrom, amount: amount.trim(), currency, note: note.trim() || null });
        onDone(`Price saved for ${name}.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "The price couldn't be saved.");
      setBusy(false);
    }
  }

  const title = editing.mode === "add" ? "Add a price" : editing.mode === "correct" ? "Correct a price" : "Withdraw a price";
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={submit} style={{ display: "grid", gap: "0.6rem" }}>
        <p style={{ margin: 0 }}>
          <strong>{name}</strong> · {editing.item.supplierName ?? "No supplier"} · {packageLabel(editing.item.package)}
        </p>
        {entry ? <p style={{ ...mutedTextStyle, margin: 0 }}>Now: <EntryLine entry={entry} /></p> : null}
        {editing.mode === "withdraw" ? (
          <p role="note" style={noticeBannerStyle}>
            From {dateText(editing.entry.effectiveFrom)} until the next price, there will be no price: an earlier price doesn&apos;t take over.
            The withdrawn price stays in the history.
          </p>
        ) : (
          <>
            {editing.mode === "add" ? (
              <Field label="Price starts" hint={`The price applies from this date to the next price or the end of ${data.year}.`}>
                <input type="date" aria-label="Price starts" value={effectiveFrom} min={`${data.year}-01-01`} max={`${data.year}-12-31`}
                  onChange={(e) => setEffectiveFrom(e.target.value)} style={inputStyle} required />
              </Field>
            ) : null}
            <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "0.5rem" }}>
              <Field label="Price per package">
                <input aria-label="Price per package" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)}
                  placeholder="412.50" style={inputStyle} required />
              </Field>
              <Field label="Currency">
                <select aria-label="Currency" value={currency} onChange={(e) => setCurrency(e.target.value as Currency)} style={inputStyle}>
                  {data.currencies.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Note (optional)">
              <input aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} style={inputStyle} />
            </Field>
          </>
        )}
        {editing.mode !== "add" ? (
          <Field label="Reason (kept in the history)">
            <textarea aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} rows={2}
              style={{ ...inputStyle, fontFamily: "inherit" }} />
          </Field>
        ) : null}
        {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
        <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end" }}>
          <button type="button" onClick={onClose} style={secondaryButtonStyle}>Cancel</button>
          <button type="submit" disabled={busy} style={primaryButtonStyle}>{busy ? "Saving…" : title.split(" ")[0]}</button>
        </div>
      </form>
    </Dialog>
  );
}

function History({ optionId }: { optionId: string }) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    pricingApi.history(optionId).then((r) => setEntries(r.entries)).catch((e) => setError(e instanceof Error ? e.message : "Couldn't load the history."));
  }, [optionId]);
  if (error) return <p role="alert" style={errorBannerStyle}>{error}</p>;
  if (!entries) return <p style={mutedTextStyle}>Loading…</p>;
  if (entries.length === 0) return <p style={mutedTextStyle}>No prices recorded yet.</p>;
  return (
    <ul aria-label="Price history" style={{ margin: "0.3rem 0 0", paddingLeft: "1.1rem", fontSize: "0.8rem" }}>
      {entries.map((e) => (
        <li key={e.id} style={{ color: e.inForce ? "var(--text)" : "var(--text-muted)" }}>
          {e.kind === "withdrawal" ? "Withdrew" : e.kind === "correction" ? "Corrected to" : "Recorded"}{" "}
          {e.kind === "withdrawal" ? `the ${dateText(e.effectiveFrom)} price` : `${money(e.amount, e.currency)} from ${dateText(e.effectiveFrom)}`}
          {" · "}{e.createdByName}, {formatWhen(e.createdAt)}
          {e.reason ? <> · “{e.reason}”</> : null}
          {e.note ? <> · Note: {e.note}</> : null}
          {e.confirmation ? <> · Confirmed by {e.confirmation.byName}</> : null}
          {!e.inForce ? " · replaced" : null}
        </li>
      ))}
    </ul>
  );
}

export function PricingPage() {
  const { can } = usePermissions();
  const canView = can("pricing:view");
  const canEdit = canView && can("pricing:edit");
  const [year, setYear] = useState<number | null>(null);
  const [data, setData] = useState<PriceYear | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setError(null);
    try {
      const d = await pricingApi.year(year ?? undefined);
      setData(d);
      setSelected(new Set());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load prices.");
    }
  }, [year]);
  useEffect(() => { if (canView) void load(); }, [load, canView]);

  const counts = useMemo(() => {
    const items = data?.items ?? [];
    return {
      total: items.length,
      missing: items.filter((i) => i.packageKey && !i.entries.some((e) => e.kind !== "withdrawal")).length,
      unconfirmed: items.reduce((n, i) => n + i.unconfirmed, 0)
    };
  }, [data]);

  function finished(message: string) {
    setEditing(null);
    setDone(message);
    void load();
  }

  async function confirm(ids: string[]) {
    setError(null);
    try {
      const r = await pricingApi.confirm(ids);
      setDone(r.confirmed === 1 ? "1 price confirmed." : `${r.confirmed} prices confirmed.`);
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The prices couldn't be confirmed.");
    }
  }

  const shownYear = data?.year ?? year;
  return (
    <div style={pageStyle}>
      <h1 style={titleStyle}>Products</h1>
      <p style={descriptionStyle}>
        Negotiated prices per supplier and package, by calendar year. A date without a price has no price: an earlier year&apos;s
        price is never used and a missing price is never counted as zero.
      </p>
      {catalogTabs}
      {!canView ? <p role="alert" style={errorBannerStyle}>You need permission to see prices.</p> : null}
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      {done ? <p role="status" style={okBannerStyle}>{done}</p> : null}
      {canView && data ? (
        <>
          <section style={{ ...cardStyle, display: "flex", gap: "0.8rem", alignItems: "center", flexWrap: "wrap" }} aria-label="Year">
            <button type="button" style={secondaryButtonStyle} onClick={() => setYear((shownYear ?? data.currentYear) - 1)} aria-label="Previous year">‹</button>
            <strong style={{ fontSize: "1.1rem" }}>{shownYear}</strong>
            <button type="button" style={secondaryButtonStyle} onClick={() => setYear((shownYear ?? data.currentYear) + 1)} aria-label="Next year">›</button>
            {shownYear !== data.currentYear ? <button type="button" style={secondaryButtonStyle} onClick={() => setYear(data.currentYear)}>This year</button> : null}
            <span style={{ flex: 1 }} />
            <span style={mutedTextStyle}>
              {counts.total} combinations · {counts.missing} without a price in {shownYear} · {counts.unconfirmed} unconfirmed
            </span>
            {canEdit && selected.size > 0 ? (
              <button type="button" style={primaryButtonStyle} onClick={() => void confirm([...selected])}>Confirm selected ({selected.size})</button>
            ) : null}
          </section>
          <section style={cardStyle}>
            {data.items.length === 0 ? (
              <p style={mutedTextStyle}>No supplier and package combinations yet. Add them to products in My Products, then price them here.</p>
            ) : (
              <table style={tableStyle}>
                <thead>
                  <tr>
                    <th style={thStyle}>Product</th>
                    <th style={thStyle}>Supplier</th>
                    <th style={thStyle}>Package</th>
                    <th style={thStyle}>Prices in {shownYear}</th>
                    <th style={thStyle} />
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((item) => {
                    const name = item.displayName ?? item.tradeName ?? "Product";
                    const lateStart = item.firstPriceFrom && item.firstPriceFrom > `${data.year}-01-01` ? item.firstPriceFrom : null;
                    return (
                      <tr key={item.optionId} style={{ verticalAlign: "top" }}>
                        <td style={tdStyle}>
                          <strong>{name}</strong>
                          {item.displayName && item.tradeName ? <div style={{ ...mutedTextStyle, margin: 0, fontSize: "0.75rem" }}>{item.tradeName}</div> : null}
                          {item.optionStatus === "inactive" ? <> <Pill kind="archived">No longer listed</Pill></> : null}
                        </td>
                        <td style={tdStyle}>
                          {item.supplierName ?? "No supplier"}
                          {item.preferred ? <> <Pill kind="verified">Preferred</Pill></> : null}
                        </td>
                        <td style={tdStyle}>{packageLabel(item.package)}</td>
                        <td style={tdStyle}>
                          {!item.packageKey ? (
                            <span style={mutedTextStyle}>Choose a package for this supplier in My Products to price it.</span>
                          ) : item.entries.length === 0 ? (
                            <Pill kind="error">No price for {data.year}</Pill>
                          ) : (
                            <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: "0.35rem" }}>
                              {lateStart ? <li><Pill kind="warning">No price before {dateText(lateStart)}</Pill></li> : null}
                              {item.entries.map((e) => (
                                <li key={e.id}>
                                  {canEdit && !e.confirmed && e.kind !== "withdrawal" ? (
                                    <input type="checkbox" aria-label={`Select ${name} ${e.effectiveFrom}`} checked={selected.has(e.id)}
                                      onChange={(ev) => setSelected((s) => { const n = new Set(s); if (ev.target.checked) n.add(e.id); else n.delete(e.id); return n; })}
                                      style={{ marginRight: 6 }} />
                                  ) : null}
                                  <EntryLine entry={e} />
                                  {canEdit ? (
                                    <span style={{ marginLeft: 8, display: "inline-flex", gap: 4 }}>
                                      {!e.confirmed && e.kind !== "withdrawal" ? (
                                        <button type="button" style={secondaryButtonStyle} onClick={() => void confirm([e.id])}>Confirm</button>
                                      ) : null}
                                      <button type="button" style={secondaryButtonStyle} onClick={() => setEditing({ mode: "correct", item, entry: e })}>Correct</button>
                                      {e.kind !== "withdrawal" ? (
                                        <button type="button" style={secondaryButtonStyle} onClick={() => setEditing({ mode: "withdraw", item, entry: e })}>Withdraw</button>
                                      ) : null}
                                    </span>
                                  ) : null}
                                </li>
                              ))}
                            </ul>
                          )}
                          {open === item.optionId ? <History optionId={item.optionId} /> : null}
                        </td>
                        <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>
                          {canEdit && item.packageKey && item.optionStatus === "active" ? (
                            <button type="button" style={secondaryButtonStyle} onClick={() => setEditing({ mode: "add", item })}
                              aria-label={`Add a price for ${name}, ${item.supplierName ?? "no supplier"}, ${packageLabel(item.package)}`}>Add price</button>
                          ) : null}{" "}
                          <button type="button" style={secondaryButtonStyle} onClick={() => setOpen((o) => (o === item.optionId ? null : item.optionId))}
                            aria-expanded={open === item.optionId}>History</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>
        </>
      ) : canView && !error ? <p style={mutedTextStyle}>Loading…</p> : null}
      {editing && data ? <PriceForm editing={editing} data={data} onDone={finished} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}
