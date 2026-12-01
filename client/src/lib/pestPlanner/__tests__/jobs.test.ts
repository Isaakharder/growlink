import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatJobDate, isJobEditable, jobHasWork, jobProductQuantity, jobTargetSummary } from "../jobs";

// Planned dates are calendar days ("2026-11-26"). West of UTC — where the
// farm is — reading one with new Date() lands on the previous evening.
const originalTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "America/Toronto";
});
afterAll(() => {
  process.env.TZ = originalTz;
});

describe("formatJobDate", () => {
  it("the test runs where the old reading really was a day early", () => {
    expect(new Date("2026-11-26").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })).toBe("Nov 25, 2026");
  });

  it("shows November 26 as November 26", () => {
    expect(formatJobDate("2026-11-26")).toBe(new Date(2026, 10, 26).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }));
    expect(formatJobDate("2026-11-26", { month: "long", day: "numeric" })).toMatch(/November 26/);
    expect(formatJobDate("2026-01-01", { month: "long", day: "numeric", year: "numeric" })).toMatch(/January 1, 2026/);
  });

  it("still reads a full timestamp as that moment, and leaves anything unreadable as written", () => {
    expect(formatJobDate("2026-11-26T03:00:00Z", { month: "long", day: "numeric" })).toMatch(/November 25/); // 10 pm on the 25th in Toronto
    expect(formatJobDate("soon")).toBe("soon");
  });
});

describe("job summaries and editability", () => {
  it("describes targets and amounts as desktop's Planned Jobs table does", () => {
    expect(jobTargetSummary({ target_mode: "valve", valve_names: ["A", "B"] })).toBe("A, B");
    expect(jobTargetSummary({ group_names: ["1", "2", "3", "4"] })).toBe("4 groups");
    expect(jobProductQuantity({ total_chemical_ml: 1500, rate_unit: "ml_per_acre" })).toBe("1.50 L");
    expect(jobProductQuantity({ total_chemical_ml: 639, rate_unit: "g_per_hectare" })).toBe("639 g");
  });

  it("allows editing only while a job is pending with nothing checked off", () => {
    const pending = { status: "pending" as const, progress_snapshot: { phases: [{ completed: false, rows: [{ completed: false }] }] } };
    expect(isJobEditable(pending)).toBe(true);
    expect(isJobEditable({ ...pending, status: "in_progress" })).toBe(false);
    expect(jobHasWork({ phases: [{ completed: false, rows: [{ completed: true }] }] })).toBe(true);
    expect(jobHasWork({ type: "valve_drench", valves: [{ completed: true }] })).toBe(true);
    expect(isJobEditable({ status: "pending", progress_snapshot: null })).toBe(true);
  });
});
