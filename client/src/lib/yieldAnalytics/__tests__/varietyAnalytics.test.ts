import { describe, expect, it } from "vitest";
import {
  analyzeYieldAnalytics,
  buildReconciliationRows,
  isInPeriod,
  parseVarietyMeta,
  resolveCropCode,
  shippedRangeFor,
  wasteKgByVariety,
  type CropOption,
  type WeekFilter,
  type YieldAnalyticsData,
  type YieldEntry
} from "../varietyAnalytics";
import type { ShippedYieldResponse } from "../../shippedYield";

// The shared Yield Analytics calculation, called directly as a non-desktop
// view (the compact iOS Yield page) will call it. The desktop page's own
// results are pinned separately in
// pages/__tests__/YieldAnalyticsPage.calculations.regression.test.tsx.
// In-memory fixtures only.

const PEPPERS: CropOption = { code: "bell_pepper", name: "Bell Peppers", tracksColour: true, tracksSizes: true, status: "active" };
const CUCUMBERS: CropOption = { code: "cucumber", name: "Cucumbers", tracksColour: false, tracksSizes: false, status: "active" };

const entry = (over: Partial<YieldEntry> & Pick<YieldEntry, "id" | "variety_id" | "week">): YieldEntry => ({
  variety_name: over.variety_id,
  year: 2030,
  kg_per_m2: 0,
  total_kg: 0,
  average_fruit_weight_g: null,
  size_kg: {},
  product_code: "bell_pepper",
  ...over
});

const DATA: YieldAnalyticsData = {
  summary: {
    rows: [],
    products: [PEPPERS, CUCUMBERS],
    sizes: [
      { id: "xl", name: "XL", sort_order: 1, product_code: "bell_pepper" },
      { id: "st", name: "Straight", sort_order: 1, product_code: "cucumber" }
    ]
  },
  entries: [
    entry({ id: "a", variety_id: "red1", week: 10, total_kg: 1000, average_fruit_weight_g: 200, size_kg: { xl: 800 } }),
    entry({ id: "b", variety_id: "red1", week: 11, total_kg: 1000, average_fruit_weight_g: null, size_kg: { xl: 1000 } }),
    entry({ id: "c", variety_id: "red1", week: 10, total_kg: 500, average_fruit_weight_g: 100, year: 2029 }),
    entry({ id: "d", variety_id: "cuc", week: 10, total_kg: 600, product_code: "cucumber", size_kg: { st: 300 } }),
    entry({ id: "e", variety_id: "cuc", week: 10, total_kg: 999, product_code: "cucumber", unit_code: "pcs", total_pieces: 4000, size_pieces: { st: 1000 }, pieces_per_m2: 20 })
  ],
  varieties: parseVarietyMeta([
    { id: "red1", name: "Red One", area_m2: 1000, color: "Red", case_kg: 5 },
    { id: "cuc", name: "Cuke", area_m2: 200, color: null, case_kg: 12 },
    { id: "bad", name: "Bad", area_m2: "n/a", color: "red", case_kg: 5 }
  ]),
  wasteImports: [
    { id: "w1", variety_id: "red1", year: 2030, week: 10, waste_kg: 100 },
    { id: "w2", variety_id: "red1", year: 2030, week: 30, waste_kg: 50 },
    { id: "w3", variety_id: null, year: 2030, week: 10, waste_kg: 999 }
  ],
  areaFootprints: {
    rows: [
      { key: "r1", groupId: "g", areaM2: 1000 },
      { key: "r2", groupId: "g", areaM2: 200 }
    ],
    footprints: { red1: ["r1"], cuc: ["r2"] },
    linksAvailable: true
  }
};

const FULL_YEAR: WeekFilter = { year: 2030, mode: "full-year", singleWeek: 1, fromWeek: 1, toWeek: 1 };

const analyze = (cropCode: string | null, filter: WeekFilter = FULL_YEAR, data: YieldAnalyticsData = DATA) =>
  analyzeYieldAnalytics(data, { cropCode, filter, currentYear: 2031 });

describe("analyzeYieldAnalytics", () => {
  it("defaults to Bell Peppers, keeps other crops' kg out, and leaves entries without a product with Bell Peppers", () => {
    const result = analyze(null);
    expect(result.cropCode).toBe("bell_pepper");
    expect(result.varietySummary.rows.map((r) => [r.variety_name, r.total_kg])).toEqual([["Red One", 2000]]);
    expect(result.varietySummary.sizes.map((s) => s.id)).toEqual(["xl"]);
    expect(resolveCropCode([PEPPERS, CUCUMBERS], "gone")).toBe("bell_pepper");
    expect(resolveCropCode([], "cucumber")).toBeNull();
  });

  it("filters by year and week, including a range entered backwards", () => {
    expect(analyze(null).yearOptions).toEqual([2031, 2030, 2029]);
    const range = analyze(null, { ...FULL_YEAR, mode: "week-range", fromWeek: 11, toWeek: 10 });
    expect(range.filteredEntries.map((e) => e.id)).toEqual(["a", "b"]);
    const single = analyze(null, { ...FULL_YEAR, mode: "single-week", singleWeek: 11 });
    expect(single.filteredEntries.map((e) => e.id)).toEqual(["b"]);
    expect(isInPeriod({ year: "2030", week: "10" }, FULL_YEAR)).toBe(true);
    expect(isInPeriod({ year: 2030.5, week: 10 }, FULL_YEAR)).toBe(false);
  });

  it("reports waste for the period only, ignoring rows without a variety", () => {
    expect(wasteKgByVariety(DATA.wasteImports, FULL_YEAR)).toEqual(new Map([["red1", 150]]));
    const row = analyze(null).varietySummary.rows[0];
    expect(row.waste_pct).toBeCloseTo(7.5);
    const week10 = analyze(null, { ...FULL_YEAR, mode: "single-week", singleWeek: 10 }).varietySummary.rows[0];
    expect(week10.waste_pct).toBeCloseTo(10);
  });

  it("computes size mix per variety (of all kg) and for the Average row (of sized kg)", () => {
    const { rows, averageRow } = analyze(null).varietySummary;
    expect(rows[0].size_pct.xl).toBeCloseTo(90);
    expect(averageRow?.size_pct.xl).toBeCloseTo(100);
  });

  it("keeps today's average fruit weight: a missing AFW counts as 0 g per variety, but not in the Average row", () => {
    const { rows, averageRow } = analyze(null).varietySummary;
    expect(rows[0].avg_fruit_weight_g).toBe(100); // (200 g × 1000 kg + 0 g × 1000 kg) / 2000 kg
    expect(averageRow?.avg_fruit_weight_g).toBe(200); // harmonic, entries with an AFW > 0 only
    expect(analyze(null).charts.afw.points.map((p) => p.red1)).toEqual([100, 200, 0]);
  });

  it("uses farm-wide kg/m² over unique growing area for the Average row", () => {
    const result = analyze(null);
    expect(result.varietySummary.rows[0].kg_per_m2).toBe(2);
    expect(result.farmKgPerM2.kgPerM2).toBe(2);
    expect(result.varietySummary.averageRow?.kg_per_m2).toBe(2);
  });

  it("keeps piece counts apart from kg for a crop that records both, with a Not sized share", () => {
    const result = analyze("cucumber");
    expect(result.varietySummary.rows.map((r) => r.total_kg)).toEqual([600]);
    expect(result.varietySummary.showUnsized).toBe(true);
    expect(result.varietySummary.rows[0].unsized_pct).toBeCloseTo(50);
    expect(result.pieceSummary.rows.map((r) => [r.total_pieces, r.pieces_per_m2])).toEqual([[4000, 20]]);
    expect(result.pieceSummary.total?.size_pieces_sum).toEqual({ st: 1000 });
    expect(result.farmPiecesPerM2.kgPerM2).toBe(20);
    expect(result.charts.pcsm2.points.map((p) => p.cuc)).toEqual([20]);
  });

  it("treats a server without products as one crop and reports nothing before the summary loads", () => {
    const noProducts = analyze(null, FULL_YEAR, { ...DATA, summary: { ...DATA.summary!, products: undefined } });
    expect(noProducts.cropCode).toBeNull();
    expect(noProducts.varietySummary.rows.map((r) => r.total_kg)).toEqual([600, 2000]);
    const loading = analyze(null, FULL_YEAR, { ...DATA, summary: null });
    expect(loading.varietySummary).toEqual({ sizes: [], rows: [], averageRow: null, showUnsized: false });
  });
});

describe("shipped yield", () => {
  it("asks the shared shipped-yield calculation for the period's ISO weeks", () => {
    expect(shippedRangeFor(FULL_YEAR)).toEqual({ fromYear: 2030, fromWeek: 1, toYear: 2030 });
    expect(shippedRangeFor({ ...FULL_YEAR, mode: "week-range", fromWeek: 12, toWeek: 3 })).toEqual({ fromYear: 2030, fromWeek: 3, toYear: 2030, toWeek: 12 });
    expect(shippedRangeFor({ ...FULL_YEAR, mode: "single-week", singleWeek: 7 })).toEqual({ fromYear: 2030, fromWeek: 7, toYear: 2030, toWeek: 7 });
  });

  it("sets harvested kg by colour against shipped kg and cases", () => {
    const shipped = {
      totals: { colors: { red: { kg: 1500, cases: 300 }, orange: { kg: 0, cases: 0 }, yellow: { kg: 10, cases: 2 }, green: { kg: 0, cases: 0 } } }
    } as unknown as ShippedYieldResponse;
    const { filteredEntries } = analyze(null);
    expect(buildReconciliationRows(filteredEntries, DATA.varieties, shipped)).toEqual([
      { color: "red", harvestedKg: 2000, shippedCases: 300, shippedKg: 1500, remainingKg: 500 },
      { color: "orange", harvestedKg: 0, shippedCases: 0, shippedKg: 0, remainingKg: 0 },
      { color: "yellow", harvestedKg: 0, shippedCases: 2, shippedKg: 10, remainingKg: -10 },
      { color: "green", harvestedKg: 0, shippedCases: 0, shippedKg: 0, remainingKg: 0 }
    ]);
    expect(buildReconciliationRows(filteredEntries, DATA.varieties, null)[0]).toEqual({ color: "red", harvestedKg: 2000, shippedCases: 0, shippedKg: 0, remainingKg: 2000 });
  });
});
