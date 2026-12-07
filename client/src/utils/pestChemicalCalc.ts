// Chemical-rate and mixing math shared by every spray/drench method
// (Wanjet, Bogaerts Qii-Jet, valve drench). Method-specific concerns
// (travel speed, nozzle flow calibration, robot setup) do not belong here —
// this module only knows about product rate, area, planned water volume
// (for concentration rates), and batch/tank division.

export type AreaRateUnit =
  | "ml_per_acre" | "L_per_acre" | "ml_per_hectare" | "L_per_hectare"
  | "g_per_acre"  | "kg_per_acre" | "g_per_hectare"  | "kg_per_hectare";

// Concentration rates for liquid spray products. They depend on the spray
// job's planned volume, not on area:
//   ml_per_1000_L_water / L_per_1000_L_water — product per 1,000 L of the
//     planned WATER volume;
//   percent_v_v — product volume as a % of the FINAL mixed volume (water +
//     product).
// The planner's spray volume and tank/batch volumes are planned water (they
// become each mix's planned_water_l in Pest Log), so for % v/v the final mix
// is that water plus the product added to it.
// None of these start with "g_"/"kg_": the server, the 0158 mix functions
// and Pest Log all read a unit that doesn't as a liquid (ml).
export type ConcentrationRateUnit = "ml_per_1000_L_water" | "L_per_1000_L_water" | "percent_v_v";

export type RateUnit = AreaRateUnit | ConcentrationRateUnit;

/** What a rate is applied to: the target area, the planned water, or the final mixed volume. */
export type RateBasis = "area" | "water" | "final_mix";

export type RateOption = { value: RateUnit; label: string; disabled?: boolean };

export const LIQUID_RATE_OPTIONS: RateOption[] = [
  { value: "ml_per_acre", label: "ml / acre" },
  { value: "L_per_acre", label: "L / acre" },
  { value: "ml_per_hectare", label: "ml / hectare" },
  { value: "L_per_hectare", label: "L / hectare" }
];

export const CONCENTRATION_RATE_OPTIONS: RateOption[] = [
  { value: "ml_per_1000_L_water", label: "mL / 1,000 L water" },
  { value: "L_per_1000_L_water", label: "L / 1,000 L water" },
  { value: "percent_v_v", label: "% v/v (of final spray volume)" }
];

export const DRY_RATE_OPTIONS: RateOption[] = [
  { value: "g_per_acre", label: "g / acre" },
  { value: "kg_per_acre", label: "kg / acre" },
  { value: "g_per_hectare", label: "g / hectare" },
  { value: "kg_per_hectare", label: "kg / hectare" }
];

/** Every rate unit's label, for showing a saved job's rate. */
export const RATE_UNIT_LABELS: Record<string, string> = Object.fromEntries(
  [...LIQUID_RATE_OPTIONS, ...CONCENTRATION_RATE_OPTIONS, ...DRY_RATE_OPTIONS].map((o) => [o.value, o.label])
);

export function isConcentrationRateUnit(unit: string): unit is ConcentrationRateUnit {
  return unit === "ml_per_1000_L_water" || unit === "L_per_1000_L_water" || unit === "percent_v_v";
}

export function rateBasisFor(unit: string): RateBasis {
  if (unit === "percent_v_v") return "final_mix";
  return isConcentrationRateUnit(unit) ? "water" : "area";
}

/**
 * Product (ml) per litre of planned water for a concentration rate; null
 * when the rate isn't a usable number (or a % rate isn't below 100).
 *   mL / 1,000 L water: rate / 1000 ml per L
 *   L / 1,000 L water:  rate ml per L (1 L per 1,000 L = 1 ml per L)
 *   % v/v:              product = p × final, final = water + product, so
 *                       product = water × p / (1 − p)
 */
export function productMlPerLiterWater(rate: number, unit: ConcentrationRateUnit): number | null {
  if (!Number.isFinite(rate) || rate <= 0) return null;
  switch (unit) {
    case "ml_per_1000_L_water": return rate / 1000;
    case "L_per_1000_L_water":  return rate;
    case "percent_v_v": {
      if (rate >= 100) return null;
      const p = rate / 100;
      return (1000 * p) / (1 - p);
    }
  }
}

export const M2_TO_FT2 = 10.7639;
export const M2_TO_HECTARES = 1 / 10000;
// 1 acre = 4046.8564224 m² exactly.
export const M2_TO_ACRES = 1 / 4046.8564224;
// 1 hectare = 2.4710538147 acres exactly.
export const HECTARES_TO_ACRES = 2.4710538147;

// 1 bar = 14.5037738 psi. Kept for converting legacy bar-based records; the
// Bogaerts Qii-Jet robot is calibrated in PSI and PSI is entered directly —
// bar is never a live input in the Bogaerts workflow.
export const BAR_TO_PSI = 14.5037738;

// Target carrier-volume unit for the Bogaerts Qii-Jet robot only. Area basis
// is always acres (never hectares) — see M2_TO_ACRES above. The unit
// identifier is spelled out as "imp_gal_per_acre" (never bare "gal") so a
// stored value can never be misread as US gallons.
export type TargetVolumeUnit = "L_per_acre" | "imp_gal_per_acre";

export const TARGET_VOLUME_UNIT_OPTIONS: { value: TargetVolumeUnit; label: string }[] = [
  { value: "L_per_acre", label: "L/acre" },
  { value: "imp_gal_per_acre", label: "imp gal/acre" }
];

// 1 Imperial gallon = 4.54609 L. Confirmed directly from the physical
// Bogaerts Qii-Jet display, which reads "imp gal/acre" — Imperial gallons,
// not US gallons (3.785411784 L). Do not swap this constant without
// re-confirming against the robot's own display, since the two differ by
// ~20% and silently mixing them up would misstate total carrier volume and,
// downstream, how much chemical ends up in each L of solution.
export const IMPERIAL_GALLON_TO_L = 4.54609;

// Normalizes a raw Target Spray Volume entry (in whichever unit the operator
// selected) to L/acre, so every downstream calculation (total solution,
// mixing/batch plan) only ever has to reason about liters.
export function convertTargetVolumeToLPerAcre(value: number, unit: TargetVolumeUnit): number {
  return unit === "imp_gal_per_acre" ? value * IMPERIAL_GALLON_TO_L : value;
}

export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function isDryChemical(inventoryUnit: string): boolean {
  const u = inventoryUnit.toLowerCase().trim();
  if (["g", "kg", "grams", "gram", "kilograms", "kilogram"].includes(u)) return true;
  if (u.startsWith("g/") || u.startsWith("kg/")) return true;
  if (/(powder|dry|dust|granule|granules|wdg|wg|wp)/.test(u)) return true;
  return false;
}

export function isDryRateUnit(rateUnit: RateUnit): boolean {
  return rateUnit.startsWith("g_") || rateUnit.startsWith("kg_");
}

// Base-unit product amount needed for m2 at the given rate (ml for liquids,
// g for dry product). Never crosses mass <-> volume — the unit determines
// which base unit comes out. Area rates only: a concentration rate has no
// per-area amount (see productMlPerLiterWater).
export function computeChemicalMl(m2: number, rate: number, rateUnit: AreaRateUnit): number {
  const acres = m2 * M2_TO_ACRES;
  const ha = m2 * M2_TO_HECTARES;
  switch (rateUnit) {
    case "ml_per_acre":    return rate * acres;
    case "L_per_acre":     return rate * acres * 1000;
    case "ml_per_hectare": return rate * ha;
    case "L_per_hectare":  return rate * ha * 1000;
    case "g_per_acre":     return rate * acres;
    case "kg_per_acre":    return rate * acres * 1000;
    case "g_per_hectare":  return rate * ha;
    case "kg_per_hectare": return rate * ha * 1000;
  }
}

export type ChemicalNeededResult = {
  ml: number;
  L: number;
  areaLabel: string;
  isDry: boolean;
  unit: "ml" | "g";
  unitLarge: "L" | "kg";
};

// PRODUCT APPLICATION — "how much pesticide belongs on the selected area."
// Deliberately has no knowledge of spray/carrier volume (L/ha) — that is a
// separate, independently-supplied value (see computeSprayVolume below).
export function computeChemicalNeeded(
  m2: number,
  rate: number,
  rateUnit: RateUnit
): ChemicalNeededResult | null {
  if (!Number.isFinite(rate) || rate <= 0) return null;
  if (!Number.isFinite(m2) || m2 <= 0) return null;
  if (isConcentrationRateUnit(rateUnit)) return null;

  const ml = computeChemicalMl(m2, rate, rateUnit);
  const isDry = isDryRateUnit(rateUnit);
  const acres = m2 * M2_TO_ACRES;
  const ha = m2 * M2_TO_HECTARES;
  const areaLabel = rateUnit.endsWith("_acre")
    ? `${roundTo(acres, 3)} acres`
    : `${roundTo(ha, 4)} ha`;

  return { ml, L: ml / 1000, areaLabel, isDry, unit: isDry ? "g" : "ml", unitLarge: isDry ? "kg" : "L" };
}

export type ConcentrationProductResult = ChemicalNeededResult & {
  basis: Exclude<RateBasis, "area">;
  mlPerLiterWater: number;
  totalWaterL: number;
  /** Water plus the product added to it. */
  totalFinalMixL: number;
};

// PRODUCT FROM A CONCENTRATION RATE — "how much product goes into the
// planned water." Null until the planned water volume (and the rate) is a
// usable number, so no amount is shown before the volume is known.
export function computeChemicalNeededForWater(
  totalWaterL: number | null | undefined,
  rate: number,
  rateUnit: ConcentrationRateUnit
): ConcentrationProductResult | null {
  if (totalWaterL == null || !Number.isFinite(totalWaterL) || totalWaterL <= 0) return null;
  const mlPerLiterWater = productMlPerLiterWater(rate, rateUnit);
  if (mlPerLiterWater == null) return null;
  const ml = mlPerLiterWater * totalWaterL;
  const totalFinalMixL = totalWaterL + ml / 1000;
  const basis = rateUnit === "percent_v_v" ? "final_mix" : "water";
  const areaLabel =
    basis === "final_mix"
      ? `${roundTo(totalFinalMixL, 1)} L final spray volume (${roundTo(totalWaterL, 1)} L water + product)`
      : `${roundTo(totalWaterL, 1)} L water`;
  return { ml, L: ml / 1000, areaLabel, isDry: false, unit: "ml", unitLarge: "L", basis, mlPerLiterWater, totalWaterL, totalFinalMixL };
}

// SPRAY VOLUME — "how much total spray solution/water is required."
// Independent input (target application volume, e.g. L/acre) x area. Must
// never be derived from the product rate — a label rate like 500 mL/acre
// does not by itself imply any particular carrier volume.
//
// The Bogaerts Qii-Jet robot is calibrated and operated in acres, so this is
// always acres x L/acre — never /10000 or any other hectare-based step.
export function computeSprayVolumeLPerAcre(
  m2: number,
  targetVolumeLPerAcre: number
): number | null {
  if (!Number.isFinite(m2) || m2 <= 0) return null;
  if (!Number.isFinite(targetVolumeLPerAcre) || targetVolumeLPerAcre <= 0) return null;
  const acres = m2 * M2_TO_ACRES;
  return targetVolumeLPerAcre * acres;
}

export type MixPlan = {
  totalVolumeL: number;
  batchSizeL: number;
  chemPerLiterMl: number;
  /** Number of batches mixed at the full batch size (excludes a smaller final batch, if any). */
  fullBatchCount: number;
  /** Total number of batches, including a smaller final batch when present. */
  totalBatchCount: number;
  chemPerFullBatchMl: number;
  finalBatchVolumeL: number;
  chemForFinalBatchMl: number;
  /** True when the total divides evenly and every batch (including the last) is full-size. */
  isLastFull: boolean;
};

// MIXING — "how the total required solution is divided into physical
// batches." Takes the two independent totals (solution volume, chemical
// amount) computed above and a chosen batch size; never re-derives them.
// V1 final-batch behavior is always "mix exact remaining amount" (no
// "round up to a full batch" option yet).
export function computeMixPlan(
  totalVolumeL: number,
  totalChemicalMl: number,
  batchSizeL: number
): MixPlan | null {
  if (!Number.isFinite(totalVolumeL) || totalVolumeL <= 0) return null;
  if (!Number.isFinite(batchSizeL) || batchSizeL <= 0) return null;
  if (!Number.isFinite(totalChemicalMl)) return null;

  const totalBatchCount = Math.ceil(totalVolumeL / batchSizeL);
  const chemPerLiterMl = totalChemicalMl / totalVolumeL;
  const chemPerFullBatchMl = chemPerLiterMl * batchSizeL;
  const rawFinalVolumeL = totalVolumeL % batchSizeL;
  const isLastFull = rawFinalVolumeL < 0.001;
  const finalBatchVolumeL = isLastFull ? batchSizeL : rawFinalVolumeL;
  const chemForFinalBatchMl = chemPerLiterMl * finalBatchVolumeL;
  const fullBatchCount = isLastFull ? totalBatchCount : totalBatchCount - 1;

  return {
    totalVolumeL,
    batchSizeL,
    chemPerLiterMl,
    fullBatchCount,
    totalBatchCount,
    chemPerFullBatchMl,
    finalBatchVolumeL,
    chemForFinalBatchMl,
    isLastFull
  };
}
