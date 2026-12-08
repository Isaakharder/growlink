import { FormEvent, useEffect, useMemo, useState } from "react";
import { ModalOverlay } from "../ModalOverlay";
import { AreaFigure } from "./AreaFigure";
import { LinkRowsDialog, formatDate, type OtherPlanting, type RowConflict, type SaveRowsResult } from "./LinkRowsDialog";
import type { GreenhouseMapResponse } from "../../lib/greenhouseMap/types";
import { compressRows, rowEnd, selectionTotals, type DatedPlantingsData, type Measure, type RowRef } from "../../lib/plants/plantingCards";

// Add planting, in one flow (preview of dated plantings):
//   1. Crop, then an existing variety or a new one named right here
//      (Pencil Peppers → Pietro).
//   2. Planting date and, optionally, pull-out date.
//   3. Link rows opens the map; Save rows checks the rows for these dates and
//      brings them back here, with the area (the measured sizes in effect on
//      the planting date), plants and heads they add up to. Nothing is saved
//      yet.
//   4. Save planting writes the new variety (if any), the planting and its
//      rows together. Cancel, or a save that fails, writes nothing, so no
//      stray variety is left behind.
// The variety keeps only reusable details (name, crop, case weight, colour);
// the dates and rows belong to the planting, so the same variety can be
// planted again next season. Rows another planting holds at an overlapping
// time are listed with that planting: leave them out, or open that planting
// in its own editor. Nothing here changes another planting.

const NEW = "__new__";
const COLOURS = ["red", "orange", "yellow", "green"] as const;

export type AddPlantingPayload = {
  variety_id?: string;
  new_variety?: { name: string; product_code: string; case_kg: number; color: string | null };
  planting_date: string;
  pull_out_date: string | null;
  rows: RowRef[];
};
export type AddPlantingResult =
  | { ok: true }
  | {
      ok: false;
      message: string;
      conflicts?: RowConflict[];
      rowsNotInSetup?: RowRef[];
      rowsNotYetBuilt?: RowRef[];
      rowsNonGrowing?: RowRef[];
      existingVariety?: { id: string; name: string; product_code: string | null };
    };

type Props = {
  data: DatedPlantingsData;
  others: OtherPlanting[];
  map: GreenhouseMapResponse["map"];
  /** Loads the greenhouse map the first time Link rows is opened. */
  onNeedMap: () => Promise<void>;
  checkRows: (body: { planting_date: string; pull_out_date: string | null; rows: RowRef[] }) => Promise<SaveRowsResult>;
  save: (payload: AddPlantingPayload) => Promise<AddPlantingResult>;
  /** Opens another planting in its own editor on top, with these rows selected and an end date the day before ours. */
  onOpenPlanting: (plantingId: string, rows: RowRef[], plantingDate: string, varietyName: string) => void;
  /** True while that editor is open: Escape belongs to it. */
  suspended?: boolean;
  onCancel: () => void;
};

const fmt = (n: number, digits = 0) => n.toLocaleString("en-US", { maximumFractionDigits: digits });
const plural = (n: number, word: string) => `${fmt(n)} ${word}${n === 1 ? "" : "s"}`;
const key = (r: RowRef) => `${r.group_id}:${r.row_number}`;

function Figure({ measure, unit, digits = 0 }: { measure: Measure; unit?: string; digits?: number }) {
  return (
    <>
      {fmt(measure.value, digits)}
      {unit ? ` ${unit}` : ""}
      {measure.missingRows ? <span className="plants-missing"> + {plural(measure.missingRows, "row")} missing</span> : null}
    </>
  );
}

export function AddPlantingDialog({ data, others, map, onNeedMap, checkRows, save, onOpenPlanting, suspended = false, onCancel }: Props) {
  const activeCrops = data.products.filter((p) => p.status === "active");
  const [cropCode, setCropCode] = useState(activeCrops.find((c) => c.code === "bell_pepper")?.code ?? activeCrops[0]?.code ?? "");
  const [varietyChoice, setVarietyChoice] = useState("");
  const [newVariety, setNewVariety] = useState({ name: "", caseKg: "", colour: "" });
  const [dates, setDates] = useState({ planting: "", pullOut: "" });
  const [rows, setRows] = useState<RowRef[]>([]);
  const [checkedFor, setCheckedFor] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<RowConflict[]>([]);
  const [badRows, setBadRows] = useState<RowRef[]>([]);

  const crop = activeCrops.find((c) => c.code === cropCode);
  const tracksColour = crop?.tracksColour ?? cropCode === "bell_pepper";
  const cropVarieties = data.varieties.filter((v) => (v.product_code ?? "bell_pepper") === cropCode && v.status !== "inactive");
  const groupName = useMemo(() => new Map(data.groups.map((g) => [g.id, g.name])), [data.groups]);
  const cropName = (code: string | null) => data.products.find((p) => p.code === (code ?? "bell_pepper"))?.name ?? "another crop";

  const isNew = varietyChoice === NEW;
  const trimmedName = newVariety.name.trim();
  // A new name that's already in Varieties (any crop, any case): use that one instead.
  const sameName = isNew && trimmedName ? data.varieties.find((v) => v.name.trim().toLowerCase() === trimmedName.toLowerCase()) ?? null : null;
  const varietyName = isNew ? trimmedName || "New variety" : data.varieties.find((v) => v.id === varietyChoice)?.name ?? "New planting";

  const totals = useMemo(() => selectionTotals(data, rows, dates.planting || data.today), [data, rows, dates.planting]);
  const datesKey = `${dates.planting}|${dates.pullOut}`;
  const describe = (refs: RowRef[]) => {
    const byGroup = new Map<string, number[]>();
    for (const r of refs) byGroup.set(r.group_id, [...(byGroup.get(r.group_id) ?? []), r.row_number]);
    return [...byGroup]
      .sort(([a], [b]) => (groupName.get(a) ?? "").localeCompare(groupName.get(b) ?? ""))
      .map(([g, nums]) => `${groupName.get(g) ?? "Phase"} row${nums.length === 1 ? "" : "s"} ${compressRows(nums)}`)
      .join("; ");
  };

  const caseKg = Number(newVariety.caseKg);
  const newVarietyReady =
    trimmedName.length > 0 && !sameName && newVariety.caseKg.trim() !== "" && Number.isFinite(caseKg) && caseKg >= 0 && (!tracksColour || newVariety.colour !== "");
  const canSave = Boolean(dates.planting) && (isNew ? newVarietyReady : Boolean(varietyChoice)) && !saving;

  async function openLinkRows() {
    await onNeedMap();
    setLinking(true);
  }

  async function saveRows(selected: RowRef[]): Promise<SaveRowsResult> {
    const result = await checkRows({ planting_date: dates.planting, pull_out_date: dates.pullOut || null, rows: selected });
    if (!result.ok) return result;
    // Back to the form with these rows; nothing is saved until Save planting.
    setRows(selected);
    setCheckedFor(datesKey);
    setConflicts([]);
    setBadRows([]);
    setError(null);
    setLinking(false);
    return result;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError(null);
    const payload: AddPlantingPayload = {
      ...(isNew
        ? { new_variety: { name: trimmedName, product_code: cropCode, case_kg: caseKg, color: tracksColour ? newVariety.colour : null } }
        : { variety_id: varietyChoice }),
      planting_date: dates.planting,
      pull_out_date: dates.pullOut || null,
      rows
    };
    const result = await save(payload);
    setSaving(false);
    if (result.ok) return; // the page closes the form and shows the new card
    setError(result.message);
    setConflicts(result.conflicts ?? []);
    setBadRows([...(result.rowsNotInSetup ?? []), ...(result.rowsNotYetBuilt ?? []), ...(result.rowsNonGrowing ?? [])]);
  }

  function leaveOut(refs: RowRef[]) {
    const drop = new Set(refs.map(key));
    setRows((current) => current.filter((r) => !drop.has(key(r))));
    setConflicts((current) => current.filter((c) => !drop.has(key(c))));
    setBadRows((current) => current.filter((r) => !drop.has(key(r))));
    setError(null);
  }

  // After the other planting is changed in its own editor, rows it no longer
  // holds at an overlapping time stop being conflicts; the form keeps them.
  useEffect(() => {
    if (!conflicts.length) return;
    const start = dates.planting;
    const finish = dates.pullOut || null;
    const still = conflicts.filter((c) => {
      const other = others.find((o) => o.id === c.planting_id);
      const row = other?.rows.find((r) => r.group_id === c.group_id && r.row_number === c.row_number);
      if (!other || !row) return false;
      const otherEnd = rowEnd(row.pull_out_date, other.pull_out_date);
      return start <= (otherEnd ?? "9999-12-31") && other.planting_date <= (finish ?? "9999-12-31");
    });
    if (still.length === conflicts.length) return;
    setConflicts(still);
    if (!still.length) setError(null);
    // Only when the other plantings change; conflicts are read as they are now.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [others]);

  // Conflicts grouped by the planting that holds the rows.
  const conflictGroups = useMemo(() => {
    const m = new Map<string, { first: RowConflict; rows: RowRef[] }>();
    for (const c of conflicts) {
      const g = m.get(c.planting_id) ?? { first: c, rows: [] };
      g.rows.push({ group_id: c.group_id, row_number: c.row_number });
      m.set(c.planting_id, g);
    }
    return [...m.values()];
  }, [conflicts]);

  if (linking) {
    return (
      <LinkRowsDialog
        planting={{ id: null, varietyName, planting_date: dates.planting, pull_out_date: dates.pullOut || null, rows }}
        greenhouse={data}
        others={others}
        map={map}
        onSave={saveRows}
        onOpenPlanting={(plantingId, refs) => onOpenPlanting(plantingId, refs, dates.planting, varietyName)}
        suspended={suspended}
        onCancel={() => setLinking(false)}
      />
    );
  }

  return (
    <ModalOverlay onClose={onCancel} contentClassName="variety-modal plants-add-modal" titleId="plants-add-title" trapFocus closeOnEscape={!suspended}>
      <h2 id="plants-add-title">Add planting</h2>
      <form className="varieties-form" onSubmit={submit}>
        <label>
          Crop
          <select
            value={cropCode}
            onChange={(e) => {
              setCropCode(e.target.value);
              setVarietyChoice("");
              setNewVariety((v) => ({ ...v, colour: "" }));
            }}
          >
            {activeCrops.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </label>
        <label>
          Variety
          <select value={varietyChoice} onChange={(e) => setVarietyChoice(e.target.value)} required>
            <option value="">Choose a variety…</option>
            {cropVarieties.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            <option value={NEW}>+ New variety…</option>
          </select>
        </label>

        {isNew ? (
          <fieldset className="plants-new-variety">
            <legend>New {crop?.name ?? ""} variety</legend>
            <label>Variety name<input value={newVariety.name} maxLength={120} onChange={(e) => setNewVariety((v) => ({ ...v, name: e.target.value }))} required /></label>
            {sameName ? (
              (sameName.product_code ?? "bell_pepper") === cropCode && sameName.status !== "inactive" ? (
                <p className="plants-link-notice" role="status">
                  {sameName.name} is already in Varieties.{" "}
                  <button type="button" className="secondary" onClick={() => { setVarietyChoice(sameName.id); setNewVariety({ name: "", caseKg: "", colour: "" }); }}>Use {sameName.name}</button>
                </p>
              ) : (
                <p className="form-error" role="alert">
                  There's already a variety called {sameName.name} ({cropName(sameName.product_code)}
                  {sameName.status === "inactive" ? ", inactive" : ""}). Choose another name.
                </p>
              )
            ) : null}
            <label>Case weight (kg)<input type="number" min="0" step="0.01" value={newVariety.caseKg} onChange={(e) => setNewVariety((v) => ({ ...v, caseKg: e.target.value }))} required /></label>
            {tracksColour ? (
              <label>
                Colour
                <select value={newVariety.colour} onChange={(e) => setNewVariety((v) => ({ ...v, colour: e.target.value }))} required>
                  <option value="">Choose a colour…</option>
                  {COLOURS.map((c) => <option key={c} value={c}>{c[0].toUpperCase() + c.slice(1)}</option>)}
                </select>
              </label>
            ) : null}
            <p className="form-hint">Saved to Varieties together with this planting, so you can plant it again next season. Nothing is saved if you cancel.</p>
          </fieldset>
        ) : null}

        <label>Planting date<input type="date" value={dates.planting} onChange={(e) => setDates((d) => ({ ...d, planting: e.target.value }))} required /></label>
        <label>
          Pull-out date (optional)
          <input type="date" value={dates.pullOut} min={dates.planting || undefined} onChange={(e) => setDates((d) => ({ ...d, pullOut: e.target.value }))} />
        </label>

        <section className="plants-add-rows" aria-label="Rows of this planting">
          <h3>Rows</h3>
          {rows.length === 0 ? (
            <p className="plants-muted">No rows linked yet.</p>
          ) : (
            <>
              <p className="plants-link-rows"><strong>{plural(totals.rows, "row")}</strong> · {describe(rows)}</p>
              <dl className="plants-totals" aria-label="Selected rows add up to">
                <div><dt>Area</dt><dd><AreaFigure measure={totals.m2} rows={totals.rows} /></dd></div>
                <div><dt>Plants</dt><dd><Figure measure={totals.plants} /></dd></div>
                <div><dt>Heads</dt><dd><Figure measure={totals.heads} /></dd></div>
              </dl>
              <p className="form-hint">Area uses the row sizes in effect on {dates.planting ? formatDate(dates.planting) : "the planting date"}. Rows missing a measurement aren't counted.</p>
              {totals.notYetBuilt.length ? <p className="plants-missing" role="note">Not in the greenhouse yet on that date: {describe(totals.notYetBuilt)}.</p> : null}
              {checkedFor && checkedFor !== datesKey ? <p className="form-hint" role="note">The dates changed: the rows are checked again when you save.</p> : null}
            </>
          )}
          <button type="button" className="secondary" disabled={!dates.planting} onClick={() => void openLinkRows()}>
            {rows.length ? "Change rows" : "Link rows"}
          </button>
          {!dates.planting ? <p className="form-hint">Set the planting date first: rows are checked against other plantings on these dates.</p> : null}
        </section>

        {error ? <p className="form-error" role="alert">{error}</p> : null}
        {conflictGroups.length ? (
          <div className="crop-plan-conflict" aria-label="Rows that need attention">
            {conflictGroups.map(({ first, rows: refs }) => (
              <section key={first.planting_id} className="plants-link-conflict" aria-label={`Linked to ${first.variety_name}`}>
                <p>
                  {describe(refs)}: already linked to <strong>{first.variety_name}</strong>, planted {formatDate(first.planting_date)},{" "}
                  {first.pull_out_date ? `pull-out ${formatDate(first.pull_out_date)}` : "no pull-out date"}.
                </p>
                <div className="plants-link-conflict-actions">
                  <button type="button" className="secondary" onClick={() => leaveOut(refs)}>
                    Leave {refs.length === 1 ? "this row" : `these ${fmt(refs.length)} rows`} out
                  </button>
                  <button type="button" onClick={() => onOpenPlanting(first.planting_id, refs, dates.planting, varietyName)}>Open {first.variety_name}</button>
                </div>
              </section>
            ))}
            <p className="form-hint">Opening a planting doesn't change it; it opens on top of this form, which keeps everything you've entered.</p>
          </div>
        ) : null}
        {badRows.length ? (
          <p className="form-error" role="alert">
            Can't be planted on this date: {describe(badRows)}.{" "}
            <button type="button" className="secondary" onClick={() => leaveOut(badRows)}>Leave {badRows.length === 1 ? "it" : "them"} out</button>
          </p>
        ) : null}

        <div className="form-actions">
          <button type="submit" disabled={!canSave}>{saving ? "Saving…" : "Save planting"}</button>
          <button type="button" className="secondary" disabled={saving} onClick={onCancel}>Cancel</button>
        </div>
      </form>
    </ModalOverlay>
  );
}
