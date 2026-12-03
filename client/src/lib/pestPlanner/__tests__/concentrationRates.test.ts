import { describe, expect, it } from "vitest";
import {
  buildPestJobBody,
  calibrationsBySprayer,
  emptyPlanInput,
  planInputFromJob,
  planPestJob,
  rateOptionsFor,
  type PlanInput,
  type PlannerSetup,
  type SavedPestJob
} from "../plan";
import { M2_TO_ACRES, productMlPerLiterWater } from "../../../utils/pestChemicalCalc";
import { CALIBRATIONS, CHEMICALS, FEED_VALVES, GROUPS, NOZZLE_TYPES, ROBOTS, ROWS, ROW_VALVES, SPRAYERS, TANKS } from "./plannerFixtures";

// Concentration rates for liquid spray products: mL / 1,000 L water and
// L / 1,000 L water are applied to the planned water; % v/v is product as a
// share of the final mixed volume (water + product). The planner's spray,
// tank and batch volumes are planned water (Pest Log pre-fills each mix's
// water from them), so % v/v adds product on top: product = water·p/(1−p).

const SETUP = {
  groups: GROUPS,
  rows: ROWS,
  rowValves: ROW_VALVES,
  feedValves: FEED_VALVES,
  sprayers: SPRAYERS,
  tanks: TANKS,
  chemicals: CHEMICALS,
  sprayerCalibrations: calibrationsBySprayer(CALIBRATIONS),
  bogaertsRobots: ROBOTS,
  bogaertsNozzleTypes: NOZZLE_TYPES
} as unknown as PlannerSetup;

const NOW = new Date(2026, 10, 20, 9, 0);
const plan = (over: Partial<PlanInput>): PlanInput => ({
  ...emptyPlanInput(NOW), applicationType: "spray", applicationDate: "2026-11-26", chemicalId: "chem-liquid", ...over
});

// Wanjet North on Phases 1 + 2: 280 m of rows at 25 m/min with 6 nozzles at
// 1.3 L/min (calibrated, 125 PSI) = 87.36 L of water, one partial 1,000 L tank.
const WANJET = { selectedGroupIds: ["group-1", "group-2"], sprayerId: "sprayer-linked", spraySpeed: "25", nozzlesOpen: "6", selectedPsi: "125" };
const WANJET_WATER_L = 87.36;

// Bogaerts on Phase 1 (400 m²) at 5,000 L/acre, 200 L custom batches:
// 494.21 L of water → 200 + 200 + a 94.21 L partial last batch.
const BOGAERTS = {
  selectedGroupIds: ["group-1"], sprayMethod: "bogaerts" as const, targetVolumeValue: "5000", activeNozzles: "12", pressurePsi: "110",
  batchSizePreset: "custom" as const, customBatchSizeL: "200"
};
const BOGAERTS_WATER_L = 5000 * 400 * M2_TO_ACRES;

describe("rate units offered", () => {
  it("adds the three concentration units for a liquid spray, keeping per-acre and per-hectare", () => {
    const liquid = CHEMICALS.find((c) => c.id === "chem-liquid") as never;
    const spray = rateOptionsFor(liquid, "spray");
    expect(spray.map((o) => o.value)).toEqual([
      "ml_per_acre", "L_per_acre", "ml_per_hectare", "L_per_hectare",
      "ml_per_1000_L_water", "L_per_1000_L_water", "percent_v_v"
    ]);
    expect(spray.map((o) => o.label).slice(4)).toEqual(["mL / 1,000 L water", "L / 1,000 L water", "% v/v (of final spray volume)"]);
    expect(spray.some((o) => o.disabled)).toBe(false);
  });

  it("lists them as spray-only on a drench, and never for a dry product", () => {
    const liquid = CHEMICALS.find((c) => c.id === "chem-liquid") as never;
    const drench = rateOptionsFor(liquid, "drench").filter((o) => o.disabled);
    expect(drench.map((o) => o.value)).toEqual(["ml_per_1000_L_water", "L_per_1000_L_water", "percent_v_v"]);
    const dry = CHEMICALS.find((c) => c.id === "chem-dry") as never;
    expect(rateOptionsFor(dry, "spray").map((o) => o.value)).toEqual(["g_per_acre", "kg_per_acre", "g_per_hectare", "kg_per_hectare"]);
  });

  it("doesn't prefill a rate or change the default unit", () => {
    expect(emptyPlanInput(NOW)).toMatchObject({ rateValue: "", rateUnit: "ml_per_acre" });
  });
});

describe("mL and L per 1,000 L water", () => {
  it("equivalent mL and L rates give the same product, from the planned water", () => {
    const ml = planPestJob(SETUP, plan({ ...WANJET, rateValue: "500", rateUnit: "ml_per_1000_L_water" }));
    const l = planPestJob(SETUP, plan({ ...WANJET, rateValue: "0.5", rateUnit: "L_per_1000_L_water" }));
    expect(ml.plannedWaterL).toBeCloseTo(WANJET_WATER_L, 9);
    expect(ml.chemicalNeededResult?.ml).toBeCloseTo(WANJET_WATER_L * 0.5, 9); // 0.5 ml per L water = 43.68 ml
    expect(l.chemicalNeededResult?.ml).toBeCloseTo(ml.chemicalNeededResult!.ml, 9);
    expect(l.tankCalc).toEqual(ml.tankCalc);
    expect(ml.tankCalc).toMatchObject({ tankCount: 1, isLastFull: false });
    expect(ml.tankCalc?.chemPerLiterMl).toBeCloseTo(0.5, 12);
    expect(ml.tankCalc?.chemForFinalTankMl).toBeCloseTo(43.68, 9);
    expect(ml.rateBasis).toBe("water");
    expect(ml.chemicalNeededResult?.areaLabel).toBe("87.4 L water");
    expect(ml.canCreateJob).toBe(true);
  });

  it("follows the water, not the area: doubling the target volume on the same area doubles the product", () => {
    const a = planPestJob(SETUP, plan({ ...BOGAERTS, rateValue: "250", rateUnit: "ml_per_1000_L_water" }));
    const b = planPestJob(SETUP, plan({ ...BOGAERTS, targetVolumeValue: "10000", rateValue: "250", rateUnit: "ml_per_1000_L_water" }));
    expect(b.chemicalNeededResult!.ml).toBeCloseTo(2 * a.chemicalNeededResult!.ml, 9);
  });

  it("works out full batches and a partial last batch from the water in each", () => {
    const p = planPestJob(SETUP, plan({ ...BOGAERTS, rateValue: "1.25", rateUnit: "L_per_1000_L_water" })); // a decimal rate
    expect(p.plannedWaterL).toBeCloseTo(BOGAERTS_WATER_L, 9);
    expect(p.chemicalNeededResult?.ml).toBeCloseTo(BOGAERTS_WATER_L * 1.25, 9);
    const mix = p.bogaertsMixPlan!;
    expect(mix).toMatchObject({ totalBatchCount: 3, fullBatchCount: 2, isLastFull: false });
    expect(mix.chemPerFullBatchMl).toBeCloseTo(250, 9); // 200 L water × 1.25 ml/L
    expect(mix.finalBatchVolumeL).toBeCloseTo(BOGAERTS_WATER_L - 400, 9);
    expect(mix.chemForFinalBatchMl).toBeCloseTo((BOGAERTS_WATER_L - 400) * 1.25, 9);
    expect(2 * mix.chemPerFullBatchMl + mix.chemForFinalBatchMl).toBeCloseTo(p.chemicalNeededResult!.ml, 9);
  });
});

describe("% v/v of the final mixed volume", () => {
  it("puts p% of the final mix (water + product) in as product, per tank and in total", () => {
    const p = planPestJob(SETUP, plan({ ...BOGAERTS, rateValue: "1", rateUnit: "percent_v_v" }));
    const conc = p.concentrationResult!;
    expect(p.rateBasis).toBe("final_mix");
    expect(conc.totalWaterL).toBeCloseTo(BOGAERTS_WATER_L, 9);
    // Product is 1% of the final volume, not 1% of the water.
    expect(conc.L / conc.totalFinalMixL).toBeCloseTo(0.01, 12);
    expect(conc.totalFinalMixL).toBeCloseTo(BOGAERTS_WATER_L / 0.99, 9);
    expect(conc.ml).toBeCloseTo((BOGAERTS_WATER_L * 1000) / 99, 9);

    const mix = p.bogaertsMixPlan!;
    // A full 200 L-water batch: 2,020.2 ml of product → 202.02 L final mix, 1% product.
    expect(mix.chemPerFullBatchMl).toBeCloseTo(200000 / 99, 9);
    expect(mix.chemPerFullBatchMl / 1000 / (200 + mix.chemPerFullBatchMl / 1000)).toBeCloseTo(0.01, 12);
    // The partial last batch keeps the same 1%.
    const lastFinal = mix.finalBatchVolumeL + mix.chemForFinalBatchMl / 1000;
    expect(mix.chemForFinalBatchMl / 1000 / lastFinal).toBeCloseTo(0.01, 12);
    expect(p.chemicalNeededResult?.areaLabel).toBe(`${Math.round((BOGAERTS_WATER_L / 0.99) * 10) / 10} L final spray volume (${Math.round(BOGAERTS_WATER_L * 10) / 10} L water + product)`);
  });

  it("accepts a decimal % and refuses 100% or more", () => {
    expect(productMlPerLiterWater(0.25, "percent_v_v")).toBeCloseTo(250 / 99.75, 12);
    const ok = planPestJob(SETUP, plan({ ...WANJET, rateValue: "0.25", rateUnit: "percent_v_v" }));
    expect(ok.canCreateJob).toBe(true);
    const tooMuch = planPestJob(SETUP, plan({ ...WANJET, rateValue: "100", rateUnit: "percent_v_v" }));
    expect(tooMuch.chemicalNeededResult).toBeNull();
    expect(tooMuch.canCreateJob).toBe(false);
    expect(tooMuch.createJobBlockedReason).toBe("A % v/v rate must be less than 100.");
  });
});

describe("no amount until the volume is valid", () => {
  it("Wanjet without a speed: no planned water, no product, and the job can't be created", () => {
    const p = planPestJob(SETUP, plan({ ...WANJET, spraySpeed: "", rateValue: "500", rateUnit: "ml_per_1000_L_water" }));
    expect(p.plannedWaterL).toBeNull();
    expect(p.chemicalNeededResult).toBeNull();
    expect(p.tankCalc).toBeNull();
    expect(p.canCreateJob).toBe(false);
    expect(p.createJobBlockedReason).toMatch(/^Choose a speed and nozzles open in Sprayer Details .*mL \/ 1,000 L water rate is applied to it\.$/);
  });

  it("Bogaerts without a target volume, or over rows with no size", () => {
    const noVolume = planPestJob(SETUP, plan({ ...BOGAERTS, targetVolumeValue: "", rateValue: "1", rateUnit: "percent_v_v" }));
    expect(noVolume.chemicalNeededResult).toBeNull();
    expect(noVolume.createJobBlockedReason).toBe("Enter a Target Spray Volume greater than 0 in Bogaerts Qii-Jet Setup.");
    const noArea = planPestJob(SETUP, plan({ ...BOGAERTS, selectedGroupIds: ["group-3"], rateValue: "1", rateUnit: "percent_v_v" }));
    expect(noArea.chemicalNeededResult).toBeNull();
    expect(noArea.canCreateJob).toBe(false);
    expect(noArea.createJobBlockedReason).toMatch(/^Enter a Target Spray Volume \(and give the rows sizes\)/);
  });

  it("a drench has no planned water, so a concentration rate is refused rather than read as an area rate", () => {
    const p = planPestJob(SETUP, plan({ applicationType: "drench", selectedGroupIds: ["group-1"], rateValue: "500", rateUnit: "ml_per_1000_L_water" }));
    expect(p.chemicalNeededResult).toBeNull();
    expect(p.perValveBreakdown).toEqual([]);
    expect(p.canCreateJob).toBe(false);
    expect(p.createJobBlockedReason).toBe("mL / 1,000 L water needs a spray job's planned water volume. Choose a per-acre or per-hectare rate for a drench.");
  });

  it("keeps the existing rule that the rate itself is optional", () => {
    const p = planPestJob(SETUP, plan({ ...WANJET, spraySpeed: "", rateValue: "", rateUnit: "percent_v_v" }));
    expect(p.canCreateJob).toBe(true);
    expect(p.chemicalNeededResult).toBeNull();
  });
});

describe("the saved job", () => {
  it("records the rate as entered, the product for Pest Log and inventory, and the volumes it came from", () => {
    const input = plan({ ...BOGAERTS, rateValue: "0.5", rateUnit: "percent_v_v" });
    const body = buildPestJobBody(input, planPestJob(SETUP, input));
    expect(body.chemical_snapshot).toMatchObject({ rate_value: "0.5", rate_unit: "percent_v_v" });
    const calc = body.calculation_snapshot as Record<string, number | string | boolean>;
    const water = BOGAERTS_WATER_L;
    const productMl = (water * 1000 * 0.005) / 0.995;
    expect(calc).toMatchObject({ rate_value: 0.5, rate_unit: "percent_v_v", rate_basis: "final_mix", tank_count: 3, is_last_full: false });
    expect(calc.total_chemical_ml as number).toBeCloseTo(productMl, 9);
    expect(calc.total_water_l as number).toBeCloseTo(water, 9);
    expect(calc.total_volume_l as number).toBeCloseTo(water, 9); // still the planned water, as Pest Log reads it
    expect(calc.total_final_mix_l as number).toBeCloseTo(water + productMl / 1000, 9);
    expect(calc.tank_volume_l).toBe(200);
    expect(calc.chem_per_full_tank_ml as number).toBeCloseTo((200 * 1000 * 0.005) / 0.995, 9);
  });

  it.each([
    ["mL / 1,000 L water", { ...WANJET, rateValue: "500", rateUnit: "ml_per_1000_L_water" as const }],
    ["L / 1,000 L water", { ...BOGAERTS, rateValue: "1.25", rateUnit: "L_per_1000_L_water" as const }],
    ["% v/v", { ...BOGAERTS, rateValue: "0.75", rateUnit: "percent_v_v" as const }]
  ])("%s: reopening keeps the unit and saving unchanged gives the identical job", (_name, over) => {
    const input = plan(over);
    const body = buildPestJobBody(input, planPestJob(SETUP, input));
    const reopened = planInputFromJob(body as unknown as SavedPestJob, NOW);
    expect(reopened.rateUnit).toBe(over.rateUnit);
    expect(reopened.rateValue).toBe(over.rateValue);
    expect(buildPestJobBody(reopened, planPestJob(SETUP, reopened))).toEqual(body);
  });

  it("an area-rate job saves exactly the keys it always has", () => {
    const input = plan({ ...WANJET, rateValue: "800", rateUnit: "ml_per_acre" });
    const calc = buildPestJobBody(input, planPestJob(SETUP, input)).calculation_snapshot;
    for (const key of ["rate_basis", "total_water_l", "total_final_mix_l"]) expect(calc).not.toHaveProperty(key);
  });
});
