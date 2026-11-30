// The shared Daily Yield projection math and its honest status labels.
// Run: node --require tsx/cjs --test src/routes/__tests__/dailyYieldProjectionMath.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { projectVariety, projectionStatus, sumKgPerStem, validKgPerStem } from "../dailyYieldProjectionMath";

const BY_CASE = { kgPerCase: 5, kgPerFullBin: 400, casesPerBin: 38 };

test("projected kg = average kg per stem × linked stems; cases by kg per case, else by bins", () => {
  const byCase = projectVariety({ validSampleCount: 2, kgPerStemSum: 1.2, linkedStems: 120, settings: BY_CASE });
  assert.deepEqual([byCase.projectedKg, byCase.projectedCases, byCase.casesBasis], [72, 14.4, "kg_per_case"]);
  const byBin = projectVariety({ validSampleCount: 2, kgPerStemSum: 1.2, linkedStems: 120, settings: { kgPerCase: null, kgPerFullBin: 400, casesPerBin: 38 } });
  assert.deepEqual([byBin.projectedKg, byBin.projectedCases, byBin.casesBasis], [72, (72 / 400) * 38, "kg_per_bin"]);
});

test("status: ready from 4 sampled rows, preliminary below, incomplete with every reason that applies", () => {
  const ready = projectVariety({ validSampleCount: 4, kgPerStemSum: 2, linkedStems: 10, settings: BY_CASE });
  const prelim = projectVariety({ validSampleCount: 3, kgPerStemSum: 2, linkedStems: 10, settings: BY_CASE });
  assert.deepEqual([projectionStatus(ready), projectionStatus(prelim)], ["ready", "preliminary"]);

  const nothing = projectVariety({ validSampleCount: 0, kgPerStemSum: 0, linkedStems: 0, settings: { kgPerCase: null, kgPerFullBin: null, casesPerBin: 38 } });
  assert.equal(projectionStatus(nothing), "incomplete");
  assert.deepEqual(nothing.incompleteReasons, ["no_valid_samples", "no_linked_stems", "no_case_or_bin_weight"]);
  assert.deepEqual([nothing.avgKgPerStem, nothing.projectedKg, nothing.projectedCases], [null, null, null]);

  const zero = projectVariety({ validSampleCount: 5, kgPerStemSum: 0, linkedStems: 10, settings: BY_CASE });
  assert.deepEqual([projectionStatus(zero), zero.incompleteReasons, zero.projectedKg], ["incomplete", ["zero_kg_per_stem"], null]);

  // Kg known but no case weight: kg is kept, cases are not invented.
  const noWeights = projectVariety({ validSampleCount: 4, kgPerStemSum: 2, linkedStems: 10, settings: { kgPerCase: null, kgPerFullBin: null, casesPerBin: 38 } });
  assert.deepEqual([projectionStatus(noWeights), noWeights.projectedKg, noWeights.projectedCases], ["incomplete", 5, null]);
});

test("sample validity and order-independent sums", () => {
  assert.deepEqual([validKgPerStem(0.4), validKgPerStem("0.5"), validKgPerStem(0), validKgPerStem(null)], [0.4, 0.5, 0, 0]);
  assert.deepEqual([validKgPerStem(-1), validKgPerStem("abc"), validKgPerStem(Infinity)], [null, null, null]);
  assert.equal(sumKgPerStem([0.7, 0.1, 0.2]), sumKgPerStem([0.2, 0.7, 0.1]));
});
