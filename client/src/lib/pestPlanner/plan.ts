// Pest Planner calculations, shared by the desktop Pest Planner and the
// compact iOS planner so both save exactly the same job for the same plan.
// Moved unchanged from pages/PestPlannerPage.tsx; the jobs desktop saves are
// pinned by pages/__tests__/PestPlannerPage.plans.regression.test.tsx.
//
// planPestJob() is the one place a plan is worked out: target area (by
// phase/group or by feed valve), product needed, per-valve drench amounts,
// the Wanjet spray run and tank mix, the Bogaerts spray volume and batch
// plan, whether the job can be created (and why not), and the exact
// POST/PUT /api/pest/todos body. The unit conversions themselves live in
// utils/pestChemicalCalc.ts.

import {
  computeChemicalMl,
  computeChemicalNeeded,
  computeChemicalNeededForWater,
  computeMixPlan,
  computeSprayVolumeLPerAcre,
  CONCENTRATION_RATE_OPTIONS,
  convertTargetVolumeToLPerAcre,
  DRY_RATE_OPTIONS,
  isConcentrationRateUnit,
  isDryChemical,
  LIQUID_RATE_OPTIONS,
  RATE_UNIT_LABELS,
  rateBasisFor,
  type AreaRateUnit,
  type ChemicalNeededResult,
  type ConcentrationProductResult,
  type MixPlan,
  type RateBasis,
  type RateOption,
  type RateUnit,
  type TargetVolumeUnit
} from "../../utils/pestChemicalCalc";

// ---------------------------------------------------------------------------
// Setup data (what the planner loads)
// ---------------------------------------------------------------------------

export type SetupGroup = { id: string; type: string; name: string; status: string };

export type SetupRow = {
  id: string;
  group_id: string;
  row_number?: number;
  width_meters: number | null;
  length_meters: number | null;
};

export type FeedValve = { id: string; name: string };
export type RowValveLink = { id: string; valve_id: string; row_id: string };

export type SprayerTank = { id: string; name: string; volume_liters: number };

export type Sprayer = {
  id: string;
  name: string;
  nozzle_count: number;
  nozzle_volume_l_per_min: number;
  nozzle_psi: number;
  speed_m_per_min: number | null;
  min_speed_m_per_min: number | null;
  max_speed_m_per_min: number | null;
  speed_step_m_per_min: number | null;
  has_tank: boolean;
  tank_volume_liters: number | null;
  tank_id: string | null;
  tank: SprayerTank | null;
};

export type Tank = { id: string; name: string; volume_liters: number; active: boolean };

export type SprayMethod = "wanjet" | "bogaerts";
export type MixingMethod = "tote" | "robot";
export type BatchSizePreset = "1000" | "600" | "300" | "custom";
export type TargetMode = "phase" | "valve";
export type ApplicationType = "drench" | "spray";

export type BogaertsRobot = { id: string; name: string; tank_volume_liters: number; active: boolean };

export type BogaertsNozzleType = { id: string; name: string; color: string | null; spray_tip_code: string | null; active: boolean };

export type CalibrationPoint = { psi: number; avg_ml_per_min: number };

export type ChemicalType = "fungicide" | "insecticide" | "herbicide" | "pesticide";

export type Chemical = {
  id: string;
  name: string;
  active: boolean;
  inventory_qty: number;
  inventory_unit: string;
  pest_target: string;
  notes: string | null;
  rei?: string | null;
  phi: string | null;
  chemical_group: string | null;
  chemical_type: ChemicalType | null;
  active_ingredients: string | null;
  registration_number: string | null;
  label_pdf_path: string | null;
  /** Present for chemicals linked to the catalog (0185): whether its product may be used. */
  eligibility?: ChemicalEligibility;
};

/** A linked chemical's regulatory eligibility, from the server (0185). */
export type ChemicalEligibility = {
  status: "eligible" | "commercially_discontinued" | "ineligible" | "unknown" | "unlinked" | string;
  allowed: boolean;
  reason: string | null;
  country: string | null;
};

export type PlannerSetup = {
  groups: SetupGroup[];
  rows: SetupRow[];
  rowValves: RowValveLink[];
  feedValves: FeedValve[];
  sprayers: Sprayer[];
  tanks: Tank[];
  chemicals: Chemical[];
  /** Calibration points per sprayer id. */
  sprayerCalibrations: Record<string, CalibrationPoint[]>;
  bogaertsRobots: BogaertsRobot[];
  bogaertsNozzleTypes: BogaertsNozzleType[];
};

/** GET /api/pest/calibrations rows → calibration points per sprayer. */
export function calibrationsBySprayer(rows: Array<{ sprayer_id: string; psi: number; avg_ml_per_min: number }>): Record<string, CalibrationPoint[]> {
  const bySprayerId: Record<string, CalibrationPoint[]> = {};
  for (const row of rows) {
    if (!bySprayerId[row.sprayer_id]) bySprayerId[row.sprayer_id] = [];
    bySprayerId[row.sprayer_id].push({ psi: row.psi, avg_ml_per_min: row.avg_ml_per_min });
  }
  return bySprayerId;
}

// ---------------------------------------------------------------------------
// The plan the operator enters (every form field, as entered)
// ---------------------------------------------------------------------------

export type PlanInput = {
  applicationType: ApplicationType | "";
  /** YYYY-MM-DD. */
  applicationDate: string;
  chemicalId: string;
  rateValue: string;
  rateUnit: RateUnit;
  targetMode: TargetMode;
  selectedGroupIds: string[];
  selectedValveIds: string[];
  sprayMethod: SprayMethod;
  // Wanjet
  sprayerId: string;
  nozzlesOpen: string;
  spraySpeed: string;
  selectedPsi: string;
  // Bogaerts Qii-Jet
  targetVolumeValue: string;
  targetVolumeUnit: TargetVolumeUnit;
  activeNozzles: string;
  nozzleTypeId: string;
  pressurePsi: string;
  mixingMethod: MixingMethod;
  batchSizePreset: BatchSizePreset;
  customBatchSizeL: string;
  selectedRobotIds: string[];
  instructions: string;
};

/** Today in local time, YYYY-MM-DD (the planner's default application date). */
export function todayLocalIso(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** The desktop planner's starting values. */
export function emptyPlanInput(now = new Date()): PlanInput {
  return {
    applicationType: "",
    applicationDate: todayLocalIso(now),
    chemicalId: "",
    rateValue: "",
    rateUnit: "ml_per_acre",
    targetMode: "phase",
    selectedGroupIds: [],
    selectedValveIds: [],
    sprayMethod: "wanjet",
    sprayerId: "",
    nozzlesOpen: "",
    spraySpeed: "",
    selectedPsi: "",
    targetVolumeValue: "",
    targetVolumeUnit: "L_per_acre",
    activeNozzles: "",
    nozzleTypeId: "",
    pressurePsi: "",
    mixingMethod: "tote",
    batchSizePreset: "600",
    customBatchSizeL: "",
    selectedRobotIds: [],
    instructions: ""
  };
}

// ---------------------------------------------------------------------------
// Small helpers (unchanged from the desktop page)
// ---------------------------------------------------------------------------

export const PSI_OPTIONS: number[] = [];
for (let p = 40; p <= 1000; p += 5) PSI_OPTIONS.push(p);

export function formatHoursMinutes(hours: number): string {
  const totalMinutes = Math.round(hours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h > 0 && m > 0) return `${h} hr ${m} min`;
  if (h > 0) return `${h} hr`;
  return `${m} min`;
}

/** "1,010.1 L": up to 2 decimals, so a small amount of product or excess still shows. */
export function litresText(l: number): string {
  return `${l.toLocaleString("en-US", { maximumFractionDigits: 2 })} L`;
}

export function rowAreaM2(row: SetupRow): number {
  return (row.width_meters ?? 0) * (row.length_meters ?? 0);
}

export function interpolateFlowPerNozzle(psi: number, points: CalibrationPoint[]): number | null {
  if (points.length === 0) return null;
  const sorted = [...points].sort((a, b) => a.psi - b.psi);
  if (psi <= sorted[0].psi) return sorted[0].avg_ml_per_min / 1000;
  if (psi >= sorted[sorted.length - 1].psi) return sorted[sorted.length - 1].avg_ml_per_min / 1000;
  const exact = sorted.find((p) => p.psi === psi);
  if (exact) return exact.avg_ml_per_min / 1000;
  const lower = sorted.filter((p) => p.psi < psi).pop()!;
  const upper = sorted.find((p) => p.psi > psi)!;
  const t = (psi - lower.psi) / (upper.psi - lower.psi);
  return (lower.avg_ml_per_min + t * (upper.avg_ml_per_min - lower.avg_ml_per_min)) / 1000;
}

/** Speed options from the sprayer's min/max/step range, or its single legacy speed. */
export function speedOptionsFor(sprayer: Sprayer | null): number[] {
  if (!sprayer) return [];
  const { min_speed_m_per_min: min, max_speed_m_per_min: max, speed_step_m_per_min: step, speed_m_per_min: legacy } = sprayer;
  if (min != null && max != null && min < max) {
    const inc = step != null && step > 0 ? step : 1;
    const opts: number[] = [];
    for (let v = min; v <= max + 1e-9; v += inc) {
      opts.push(Math.round(v * 1000) / 1000);
    }
    return opts;
  }
  if (legacy != null && legacy > 0) return [legacy];
  return [];
}

/** Products that can be planned: active, in stock and allowed (0185), by name. */
export function availableChemicalsFor(chemicals: Chemical[]): Chemical[] {
  return chemicals
    .filter((c) => c.active && c.inventory_qty > 0 && c.eligibility?.allowed !== false)
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/** Active chemicals left out because their catalog product isn't allowed, with the reason. */
export function heldChemicalsFor(chemicals: Chemical[]): Chemical[] {
  return chemicals
    .filter((c) => c.active && c.eligibility?.allowed === false)
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/** A dry product takes a weight rate and a liquid one a volume rate; otherwise the unit stays. */
export function rateUnitForChemical(previous: RateUnit, chemical: Chemical | null): RateUnit {
  if (!chemical) return previous;
  const dry = isDryChemical(chemical.inventory_unit);
  const prevIsDry = previous.startsWith("g_") || previous.startsWith("kg_");
  if (dry && !prevIsDry) return "g_per_acre";
  if (!dry && prevIsDry) return "ml_per_acre";
  return previous;
}

/**
 * The rate units for a product: weight rates for a dry one; for a liquid one
 * the per-area rates plus the concentration rates (per 1,000 L water, % v/v).
 * A concentration rate needs a spray job's planned water, so on a drench it
 * is listed but disabled (still shown if it was already chosen, never
 * silently swapped for an area rate with the same number).
 */
export function rateOptionsFor(chemical: Chemical | null, applicationType: ApplicationType | "" = ""): RateOption[] {
  if (chemical && isDryChemical(chemical.inventory_unit)) return DRY_RATE_OPTIONS;
  const drench = applicationType === "drench";
  return [
    ...LIQUID_RATE_OPTIONS,
    ...CONCENTRATION_RATE_OPTIONS.map((o) => (drench ? { ...o, label: `${o.label} (spray only)`, disabled: true } : o))
  ];
}

/** What the chosen rate is applied to, in words, for the form and the review. */
export function rateBasisHint(rateUnit: RateUnit): string | null {
  const basis = rateBasisFor(rateUnit);
  if (basis === "water") return "Applied to the planned water volume: the spray volume, and the water in each tank or batch.";
  if (basis === "final_mix") {
    return "Product as a % of the final mixed volume (water + product). The planned spray, tank and batch volumes are water, so the product is added on top of them.";
  }
  return null;
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

export type ValveBreakdown = { valveId: string; valveName: string; hasRows: boolean; m2: number; ml: number };

export type SprayCalc = {
  sprayTimeMinutes: number;
  sprayTimeHours: number;
  totalFlowLPerMin: number;
  totalVolumeL: number;
  flowPerNozzle: number;
  usingCalibration: boolean;
  psiOutOfRange: boolean;
};

export type TankCalc = {
  tankCount: number;
  chemPerLiterMl: number;
  chemPerFullTankMl: number;
  finalTankVolumeL: number;
  chemForFinalTankMl: number;
  isLastFull: boolean;
};

/**
 * One kind of tank or batch a concentration-rate job mixes (the full ones, or
 * the partial last one), with its planned water, product and estimated final
 * mix shown separately. Planned water keeps its meaning: it is the water put
 * in, never resized to fit the tank.
 */
export type MixVolumes = {
  kind: "full" | "partial";
  /** How many of these are mixed (1 for the partial last one). */
  count: number;
  waterL: number;
  productMl: number;
  /** Estimated: planned water plus the product's own volume (1 mL of product = 1 mL of mix). */
  finalMixL: number;
  /** How far the estimated final mix goes over the configured tank capacity; null when it fits or none is configured. */
  overCapacityL: number | null;
};

export type PestPlan = {
  rowsByGroupId: Record<string, SetupRow[]>;
  areaByGroupId: Record<string, number>;
  valveTargetRows: SetupRow[];
  totalM2: number;
  /** The linear distance the sprayer travels: every row's length in the target. */
  totalRowLengthMeters: number;
  groupsWithNoDimensions: SetupGroup[];
  selectedGroupNames: string[];
  selectedValveNames: string[];
  valveIdsWithRows: Set<string>;
  chemicalNeededResult: ChemicalNeededResult | null;
  /** What the rate is applied to: area, planned water, or the final mixed volume (% v/v). */
  rateBasis: RateBasis;
  /** A spray job's planned water (Wanjet spray volume or Bogaerts total solution); null when not yet known. */
  plannedWaterL: number | null;
  /** Set for a concentration rate once the planned water volume is known. */
  concentrationResult: ConcentrationProductResult | null;
  perValveBreakdown: ValveBreakdown[];
  selectedSprayer: Sprayer | null;
  speedOptions: number[];
  effectiveTankVolume: number | null;
  effectiveTankName: string | null;
  nozzlesOpenNum: number;
  nozzlesOpenError: string | null;
  sprayCalc: SprayCalc | null;
  tankCalc: TankCalc | null;
  selectedNozzleType: BogaertsNozzleType | null;
  activeNozzlesNum: number;
  targetVolumeLPerAcre: number | null;
  totalSolutionL: number | null;
  resolvedBatchSizeL: number;
  bogaertsMixPlan: MixPlan | null;
  selectedRobots: BogaertsRobot[];
  totalOnboardCapacityL: number;
  /**
   * The physical capacity configured for what each tank/batch is mixed in:
   * the Wanjet sprayer's built-in or linked tank, or for a Bogaerts robot mix
   * the selected robots' onboard tanks. Null when none is configured (a tote
   * mix, or a robot mix with no robots chosen). Never the planned water.
   */
  tankCapacityL: number | null;
  /** Concentration rates only: water, product and estimated final mix for the full and partial tanks/batches. Empty otherwise. */
  mixVolumes: MixVolumes[];
  /** Concentration rates only: set when an estimated final mix exceeds tankCapacityL. A warning; it never blocks saving. */
  capacityWarning: string | null;
  bogaertsInputsValid: boolean;
  availableChemicals: Chemical[];
  selectedChemical: Chemical | null;
  hasTargetArea: boolean;
  /** Type and area are chosen, so the create step can be shown. */
  showCreateJobCard: boolean;
  canCreateJob: boolean;
  /** The single unmet condition once a product is chosen; null when none (or no product yet). */
  createJobBlockedReason: string | null;
};

export function planPestJob(setup: PlannerSetup, input: PlanInput): PestPlan {
  const { groups, rows, rowValves, feedValves, sprayers, tanks, chemicals, sprayerCalibrations, bogaertsRobots, bogaertsNozzleTypes } = setup;
  const {
    applicationType, applicationDate, chemicalId, rateValue, rateUnit, targetMode, selectedGroupIds, selectedValveIds,
    sprayMethod, sprayerId, nozzlesOpen, spraySpeed, selectedPsi, targetVolumeValue, targetVolumeUnit, activeNozzles,
    nozzleTypeId, pressurePsi, mixingMethod, batchSizePreset, customBatchSizeL, selectedRobotIds
  } = input;

  // ── Area derivations
  const rowsByGroupId: Record<string, SetupRow[]> = {};
  for (const row of rows) {
    if (!rowsByGroupId[row.group_id]) rowsByGroupId[row.group_id] = [];
    rowsByGroupId[row.group_id].push(row);
  }

  const rowById: Record<string, SetupRow> = {};
  for (const row of rows) rowById[row.id] = row;

  const areaByGroupId: Record<string, number> = {};
  for (const id of selectedGroupIds) {
    const groupRows = rowsByGroupId[id] ?? [];
    areaByGroupId[id] = groupRows.reduce((sum, r) => sum + rowAreaM2(r), 0);
  }

  // Rows linked to the currently selected valves (valve mode).
  const valveTargetRows = (() => {
    if (targetMode !== "valve" || selectedValveIds.length === 0) return [];
    const valveSet = new Set(selectedValveIds);
    return rowValves
      .filter((rv) => valveSet.has(rv.valve_id))
      .map((rv) => rowById[rv.row_id])
      .filter((r): r is SetupRow => r !== undefined);
  })();

  const totalM2 =
    targetMode === "valve"
      ? valveTargetRows.reduce((sum, r) => sum + rowAreaM2(r), 0)
      : Object.values(areaByGroupId).reduce((sum, a) => sum + a, 0);

  // Sum of length_meters across every row in every selected group/valve.
  // This is the actual linear distance the sprayer travels.
  const totalRowLengthMeters = (() => {
    if (targetMode === "valve") {
      return valveTargetRows.reduce((sum, r) => sum + (r.length_meters ?? 0), 0);
    }
    let total = 0;
    for (const id of selectedGroupIds) {
      for (const row of rowsByGroupId[id] ?? []) {
        total += row.length_meters ?? 0;
      }
    }
    return total;
  })();

  const groupsWithNoDimensions = selectedGroupIds
    .map((id) => groups.find((g) => g.id === id))
    .filter((g): g is SetupGroup => g !== undefined && areaByGroupId[g.id] === 0);

  const selectedGroupNames = selectedGroupIds.map((id) => groups.find((g) => g.id === id)?.name ?? "").filter(Boolean);
  const selectedValveNames = selectedValveIds.map((id) => feedValves.find((v) => v.id === id)?.name ?? "").filter(Boolean);
  const valveIdsWithRows = new Set(rowValves.map((rv) => rv.valve_id));

  // ── Sprayer derivations
  const selectedSprayer = sprayers.find((s) => s.id === sprayerId) ?? null;
  const speedOptions = speedOptionsFor(selectedSprayer);

  // Effective tank volume: built-in on sprayer, or a linked standalone tank.
  const effectiveTankVolume = (() => {
    if (!selectedSprayer) return null;
    if (selectedSprayer.has_tank && selectedSprayer.tank_volume_liters != null) {
      return selectedSprayer.tank_volume_liters;
    }
    // prefer the joined tank object returned by the API; fall back to tanks list
    const linkedTank = selectedSprayer.tank ?? tanks.find((t) => t.id === selectedSprayer.tank_id);
    return linkedTank?.volume_liters ?? null;
  })();

  const effectiveTankName = (() => {
    if (!selectedSprayer) return null;
    if (selectedSprayer.has_tank) return "Built-in tank";
    const linkedTank = selectedSprayer.tank ?? tanks.find((t) => t.id === selectedSprayer.tank_id);
    return linkedTank?.name ?? null;
  })();

  const nozzlesOpenNum = (() => {
    const n = Number(nozzlesOpen);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 0;
  })();

  const nozzlesOpenError = (() => {
    if (!selectedSprayer || !nozzlesOpen) return null;
    const n = Number(nozzlesOpen);
    if (!Number.isInteger(n) || n < 1) return "Nozzles open must be 1 or greater.";
    if (n > selectedSprayer.nozzle_count) return `Cannot exceed sprayer nozzle count (${selectedSprayer.nozzle_count}).`;
    return null;
  })();

  // Spray run calculations — only valid when sprayer + nozzles are set
  // and row lengths are known. Null when any input is missing/invalid.
  const sprayCalc: SprayCalc | null = (() => {
    if (!selectedSprayer || nozzlesOpenNum < 1 || nozzlesOpenError) return null;
    if (totalRowLengthMeters <= 0) return null;

    const speed = Number(spraySpeed);
    if (!Number.isFinite(speed) || speed <= 0) return null;

    const psiNum = Number(selectedPsi);
    const calibPoints = sprayerCalibrations[selectedSprayer.id] ?? [];
    const calibFlow = Number.isFinite(psiNum) && psiNum > 0 ? interpolateFlowPerNozzle(psiNum, calibPoints) : null;

    const flowPerNozzle = calibFlow ?? selectedSprayer.nozzle_volume_l_per_min;
    const usingCalibration = calibFlow !== null;

    const sortedCalib = [...calibPoints].sort((a, b) => a.psi - b.psi);
    const psiOutOfRange =
      usingCalibration && sortedCalib.length > 0 && (psiNum < sortedCalib[0].psi || psiNum > sortedCalib[sortedCalib.length - 1].psi);

    const sprayTimeMinutes = totalRowLengthMeters / speed;
    const totalFlowLPerMin = flowPerNozzle * nozzlesOpenNum;
    const totalVolumeL = sprayTimeMinutes * totalFlowLPerMin;

    return {
      sprayTimeMinutes,
      sprayTimeHours: sprayTimeMinutes / 60,
      totalFlowLPerMin,
      totalVolumeL,
      flowPerNozzle,
      usingCalibration,
      psiOutOfRange
    };
  })();

  // ── Bogaerts Qii-Jet derivations
  const selectedNozzleType = bogaertsNozzleTypes.find((n) => n.id === nozzleTypeId) ?? null;

  const activeNozzlesNum = (() => {
    const n = Number(activeNozzles);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 0;
  })();

  // Target Spray Volume can be entered as L/acre or imp gal/acre; normalized
  // to L/acre once here so every downstream calc only reasons in liters.
  const targetVolumeLPerAcre = (() => {
    const raw = Number(targetVolumeValue);
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return convertTargetVolumeToLPerAcre(raw, targetVolumeUnit);
  })();

  // SPRAY VOLUME — independent of the product rate; area x target L/acre only.
  const totalSolutionL = targetVolumeLPerAcre != null ? computeSprayVolumeLPerAcre(totalM2, targetVolumeLPerAcre) : null;

  // ── Application rate calculation
  // An area rate gives the product from the target area. A concentration
  // rate (per 1,000 L water, % v/v) gives it from the spray job's planned
  // water, so it waits for that volume (Wanjet spray run, Bogaerts target
  // volume x area) and stays null until the volume is valid.
  const concentrationUnit = isConcentrationRateUnit(rateUnit) ? rateUnit : null;
  const rateBasis = rateBasisFor(rateUnit);
  const plannedWaterL =
    applicationType !== "spray" ? null : sprayMethod === "wanjet" ? sprayCalc?.totalVolumeL ?? null : totalSolutionL;
  const concentrationResult =
    concentrationUnit && applicationType === "spray"
      ? computeChemicalNeededForWater(plannedWaterL, Number(rateValue), concentrationUnit)
      : null;
  const chemicalNeededResult: ChemicalNeededResult | null = concentrationUnit
    ? concentrationResult
    : computeChemicalNeeded(totalM2, Number(rateValue), rateUnit);

  const perValveBreakdown: ValveBreakdown[] = (() => {
    if (targetMode !== "valve" || selectedValveIds.length === 0) return [];
    if (!chemicalNeededResult || concentrationUnit) return [];
    const rate = Number(rateValue);
    if (!Number.isFinite(rate) || rate <= 0) return [];

    return selectedValveIds.map((valveId) => {
      const valve = feedValves.find((v) => v.id === valveId);
      const valveName = valve?.name ?? "Unknown";
      const linkedLinks = rowValves.filter((rv) => rv.valve_id === valveId);
      const valveRows = linkedLinks.map((rv) => rowById[rv.row_id]).filter((r): r is SetupRow => r !== undefined);

      if (valveRows.length === 0) {
        return { valveId, valveName, hasRows: false, m2: 0, ml: 0 };
      }
      const m2 = valveRows.reduce((sum, r) => sum + rowAreaM2(r), 0);
      const ml = computeChemicalMl(m2, rate, rateUnit as AreaRateUnit);
      return { valveId, valveName, hasRows: true, m2, ml };
    });
  })();

  const tankCalc: TankCalc | null = (() => {
    if (!sprayCalc || !effectiveTankVolume || !chemicalNeededResult) return null;
    const plan = computeMixPlan(sprayCalc.totalVolumeL, chemicalNeededResult.ml, effectiveTankVolume);
    if (!plan) return null;
    return {
      tankCount: plan.totalBatchCount,
      chemPerLiterMl: plan.chemPerLiterMl,
      chemPerFullTankMl: plan.chemPerFullBatchMl,
      finalTankVolumeL: plan.finalBatchVolumeL,
      chemForFinalTankMl: plan.chemForFinalBatchMl,
      isLastFull: plan.isLastFull
    };
  })();

  const resolvedBatchSizeL = (() => {
    if (batchSizePreset === "custom") {
      const n = Number(customBatchSizeL);
      return Number.isFinite(n) && n > 0 ? n : 0;
    }
    return Number(batchSizePreset);
  })();

  // MIXING — divides the two independent totals above into batches.
  const bogaertsMixPlan = (() => {
    if (!chemicalNeededResult || totalSolutionL == null || totalSolutionL <= 0) return null;
    if (resolvedBatchSizeL <= 0) return null;
    return computeMixPlan(totalSolutionL, chemicalNeededResult.ml, resolvedBatchSizeL);
  })();

  const selectedRobots = bogaertsRobots.filter((r) => selectedRobotIds.includes(r.id));
  const totalOnboardCapacityL = selectedRobots.reduce((sum, r) => sum + r.tank_volume_liters, 0);

  // ── Tank capacity (concentration rates)
  // Each tank/batch takes its planned water plus the product, so the estimated
  // final mix is shown on its own and compared with the configured physical
  // capacity: a warning only. The water, the rate and saving are unchanged.
  const isWanjetSprayJob = applicationType === "spray" && sprayMethod === "wanjet";
  const isBogaertsSprayJob = applicationType === "spray" && sprayMethod === "bogaerts";
  const tankCapacityL = isWanjetSprayJob
    ? effectiveTankVolume
    : isBogaertsSprayJob && mixingMethod === "robot" && selectedRobots.length > 0
      ? totalOnboardCapacityL
      : null;
  const tankCapacityName = isWanjetSprayJob
    ? `${effectiveTankName ?? "tank"} (${litresText(effectiveTankVolume ?? 0)})`
    : `${litresText(totalOnboardCapacityL)} onboard capacity of ${selectedRobots.length === 1 ? "the robot" : "the robots"}`;

  const mixVolumes: MixVolumes[] = (() => {
    if (!concentrationResult) return [];
    const parts: Array<{ count: number; waterL: number; productMl: number; partial: boolean }> = [];
    if (isWanjetSprayJob && tankCalc && effectiveTankVolume) {
      const full = tankCalc.isLastFull ? tankCalc.tankCount : tankCalc.tankCount - 1;
      parts.push({ count: full, waterL: effectiveTankVolume, productMl: tankCalc.chemPerFullTankMl, partial: false });
      if (!tankCalc.isLastFull) parts.push({ count: 1, waterL: tankCalc.finalTankVolumeL, productMl: tankCalc.chemForFinalTankMl, partial: true });
    } else if (isBogaertsSprayJob && bogaertsMixPlan) {
      parts.push({ count: bogaertsMixPlan.fullBatchCount, waterL: resolvedBatchSizeL, productMl: bogaertsMixPlan.chemPerFullBatchMl, partial: false });
      if (!bogaertsMixPlan.isLastFull) {
        parts.push({ count: 1, waterL: bogaertsMixPlan.finalBatchVolumeL, productMl: bogaertsMixPlan.chemForFinalBatchMl, partial: true });
      }
    }
    return parts
      .filter((p) => p.count > 0)
      .map((p) => {
        const finalMixL = p.waterL + p.productMl / 1000;
        const over = tankCapacityL != null && tankCapacityL > 0 ? finalMixL - tankCapacityL : 0;
        return {
          kind: p.partial ? "partial" : "full",
          count: p.count,
          waterL: p.waterL,
          productMl: p.productMl,
          finalMixL,
          overCapacityL: over > 1e-6 ? over : null
        };
      });
  })();

  const capacityWarning = (() => {
    const over = mixVolumes.filter((m) => m.overCapacityL != null);
    if (over.length === 0 || tankCapacityL == null) return null;
    const noun = isWanjetSprayJob ? "tank" : "batch";
    const which = (m: MixVolumes) =>
      m.kind === "partial"
        ? mixVolumes.length === 1 ? `The ${noun}` : `The last ${noun}`
        : m.count === 1 ? `The full ${noun}` : `Each full ${noun}`;
    const lines = over.map(
      (m) =>
        `${which(m)}: about ${litresText(m.finalMixL)} of final mix (${litresText(m.waterL)} water + ${litresText(m.productMl / 1000)} product), ` +
        `${litresText(m.overCapacityL ?? 0)} more than the ${tankCapacityName}.`
    );
    return `Over tank capacity. ${lines.join(" ")} The planned water and rate are unchanged; make sure it fits before mixing.`;
  })();

  // Nozzle type is deliberately NOT required: it feeds no calculation and is
  // recorded for the robot operator's reference only.
  const bogaertsInputsValid =
    targetVolumeLPerAcre != null && targetVolumeLPerAcre > 0 &&
    Number.isInteger(activeNozzlesNum) && activeNozzlesNum >= 1 &&
    Number.isFinite(Number(pressurePsi)) && Number(pressurePsi) > 0 &&
    resolvedBatchSizeL > 0;

  // ── Chemical derivations
  const availableChemicals = availableChemicalsFor(chemicals);
  const selectedChemical = availableChemicals.find((c) => c.id === chemicalId) ?? null;

  const hasTargetArea = targetMode === "valve" ? selectedValveIds.length > 0 : selectedGroupIds.length > 0;
  const showCreateJobCard = applicationType !== "" && hasTargetArea;

  // A concentration rate needs what it is applied to: a spray job, and once
  // a rate is entered, a valid planned water volume. Without it the job
  // would save a rate but no product amount for Pest Log or inventory.
  // (The existing checks are unchanged; an area rate adds none of these.)
  const concentrationRateProblem = (() => {
    if (!concentrationUnit) return null;
    const label = RATE_UNIT_LABELS[concentrationUnit];
    if (applicationType === "drench") {
      return `${label} needs a spray job's planned water volume. Choose a per-acre or per-hectare rate for a drench.`;
    }
    if (applicationType !== "spray" || rateValue.trim() === "") return null;
    const rate = Number(rateValue);
    if (!Number.isFinite(rate) || rate <= 0) return null;
    if (concentrationUnit === "percent_v_v" && rate >= 100) return "A % v/v rate must be less than 100.";
    if (plannedWaterL == null || !(plannedWaterL > 0)) {
      return sprayMethod === "wanjet"
        ? `Choose a speed and nozzles open in Sprayer Details (and give the rows lengths) so the planned water volume can be worked out: the ${label} rate is applied to it.`
        : `Enter a Target Spray Volume (and give the rows sizes) so the planned water volume can be worked out: the ${label} rate is applied to it.`;
    }
    return null;
  })();

  const canCreateJob =
    showCreateJobCard &&
    chemicalId !== "" &&
    applicationDate !== "" &&
    (applicationType === "drench" ||
      (sprayMethod === "wanjet" && selectedSprayer !== null) ||
      (sprayMethod === "bogaerts" && bogaertsInputsValid)) &&
    concentrationRateProblem === null;

  const createJobBlockedReason = (() => {
    if (!showCreateJobCard || canCreateJob || chemicalId === "") return null;
    if (applicationDate === "") return "Set an application date in Application Details.";
    if (applicationType === "spray" && sprayMethod === "wanjet" && !selectedSprayer) {
      return "Select a sprayer in Sprayer Details.";
    }
    if (applicationType === "spray" && sprayMethod === "bogaerts") {
      if (targetVolumeLPerAcre == null || targetVolumeLPerAcre <= 0) {
        return "Enter a Target Spray Volume greater than 0 in Bogaerts Qii-Jet Setup.";
      }
      if (!Number.isInteger(activeNozzlesNum) || activeNozzlesNum < 1) {
        return "Enter Active Nozzles (1 or more) in Bogaerts Qii-Jet Setup.";
      }
      if (!Number.isFinite(Number(pressurePsi)) || Number(pressurePsi) <= 0) {
        return "Enter a Pressure (PSI) greater than 0 in Bogaerts Qii-Jet Setup.";
      }
      if (resolvedBatchSizeL <= 0) return "Choose a batch size in Mixing.";
    }
    return concentrationRateProblem;
  })();

  return {
    rowsByGroupId, areaByGroupId, valveTargetRows, totalM2, totalRowLengthMeters, groupsWithNoDimensions,
    selectedGroupNames, selectedValveNames, valveIdsWithRows, chemicalNeededResult, rateBasis, plannedWaterL,
    concentrationResult, perValveBreakdown,
    selectedSprayer, speedOptions, effectiveTankVolume, effectiveTankName, nozzlesOpenNum, nozzlesOpenError,
    sprayCalc, tankCalc, selectedNozzleType, activeNozzlesNum, targetVolumeLPerAcre, totalSolutionL,
    resolvedBatchSizeL, bogaertsMixPlan, selectedRobots, totalOnboardCapacityL, tankCapacityL, mixVolumes, capacityWarning,
    bogaertsInputsValid, availableChemicals, selectedChemical, hasTargetArea, showCreateJobCard, canCreateJob, createJobBlockedReason
  };
}

// ---------------------------------------------------------------------------
// The job body (POST /api/pest/todos, and PUT /api/pest/todos/:id to edit)
// ---------------------------------------------------------------------------

export type PestJobBody = {
  type: ApplicationType | "";
  application_date: string | null;
  chemical_id: string | null;
  chemical_snapshot: Record<string, unknown>;
  target_snapshot: Record<string, unknown>;
  sprayer_snapshot: Record<string, unknown>;
  tank_snapshot: Record<string, unknown>;
  calculation_snapshot: Record<string, unknown>;
  progress_snapshot: Record<string, unknown> | null;
  instructions: string | null;
};

/** The job a plan saves, exactly as desktop has always sent it. */
export function buildPestJobBody(input: PlanInput, plan: PestPlan): PestJobBody {
  const {
    applicationType, applicationDate, chemicalId, rateValue, rateUnit, targetMode, selectedGroupIds, selectedValveIds,
    sprayMethod, spraySpeed, selectedPsi, targetVolumeValue, targetVolumeUnit, nozzleTypeId, pressurePsi, mixingMethod,
    selectedRobotIds, instructions
  } = input;
  const {
    selectedChemical, selectedValveNames, selectedGroupNames, totalM2, totalRowLengthMeters, selectedSprayer, nozzlesOpenNum,
    sprayCalc, selectedNozzleType, activeNozzlesNum, targetVolumeLPerAcre, selectedRobots, effectiveTankVolume,
    effectiveTankName, resolvedBatchSizeL, totalOnboardCapacityL, chemicalNeededResult, tankCalc, totalSolutionL,
    bogaertsMixPlan, perValveBreakdown, concentrationResult
  } = plan;

  const chemical_snapshot = selectedChemical
    ? {
        id: selectedChemical.id,
        name: selectedChemical.name,
        chemical_type: selectedChemical.chemical_type,
        phi: selectedChemical.phi,
        chemical_group: selectedChemical.chemical_group,
        rate_value: rateValue || null,
        rate_unit: rateUnit
      }
    : {};

  const target_snapshot =
    targetMode === "valve"
      ? {
          target_mode: "valve",
          valve_ids: selectedValveIds,
          valve_names: selectedValveNames,
          total_m2: totalM2,
          total_row_length_meters: totalRowLengthMeters
        }
      : {
          target_mode: "phase",
          group_ids: selectedGroupIds,
          group_names: selectedGroupNames,
          total_m2: totalM2,
          total_row_length_meters: totalRowLengthMeters
        };

  const isBogaertsSpray = applicationType === "spray" && sprayMethod === "bogaerts";
  const isWanjetSpray = applicationType === "spray" && sprayMethod === "wanjet";

  const sprayer_snapshot =
    isWanjetSpray && selectedSprayer
      ? {
          method: "wanjet",
          id: selectedSprayer.id,
          name: selectedSprayer.name,
          nozzle_count: selectedSprayer.nozzle_count,
          nozzle_volume_l_per_min: selectedSprayer.nozzle_volume_l_per_min,
          nozzle_psi: selectedSprayer.nozzle_psi,
          speed_m_per_min: Number(spraySpeed) || null,
          nozzles_open: nozzlesOpenNum,
          selected_psi: Number(selectedPsi) || null,
          flow_per_nozzle_l_per_min: sprayCalc?.flowPerNozzle ?? selectedSprayer.nozzle_volume_l_per_min
        }
      : isBogaertsSpray
        ? {
            method: "bogaerts",
            nozzle_type_id: nozzleTypeId || null,
            nozzle_type_name: selectedNozzleType?.name ?? null,
            active_nozzles: activeNozzlesNum,
            pressure_psi: Number(pressurePsi) || null,
            // What the operator entered, plus the normalized L/acre the calculation used.
            target_volume_value: Number(targetVolumeValue) || null,
            target_volume_unit: targetVolumeUnit,
            target_volume_l_per_acre: targetVolumeLPerAcre,
            robot_ids: selectedRobotIds,
            robot_names: selectedRobots.map((r) => r.name)
          }
        : {};

  const tank_snapshot =
    isWanjetSpray && effectiveTankVolume != null
      ? {
          name: effectiveTankName ?? "Tank",
          volume_liters: effectiveTankVolume,
          is_builtin: selectedSprayer?.has_tank ?? false
        }
      : isBogaertsSpray
        ? {
            mixing_method: mixingMethod,
            batch_size_l: resolvedBatchSizeL || null,
            robots_in_use: selectedRobotIds.length,
            total_onboard_capacity_l: selectedRobots.length > 0 ? totalOnboardCapacityL : null
          }
        : {};

  const calc_base = chemicalNeededResult
    ? {
        total_chemical_ml: chemicalNeededResult.ml,
        total_chemical_l: chemicalNeededResult.L,
        rate_value: rateValue ? Number(rateValue) : null,
        rate_unit: rateUnit,
        area_label: chemicalNeededResult.areaLabel,
        // Concentration rates only (an area-rate job saves exactly what it
        // always has): what the rate was applied to and the volumes used.
        // total_volume_l and the tank/batch volumes stay planned water.
        ...(concentrationResult
          ? {
              rate_basis: concentrationResult.basis,
              total_water_l: concentrationResult.totalWaterL,
              total_final_mix_l: concentrationResult.totalFinalMixL
            }
          : {})
      }
    : {};

  const calculation_snapshot =
    isWanjetSpray && sprayCalc
      ? {
          ...calc_base,
          type: "spray",
          method: "wanjet",
          total_volume_l: sprayCalc.totalVolumeL,
          spray_time_minutes: sprayCalc.sprayTimeMinutes,
          spray_time_hours: sprayCalc.sprayTimeHours,
          total_flow_l_per_min: sprayCalc.totalFlowLPerMin,
          tank_volume_l: effectiveTankVolume,
          tank_count: tankCalc?.tankCount ?? null,
          chem_per_liter_ml: tankCalc?.chemPerLiterMl ?? null,
          chem_per_full_tank_ml: tankCalc?.chemPerFullTankMl ?? null,
          final_tank_volume_l: tankCalc?.finalTankVolumeL ?? null,
          chem_for_final_tank_ml: tankCalc?.chemForFinalTankMl ?? null,
          is_last_full: tankCalc?.isLastFull ?? null
        }
      : isBogaertsSpray
        ? {
            ...calc_base,
            type: "spray",
            method: "bogaerts",
            target_volume_value: Number(targetVolumeValue) || null,
            target_volume_unit: targetVolumeUnit,
            target_volume_l_per_acre: targetVolumeLPerAcre,
            // The generic batch-plan fields (pest_control_todos.calculation_snapshot).
            total_volume_l: totalSolutionL,
            tank_volume_l: resolvedBatchSizeL || null,
            tank_count: bogaertsMixPlan?.totalBatchCount ?? null,
            chem_per_liter_ml: bogaertsMixPlan?.chemPerLiterMl ?? null,
            chem_per_full_tank_ml: bogaertsMixPlan?.chemPerFullBatchMl ?? null,
            final_tank_volume_l: bogaertsMixPlan?.finalBatchVolumeL ?? null,
            chem_for_final_tank_ml: bogaertsMixPlan?.chemForFinalBatchMl ?? null,
            is_last_full: bogaertsMixPlan?.isLastFull ?? null
          }
        : { ...calc_base, type: applicationType };

  // Valve drench: the progress snapshot is pre-built so Pest Log can show
  // per-valve cards without a greenhouse-setup lookup.
  const progress_snapshot =
    applicationType === "drench" && targetMode === "valve" && chemicalNeededResult && perValveBreakdown.length > 0
      ? {
          type: "valve_drench",
          valves: perValveBreakdown.map((v) => ({
            valveId: v.valveId,
            valveName: v.valveName,
            areaM2: v.m2,
            productAmount: v.ml,
            productUnit: chemicalNeededResult.unit,
            completed: false,
            completedAt: null
          }))
        }
      : null;

  return {
    type: applicationType,
    application_date: applicationDate || null,
    chemical_id: chemicalId || null,
    chemical_snapshot,
    target_snapshot,
    sprayer_snapshot,
    tank_snapshot,
    calculation_snapshot,
    progress_snapshot,
    instructions: instructions.trim() || null
  };
}

// ---------------------------------------------------------------------------
// Editing: a saved job back to the plan that made it
// ---------------------------------------------------------------------------

export type SavedPestJob = {
  type: ApplicationType;
  application_date: string | null;
  chemical_id: string | null;
  chemical_snapshot: Record<string, unknown> | null;
  target_snapshot: Record<string, unknown> | null;
  sprayer_snapshot: Record<string, unknown> | null;
  tank_snapshot: Record<string, unknown> | null;
  instructions: string | null;
};

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/**
 * The form values that produced a saved job, read from what the job
 * recorded, so an edit starts from the plan as it was saved. Inputs the job
 * didn't record keep the planner's defaults.
 */
export function planInputFromJob(job: SavedPestJob, now = new Date()): PlanInput {
  const base = emptyPlanInput(now);
  const chem = job.chemical_snapshot ?? {};
  const target = job.target_snapshot ?? {};
  const sprayer = job.sprayer_snapshot ?? {};
  const tank = job.tank_snapshot ?? {};
  const batch = tank.batch_size_l;
  const preset = (["1000", "600", "300"] as const).find((p) => Number(p) === Number(batch));
  const bogaerts = sprayer.method === "bogaerts";

  return {
    ...base,
    applicationType: job.type,
    applicationDate: job.application_date ?? "",
    chemicalId: job.chemical_id ?? "",
    rateValue: str(chem.rate_value),
    rateUnit: (typeof chem.rate_unit === "string" ? chem.rate_unit : base.rateUnit) as RateUnit,
    targetMode: target.target_mode === "valve" ? "valve" : "phase",
    selectedGroupIds: target.target_mode === "valve" ? [] : ids(target.group_ids),
    selectedValveIds: target.target_mode === "valve" ? ids(target.valve_ids) : [],
    sprayMethod: bogaerts ? "bogaerts" : "wanjet",
    sprayerId: sprayer.method === "wanjet" ? str(sprayer.id) : "",
    nozzlesOpen: sprayer.method === "wanjet" ? str(sprayer.nozzles_open) : "",
    spraySpeed: sprayer.method === "wanjet" ? str(sprayer.speed_m_per_min) : "",
    selectedPsi: sprayer.method === "wanjet" ? str(sprayer.selected_psi) : "",
    targetVolumeValue: bogaerts ? str(sprayer.target_volume_value) : "",
    targetVolumeUnit: (bogaerts && sprayer.target_volume_unit === "imp_gal_per_acre" ? "imp_gal_per_acre" : "L_per_acre") as TargetVolumeUnit,
    activeNozzles: bogaerts ? str(sprayer.active_nozzles) : "",
    nozzleTypeId: bogaerts ? str(sprayer.nozzle_type_id) : "",
    pressurePsi: bogaerts ? str(sprayer.pressure_psi) : "",
    mixingMethod: tank.mixing_method === "robot" ? "robot" : "tote",
    batchSizePreset: bogaerts ? (batch == null ? base.batchSizePreset : preset ?? "custom") : base.batchSizePreset,
    customBatchSizeL: bogaerts && batch != null && !preset ? str(batch) : "",
    selectedRobotIds: bogaerts ? ids(sprayer.robot_ids) : [],
    instructions: job.instructions ?? ""
  };
}
