import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../lib/api";
import { usePermissions } from "../hooks/usePermissions";
import { LinkRowsDialog, dayBefore, formatDate, type OtherPlanting, type RowConflict, type SaveRowsResult } from "../components/plants/LinkRowsDialog";
import { PlantingEditor, type EditorResult } from "../components/plants/PlantingEditor";
import { AreaFigure } from "../components/plants/AreaFigure";
import { AddPlantingDialog, type AddPlantingPayload, type AddPlantingResult } from "../components/plants/AddPlantingDialog";
import type { GreenhouseMapResponse } from "../lib/greenhouseMap/types";
import { areaSummary, areaText, buildBoard, compressRows, phaseSummaryText, type DatedPlantingsData, type Measure, type PlantingCard, type PlantingStatus, type RowRef } from "../lib/plants/plantingCards";

// Crop Planner → Plants (PREVIEW of the dated planting model, 0162): cards in
// Active, Upcoming and Past, each a variety on its own rows from its planting
// date to its optional pull-out date. Add planting is one flow: crop and an
// existing or new variety, dates, Link rows (checked, not saved), then Save
// planting writes the variety, planting and rows together. A card's Link rows
// → Save rows changes that planting only. Edit planting changes one
// planting's dates or ends some of its rows early (partial pull-out). Dates are
// compared with the organization's local today. This preview never reads or
// writes Greenhouse Setup's live assignments.

const PLANTINGS_URL = "/api/crop-planner/dated-plantings";
const fmt = (n: number, digits = 0) => n.toLocaleString("en-US", { maximumFractionDigits: digits });

const SECTIONS: Array<{ status: PlantingStatus; title: string; empty: string }> = [
  { status: "active", title: "Active", empty: "Nothing is planted today." },
  { status: "upcoming", title: "Upcoming", empty: "No plantings scheduled after today." },
  { status: "past", title: "Past", empty: "No past plantings." }
];
const COLOR_SWATCH: Record<string, string> = { red: "#d64545", orange: "#e8862a", yellow: "#e2c12b", green: "#3f9a4f" };

type OnDate = { date: string; today: string; totals: Array<{ variety_id: string; rows: number; m2: number; plants: number; heads: number; rows_missing_inputs: number }> };
type Editing = { plantingId: string; focusRows?: RowRef[]; suggestedEndDate?: string; openedFrom?: string };

async function readJson(res: Response) {
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function MeasureValue({ measure, unit, digits = 0 }: { measure: Measure; unit?: string; digits?: number }) {
  return (
    <>
      <span className="plants-num">{fmt(measure.value, digits)}{unit ? ` ${unit}` : ""}</span>
      {measure.missingRows ? (
        <span className="plants-missing" title="Rows missing an input are not counted">
          {" "}+ {measure.missingRows} row{measure.missingRows === 1 ? "" : "s"} missing
        </span>
      ) : null}
    </>
  );
}

const PHASES_ON_CARD = 2;

/** "Phase 1 · 7 linked rows · spanning 218–230", with each part kept whole so a narrow card wraps between parts. */
function PhaseParts({ text }: { text: string }) {
  const parts = text.split(" · ");
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i ? " · " : ""}
          <span className="plants-num">{part}</span>
        </Fragment>
      ))}
    </>
  );
}

/**
 * A small panel that opens over the card (so the grid never stretches) and
 * closes on Escape, a click outside, or its button. The button says whether
 * it's open and which panel it controls.
 */
function CardPopover({ label, buttonClass, panelLabel, children }: { label: string; buttonClass: string; panelLabel: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrap = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    const onClick = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);
  return (
    <div className="plants-popover-wrap" ref={wrap}>
      <button ref={button} type="button" className={buttonClass} aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        {label}
      </button>
      <div id={id} className="plants-popover" role="region" aria-label={panelLabel} hidden={!open}>
        {children}
      </div>
    </div>
  );
}

/** What the card's status line says: missing inputs first, then other notes, then early pull-outs. */
function cardStatus(card: PlantingCard): string | null {
  // "No rows linked" already shows in Area; it needs no second warning.
  const notes = card.issues.filter((i) => i !== "No rows linked yet.");
  if (card.missingInputRows > 0) return `Incomplete · ${card.missingInputRows} row${card.missingInputRows === 1 ? "" : "s"} missing inputs`;
  if (notes.length) return `Needs attention · ${notes.length} note${notes.length === 1 ? "" : "s"}`;
  if (card.endedEarly.length) return "Some rows pulled out early";
  return null;
}

function PlantingCardView({ card, canEdit, highlighted, onLink, onEdit }: { card: PlantingCard; canEdit: boolean; highlighted: boolean; onLink: () => void; onEdit: () => void }) {
  const shown = card.phases.slice(0, PHASES_ON_CARD);
  const more = card.phases.slice(PHASES_ON_CARD);
  const status = cardStatus(card);
  const area = areaText(areaSummary(card.m2, card.rowCount));
  // The area's missing-measurement count leads the list; the tile shows only the figure.
  const notes = [...(area.note ? [`Area: ${area.figure} · ${area.note}.`] : []), ...card.issues.filter((i) => i !== "No rows linked yet.")];
  return (
    <article className={`plants-card${highlighted ? " plants-card--updated" : ""}`} aria-label={card.varietyName} data-planting-id={card.plantingId}>
      <header className="plants-card-head">
        <h3 tabIndex={-1} title={card.varietyName}>
          {card.color && COLOR_SWATCH[card.color] ? <span className="plants-swatch" style={{ background: COLOR_SWATCH[card.color] }} aria-hidden="true" /> : null}
          <span className="plants-card-name">{card.varietyName}</span>
        </h3>
        {card.cropName ? <span className="plants-crop">{card.cropName}</span> : null}
      </header>
      <p className="plants-dates">
        <span>Planted <span className="plants-num">{card.plantingDate ? formatDate(card.plantingDate) : <span className="plants-missing">no date</span>}</span></span>
        <span>Pull-out <span className="plants-num">{card.pullOutDate ? formatDate(card.pullOutDate) : <span className="plants-muted">not set</span>}</span></span>
      </p>
      <div className="plants-phases">
        {card.phases.length === 0 ? (
          <p className="plants-phase-line plants-muted">No rows linked</p>
        ) : (
          <ul aria-label={`${card.varietyName} phases`}>
            {shown.map((line) => (
              <li key={line.groupId} className="plants-phase-line" title={phaseSummaryText(line)}>
                <PhaseParts text={phaseSummaryText(line)} />
              </li>
            ))}
          </ul>
        )}
        {more.length ? (
          <CardPopover label={`+ ${more.length} more phase${more.length === 1 ? "" : "s"}`} buttonClass="plants-more" panelLabel={`More phases of ${card.varietyName}`}>
            <ul>
              {more.map((line) => <li key={line.groupId}>{phaseSummaryText(line)}</li>)}
            </ul>
          </CardPopover>
        ) : null}
      </div>
      <dl className="plants-totals">
        <div><dt>Rows</dt><dd><span className="plants-num">{fmt(card.rowCount)}</span></dd></div>
        <div><dt>Area</dt><dd><AreaFigure measure={card.m2} rows={card.rowCount} showNote={false} /></dd></div>
        <div><dt>Plants</dt><dd><MeasureValue measure={card.plants} /></dd></div>
        <div><dt>Heads</dt><dd><MeasureValue measure={card.heads} /></dd></div>
      </dl>
      <div className="plants-card-status">
        {status ? (
          <CardPopover label={status} buttonClass={card.missingInputRows > 0 || notes.length ? "plants-incomplete" : "plants-note"} panelLabel={`Details for ${card.varietyName}`}>
            {notes.length ? (
              <ul aria-label="Needs attention">
                {notes.map((issue) => <li key={issue}>{issue}</li>)}
              </ul>
            ) : null}
            {card.endedEarly.length ? (
              <ul aria-label="Rows pulled out early">
                {card.endedEarly.map((e) => <li key={e.date}>{e.rows} pulled out {formatDate(e.date)}</li>)}
              </ul>
            ) : null}
          </CardPopover>
        ) : null}
      </div>
      {canEdit ? (
        <div className="plants-card-actions">
          <button type="button" onClick={onLink}>Link rows</button>
          <button type="button" className="secondary" onClick={onEdit}>Edit planting</button>
        </div>
      ) : null}
    </article>
  );
}

export function PlantsPage() {
  const { can } = usePermissions();
  const canEdit = can("greenhouse_setup:edit");
  const [data, setData] = useState<DatedPlantingsData | null>(null);
  const [today, setToday] = useState<OnDate | null>(null);
  const [map, setMap] = useState<GreenhouseMapResponse["map"] | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const highlightTimer = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const [res, onRes] = await Promise.all([apiFetch(PLANTINGS_URL), apiFetch(`${PLANTINGS_URL}/on`)]);
      const body = await readJson(res);
      if (!res.ok) throw new Error(body?.message ?? "Failed to load plantings.");
      setData(body as DatedPlantingsData);
      const onBody = await readJson(onRes);
      if (onRes.ok) setToday(onBody as OnDate);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load plantings.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const board = useMemo(() => (data ? buildBoard(data, data.plantings) : null), [data]);
  const varietyName = useMemo(() => new Map((data?.varieties ?? []).map((v) => [v.id, v.name])), [data]);

  // Back on the card after Save rows: scroll to it, focus its name, and mark it briefly.
  useEffect(() => {
    if (!highlight) return;
    const el = document.querySelector<HTMLElement>(`[data-planting-id="${highlight}"]`);
    el?.scrollIntoView?.({ block: "center" });
    el?.querySelector<HTMLElement>("h3")?.focus();
    if (highlightTimer.current) window.clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => setHighlight(null), 2500);
  }, [highlight, board]);

  async function ensureMap() {
    if (map === undefined) {
      try {
        const res = await apiFetch("/api/greenhouse-map");
        const body = (await readJson(res)) as GreenhouseMapResponse | null;
        setMap(res.ok ? body?.map ?? null : null);
      } catch {
        setMap(null);
      }
    }
  }
  async function openLink(id: string) {
    await ensureMap();
    setLinking(id);
  }

  async function saveRows(id: string, rows: RowRef[]): Promise<SaveRowsResult> {
    try {
      const res = await apiFetch(`${PLANTINGS_URL}/${id}/rows`, { method: "PUT", body: JSON.stringify({ rows }) });
      const body = await readJson(res);
      if (!res.ok) {
        return { ok: false, message: body?.message ?? "Saving the rows failed. Nothing was changed.", conflicts: body?.conflicts, rowsNotInSetup: body?.rowsNotInSetup, rowsNotYetBuilt: body?.rowsNotYetBuilt, rowsNonGrowing: body?.rowsNonGrowing };
      }
      // Refresh first, so the card already shows the new area and phases when the map closes.
      await load();
      setLinking(null);
      setHighlight(id);
      return { ok: true };
    } catch {
      return { ok: false, message: "Saving the rows failed (no connection). Nothing was changed." };
    }
  }

  // Add planting → Link rows → Save rows: are these rows free on these dates? Nothing is written.
  async function checkRows(body: { planting_date: string; pull_out_date: string | null; rows: RowRef[] }): Promise<SaveRowsResult> {
    try {
      const res = await apiFetch(`${PLANTINGS_URL}/check-rows`, { method: "POST", body: JSON.stringify(body) });
      const json = await readJson(res);
      if (!res.ok) {
        return { ok: false, message: json?.message ?? "The rows couldn't be checked.", conflicts: json?.conflicts, rowsNotInSetup: json?.rowsNotInSetup, rowsNotYetBuilt: json?.rowsNotYetBuilt, rowsNonGrowing: json?.rowsNonGrowing };
      }
      return { ok: true };
    } catch {
      return { ok: false, message: "The rows couldn't be checked (no connection). Nothing was changed." };
    }
  }
  // Save planting: the new variety (if any), the planting and its rows, together or not at all.
  async function savePlanting(payload: AddPlantingPayload): Promise<AddPlantingResult> {
    try {
      const res = await apiFetch(PLANTINGS_URL, { method: "POST", body: JSON.stringify(payload) });
      const json = await readJson(res);
      if (!res.ok) {
        return {
          ok: false,
          message: json?.message ?? "Saving failed. Nothing was saved.",
          conflicts: json?.conflicts,
          rowsNotInSetup: json?.rowsNotInSetup,
          rowsNotYetBuilt: json?.rowsNotYetBuilt,
          rowsNonGrowing: json?.rowsNonGrowing,
          existingVariety: json?.existingVariety
        };
      }
      await load();
      setAdding(false);
      setHighlight(json.id);
      return { ok: true };
    } catch {
      return { ok: false, message: "Saving failed (no connection). Nothing was saved." };
    }
  }

  // The planting editor: every call changes the edited planting only.
  async function editorCall(path: string, body: unknown): Promise<EditorResult> {
    try {
      const res = await apiFetch(path, { method: "PUT", body: JSON.stringify(body) });
      const json = await readJson(res);
      if (!res.ok) return { ok: false, message: json?.message ?? "Saving failed. Nothing was changed.", conflicts: json?.conflicts };
      await load();
      return { ok: true };
    } catch {
      return { ok: false, message: "Saving failed (no connection). Nothing was changed." };
    }
  }
  async function deleteEdited() {
    if (!editing || !window.confirm("Delete this planting and its row links? Greenhouse Setup is not changed.")) return;
    const res = await apiFetch(`${PLANTINGS_URL}/${editing.plantingId}`, { method: "DELETE" });
    if (res.ok) {
      setEditing(null);
      await load();
    }
  }

  const linkingPlanting = data?.plantings.find((p) => p.id === linking) ?? null;
  const allPlantings: OtherPlanting[] = (data?.plantings ?? []).map((p) => ({
    id: p.id,
    varietyName: varietyName.get(p.variety_id) ?? "Unknown variety",
    planting_date: p.planting_date,
    pull_out_date: p.pull_out_date,
    rows: p.rows
  }));
  const others = allPlantings.filter((p) => p.id !== linking);
  const editedPlanting = data?.plantings.find((p) => p.id === editing?.plantingId) ?? null;
  const todayTotals = today?.totals.reduce(
    (t, v) => ({ varieties: t.varieties + 1, rows: t.rows + v.rows, m2: t.m2 + v.m2, plants: t.plants + v.plants, heads: t.heads + v.heads, missing: t.missing + v.rows_missing_inputs }),
    { varieties: 0, rows: 0, m2: 0, plants: 0, heads: 0, missing: 0 }
  );
  return (
    <section className="page-shell plants-page">
      <header className="plants-page-head">
        <div>
          <h1>Plants</h1>
          <p>
            Each planting is a variety on its own rows, from its planting date to its pull-out date. Rows and their real sizes
            come from <Link to="/setup/map">Setup → Map</Link>; a card's area uses the sizes in effect on its planting date.
          </p>
        </div>
        {canEdit && data ? <button type="button" onClick={() => setAdding(true)}>+ Add planting</button> : null}
      </header>
      <p className="plants-preview-banner" role="note">
        Preview of dated plantings. These plantings are kept apart from Greenhouse Setup's live variety assignments, which nothing here changes.
      </p>
      {today && todayTotals ? (
        <section className="plants-today" aria-label="In the ground today">
          <h2>In the ground today · {formatDate(today.today)}</h2>
          <p className="plants-muted">What today's live reports would count ({data?.timeZone}). Upcoming plantings aren't included.</p>
          <dl className="plants-totals">
            <div><dt>Varieties</dt><dd>{fmt(todayTotals.varieties)}</dd></div>
            <div><dt>Rows</dt><dd>{fmt(todayTotals.rows)}</dd></div>
            <div><dt>Area</dt><dd>{fmt(todayTotals.m2, 1)} m²</dd></div>
            <div><dt>Plants</dt><dd>{fmt(todayTotals.plants)}</dd></div>
            <div><dt>Heads</dt><dd>{fmt(todayTotals.heads)}</dd></div>
          </dl>
          {todayTotals.missing ? (
            <p className="plants-missing">
              {todayTotals.missing === 1 ? "1 row is" : `${fmt(todayTotals.missing)} rows are`} missing an input; the totals leave out only what's missing.
            </p>
          ) : null}
        </section>
      ) : null}
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {!board && !error ? <p className="plants-muted">Loading plantings…</p> : null}
      {board
        ? SECTIONS.map(({ status, title, empty }) => {
            const cards = board[status];
            const body = cards.length ? (
              <div className="plants-grid">
                {cards.map((card) => (
                  <PlantingCardView
                    key={card.plantingId}
                    card={card}
                    canEdit={canEdit}
                    highlighted={highlight === card.plantingId}
                    onLink={() => void openLink(card.plantingId)}
                    onEdit={() => setEditing({ plantingId: card.plantingId })}
                  />
                ))}
              </div>
            ) : (
              <p className="plants-muted">{empty}</p>
            );
            return status === "past" ? (
              <details key={status} className="plants-section" aria-label={`${title} plantings`}>
                <summary><h2>{title} <span className="plants-count">({cards.length})</span></h2></summary>
                {body}
              </details>
            ) : (
              <section key={status} className="plants-section" aria-label={`${title} plantings`}>
                <h2>{title} <span className="plants-count">({cards.length})</span></h2>
                {body}
              </section>
            );
          })
        : null}

      {linkingPlanting && data ? (
        <LinkRowsDialog
          planting={{
            id: linkingPlanting.id,
            varietyName: varietyName.get(linkingPlanting.variety_id) ?? "Planting",
            planting_date: linkingPlanting.planting_date,
            pull_out_date: linkingPlanting.pull_out_date,
            rows: linkingPlanting.rows
          }}
          greenhouse={data}
          others={others}
          map={map ?? null}
          onSave={(rows) => saveRows(linkingPlanting.id, rows)}
          onOpenPlanting={(plantingId, rows) =>
            setEditing({
              plantingId,
              focusRows: rows,
              suggestedEndDate: dayBefore(linkingPlanting.planting_date),
              openedFrom: varietyName.get(linkingPlanting.variety_id) ?? "this planting"
            })
          }
          suspended={Boolean(editing)}
          onCancel={() => setLinking(null)}
        />
      ) : null}

      {editedPlanting && data && editing ? (
        <PlantingEditor
          key={editing.plantingId}
          planting={{
            id: editedPlanting.id,
            varietyName: varietyName.get(editedPlanting.variety_id) ?? "Planting",
            planting_date: editedPlanting.planting_date,
            pull_out_date: editedPlanting.pull_out_date,
            rows: editedPlanting.rows
          }}
          greenhouse={data}
          focusRows={editing.focusRows}
          suggestedEndDate={editing.suggestedEndDate}
          openedFrom={editing.openedFrom}
          onSaveDates={(dates) => editorCall(`${PLANTINGS_URL}/${editedPlanting.id}`, dates)}
          onSetRowsPullOut={(rows, pullOutDate) => editorCall(`${PLANTINGS_URL}/${editedPlanting.id}/rows/pull-out`, { rows, pull_out_date: pullOutDate })}
          onDelete={editing.openedFrom ? undefined : () => void deleteEdited()}
          onClose={() => {
            const id = editing.plantingId;
            setEditing(null);
            if (!linking && !adding) setHighlight(id);
          }}
        />
      ) : null}

      {adding && data ? (
        <AddPlantingDialog
          data={data}
          others={allPlantings}
          map={map ?? null}
          onNeedMap={ensureMap}
          checkRows={checkRows}
          save={savePlanting}
          onOpenPlanting={(plantingId, rows, plantingDate, name) =>
            setEditing({ plantingId, focusRows: rows, suggestedEndDate: plantingDate ? dayBefore(plantingDate) : undefined, openedFrom: name })
          }
          suspended={Boolean(editing)}
          onCancel={() => setAdding(false)}
        />
      ) : null}
    </section>
  );
}
