// Plant stages (migration 0168): the four propagation stages a batch can
// reach, the rules for their actual dates, and the API calls desktop and
// mobile share. The rules match server/src/utils/plantStages.ts, so a form
// can warn before saving; the server decides.
import { apiFetch } from "./api";

export const PLANT_STAGES_VIEW_PERMISSIONS = ["plant_stages:view", "plant_stages:edit", "mobile:plant_stages"];
export const PLANT_STAGES_EDIT_PERMISSIONS = ["plant_stages:edit", "mobile:plant_stages"];

export const STAGES = [
  { key: "seeded_on", label: "Seeded" },
  { key: "first_emerged_on", label: "First emerged" },
  { key: "transplanted_on", label: "Transplanted" },
  { key: "placed_in_greenhouse_on", label: "Placed in greenhouse" }
] as const;

export type StageKey = (typeof STAGES)[number]["key"];
export type StageDates = Record<StageKey, string | null>;

export const STAGE_KEYS: StageKey[] = STAGES.map((s) => s.key);
const LABELS = Object.fromEntries(STAGES.map((s) => [s.key, s.label])) as Record<StageKey, string>;

/** Shown beside "Transplanted" where there's room to say what it means. */
export const TRANSPLANTED_HINT = "to a larger plug or pot";

export type PlantStageBatch = StageDates & {
  id: string;
  variety_id: string;
  variety_name: string;
  product_code: string | null;
  crop_name: string | null;
  planting_id: string | null;
  /** The linked planting's planned dates: shown beside the actual ones, never mixed in. */
  planting: { id: string; planting_date: string; pull_out_date: string | null } | null;
  season: number;
  label: string;
  status: "active" | "finished";
  notes: string | null;
  /** False when the variety's Track plant stages is off: the batch is read-only. */
  tracking: boolean;
  next_stage: StageKey | null;
  days_to_emergence: number | null;
  days_emergence_to_transplant: number | null;
  days_seeding_to_greenhouse: number | null;
};

export type StageVariety = {
  id: string;
  name: string;
  product_code: string;
  crop_name: string;
  status: "active" | "inactive" | string;
  track_stages: boolean;
};

export type BatchesResponse = {
  today: string;
  seasons: number[];
  varieties: StageVariety[];
  batches: PlantStageBatch[];
};

export type StageReport = {
  season: number | null;
  seasons: number[];
  crops: {
    product_code: string | null;
    crop_name: string | null;
    varieties: { variety_id: string; variety_name: string; tracking: boolean; batches: PlantStageBatch[] }[];
  }[];
};

export type LinkablePlanting = { id: string; planting_date: string; pull_out_date: string | null };

export type BatchChanges = Partial<StageDates> & {
  label?: string;
  season?: number;
  notes?: string | null;
  status?: "active" | "finished";
  planting_id?: string | null;
};

export type NewBatch = Partial<StageDates> & { variety_id: string; season?: number; label?: string };

export function stageLabel(key: StageKey): string {
  return LABELS[key];
}

/**
 * The first pair of filled-in stages that is out of order, as a sentence;
 * null when they are in order. Blank stages are skipped.
 */
export function stageOrderProblem(dates: StageDates): string | null {
  for (let i = 0; i < STAGE_KEYS.length; i += 1) {
    const a = dates[STAGE_KEYS[i]];
    if (!a) continue;
    for (let j = i + 1; j < STAGE_KEYS.length; j += 1) {
      const b = dates[STAGE_KEYS[j]];
      if (b && b < a) return `${LABELS[STAGE_KEYS[j]]} (${formatStageDate(b)}) can't be before ${LABELS[STAGE_KEYS[i]]} (${formatStageDate(a)}).`;
    }
  }
  return null;
}

/** Problems with a set of dates before saving: order, then any date after today. */
export function datesProblem(dates: StageDates, today: string): string | null {
  for (const key of STAGE_KEYS) {
    const d = dates[key];
    if (d && d > today) return `${LABELS[key]} can't be in the future (today is ${formatStageDate(today)}).`;
  }
  return stageOrderProblem(dates);
}

/** A stage left blank while a later one has a date: shown as skipped, not missing. */
export function isSkipped(dates: StageDates, key: StageKey): boolean {
  if (dates[key]) return false;
  const i = STAGE_KEYS.indexOf(key);
  return STAGE_KEYS.slice(i + 1).some((k) => Boolean(dates[k]));
}

export function datesOf(batch: StageDates): StageDates {
  return Object.fromEntries(STAGE_KEYS.map((k) => [k, batch[k] ?? null])) as StageDates;
}

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** "Feb 1, 2025" for 2025-02-01 (a calendar date: no time zone shift). */
export function formatStageDate(value: string | null): string {
  if (!value) return "";
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? value : DATE_FORMAT.format(d);
}

/** "7 days", "1 day"; blank when either date was missing. */
export function formatDays(days: number | null): string {
  if (days === null || days === undefined) return "";
  return `${days} ${Math.abs(days) === 1 ? "day" : "days"}`;
}

async function readJson<T>(response: Response, fallback: string): Promise<T> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const message = (body as { message?: unknown } | null)?.message;
    throw new Error(typeof message === "string" && message ? message : fallback);
  }
  return body as T;
}

export async function loadBatches(params: { season?: number | "all"; status?: "active" | "finished" | "all" } = {}): Promise<BatchesResponse> {
  const query = new URLSearchParams();
  if (params.season !== undefined) query.set("season", String(params.season));
  if (params.status) query.set("status", params.status);
  const qs = query.toString();
  return readJson(await apiFetch(`/api/plant-stages/batches${qs ? `?${qs}` : ""}`), "Couldn't load plant stages.");
}

export async function startBatch(body: NewBatch): Promise<PlantStageBatch> {
  return readJson(await apiFetch("/api/plant-stages/batches", { method: "POST", body: JSON.stringify(body) }), "Couldn't start the batch.");
}

export async function updateBatch(id: string, changes: BatchChanges): Promise<PlantStageBatch> {
  return readJson(
    await apiFetch(`/api/plant-stages/batches/${id}`, { method: "PATCH", body: JSON.stringify(changes) }),
    "Couldn't save the batch."
  );
}

export async function deleteBatch(id: string): Promise<void> {
  const response = await apiFetch(`/api/plant-stages/batches/${id}`, { method: "DELETE" });
  if (!response.ok) await readJson(response, "Couldn't delete the batch.");
}

export async function loadLinkablePlantings(batchId: string): Promise<LinkablePlanting[]> {
  return readJson(await apiFetch(`/api/plant-stages/batches/${batchId}/plantings`), "Couldn't load plantings.");
}

export async function loadStageReport(season: number | "all"): Promise<StageReport> {
  return readJson(await apiFetch(`/api/plant-stages/report?season=${season}`), "Couldn't load the stage history.");
}
