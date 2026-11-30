// The organization's yield week: Monday–Sunday in America/Toronto.
// Run: node --require tsx/cjs --test src/utils/__tests__/orgWeek.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, currentOrgWeek, orgToday, weekOfDate } from "../orgWeek";

test("weekOfDate: Monday–Sunday ISO weeks, across a year boundary and a 53-week year", () => {
  assert.deepEqual(weekOfDate("2026-11-23"), { year: 2026, week: 48, start: "2026-11-23", end: "2026-11-29" });
  assert.deepEqual(weekOfDate("2026-11-29"), { year: 2026, week: 48, start: "2026-11-23", end: "2026-11-29" });
  assert.deepEqual(weekOfDate("2026-11-30"), { year: 2026, week: 49, start: "2026-11-30", end: "2026-12-06" });
  assert.deepEqual(weekOfDate("2027-01-03"), { year: 2026, week: 53, start: "2026-12-28", end: "2027-01-03" });
  assert.deepEqual(weekOfDate("2027-01-04"), { year: 2027, week: 1, start: "2027-01-04", end: "2027-01-10" });
  assert.deepEqual(weekOfDate("2025-12-29"), { year: 2026, week: 1, start: "2025-12-29", end: "2026-01-04" });
});

test("weekOfDate refuses dates that don't exist", () => {
  assert.throws(() => weekOfDate("2026-02-30"));
  assert.throws(() => weekOfDate("2026-11-3"));
});

test("Sunday evening in Toronto is still that week, although UTC is already Monday", () => {
  const sundayNight = new Date("2026-11-30T04:30:00Z"); // Sun 2026-11-29 23:30 EST
  assert.equal(sundayNight.toISOString().slice(0, 10), "2026-11-30");
  assert.equal(orgToday(sundayNight), "2026-11-29");
  assert.equal(currentOrgWeek(sundayNight).week, 48);

  const mondayEarly = new Date("2026-11-30T05:30:00Z"); // Mon 2026-11-30 00:30 EST
  assert.deepEqual(currentOrgWeek(mondayEarly), { year: 2026, week: 49, start: "2026-11-30", end: "2026-12-06" });
});

test("daylight-saving changes don't move the week boundary", () => {
  // Spring forward 2026-03-08, fall back 2026-11-01 (both Sundays).
  assert.equal(orgToday(new Date("2026-03-09T03:59:00Z")), "2026-03-08"); // 23:59 EDT
  assert.equal(currentOrgWeek(new Date("2026-03-09T04:00:00Z")).start, "2026-03-09"); // 00:00 EDT Monday
  assert.equal(orgToday(new Date("2026-11-02T04:59:00Z")), "2026-11-01"); // 23:59 EST
  assert.equal(currentOrgWeek(new Date("2026-11-02T05:00:00Z")).start, "2026-11-02");
});

test("addDays crosses months and years", () => {
  assert.equal(addDays("2026-11-30", -1), "2026-11-29");
  assert.equal(addDays("2026-12-28", 6), "2027-01-03");
});
