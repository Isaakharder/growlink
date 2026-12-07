// The organization's yield week: ISO-8601, Monday to Sunday, on the civil
// calendar of the organization's time zone (America/Toronto for now, see
// config/orgTimezone). The Daily Yield projection and the sample retention
// cleanup both use this, so "this week" means the same days in both and
// never follows the server's UTC clock.
import { DEFAULT_ORG_TIMEZONE } from "../config/orgTimezone";
import { computePeriodKey } from "../routes/foodSafety/services/checklistPeriod";

export type OrgWeek = {
  year: number;
  week: number;
  /** Monday, YYYY-MM-DD. */
  start: string;
  /** Sunday, YYYY-MM-DD. */
  end: string;
};

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function toUtcDate(date: string): Date {
  const match = DATE_RE.exec(date);
  if (!match) throw new Error(`Invalid calendar date: ${date}`);
  const value = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (value.toISOString().slice(0, 10) !== date) throw new Error(`Invalid calendar date: ${date}`);
  return value;
}

export function addDays(date: string, days: number): string {
  const value = toUtcDate(date);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** The ISO week (Monday–Sunday) that contains a calendar date. */
export function weekOfDate(date: string): OrgWeek {
  const value = toUtcDate(date);
  const dayOfWeek = value.getUTCDay() || 7;
  const start = addDays(date, 1 - dayOfWeek);
  const thursday = new Date(value);
  thursday.setUTCDate(thursday.getUTCDate() + 4 - dayOfWeek);
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((thursday.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return { year: thursday.getUTCFullYear(), week, start, end: addDays(start, 6) };
}

/** Today's calendar date in the organization's time zone. */
export function orgToday(now: Date = new Date(), timeZone: string = DEFAULT_ORG_TIMEZONE): string {
  return computePeriodKey("daily", now, timeZone);
}

/** The organization's current week at `now`. */
export function currentOrgWeek(now: Date = new Date(), timeZone: string = DEFAULT_ORG_TIMEZONE): OrgWeek {
  return weekOfDate(orgToday(now, timeZone));
}

/** Monday (YYYY-MM-DD) of ISO week `week` of ISO year `year`; throws for a week the year doesn't have. */
export function mondayOfIsoWeek(year: number, week: number): string {
  if (!Number.isInteger(year) || !Number.isInteger(week) || week < 1 || week > 53) {
    throw new Error(`Invalid ISO week ${year}-W${week}`);
  }
  const jan4 = `${String(year).padStart(4, "0")}-01-04`;
  const monday = addDays(weekOfDate(jan4).start, (week - 1) * 7);
  const check = weekOfDate(monday);
  if (check.year !== year || check.week !== week) throw new Error(`${year} has no ISO week ${week}`);
  return monday;
}
