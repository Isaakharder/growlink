// The Daily Yield projection for one variety and week, as a pure function of
// its inputs. The live projection (mobile route and desktop Daily Yield page)
// and the weekly snapshots both call it, so a snapshot holds exactly what the
// page showed for the same inputs, and can be recalculated from its own
// stored inputs to prove it.
//
//   avg kg per stem = sum of valid samples' kg per stem / valid sample count
//   projected kg    = avg kg per stem × the variety's linked stems
//   projected cases = projected kg / kg per case, or else
//                     projected kg / kg per full bin × cases per bin

/** Bumped whenever a formula, filter or rounding here changes. Stored on every snapshot. */
export const PROJECTION_CALCULATION_VERSION = "daily-yield-projection/v1";

/** Fewer sampled rows than this is a Preliminary Projection (same threshold as the page). */
export const RECOMMENDED_MINIMUM_SAMPLE_COUNT = 4;

export type CaseSettings = {
  kgPerCase: number | null;
  kgPerFullBin: number | null;
  casesPerBin: number;
};

export type CasesBasis = "kg_per_case" | "kg_per_bin";

export type IncompleteReason =
  | "no_valid_samples"
  | "zero_kg_per_stem"
  | "no_linked_stems"
  | "no_case_or_bin_weight";

export type VarietyProjection = {
  validSampleCount: number;
  kgPerStemSum: number;
  avgKgPerStem: number | null;
  linkedStems: number;
  casesBasis: CasesBasis | null;
  projectedKg: number | null;
  projectedCases: number | null;
  /** Empty when the projection is complete. */
  incompleteReasons: IncompleteReason[];
};

/**
 * A sample counts when Number(kg per stem) is a finite number of 0 or more.
 * As before this module existed, a missing value reads as Number(null) = 0.
 */
export function validKgPerStem(value: unknown): number | null {
  const kg = Number(value);
  return Number.isFinite(kg) && kg >= 0 ? kg : null;
}

/** Sums in ascending order, so the result never depends on the order rows were read in. */
export function sumKgPerStem(values: number[]): number {
  return [...values].sort((a, b) => a - b).reduce((sum, value) => sum + value, 0);
}

export function casesBasisFor(settings: CaseSettings): CasesBasis | null {
  if (typeof settings.kgPerCase === "number" && settings.kgPerCase > 0) return "kg_per_case";
  if (typeof settings.kgPerFullBin === "number" && settings.kgPerFullBin > 0 && settings.casesPerBin > 0) {
    return "kg_per_bin";
  }
  return null;
}

export function projectVariety(input: {
  validSampleCount: number;
  kgPerStemSum: number;
  linkedStems: number;
  settings: CaseSettings;
}): VarietyProjection {
  const { validSampleCount, kgPerStemSum, linkedStems, settings } = input;
  const casesBasis = casesBasisFor(settings);
  const reasons: IncompleteReason[] = [];

  const avgKgPerStem = validSampleCount > 0 ? kgPerStemSum / validSampleCount : null;
  if (validSampleCount <= 0) reasons.push("no_valid_samples");
  else if (avgKgPerStem === null || !Number.isFinite(avgKgPerStem) || avgKgPerStem <= 0) reasons.push("zero_kg_per_stem");
  if (!(linkedStems > 0)) reasons.push("no_linked_stems");
  if (!casesBasis) reasons.push("no_case_or_bin_weight");

  const projectedKg =
    avgKgPerStem !== null && avgKgPerStem > 0 && linkedStems > 0 ? avgKgPerStem * linkedStems : null;
  let projectedCases: number | null = null;
  if (projectedKg !== null && casesBasis === "kg_per_case") projectedCases = projectedKg / settings.kgPerCase!;
  if (projectedKg !== null && casesBasis === "kg_per_bin") {
    projectedCases = (projectedKg / settings.kgPerFullBin!) * settings.casesPerBin;
  }
  if (projectedCases !== null && !(Number.isFinite(projectedCases) && projectedCases > 0)) projectedCases = null;

  return {
    validSampleCount,
    kgPerStemSum,
    avgKgPerStem,
    linkedStems,
    casesBasis,
    projectedKg,
    projectedCases,
    incompleteReasons: reasons
  };
}

export function projectionStatus(projection: VarietyProjection): "ready" | "preliminary" | "incomplete" {
  if (projection.incompleteReasons.length > 0 || projection.projectedCases === null) return "incomplete";
  return projection.validSampleCount >= RECOMMENDED_MINIMUM_SAMPLE_COUNT ? "ready" : "preliminary";
}
