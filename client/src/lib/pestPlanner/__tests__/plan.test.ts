import { describe, expect, it } from "vitest";
import {
  buildPestJobBody,
  calibrationsBySprayer,
  emptyPlanInput,
  planInputFromJob,
  planPestJob,
  rateUnitForChemical,
  todayLocalIso,
  type PlanInput,
  type PlannerSetup,
  type SavedPestJob
} from "../plan";
import { CALIBRATIONS, CHEMICALS, FEED_VALVES, GROUPS, NOZZLE_TYPES, ROBOTS, ROWS, ROW_VALVES, SPRAYERS, TANKS } from "./plannerFixtures";

// The shared Pest Planner calculation, called as the iOS planner calls it.
// The desktop page's saved jobs are pinned separately in
// pages/__tests__/PestPlannerPage.plans.regression.test.tsx.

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
const plan = (over: Partial<PlanInput>): PlanInput => ({ ...emptyPlanInput(NOW), applicationDate: "2026-11-26", chemicalId: "chem-liquid", ...over });

const PLANS: Record<string, PlanInput> = {
  "drench by phase": plan({ applicationType: "drench", rateValue: "250", rateUnit: "ml_per_hectare", selectedGroupIds: ["group-1", "group-2", "group-3"], instructions: "Close vents first." }),
  "drench by valve": plan({ applicationType: "drench", rateValue: "1.5", rateUnit: "L_per_acre", targetMode: "valve", selectedValveIds: ["valve-a", "valve-b"] }),
  "Wanjet, linked tank, calibrated PSI": plan({
    applicationType: "spray", rateValue: "800", selectedGroupIds: ["group-1", "group-2"], sprayerId: "sprayer-linked",
    spraySpeed: "25", nozzlesOpen: "6", selectedPsi: "125"
  }),
  "Wanjet, built-in tank, by valve": plan({
    applicationType: "spray", rateValue: "2", rateUnit: "L_per_hectare", targetMode: "valve", selectedValveIds: ["valve-b"],
    sprayerId: "sprayer-builtin", spraySpeed: "20", nozzlesOpen: "4"
  }),
  "Bogaerts robot mix, custom batch, dry product": plan({
    applicationType: "spray", chemicalId: "chem-dry", rateValue: "300", rateUnit: "g_per_hectare", selectedGroupIds: ["group-1"],
    sprayMethod: "bogaerts", targetVolumeValue: "90", activeNozzles: "12", nozzleTypeId: "nozzle-1", pressurePsi: "110",
    mixingMethod: "robot", batchSizePreset: "custom", customBatchSizeL: "250", selectedRobotIds: ["robot-a", "robot-b"]
  }),
  "Bogaerts tote mix, preset batch, imp gal": plan({
    applicationType: "spray", rateValue: "900", rateUnit: "ml_per_hectare", selectedGroupIds: ["group-1", "group-2"],
    sprayMethod: "bogaerts", targetVolumeValue: "250", targetVolumeUnit: "imp_gal_per_acre", activeNozzles: "14", pressurePsi: "120"
  })
};

describe("planPestJob", () => {
  it("works out area, product and spray run as desktop does", () => {
    const result = planPestJob(SETUP, PLANS["Wanjet, linked tank, calibrated PSI"]);
    expect(result.totalM2).toBe(520); // 2×100 + 2×100 + 1.5×80
    expect(result.totalRowLengthMeters).toBe(280);
    expect(result.sprayCalc?.flowPerNozzle).toBeCloseTo(1.3); // halfway between 1.1 and 1.5 L/min
    expect(result.sprayCalc?.usingCalibration).toBe(true);
    expect(result.sprayCalc?.sprayTimeMinutes).toBeCloseTo(11.2); // 280 m ÷ 25 m/min
    expect(result.effectiveTankVolume).toBe(1000);
    expect(result.canCreateJob).toBe(true);
  });

  it("names the one thing blocking a job", () => {
    const spray = planPestJob(SETUP, plan({ applicationType: "spray", selectedGroupIds: ["group-1"] }));
    expect(spray.canCreateJob).toBe(false);
    expect(spray.createJobBlockedReason).toBe("Select a sprayer in Sprayer Details.");
    const bogaerts = planPestJob(SETUP, plan({ applicationType: "spray", selectedGroupIds: ["group-1"], sprayMethod: "bogaerts", targetVolumeValue: "90" }));
    expect(bogaerts.createJobBlockedReason).toBe("Enter Active Nozzles (1 or more) in Bogaerts Qii-Jet Setup.");
    expect(planPestJob(SETUP, plan({ applicationType: "drench", selectedGroupIds: [] })).showCreateJobCard).toBe(false);
  });

  it("only plans with active, in-stock products, and switches the rate unit for a dry one", () => {
    expect(planPestJob(SETUP, plan({})).availableChemicals.map((c) => c.id)).toEqual(["chem-dry", "chem-liquid"]);
    const dry = CHEMICALS.find((c) => c.id === "chem-dry") as never;
    expect(rateUnitForChemical("ml_per_acre", dry)).toBe("g_per_acre");
    expect(rateUnitForChemical("kg_per_hectare", dry)).toBe("kg_per_hectare");
  });

  it("defaults the date to today in local time, not UTC", () => {
    expect(todayLocalIso(new Date(2026, 10, 26, 23, 30))).toBe("2026-11-26");
  });
});

describe("editing: a saved job back to its plan", () => {
  it.each(Object.entries(PLANS))("%s: reopening and saving unchanged gives the identical job", (_name, input) => {
    const body = buildPestJobBody(input, planPestJob(SETUP, input));
    const reopened = planInputFromJob(body as unknown as SavedPestJob, NOW);
    expect(buildPestJobBody(reopened, planPestJob(SETUP, reopened))).toEqual(body);
  });

  it("keeps the planner's defaults for anything an older job didn't record", () => {
    const reopened = planInputFromJob(
      { type: "drench", application_date: null, chemical_id: null, chemical_snapshot: null, target_snapshot: null, sprayer_snapshot: null, tank_snapshot: null, instructions: null },
      NOW
    );
    expect(reopened).toEqual({ ...emptyPlanInput(NOW), applicationType: "drench", applicationDate: "" });
  });
});
