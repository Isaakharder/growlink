import { useState } from "react";
import { ModalOverlay } from "../ModalOverlay";

// What saving a row section would do, from the server's preview
// (POST /api/greenhouse-row-sections/preview, 0156_greenhouse_row_overrides).
export type SectionPlan = {
  rows_to_create: number[];
  rows_to_update: number[];
  rows_unchanged: number[];
  corrected_rows: { row_number: number; fields: string[]; values: Record<string, number | null> }[];
  rows_to_remove: number[];
  rows_blocked_by_yield: number[];
  valve_links_removed: number;
  conflicts: { row_number: number; section_id: string; section: string }[];
};

export type SectionSaveDecision = {
  overwrite_corrections: boolean;
  confirm: { rows_to_remove: number; valve_links_removed: number; corrected_rows_overwritten: number };
};

const FIELD_LABELS: Record<string, string> = {
  slab_count: "slabs",
  plants_per_slab: "plants per slab",
  stems_per_plant: "stems per plant",
  width_meters: "width",
  length_meters: "length"
};

// "501-505, 507, 509-511": compact row list for messages.
export function formatRowList(rows: number[]): string {
  const sorted = [...rows].sort((a, b) => a - b);
  const out: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (const n of [...sorted.slice(1), Number.NaN]) {
    if (n !== prev + 1) {
      out.push(start === prev ? String(start) : `${start}-${prev}`);
      start = n;
    }
    prev = n;
  }
  return sorted.length ? out.join(", ") : "";
}

// Why a save can't go ahead at all (shown as an error, no confirm button).
export function blockingReason(plan: SectionPlan): string | null {
  if (plan.conflicts.length > 0) {
    const sections = [...new Set(plan.conflicts.map((c) => c.section))].join("; ");
    return `Rows ${formatRowList(plan.conflicts.map((c) => c.row_number))} already belong to another section (${sections}). Sections can't overlap: change the other section first.`;
  }
  if (plan.rows_blocked_by_yield.length > 0) {
    return `Rows ${formatRowList(plan.rows_blocked_by_yield)} have yield samples and can't be removed.`;
  }
  return null;
}

// A save that only creates new rows needs no review; anything touching
// existing rows does.
export function needsReview(plan: SectionPlan): boolean {
  return plan.rows_to_update.length > 0 || plan.corrected_rows.length > 0 || plan.rows_to_remove.length > 0 || plan.valve_links_removed > 0;
}

export function decisionFor(plan: SectionPlan, overwriteCorrections: boolean): SectionSaveDecision {
  return {
    overwrite_corrections: overwriteCorrections,
    confirm: {
      rows_to_remove: plan.rows_to_remove.length,
      valve_links_removed: plan.valve_links_removed,
      corrected_rows_overwritten: overwriteCorrections ? plan.corrected_rows.length : 0
    }
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

type Props = {
  plan: SectionPlan;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (decision: SectionSaveDecision) => void;
};

export function SectionSaveReview({ plan, saving, error, onCancel, onConfirm }: Props) {
  const [overwrite, setOverwrite] = useState(false);
  const [removalConfirmed, setRemovalConfirmed] = useState(false);
  const removes = plan.rows_to_remove.length;
  const corrected = plan.corrected_rows.length;
  const canConfirm = !saving && (removes === 0 || removalConfirmed);

  return (
    <ModalOverlay onClose={() => !saving && onCancel()} contentClassName="variety-modal" titleId="section-save-review-title" trapFocus>
      <h2 id="section-save-review-title">Review row section changes</h2>
      <ul className="section-review-list">
        {plan.rows_to_create.length > 0 && <li>Creates {plural(plan.rows_to_create.length, "new row")}.</li>}
        {plan.rows_to_update.length > 0 && (
          <li>
            Updates {plural(plan.rows_to_update.length, "existing row")} ({formatRowList(plan.rows_to_update)}) with the section's values.
          </li>
        )}
        {corrected > 0 && (
          <li>
            <strong>{plural(corrected, "row")} corrected individually</strong> ({formatRowList(plan.corrected_rows.map((r) => r.row_number))})
            {overwrite ? " will be reset to the section's values." : " keep their own values."}
            <ul className="section-review-details">
              {plan.corrected_rows.slice(0, 8).map((r) => (
                <li key={r.row_number}>
                  Row {r.row_number}: own {r.fields.map((f) => FIELD_LABELS[f] ?? f).join(", ")}
                </li>
              ))}
              {corrected > 8 && <li>and {plural(corrected - 8, "more row")}</li>}
            </ul>
          </li>
        )}
        {removes > 0 && (
          <li>
            <strong>Removes {plural(removes, "row")}</strong> ({formatRowList(plan.rows_to_remove)})
            {plan.valve_links_removed > 0 && ` and ${plural(plan.valve_links_removed, "irrigation valve link")}`}.
          </li>
        )}
      </ul>

      {corrected > 0 && (
        <label className="section-review-check">
          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} disabled={saving} />
          Reset the {plural(corrected, "corrected row")} to the section's values
        </label>
      )}
      {removes > 0 && (
        <label className="section-review-check">
          <input type="checkbox" checked={removalConfirmed} onChange={(e) => setRemovalConfirmed(e.target.checked)} disabled={saving} />
          I confirm removing {plural(removes, "row")}
          {plan.valve_links_removed > 0 ? ` and ${plural(plan.valve_links_removed, "valve link")}` : ""}
        </label>
      )}
      {error && <p className="form-error">{error}</p>}

      <div className="form-actions">
        <button type="button" disabled={!canConfirm} onClick={() => onConfirm(decisionFor(plan, overwrite))}>
          {saving ? "Saving..." : "Save section"}
        </button>
        <button type="button" className="secondary" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
      </div>
    </ModalOverlay>
  );
}
