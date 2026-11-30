import { describe, expect, it } from "vitest";
import {
  adjustSizeRows,
  allocateRounded,
  applyHarvestPercent,
  caseEquivalents,
  formatCaseWeight,
  formatCases,
  parseHarvestPercent
} from "../harvestAdjust";

describe("parseHarvestPercent", () => {
  it("accepts 0–100 including decimals", () => {
    for (const [raw, value] of [["0", 0], ["50", 50], ["100", 100], ["72.5", 72.5], [" 12.25 ", 12.25], [".5", 0.5], ["100.0", 100]] as const) {
      expect(parseHarvestPercent(raw)).toEqual({ ok: true, value });
    }
  });
  it("refuses anything else instead of clamping", () => {
    for (const raw of ["", "  ", "100.01", "101", "-1", "-0.5", "abc", "50%", "1e2", "5,5", "Infinity", "0x10"]) {
      expect(parseHarvestPercent(raw).ok).toBe(false);
    }
  });
});

describe("what-if calculations", () => {
  it("scales kg by Harvest % without rounding", () => {
    expect(applyHarvestPercent(1240, 0)).toBe(0);
    expect(applyHarvestPercent(1240, 50)).toBe(620);
    expect(applyHarvestPercent(1240, 100)).toBe(1240);
    expect(applyHarvestPercent(1000.4, 72.5)).toBeCloseTo(725.29, 10);
  });

  it("adjusts each size by the same factor, so shares stay; rounded kg add up to the rounded total", () => {
    const rows = [{ projectedKg: 333.4666 }, { projectedKg: 333.4666 }, { projectedKg: 333.4668 }];
    const adjusted = adjustSizeRows(rows, 1000.4, 50, 5.15);
    expect(adjusted.totalKg).toBeCloseTo(500.2, 10);
    // 166.7333 / 166.7333 / 166.7334: the two largest remainders get the extra kg (ties to the earlier row).
    expect(adjusted.rows.map((r) => r.kgRounded)).toEqual([167, 166, 167]);
    expect(adjusted.totalKgRounded).toBe(500);
    expect(adjusted.rows[0].kg / adjusted.totalKg).toBeCloseTo(rows[0].projectedKg / 1000.4, 12);
    // Cases from unrounded kg.
    expect(adjusted.rows[0].cases).toBeCloseTo(166.7333 / 5.15, 10);
    expect(adjusted.totalCases).toBeCloseTo(500.2 / 5.15, 10);
  });

  it("gives no cases without a usable case weight", () => {
    expect(caseEquivalents(100, null)).toBeNull();
    expect(caseEquivalents(100, 0)).toBeNull();
    expect(caseEquivalents(100, -5)).toBeNull();
    expect(caseEquivalents(100, Number.NaN)).toBeNull();
    expect(caseEquivalents(103, 5.15)).toBeCloseTo(20, 10);
    expect(adjustSizeRows([{ projectedKg: 10 }], 10, 100, null)).toMatchObject({ totalCases: null, rows: [{ cases: null }] });
  });

  it("formats cases to one decimal and the case weight as entered", () => {
    expect(formatCases(240.776)).toBe("240.8");
    expect(formatCases(0)).toBe("0.0");
    expect(formatCases(null)).toBe("—");
    expect(formatCaseWeight(5.15)).toBe("5.15 kg/case");
    expect(formatCaseWeight(5)).toBe("5 kg/case");
  });

  it("allocateRounded keeps the target", () => {
    expect(allocateRounded([449.5, 269.7, 179.8], 899)).toEqual([449, 270, 180]);
    expect(allocateRounded([0, 0], 0)).toEqual([0, 0]);
  });
});
