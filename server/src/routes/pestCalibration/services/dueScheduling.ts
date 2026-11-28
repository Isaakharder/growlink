import { getZonedParts, zonedTimeToUtc } from "../../../utils/zonedTime";
import { DEFAULT_ORG_TIMEZONE } from "../../../config/orgTimezone";
import { FrequencyType, CustomIntervalUnit } from "./types";
import { dateToDayIndex } from "../../foodSafety/services/backfillGeneration";

// on_demand: the device has no schedule. never_calibrated: it has one but no
// calibration has been recorded yet, so there is no due date to count from.
export type DueStatus = "on_demand" | "never_calibrated" | "overdue" | "due_today" | "due_soon" | "ok";

export const DUE_SOON_WINDOW_DAYS = 7; // placeholder default, not yet org-configurable

function daysInMonth(year: number, month1To12: number): number {
  // Day 0 of the *next* month is the last day of the target month.
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

// Adds `days` to a civil (calendar) date, letting native Date normalize
// month/year rollover (e.g. day 32 of a 31-day month becomes day 1/2 of the
// next month automatically). Pure calendar arithmetic — no timezone
// involved at this step, since the caller already has the zoned civil parts.
function addCalendarDays(
  year: number, month1To12: number, day: number, days: number
): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month1To12 - 1, day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

// Adds `months` calendar months to a zoned civil date, clamping the day to
// the target month's length (e.g. Jan 31 + 1 month => Feb 28, not a
// rollover into March). Native JS `Date` arithmetic does not do this
// clamp on its own — Date.UTC(y, m + n, d) silently overflows instead.
function addCalendarMonths(
  year: number, month1To12: number, day: number, months: number
): { year: number; month: number; day: number } {
  const totalMonths = (year * 12 + (month1To12 - 1)) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth1To12 = (totalMonths % 12) + 1;
  const clampedDay = Math.min(day, daysInMonth(targetYear, targetMonth1To12));
  return { year: targetYear, month: targetMonth1To12, day: clampedDay };
}

/**
 * Computes the next calibration due date from a completion instant, a
 * device's configured frequency, and (for `custom`) its interval value/unit.
 * Always computed in the organization's timezone so "add 1 day/month" means
 * a calendar day/month on the org's wall clock, not a fixed number of UTC
 * milliseconds — every branch below reconstructs the result via
 * zonedTimeToUtc so the wall-clock hour:minute is preserved across a DST
 * transition (a plain `completedAt.getTime() + N*86400000` would instead
 * silently shift the wall-clock time by an hour whenever the interval
 * crosses a spring-forward/fall-back boundary).
 * Returns null for `on_demand` devices — they never have a next due date.
 */
export function addCalibrationInterval(
  completedAt: Date,
  frequencyType: FrequencyType,
  customIntervalValue: number | null,
  customIntervalUnit: CustomIntervalUnit | null,
  timeZone: string = DEFAULT_ORG_TIMEZONE
): Date | null {
  if (frequencyType === "on_demand") return null;

  const parts = getZonedParts(completedAt, timeZone);

  function withDays(days: number): Date {
    const target = addCalendarDays(parts.year, parts.month, parts.day, days);
    return zonedTimeToUtc(target.year, target.month, target.day, parts.hour, parts.minute, timeZone);
  }

  function withMonths(months: number): Date {
    const target = addCalendarMonths(parts.year, parts.month, parts.day, months);
    return zonedTimeToUtc(target.year, target.month, target.day, parts.hour, parts.minute, timeZone);
  }

  if (frequencyType === "daily") return withDays(1);
  if (frequencyType === "weekly") return withDays(7);
  if (frequencyType === "monthly") return withMonths(1);
  if (frequencyType === "quarterly") return withMonths(3);
  if (frequencyType === "annually") return withMonths(12);

  // custom
  const value = customIntervalValue ?? 0;
  if (customIntervalUnit === "days") return withDays(value);
  if (customIntervalUnit === "weeks") return withDays(value * 7);
  return withMonths(value); // "months"
}

// ── due status (shared by the Calibration page and Dashboard reminders) ────

function isoDate(parts: { year: number; month: number; day: number }): string {
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

/** The calendar date (YYYY-MM-DD) an instant falls on in the org timezone. */
export function zonedDate(instant: Date, timeZone: string = DEFAULT_ORG_TIMEZONE): string {
  return isoDate(getZonedParts(instant, timeZone));
}

/**
 * Calendar-day status of a due instant, counted in the org timezone so a
 * device due today stays "due today" all day (not "overdue" from its noon
 * reference time onward). days_until < 0 is overdue, 0 due today, 1-7 due
 * soon (inclusive), beyond that ok.
 */
export function describeDue(
  nextDueAt: Date | null,
  now: Date = new Date(),
  timeZone: string = DEFAULT_ORG_TIMEZONE
): { due_date: string | null; days_until: number | null; status: "overdue" | "due_today" | "due_soon" | "ok" | null } {
  if (!nextDueAt) return { due_date: null, days_until: null, status: null };
  const due_date = zonedDate(nextDueAt, timeZone);
  const days_until = dateToDayIndex(due_date) - dateToDayIndex(zonedDate(now, timeZone));
  const status = days_until < 0 ? "overdue" : days_until === 0 ? "due_today" : days_until <= DUE_SOON_WINDOW_DAYS ? "due_soon" : "ok";
  return { due_date, days_until, status };
}

export function computeDueStatus(
  nextDueAt: Date | null,
  now: Date = new Date(),
  timeZone: string = DEFAULT_ORG_TIMEZONE
): DueStatus {
  return describeDue(nextDueAt, now, timeZone).status ?? "on_demand";
}

export type DeviceSchedule = {
  frequency_type: FrequencyType;
  custom_interval_value: number | null;
  custom_interval_unit: CustomIntervalUnit | null;
};

export type PerformedCalibration = {
  // The date the calibration was performed (may be backdated). Null only on
  // rows older than 0113, which backfilled it — fall back to completed_at.
  effective_date: string | null;
  // When it was entered (audit time).
  completed_at: string;
};

function performedDate(record: PerformedCalibration, timeZone: string): string {
  return record.effective_date ?? zonedDate(new Date(record.completed_at), timeZone);
}

/**
 * The most recently *performed* calibration: latest performed date, ties
 * broken by entry time. Not the most recently entered one — a backdated
 * entry for an older calibration must not pull the due date backwards.
 */
export function latestPerformed<T extends PerformedCalibration>(records: T[], timeZone: string = DEFAULT_ORG_TIMEZONE): T | null {
  let best: T | null = null;
  for (const record of records) {
    if (!best) { best = record; continue; }
    const a = performedDate(record, timeZone);
    const b = performedDate(best, timeZone);
    if (a > b || (a === b && new Date(record.completed_at).getTime() > new Date(best.completed_at).getTime())) best = record;
  }
  return best;
}

/** Noon on the performed date in the org timezone — the completion route's anchor too. */
export function performedReferenceDate(dateStr: string, timeZone: string = DEFAULT_ORG_TIMEZONE): Date {
  const [year, month, day] = dateStr.split("-").map(Number);
  return zonedTimeToUtc(year, month, day, 12, 0, timeZone);
}

export type DeviceDue = {
  next_due_at: string | null;
  due_date: string | null;
  days_until: number | null;
  due_status: DueStatus;
  last_performed_date: string | null;
  // When that latest-performed calibration was entered (audit time).
  last_performed_entered_at: string | null;
};

/**
 * THE due-date calculation for a device: its latest performed calibration
 * plus the device's currently configured frequency. Used by the device list
 * (Calibration page) and the Dashboard reminders so they can never disagree.
 * It reads saved records and never writes anything.
 */
export function computeDeviceDue(
  device: DeviceSchedule,
  records: PerformedCalibration[],
  now: Date = new Date(),
  timeZone: string = DEFAULT_ORG_TIMEZONE
): DeviceDue {
  const latest = latestPerformed(records, timeZone);
  const last_performed_date = latest ? performedDate(latest, timeZone) : null;
  const last_performed_entered_at = latest ? latest.completed_at : null;
  if (device.frequency_type === "on_demand") {
    return { next_due_at: null, due_date: null, days_until: null, due_status: "on_demand", last_performed_date, last_performed_entered_at };
  }
  if (!last_performed_date) {
    return { next_due_at: null, due_date: null, days_until: null, due_status: "never_calibrated", last_performed_date, last_performed_entered_at };
  }
  const nextDue = addCalibrationInterval(
    performedReferenceDate(last_performed_date, timeZone),
    device.frequency_type, device.custom_interval_value, device.custom_interval_unit, timeZone
  );
  const info = describeDue(nextDue, now, timeZone);
  return {
    next_due_at: nextDue ? nextDue.toISOString() : null,
    due_date: info.due_date,
    days_until: info.days_until,
    due_status: info.status ?? "on_demand",
    last_performed_date,
    last_performed_entered_at
  };
}
