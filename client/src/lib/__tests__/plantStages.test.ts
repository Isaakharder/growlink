import { describe, expect, it } from "vitest";
import { datesProblem, formatDays, isSkipped, stageOrderProblem, type StageDates } from "../plantStages";

const dates = (d: Partial<StageDates>): StageDates => ({
  seeded_on: null,
  first_emerged_on: null,
  transplanted_on: null,
  placed_in_greenhouse_on: null,
  ...d
});

describe("plant stage rules (same as the server's)", () => {
  it("accepts dates in order, the same day, and blanks", () => {
    expect(stageOrderProblem(dates({ seeded_on: "2026-02-01", first_emerged_on: "2026-02-01", placed_in_greenhouse_on: "2026-03-01" }))).toBeNull();
    expect(stageOrderProblem(dates({}))).toBeNull();
  });

  it("names the first pair out of order, comparing across skipped stages", () => {
    expect(stageOrderProblem(dates({ seeded_on: "2026-02-10", first_emerged_on: "2026-02-05" }))).toBe(
      "First emerged (Feb 5, 2026) can't be before Seeded (Feb 10, 2026)."
    );
    expect(stageOrderProblem(dates({ seeded_on: "2026-02-10", placed_in_greenhouse_on: "2026-02-01" }))).toBe(
      "Placed in greenhouse (Feb 1, 2026) can't be before Seeded (Feb 10, 2026)."
    );
  });

  it("refuses future dates", () => {
    expect(datesProblem(dates({ seeded_on: "2026-03-11" }), "2026-03-10")).toBe("Seeded can't be in the future (today is Mar 10, 2026).");
    expect(datesProblem(dates({ seeded_on: "2026-03-10" }), "2026-03-10")).toBeNull();
  });

  it("a blank stage before a logged one is skipped; after the last logged one it is just not yet", () => {
    const d = dates({ seeded_on: "2026-02-01", transplanted_on: "2026-02-20" });
    expect(isSkipped(d, "first_emerged_on")).toBe(true);
    expect(isSkipped(d, "placed_in_greenhouse_on")).toBe(false);
  });

  it("durations are blank when missing", () => {
    expect(formatDays(null)).toBe("");
    expect(formatDays(1)).toBe("1 day");
    expect(formatDays(42)).toBe("42 days");
  });
});
