// Display helpers for calibration due dates, shared by the Calibration pages
// and the Dashboard reminders so they always word things the same way.
import { CustomIntervalUnit, DueStatus, FrequencyType } from "./types";

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** "Overdue by 3 days", "Due today", "Due in 1 day", … */
export function calibrationDueLabel(status: DueStatus, daysUntil: number | null): string {
  switch (status) {
    case "overdue": return `Overdue by ${plural(Math.abs(daysUntil ?? 0), "day")}`;
    case "due_today": return "Due today";
    case "due_soon": return `Due in ${plural(daysUntil ?? 0, "day")}`;
    case "on_demand": return "On demand";
    case "never_calibrated": return "Never calibrated";
    default: return "OK";
  }
}

/** Dashboard wording for a scheduled device with no calibration on record. */
export const CALIBRATION_NEEDED_LABEL = "Calibration needed — never calibrated";

/** Formats a calendar date (YYYY-MM-DD) without shifting it through UTC. */
export function formatCalendarDate(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** A local calendar date (YYYY-MM-DD) for an instant, in the viewer's timezone. */
function localDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * "Last calibrated Jun 18, 2026 (entered Jul 30, 2026)": the performed date
 * drives the due date, so show it — and the entry date too when it differs
 * (a backdated entry), which is what made the old "Last:" label misleading.
 */
export function lastCalibratedLabel(lastPerformedDate: string | null, lastEnteredAt: string | null): string {
  if (!lastPerformedDate) return "Never calibrated";
  const performed = `Last calibrated ${formatCalendarDate(lastPerformedDate)}`;
  if (!lastEnteredAt || localDate(lastEnteredAt) === lastPerformedDate) return performed;
  return `${performed} (entered ${formatCalendarDate(localDate(lastEnteredAt))})`;
}

export function frequencyLabel(type: FrequencyType, value: number | null, unit: CustomIntervalUnit | null): string {
  if (type === "custom") return `Every ${value} ${unit}`;
  if (type === "on_demand") return "On demand";
  return type.charAt(0).toUpperCase() + type.slice(1);
}

/** red = overdue, amber = due today or within the window, neutral otherwise. */
export function dueTone(status: DueStatus): "overdue" | "upcoming" | "neutral" {
  if (status === "overdue") return "overdue";
  if (status === "due_today" || status === "due_soon") return "upcoming";
  return "neutral";
}
