// Projected kg by size on the Daily Yield page: size shares, crop isolation, missing/unsized data and rounding.
// Run: node --require tsx/cjs --test src/routes/__tests__/dailyYieldSizeBreakdown.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allocateRounded,
  buildProjectedSizeBreakdown,
  type CropSizeDef,
  type KgHarvest
} from "../dailyYieldSizeBreakdown";

const LG = "size-lg";
const XL = "size-xl";
const MD = "size-md";
const CUKE_LONG = "size-cuke-long";

const SIZES: CropSizeDef[] = [
  { id: MD, name: "Medium", sortOrder: 3, productCode: "bell_pepper" },
  { id: LG, name: "Large", sortOrder: 1, productCode: "bell_pepper" },
  { id: XL, name: "Extra Large", sortOrder: 2, productCode: "bell_pepper" },
  { id: CUKE_LONG, name: "Long", sortOrder: 1, productCode: "cucumber" }
];

function harvest(over: Partial<KgHarvest> = {}): KgHarvest {
  return {
    id: "h1",
    varietyId: "red",
    year: 2026,
    week: 47,
    packedDate: "2026-11-20",
    sizeKg: { [LG]: 100, [XL]: 60 },
    totalKg: 200,
    ...over
  };
}

const sumKg = (rows: Array<{ projectedKgRounded: number }>) => rows.reduce((s, r) => s + r.projectedKgRounded, 0);
const sumPct = (rows: Array<{ sharePercent: number }>) => Math.round(rows.reduce((s, r) => s + r.sharePercent, 0) * 10) / 10;

test("projected kg by size = projected variety kg × size share, unsized kept as Not sized", () => {
  const result = buildProjectedSizeBreakdown({
    projectedKg: 1000,
    productCode: "bell_pepper",
    latestKgHarvest: harvest(),
    latestPieceHarvest: null,
    sizes: SIZES
  });
  assert.equal(result.status, "available");
  if (result.status !== "available") return;
  assert.deepEqual(result.source, { year: 2026, week: 47, packedDate: "2026-11-20" });
  assert.deepEqual(
    result.rows.map((r) => [r.kind, r.name, r.sharePercent, r.projectedKg, r.projectedKgRounded]),
    [
      ["size", "Large", 50, 500, 500],
      ["size", "Extra Large", 30, 300, 300],
      ["not_sized", "Not sized", 20, 200, 200]
    ]
  );
  assert.equal(sumKg(result.rows), 1000);
});

test("sizes follow the crop's sort order; zero, negative and non-numeric amounts are not sizes", () => {
  const result = buildProjectedSizeBreakdown({
    projectedKg: 100,
    productCode: "bell_pepper",
    latestKgHarvest: harvest({ sizeKg: { [MD]: 50, [LG]: 50, [XL]: 0, bogus: -4, other: "abc" }, totalKg: 100 }),
    latestPieceHarvest: null,
    sizes: SIZES
  });
  assert.equal(result.status, "available");
  if (result.status !== "available") return;
  assert.deepEqual(result.rows.map((r) => r.name), ["Large", "Medium"]);
  assert.deepEqual(result.rows.map((r) => r.projectedKg), [50, 50]);
});

test("only the variety's own crop sizes are named; a key of another crop is Unknown size, still counted", () => {
  const result = buildProjectedSizeBreakdown({
    projectedKg: 400,
    productCode: "bell_pepper",
    latestKgHarvest: harvest({ sizeKg: { [LG]: 75, [CUKE_LONG]: 25 }, totalKg: 100 }),
    latestPieceHarvest: null,
    sizes: SIZES
  });
  assert.equal(result.status, "available");
  if (result.status !== "available") return;
  assert.deepEqual(
    result.rows.map((r) => [r.kind, r.name, r.sizeId, r.projectedKg]),
    [
      ["size", "Large", LG, 300],
      ["unknown_size", "Unknown size", null, 100]
    ]
  );
  assert.ok(!result.rows.some((r) => r.name === "Long"));
});

test("a variety with no crop recorded names no sizes at all", () => {
  const result = buildProjectedSizeBreakdown({
    projectedKg: 10,
    productCode: null,
    latestKgHarvest: harvest({ sizeKg: { [LG]: 100 }, totalKg: 100 }),
    latestPieceHarvest: null,
    sizes: SIZES
  });
  assert.equal(result.status, "available");
  if (result.status !== "available") return;
  assert.deepEqual(result.rows.map((r) => r.name), ["Unknown size"]);
});

test("latest harvest without sizes is unavailable — an older sized harvest is never used", () => {
  for (const sizeKg of [{}, null, { [LG]: 0 }]) {
    const result = buildProjectedSizeBreakdown({
      projectedKg: 500,
      productCode: "bell_pepper",
      latestKgHarvest: harvest({ week: 48, sizeKg, totalKg: 300 }),
      latestPieceHarvest: null,
      sizes: SIZES
    });
    assert.deepEqual(result, {
      status: "unavailable",
      reason: "no_size_breakdown",
      source: { year: 2026, week: 48, packedDate: "2026-11-20" }
    });
  }
});

test("no harvest, or a zero-kg latest harvest, is unavailable", () => {
  assert.deepEqual(
    buildProjectedSizeBreakdown({ projectedKg: 5, productCode: "bell_pepper", latestKgHarvest: null, latestPieceHarvest: null, sizes: SIZES }),
    { status: "unavailable", reason: "no_harvest", source: null }
  );
  const zero = buildProjectedSizeBreakdown({
    projectedKg: 5,
    productCode: "bell_pepper",
    latestKgHarvest: harvest({ totalKg: 0, sizeKg: {} }),
    latestPieceHarvest: null,
    sizes: SIZES
  });
  assert.equal(zero.status, "unavailable");
  assert.equal(zero.status === "unavailable" && zero.reason, "zero_total");
});

test("a newer harvest recorded in pieces makes it unavailable; kg and pieces are never mixed", () => {
  const newer = buildProjectedSizeBreakdown({
    projectedKg: 100,
    productCode: "bell_pepper",
    latestKgHarvest: harvest({ week: 46 }),
    latestPieceHarvest: { varietyId: "red", year: 2026, week: 47, packedDate: null },
    sizes: SIZES
  });
  assert.deepEqual(newer, { status: "unavailable", reason: "latest_in_pieces", source: { year: 2026, week: 47, packedDate: null } });

  const sameWeek = buildProjectedSizeBreakdown({
    projectedKg: 100,
    productCode: "bell_pepper",
    latestKgHarvest: harvest({ week: 47 }),
    latestPieceHarvest: { varietyId: "red", year: 2026, week: 47, packedDate: null },
    sizes: SIZES
  });
  assert.equal(sameWeek.status, "available");

  const piecesOnly = buildProjectedSizeBreakdown({
    projectedKg: 100,
    productCode: "cucumber",
    latestKgHarvest: null,
    latestPieceHarvest: { varietyId: "cuke", year: 2026, week: 40, packedDate: "2026-10-01" },
    sizes: SIZES
  });
  assert.equal(piecesOnly.status === "unavailable" && piecesOnly.reason, "latest_in_pieces");
});

test("all-sized harvest has no Not sized row; sizes over the total are shared over the sized kg", () => {
  const exact = buildProjectedSizeBreakdown({
    projectedKg: 90,
    productCode: "bell_pepper",
    latestKgHarvest: harvest({ sizeKg: { [LG]: 60, [XL]: 40 }, totalKg: 100 }),
    latestPieceHarvest: null,
    sizes: SIZES
  });
  assert.equal(exact.status, "available");
  if (exact.status === "available") assert.deepEqual(exact.rows.map((r) => r.kind), ["size", "size"]);

  const over = buildProjectedSizeBreakdown({
    projectedKg: 100,
    productCode: "bell_pepper",
    latestKgHarvest: harvest({ sizeKg: { [LG]: 60, [XL]: 60 }, totalKg: 100 }),
    latestPieceHarvest: null,
    sizes: SIZES
  });
  assert.equal(over.status, "available");
  if (over.status === "available") {
    assert.deepEqual(over.rows.map((r) => [r.name, r.projectedKg]), [["Large", 50], ["Extra Large", 50]]);
  }
});

test("rounded kg add up to the rounded projected total and percentages to 100.0", () => {
  const result = buildProjectedSizeBreakdown({
    projectedKg: 1000.4,
    productCode: "bell_pepper",
    latestKgHarvest: harvest({ sizeKg: { [LG]: 1, [XL]: 1, [MD]: 1 }, totalKg: 3 }),
    latestPieceHarvest: null,
    sizes: SIZES
  });
  assert.equal(result.status, "available");
  if (result.status !== "available") return;
  assert.deepEqual(result.rows.map((r) => r.projectedKgRounded), [334, 333, 333]);
  assert.equal(sumKg(result.rows), 1000);
  assert.deepEqual(result.rows.map((r) => r.sharePercent), [33.4, 33.3, 33.3]);
  assert.equal(sumPct(result.rows), 100);
  // Unrounded values still account for the full projected total.
  assert.ok(Math.abs(result.rows.reduce((s, r) => s + r.projectedKg, 0) - 1000.4) < 1e-9);
});

test("allocateRounded keeps the target for awkward splits", () => {
  assert.deepEqual(allocateRounded([0.5, 0.5, 0.5, 0.5], 2), [1, 1, 0, 0]);
  assert.deepEqual(allocateRounded([12.25, 87.75], 100, 10), [12.3, 87.7]);
  assert.deepEqual(allocateRounded([], 0), []);
});
