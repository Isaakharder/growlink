// Plant stages (migration 0168): the four propagation stages a batch can
// reach, in order, and the rules for their actual dates. The client has the
// same rules (client/src/lib/plantStages.ts) so it can warn before saving;
// this copy is the one that decides.
import { DEFAULT_ORG_TIMEZONE } from "../config/orgTimezone";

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

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date as YYYY-MM-DD, else false. */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** The organization's local date today (YYYY-MM-DD). */
export function organizationToday(now: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: DEFAULT_ORG_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(now);
}

/**
 * The first pair of filled-in stages that is out of order, as a sentence;
 * null when every filled-in date is on or after the ones before it. Blank
 * stages are skipped: Seeded and Placed are compared directly when the two
 * stages between them are blank.
 */
export function stageOrderProblem(dates: StageDates): string | null {
  for (let i = 0; i < STAGE_KEYS.length; i += 1) {
    const earlier = STAGE_KEYS[i];
    const a = dates[earlier];
    if (!a) continue;
    for (let j = i + 1; j < STAGE_KEYS.length; j += 1) {
      const later = STAGE_KEYS[j];
      const b = dates[later];
      if (b && b < a) {
        return `${LABELS[later]} (${b}) can't be before ${LABELS[earlier]} (${a}).`;
      }
    }
  }
  return null;
}

/** The first stage with no date, after the last one that has a date (null when the last stage is logged). */
export function nextStage(dates: StageDates): StageKey | null {
  let lastFilled = -1;
  STAGE_KEYS.forEach((key, i) => {
    if (dates[key]) lastFilled = i;
  });
  return STAGE_KEYS[lastFilled + 1] ?? null;
}

/** Whole days from one date to another; null when either is missing. */
export function daysBetween(from: string | null, to: string | null): number | null {
  if (!from || !to) return null;
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export function stageDurations(dates: StageDates) {
  return {
    days_to_emergence: daysBetween(dates.seeded_on, dates.first_emerged_on),
    days_emergence_to_transplant: daysBetween(dates.first_emerged_on, dates.transplanted_on),
    days_seeding_to_greenhouse: daysBetween(dates.seeded_on, dates.placed_in_greenhouse_on)
  };
}

export function stageLabel(key: StageKey): string {
  return LABELS[key];
}
