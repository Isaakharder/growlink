// Planned pest jobs (GET /api/pest/todos?status=active) as the desktop and
// iOS planners describe them: target, product amount, progress, date, and
// whether a job's plan can still be edited (PUT /api/pest/todos/:id).
// The summaries moved unchanged from pages/PestPlannerPage.tsx.

export type JobChemSnap = { name?: string; rate_value?: number | string | null; rate_unit?: string | null };
export type JobTargetSnap = { target_mode?: string; valve_names?: string[]; group_names?: string[]; total_m2?: number | null };
export type JobCalcSnap = { total_chemical_ml?: number | null; rate_unit?: string | null };
export type JobProgSnap = {
  type?: string;
  phases?: Array<{ completed: boolean; rows?: Array<{ completed: boolean }> }>;
  valves?: Array<{ completed: boolean }>;
};

export type PestJob = {
  id: string;
  type: "spray" | "drench";
  status: "pending" | "in_progress";
  application_date: string | null;
  chemical_id?: string | null;
  chemical_snapshot: JobChemSnap | null;
  target_snapshot: JobTargetSnap | null;
  calculation_snapshot: JobCalcSnap | null;
  progress_snapshot: JobProgSnap | null;
  sprayer_snapshot?: Record<string, unknown> | null;
  tank_snapshot?: Record<string, unknown> | null;
  instructions?: string | null;
  created_at: string;
};

export function jobProgressSummary(prog: JobProgSnap | null): string {
  if (!prog) return "—";
  if (prog.type === "valve_drench" && Array.isArray(prog.valves) && prog.valves.length > 0) {
    const done = prog.valves.filter((v) => v.completed).length;
    return `${done}/${prog.valves.length} valves`;
  }
  if (Array.isArray(prog.phases) && prog.phases.length > 0) {
    const done = prog.phases.filter((p) => p.completed).length;
    return `${done}/${prog.phases.length} phases`;
  }
  return "—";
}

export function jobTargetSummary(target: JobTargetSnap | null): string {
  if (!target) return "—";
  if (target.target_mode === "valve" && Array.isArray(target.valve_names) && target.valve_names.length > 0) {
    const names = target.valve_names;
    return names.length <= 3 ? names.join(", ") : `${names.length} valves`;
  }
  if (Array.isArray(target.group_names) && target.group_names.length > 0) {
    const names = target.group_names;
    return names.length <= 3 ? names.join(", ") : `${names.length} groups`;
  }
  if (target.total_m2 != null) return `${target.total_m2.toFixed(1)} m²`;
  return "—";
}

export function jobProductQuantity(calc: JobCalcSnap | null): string {
  if (!calc) return "—";
  const raw = calc.total_chemical_ml;
  if (raw == null || !Number.isFinite(raw)) return "—";
  const ru = calc.rate_unit ?? "";
  const dry = ru.startsWith("g_") || ru.startsWith("kg_");
  if (dry) return raw >= 1000 ? `${(raw / 1000).toFixed(2)} kg` : `${Math.round(raw)} g`;
  return raw >= 1000 ? `${(raw / 1000).toFixed(2)} L` : `${raw.toFixed(1)} ml`;
}

/**
 * A planned date for display. A date-only value ("2026-11-26") is a
 * calendar day, so it is read in local time: new Date("2026-11-26") would
 * be UTC midnight and show as Nov 25 anywhere west of UTC.
 */
export function formatJobDate(value: string, options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" }): string {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = dateOnly ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])) : new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, options);
}

/** Whether Pest Log has checked off any valve, phase or row (mirrors the server's edit rule). */
export function jobHasWork(prog: JobProgSnap | null): boolean {
  if (!prog) return false;
  if (Array.isArray(prog.valves) && prog.valves.some((v) => v?.completed === true)) return true;
  return Array.isArray(prog.phases) && prog.phases.some((p) => p?.completed === true || (Array.isArray(p?.rows) && p.rows.some((r) => r?.completed === true)));
}

/**
 * Whether a job's plan can still be edited: pending and nothing checked off.
 * The server also refuses once a mix is recorded, which the list doesn't show;
 * the planner reports that refusal if it happens.
 */
export function isJobEditable(job: Pick<PestJob, "status" | "progress_snapshot">): boolean {
  return job.status === "pending" && !jobHasWork(job.progress_snapshot);
}
