import multer from "multer";
import { Router } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requirePermission, requireAnyPermission } from "../middleware/requirePermission";
import { resolveActor } from "./foodSafety/services/actorIdentity";
import { requireOrgAdmin } from "./ipm";
import { planFromTodo, summarizeMixes, type MixChemicalLine, type MixInput, type RowInput } from "../utils/pestMixSummary";

type SprayerPayload = {
  name: string;
  nozzle_count: number;
  nozzle_volume_l_per_min: number;
  nozzle_psi: number;
  min_speed_m_per_min: number | null;
  max_speed_m_per_min: number | null;
  speed_step_m_per_min: number | null;
  has_tank: boolean;
  tank_volume_liters: number | null;
  tank_id: string | null;
};

function parseRequiredName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) {
    throw new Error("name is required");
  }
  return name;
}

function parsePositiveInteger(value: unknown, fieldName: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${fieldName} must be 1 or greater`);
  }
  return parsed;
}

function parseNonNegativeNumber(value: unknown, fieldName: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${fieldName} must be 0 or greater`);
  }
  return parsed;
}

function parseOptionalNonNegativeNumber(value: unknown, fieldName: string): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${fieldName} must be 0 or greater`);
  }
  return parsed;
}

function validateSprayerPayload(input: unknown): SprayerPayload {
  if (!input || typeof input !== "object") {
    throw new Error("Invalid request body");
  }

  const body = input as Record<string, unknown>;

  const min_speed = parseOptionalNonNegativeNumber(body.min_speed_m_per_min, "min_speed_m_per_min");
  const max_speed = parseOptionalNonNegativeNumber(body.max_speed_m_per_min, "max_speed_m_per_min");
  const speed_step = parseOptionalNonNegativeNumber(body.speed_step_m_per_min, "speed_step_m_per_min");

  if (min_speed !== null && max_speed !== null && min_speed >= max_speed) {
    throw new Error("min_speed_m_per_min must be less than max_speed_m_per_min");
  }
  if (speed_step !== null && speed_step === 0) {
    throw new Error("speed_step_m_per_min must be greater than 0");
  }

  const has_tank = body.has_tank === true;

  let tank_volume_liters: number | null = null;
  if (has_tank && body.tank_volume_liters != null && body.tank_volume_liters !== "") {
    const vol = typeof body.tank_volume_liters === "number" ? body.tank_volume_liters : Number(body.tank_volume_liters);
    if (!Number.isFinite(vol) || vol <= 0) {
      throw new Error("tank_volume_liters must be greater than 0");
    }
    tank_volume_liters = vol;
  }

  const tank_id = !has_tank && typeof body.tank_id === "string" && body.tank_id ? body.tank_id : null;

  return {
    name: parseRequiredName(body.name),
    nozzle_count: parsePositiveInteger(body.nozzle_count, "nozzle_count"),
    nozzle_volume_l_per_min: parseNonNegativeNumber(
      body.nozzle_volume_l_per_min,
      "nozzle_volume_l_per_min"
    ),
    nozzle_psi: parseNonNegativeNumber(body.nozzle_psi, "nozzle_psi"),
    min_speed_m_per_min: min_speed,
    max_speed_m_per_min: max_speed,
    speed_step_m_per_min: speed_step,
    has_tank,
    tank_volume_liters,
    tank_id
  };
}

// ── Snapshot sanitisers (M3) ─────────────────────────────────────────────────
// Pick only the known top-level keys from each snapshot blob so that arbitrary
// client-supplied fields are never persisted.

const CHEMICAL_SNAP_KEYS = ["id", "name", "chemical_type", "phi", "chemical_group", "rate_value", "rate_unit"] as const;
const TARGET_SNAP_KEYS = ["target_mode", "valve_ids", "valve_names", "group_ids", "group_names", "total_m2", "total_row_length_meters"] as const;
// "method" distinguishes Wanjet vs Bogaerts equipment; the rest of the Wanjet
// keys (nozzle_count..flow_per_nozzle_l_per_min) are unchanged, and the
// Bogaerts keys (nozzle_type_id..robot_names) are additive — a Wanjet
// snapshot simply never sets them.
// pressure_bar / target_volume_l_per_ha are legacy Bogaerts keys (robot is
// now calibrated/operated in PSI and L/acre); kept in the allow-list only so
// GET responses for older rows already containing them round-trip through
// any future write path unchanged — new saves never populate them.
// target_volume_value/target_volume_unit record exactly what the operator
// entered (L/acre or imp_gal_per_acre — Imperial gallons, confirmed from the
// robot's own display); target_volume_l_per_acre is always the
// normalized-to-liters figure actually used in the calculation.
const SPRAYER_SNAP_KEYS = [
  "method",
  "id", "name", "nozzle_count", "nozzle_volume_l_per_min", "nozzle_psi", "speed_m_per_min", "nozzles_open", "selected_psi", "flow_per_nozzle_l_per_min",
  "nozzle_type_id", "nozzle_type_name", "active_nozzles", "pressure_psi", "target_volume_l_per_acre", "robot_ids", "robot_names",
  "target_volume_value", "target_volume_unit",
  "pressure_bar", "target_volume_l_per_ha"
] as const;
// Wanjet keys (name/volume_liters/is_builtin) describe a single physical
// tank; Bogaerts keys describe the job-level mixing choice instead (there is
// no single "tank" concept — see mixing_method/batch_size_l).
const TANK_SNAP_KEYS = [
  "name", "volume_liters", "is_builtin",
  "mixing_method", "batch_size_l", "robots_in_use", "total_onboard_capacity_l"
] as const;
const CALC_SNAP_KEYS = [
  "type", "method", "total_chemical_ml", "total_chemical_l", "rate_value", "rate_unit",
  "area_label", "total_volume_l", "spray_time_minutes", "spray_time_hours",
  "total_flow_l_per_min", "tank_volume_l", "tank_count", "chem_per_liter_ml",
  "chem_per_full_tank_ml", "final_tank_volume_l", "chem_for_final_tank_ml", "is_last_full",
  "target_volume_l_per_acre", "target_volume_l_per_ha", "target_volume_value", "target_volume_unit",
  // Concentration rates (ml_per_1000_L_water, L_per_1000_L_water, percent_v_v):
  // rate_basis is "water" or "final_mix"; total_water_l is the planned water
  // the rate was applied to and total_final_mix_l that water plus product.
  "rate_basis", "total_water_l", "total_final_mix_l"
] as const;

function pickSnapshotKeys<K extends string>(raw: unknown, keys: readonly K[]): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const k of keys) {
    if (k in obj) result[k] = obj[k];
  }
  return result;
}

// ── Progress snapshot validator (M4) ─────────────────────────────────────────

function validateProgressSnapshot(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("progress_snapshot must be an object");
  }
  const snap = raw as Record<string, unknown>;

  // Valve-drench shape
  if (snap.type === "valve_drench") {
    if (!Array.isArray(snap.valves)) throw new Error("progress_snapshot.valves must be an array");
    for (const valve of snap.valves) {
      if (!valve || typeof valve !== "object" || Array.isArray(valve)) throw new Error("Each valve must be an object");
      const v = valve as Record<string, unknown>;
      if (typeof v.valveId !== "string" || !v.valveId) throw new Error("valve.valveId must be a non-empty string");
      if (typeof v.valveName !== "string") throw new Error("valve.valveName must be a string");
      if (typeof v.areaM2 !== "number") throw new Error("valve.areaM2 must be a number");
      if (typeof v.productAmount !== "number") throw new Error("valve.productAmount must be a number");
      if (typeof v.productUnit !== "string" || !v.productUnit) throw new Error("valve.productUnit must be a non-empty string");
      if (typeof v.completed !== "boolean") throw new Error("valve.completed must be a boolean");
      if (v.completedAt !== null && typeof v.completedAt !== "string") throw new Error("valve.completedAt must be a string or null");
    }
    return { type: "valve_drench", valves: snap.valves };
  }

  // Phase-based shape
  if (!Array.isArray(snap.phases)) {
    throw new Error("progress_snapshot.phases must be an array");
  }
  for (const phase of snap.phases) {
    if (!phase || typeof phase !== "object" || Array.isArray(phase)) {
      throw new Error("Each phase must be an object");
    }
    const p = phase as Record<string, unknown>;
    if (typeof p.phaseId !== "string" || !p.phaseId) throw new Error("phase.phaseId must be a non-empty string");
    if (typeof p.phaseName !== "string") throw new Error("phase.phaseName must be a string");
    if (typeof p.completed !== "boolean") throw new Error("phase.completed must be a boolean");
    if (!Array.isArray(p.rows)) throw new Error("phase.rows must be an array");
    for (const row of p.rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw new Error("Each row must be an object");
      }
      const r = row as Record<string, unknown>;
      if (typeof r.rowId !== "string" || !r.rowId) throw new Error("row.rowId must be a non-empty string");
      if (typeof r.rowNumber !== "number") throw new Error("row.rowNumber must be a number");
      if (typeof r.completed !== "boolean") throw new Error("row.completed must be a boolean");
      // Tanks that sprayed this row (a row started on one tank and finished
      // on the next lists both).
      if (r.mixNumbers !== undefined && r.mixNumbers !== null) {
        if (!Array.isArray(r.mixNumbers) || !r.mixNumbers.every((x) => Number.isInteger(x) && (x as number) > 0)) {
          throw new Error("row.mixNumbers must be an array of mix numbers");
        }
      }
    }
  }
  const result: Record<string, unknown> = { phases: snap.phases };
  if ("mixes" in snap) result.mixes = snap.mixes;
  if ("activeMixNumber" in snap) result.activeMixNumber = snap.activeMixNumber;
  return result;
}

const pestControlRouter = Router();

// Reads needed by both desktop and mobile pest log.
// mobile:pest lets field operators load their assigned jobs and chemical info.
const canMobileView = requireAnyPermission(["mobile:pest", "pest:view", "pest:edit"]);

// Progress saves and job completion — the core mobile pest log writes.
const canMobileWrite = requireAnyPermission(["mobile:pest", "pest:edit"]);

// Desktop-only setup and management: creating/updating/deleting sprayers,
// chemicals, tanks, todos, calibrations, labels, and restocks.
const canEdit = requirePermission("pest:edit");

// ── Sprayers ──────────────────────────────────────────────────────────────────

pestControlRouter.get("/pest/sprayers", canMobileView, async (req, res) => {
  const organizationId = req.organizationId;

  const { data, error } = await supabase
    .from("pest_sprayers")
    .select("*, tank:pest_tanks(id, name, volume_liters)")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true });

  if (error) {
    return sendSafeError(res, 500, "Failed to load sprayers.", "Sprayers fetch error:", error);
  }

  return res.json(data ?? []);
});

pestControlRouter.post("/pest/sprayers", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  let payload: SprayerPayload;

  try {
    payload = validateSprayerPayload(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }

  if (payload.tank_id) {
    const { data: tank } = await supabase
      .from("pest_tanks")
      .select("id")
      .eq("id", payload.tank_id)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (!tank) {
      return res.status(400).json({ message: "Tank not found" });
    }
  }

  const { data, error } = await supabase
    .from("pest_sprayers")
    .insert({ ...payload, organization_id: organizationId })
    .select("*, tank:pest_tanks(id, name, volume_liters)")
    .single();

  if (error) {
    return sendSafeError(res, 500, "Failed to create sprayer.", "Sprayer insert error:", error);
  }

  return res.status(201).json(data);
});

pestControlRouter.put("/pest/sprayers/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;
  let payload: SprayerPayload;

  try {
    payload = validateSprayerPayload(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }

  if (payload.tank_id) {
    const { data: tank } = await supabase
      .from("pest_tanks")
      .select("id")
      .eq("id", payload.tank_id)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (!tank) {
      return res.status(400).json({ message: "Tank not found" });
    }
  }

  const { data, error } = await supabase
    .from("pest_sprayers")
    .update({ ...payload, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", organizationId)
    .select("*, tank:pest_tanks(id, name, volume_liters)")
    .single();

  if (error) {
    return sendSafeError(res, 500, "Failed to update sprayer.", "Sprayer update error:", error);
  }

  return res.json(data);
});

pestControlRouter.delete("/pest/sprayers/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;

  const { error } = await supabase
    .from("pest_sprayers")
    .delete()
    .eq("id", id)
    .eq("organization_id", organizationId);

  if (error) {
    return sendSafeError(res, 500, "Failed to delete sprayer.", "Sprayer delete error:", error);
  }

  return res.status(204).send();
});

// ── Sprayer Calibrations ──────────────────────────────────────────────────────

const VALID_CALIBRATION_PSI = [50, 100, 150, 200] as const;
type CalibrationPsi = (typeof VALID_CALIBRATION_PSI)[number];

interface CalibrationUpsertRow {
  organization_id: string;
  sprayer_id: string;
  psi: CalibrationPsi;
  nozzle_1_ml_per_min: number;
  nozzle_2_ml_per_min: number;
  nozzle_3_ml_per_min: number;
  notes: string | null;
  updated_at: string;
}

pestControlRouter.get("/pest/calibrations", canMobileView, async (req, res) => {
  const organizationId = req.organizationId;

  const { data, error } = await supabase
    .from("pest_sprayer_calibrations")
    .select("*")
    .eq("organization_id", organizationId)
    .order("sprayer_id")
    .order("psi");

  if (error) {
    return sendSafeError(res, 500, "Failed to load calibrations.", "Calibrations fetch:", error);
  }

  return res.json(data ?? []);
});

pestControlRouter.put("/pest/sprayers/:sprayerId/calibration", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const sprayerId = req.params.sprayerId as string;

  const { data: sprayer, error: sprayerError } = await supabase
    .from("pest_sprayers")
    .select("id")
    .eq("id", sprayerId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (sprayerError) {
    return sendSafeError(res, 500, "Failed to verify sprayer.", "Calibration sprayer check:", sprayerError);
  }
  if (!sprayer) {
    return res.status(404).json({ message: "Sprayer not found." });
  }

  const body = req.body as Record<string, unknown>;
  const rawRows = body.rows;
  if (!Array.isArray(rawRows) || rawRows.length !== 4) {
    return res.status(400).json({ message: "All 4 PSI points (50, 100, 150, 200) are required." });
  }

  const globalNotes = typeof body.notes === "string" && body.notes.trim() ? body.notes.trim() : null;
  const upsertRows: CalibrationUpsertRow[] = [];

  for (const row of rawRows) {
    if (!row || typeof row !== "object") {
      return res.status(400).json({ message: "Invalid calibration row." });
    }
    const r = row as Record<string, unknown>;
    const psi = Number(r.psi);

    if (!VALID_CALIBRATION_PSI.includes(psi as CalibrationPsi)) {
      return res.status(400).json({ message: `PSI must be one of 50, 100, 150, 200.` });
    }

    const n1 = Number(r.nozzle_1_ml_per_min);
    const n2 = Number(r.nozzle_2_ml_per_min);
    const n3 = Number(r.nozzle_3_ml_per_min);

    if (!Number.isFinite(n1) || n1 <= 0) {
      return res.status(400).json({ message: `Nozzle 1 at ${psi} PSI must be a positive number.` });
    }
    if (!Number.isFinite(n2) || n2 <= 0) {
      return res.status(400).json({ message: `Nozzle 2 at ${psi} PSI must be a positive number.` });
    }
    if (!Number.isFinite(n3) || n3 <= 0) {
      return res.status(400).json({ message: `Nozzle 3 at ${psi} PSI must be a positive number.` });
    }

    upsertRows.push({
      organization_id: organizationId,
      sprayer_id: sprayerId,
      psi: psi as CalibrationPsi,
      nozzle_1_ml_per_min: n1,
      nozzle_2_ml_per_min: n2,
      nozzle_3_ml_per_min: n3,
      notes: globalNotes,
      updated_at: new Date().toISOString()
    });
  }

  const psiValues = upsertRows.map((r) => r.psi);
  for (const required of VALID_CALIBRATION_PSI) {
    if (!psiValues.includes(required)) {
      return res.status(400).json({ message: `Missing PSI point: ${required}.` });
    }
  }

  const { data, error } = await supabase
    .from("pest_sprayer_calibrations")
    .upsert(upsertRows, { onConflict: "sprayer_id,psi" })
    .select("*")
    .order("psi");

  if (error) {
    return sendSafeError(res, 500, "Failed to save calibration.", "Calibration upsert:", error);
  }

  return res.json(data ?? []);
});

// ── Chemicals ────────────────────────────────────────────────────────────────

const CHEMICAL_TYPES = ["fungicide", "insecticide", "herbicide", "pesticide"] as const;
type ChemicalType = (typeof CHEMICAL_TYPES)[number];

// A chemical's status (active) is never set by create or edit: a new
// chemical starts active, and only deactivate / reactivate change it (0183).
type ChemicalPayload = {
  name: string;
  inventory_qty: number;
  inventory_unit: string;
  pest_target: string;
  notes: string | null;
  phi: string | null;
  // Re-entry interval, free text like phi (e.g. "12 hours"); 0171.
  rei: string | null;
  chemical_group: string | null;
  chemical_type: ChemicalType | null;
  active_ingredients: string | null;
  registration_number: string | null;
};

type ChemicalRestockPayload = {
  amount: number;
  note: string | null;
};

function parseBoolean(value: unknown, fieldName: string): boolean {
  if (value === true || value === false) {
    return value;
  }
  throw new Error(`${fieldName} must be true or false`);
}

function parseOptionalText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = typeof value === "string" ? value.trim() : "";
  return s || null;
}

function validateChemicalPayload(input: unknown): ChemicalPayload {
  if (!input || typeof input !== "object") {
    throw new Error("Invalid request body");
  }

  const body = input as Record<string, unknown>;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) {
    throw new Error("name is required");
  }

  const inventory_qty =
    typeof body.inventory_qty === "number" ? body.inventory_qty : Number(body.inventory_qty);
  if (!Number.isFinite(inventory_qty) || inventory_qty < 0) {
    throw new Error("inventory_qty must be 0 or greater");
  }

  const inventory_unit =
    typeof body.inventory_unit === "string" ? body.inventory_unit.trim() : "";
  if (!inventory_unit) {
    throw new Error("inventory_unit is required");
  }

  const chemical_type_raw = parseOptionalText(body.chemical_type);
  if (
    chemical_type_raw !== null &&
    !CHEMICAL_TYPES.includes(chemical_type_raw as ChemicalType)
  ) {
    throw new Error(
      "chemical_type must be fungicide, insecticide, herbicide, or pesticide"
    );
  }

  if (body.active !== undefined && body.active !== null) parseBoolean(body.active, "active");

  return {
    name,
    inventory_qty,
    inventory_unit,
    pest_target: typeof body.pest_target === "string" ? body.pest_target.trim() : "",
    notes: parseOptionalText(body.notes),
    phi: parseOptionalText(body.phi),
    rei: parseOptionalText(body.rei),
    chemical_group: parseOptionalText(body.chemical_group),
    chemical_type: chemical_type_raw as ChemicalType | null,
    active_ingredients: parseOptionalText(body.active_ingredients),
    registration_number: parseOptionalText(body.registration_number)
  };
}

function validateChemicalRestockPayload(input: unknown): ChemicalRestockPayload {
  if (!input || typeof input !== "object") {
    throw new Error("Invalid request body");
  }

  const body = input as Record<string, unknown>;
  const amount = typeof body.amount === "number" ? body.amount : Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("amount must be greater than 0");
  }

  return {
    amount,
    note: parseOptionalText(body.note)
  };
}

pestControlRouter.get("/pest/chemicals", canMobileView, async (req, res) => {
  const organizationId = req.organizationId;

  const { data, error } = await supabase
    .from("pest_chemicals")
    .select("*")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true });

  if (error) {
    return sendSafeError(
      res,
      500,
      "Failed to load chemicals.",
      "Chemicals fetch error:",
      error
    );
  }

  // Linked chemicals carry their regulatory eligibility (0185); the planners
  // offer only allowed ones.
  const eligibility = await loadChemicalEligibility(organizationId as string);
  return res.json(((data ?? []) as Array<Record<string, unknown>>).map((c) =>
    eligibility[c.id as string] ? { ...c, eligibility: eligibility[c.id as string] } : c));
});

pestControlRouter.post("/pest/chemicals", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  let payload: ChemicalPayload;

  try {
    payload = validateChemicalPayload(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }

  if ((req.body as Record<string, unknown>).active === false) {
    return res.status(400).json({ message: "A new chemical starts active." });
  }

  const { data, error } = await supabase
    .from("pest_chemicals")
    .insert({ ...payload, active: true, organization_id: organizationId })
    .select("*")
    .single();

  if (error) {
    return sendSafeError(
      res,
      500,
      "Failed to create chemical.",
      "Chemical insert error:",
      error
    );
  }

  return res.status(201).json(data);
});

pestControlRouter.put("/pest/chemicals/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;
  let payload: ChemicalPayload;

  try {
    payload = validateChemicalPayload(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }

  const { data: current, error: currentError } = await supabase
    .from("pest_chemicals")
    .select("id, active")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (currentError) {
    return sendSafeError(res, 500, "Failed to update chemical.", "Chemical update fetch error:", currentError);
  }
  if (!current) {
    return res.status(404).json({ message: "Chemical not found" });
  }
  const requestedActive = (req.body as Record<string, unknown>).active;
  if (typeof requestedActive === "boolean" && requestedActive !== current.active) {
    return res.status(400).json({ message: STATUS_CHANGE_MESSAGE });
  }

  const { data, error } = await supabase
    .from("pest_chemicals")
    .update({ ...payload, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", organizationId)
    .select("*")
    .single();

  if (error) {
    const mapped = mixErrorStatus(error);
    if (mapped) return res.status(mapped.status).json({ message: mapped.message });
    return sendSafeError(
      res,
      500,
      "Failed to update chemical.",
      "Chemical update error:",
      error
    );
  }

  return res.json(data);
});

pestControlRouter.post("/pest/chemicals/:id/restock", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;
  let payload: ChemicalRestockPayload;

  try {
    payload = validateChemicalRestockPayload(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }

  const { data: chemical, error: fetchError } = await supabase
    .from("pest_chemicals")
    .select("id, inventory_qty, inventory_unit")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (fetchError) {
    return sendSafeError(
      res,
      500,
      "Failed to restock chemical.",
      "Chemical restock fetch error:",
      fetchError
    );
  }

  if (!chemical) {
    return res.status(404).json({ message: "Chemical not found" });
  }

  const currentInventoryQty = Number(chemical.inventory_qty);
  if (!Number.isFinite(currentInventoryQty) || currentInventoryQty < 0) {
    return res.status(500).json({ message: "Chemical has invalid inventory quantity" });
  }

  const inventory_qty = currentInventoryQty + payload.amount;

  const { data, error } = await supabase
    .from("pest_chemicals")
    .update({ inventory_qty, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", organizationId)
    .select("*")
    .single();

  if (error) {
    return sendSafeError(
      res,
      500,
      "Failed to restock chemical.",
      "Chemical restock update error:",
      error
    );
  }

  return res.json(data);
});

// Chemicals are never deleted (0183): their id stays on spray records, jobs
// and mixes. Kept so an older page that still offers Delete gets a clear answer.
pestControlRouter.delete("/pest/chemicals/:id", canEdit, (_req, res) => {
  return res.status(409).json({ message: "Chemicals can't be deleted. Deactivate it instead." });
});

const STATUS_CHANGE_MESSAGE = "Use Deactivate or Reactivate to change a chemical's status.";

function parseStatusReason(body: unknown): string {
  const reason = typeof (body as { reason?: unknown } | null)?.reason === "string"
    ? ((body as { reason: string }).reason).trim()
    : "";
  if (reason.length < 3) throw new Error("Give a reason (at least 3 characters).");
  if (reason.length > 500) throw new Error("The reason can be at most 500 characters.");
  return reason;
}

async function setChemicalActive(req: import("express").Request, res: import("express").Response, active: boolean) {
  const organizationId = req.organizationId;
  const userId = req.userId;
  let reason: string;
  try {
    reason = parseStatusReason(req.body);
  } catch (error) {
    return res.status(400).json({ message: error instanceof Error ? error.message : "Invalid request body" });
  }
  if (!userId) {
    return res.status(401).json({ message: "Sign in again to continue." });
  }

  let actorName = "Unknown";
  try {
    actorName = (await resolveActor(userId)).name;
  } catch {
    // The history keeps the user id; the name is only for display.
  }

  const { data, error } = await supabase.rpc("pest_chemical_set_active", {
    p_org: organizationId,
    p_chemical: req.params.id,
    p_active: active,
    p_reason: reason,
    p_user: userId,
    p_actor_name: actorName
  });
  if (error) {
    const mapped = mixErrorStatus(error);
    if (mapped) return res.status(mapped.status).json({ message: mapped.message });
    if ((error as { code?: string }).code === "22P02") return res.status(404).json({ message: "Chemical not found" });
    return sendSafeError(res, 500, active ? "Failed to reactivate chemical." : "Failed to deactivate chemical.",
      "Chemical status change error:", error);
  }
  return res.json(data);
}

// POST /api/pest/chemicals/:id/deactivate  { reason }
pestControlRouter.post("/pest/chemicals/:id/deactivate", canEdit, (req, res) => setChemicalActive(req, res, false));

// POST /api/pest/chemicals/:id/reactivate  { reason }
pestControlRouter.post("/pest/chemicals/:id/reactivate", canEdit, (req, res) => setChemicalActive(req, res, true));

// GET /api/pest/chemicals/:id/status-history — newest first
pestControlRouter.get("/pest/chemicals/:id/status-history", canMobileView, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;
  const { data, error } = await supabase
    .from("pest_chemical_status_events")
    .select("id, action, reason, actor_name, created_at")
    .eq("organization_id", organizationId)
    .eq("chemical_id", id)
    .order("seq", { ascending: false });
  if (error) {
    if ((error as { code?: string }).code === "22P02") return res.json([]);
    return sendSafeError(res, 500, "Failed to load the chemical's history.", "Chemical status history error:", error);
  }
  return res.json(data ?? []);
});

// ── Chemical label PDF ────────────────────────────────────────────────────────

const CHEMICAL_LABELS_BUCKET = "pest-chemical-labels";

const labelUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter(_req, file, cb) {
    if (file.mimetype === "application/pdf") {
      cb(null, true);
    } else {
      cb(new Error("Only PDF files are accepted"));
    }
  }
});

// POST /api/pest/chemicals/:id/label
// canEdit checked before multer so we avoid parsing the upload for unauthorized users.
pestControlRouter.post(
  "/pest/chemicals/:id/label",
  canEdit,
  labelUpload.single("label"),
  async (req, res) => {
    const organizationId = req.organizationId;
    const { id } = req.params;

    if (!req.file) {
      return res.status(400).json({ message: "No file provided" });
    }

    // Verify ownership and fetch existing path
    const { data: chemical, error: fetchError } = await supabase
      .from("pest_chemicals")
      .select("id, label_pdf_path")
      .eq("id", id)
      .eq("organization_id", organizationId)
      .single();

    if (fetchError || !chemical) {
      return res.status(404).json({ message: "Chemical not found" });
    }

    // Remove previous label file if one exists
    if (chemical.label_pdf_path) {
      await supabase.storage
        .from(CHEMICAL_LABELS_BUCKET)
        .remove([chemical.label_pdf_path]);
    }

    const safeName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
    const storagePath = `${organizationId}/${id}/${Date.now()}_${safeName}`;

    const { error: uploadError } = await supabase.storage
      .from(CHEMICAL_LABELS_BUCKET)
      .upload(storagePath, req.file.buffer, {
        contentType: "application/pdf",
        upsert: false
      });

    if (uploadError) {
      return sendSafeError(
        res,
        500,
        "Failed to upload label.",
        "Label upload error:",
        uploadError
      );
    }

    const { error: updateError } = await supabase
      .from("pest_chemicals")
      .update({ label_pdf_path: storagePath, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("organization_id", organizationId);

    if (updateError) {
      return sendSafeError(
        res,
        500,
        "Failed to save label path.",
        "Label path update error:",
        updateError
      );
    }

    return res.json({ label_pdf_path: storagePath });
  }
);

// GET /api/pest/chemicals/:id/label-url  — returns a 1-hour signed URL
pestControlRouter.get("/pest/chemicals/:id/label-url", canMobileView, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;

  const { data: chemical, error } = await supabase
    .from("pest_chemicals")
    .select("label_pdf_path")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .single();

  if (error || !chemical) {
    return res.status(404).json({ message: "Chemical not found" });
  }

  if (!chemical.label_pdf_path) {
    return res.status(404).json({ message: "No label uploaded" });
  }

  const { data: signed, error: signError } = await supabase.storage
    .from(CHEMICAL_LABELS_BUCKET)
    .createSignedUrl(chemical.label_pdf_path, 3600);

  if (signError || !signed) {
    return sendSafeError(
      res,
      500,
      "Failed to generate label URL.",
      "Signed URL error:",
      signError
    );
  }

  return res.json({ url: signed.signedUrl });
});

// DELETE /api/pest/chemicals/:id/label
pestControlRouter.delete("/pest/chemicals/:id/label", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;

  const { data: chemical, error } = await supabase
    .from("pest_chemicals")
    .select("label_pdf_path")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .single();

  if (error || !chemical) {
    return res.status(404).json({ message: "Chemical not found" });
  }

  if (!chemical.label_pdf_path) {
    return res.status(200).json({ ok: true });
  }

  const { error: removeError } = await supabase.storage
    .from(CHEMICAL_LABELS_BUCKET)
    .remove([chemical.label_pdf_path]);

  if (removeError) {
    return sendSafeError(
      res,
      500,
      "Failed to delete label.",
      "Label delete error:",
      removeError
    );
  }

  const { error: updateError } = await supabase
    .from("pest_chemicals")
    .update({ label_pdf_path: null, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", organizationId);

  if (updateError) {
    return sendSafeError(
      res,
      500,
      "Failed to clear label path.",
      "Label path clear error:",
      updateError
    );
  }

  return res.status(204).send();
});

// ── Tanks ─────────────────────────────────────────────────────────────────────

type TankPayload = {
  name: string;
  volume_liters: number;
  active: boolean;
};

function validateTankPayload(input: unknown): TankPayload {
  if (!input || typeof input !== "object") throw new Error("Invalid request body");
  const body = input as Record<string, unknown>;

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) throw new Error("name is required");

  const volume_liters = typeof body.volume_liters === "number" ? body.volume_liters : Number(body.volume_liters);
  if (!Number.isFinite(volume_liters) || volume_liters <= 0) {
    throw new Error("volume_liters must be greater than 0");
  }

  const active = body.active === undefined ? true : parseBoolean(body.active, "active");

  return { name, volume_liters, active };
}

pestControlRouter.get("/pest/tanks", canMobileView, async (req, res) => {
  const organizationId = req.organizationId;
  const { data, error } = await supabase
    .from("pest_tanks")
    .select("*")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true });
  if (error) {
    return sendSafeError(res, 500, "Failed to load tanks.", "Tanks fetch error:", error);
  }
  return res.json(data ?? []);
});

pestControlRouter.post("/pest/tanks", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  let payload: TankPayload;
  try {
    payload = validateTankPayload(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }
  const { data, error } = await supabase
    .from("pest_tanks")
    .insert({ ...payload, organization_id: organizationId })
    .select("*")
    .single();
  if (error) {
    return sendSafeError(res, 500, "Failed to create tank.", "Tank insert error:", error);
  }
  return res.status(201).json(data);
});

pestControlRouter.put("/pest/tanks/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;
  let payload: TankPayload;
  try {
    payload = validateTankPayload(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }
  const { data, error } = await supabase
    .from("pest_tanks")
    .update({ ...payload, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", organizationId)
    .select("*")
    .single();
  if (error) {
    return sendSafeError(res, 500, "Failed to update tank.", "Tank update error:", error);
  }
  return res.json(data);
});

pestControlRouter.delete("/pest/tanks/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;
  const { error } = await supabase
    .from("pest_tanks")
    .delete()
    .eq("id", id)
    .eq("organization_id", organizationId);
  if (error) {
    return sendSafeError(res, 500, "Failed to delete tank.", "Tank delete error:", error);
  }
  return res.status(204).send();
});

// ── Bogaerts robots ───────────────────────────────────────────────────────────
// V1: no flow-curve/calibration data. These records exist only to name a
// robot and record its nominal onboard tank capacity for planner display.

type BogaertsRobotPayload = {
  name: string;
  tank_volume_liters: number;
  active: boolean;
};

function validateBogaertsRobotPayload(input: unknown): BogaertsRobotPayload {
  if (!input || typeof input !== "object") throw new Error("Invalid request body");
  const body = input as Record<string, unknown>;

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) throw new Error("name is required");

  const tank_volume_liters =
    typeof body.tank_volume_liters === "number" ? body.tank_volume_liters : Number(body.tank_volume_liters);
  if (!Number.isFinite(tank_volume_liters) || tank_volume_liters <= 0) {
    throw new Error("tank_volume_liters must be greater than 0");
  }

  const active = body.active === undefined ? true : parseBoolean(body.active, "active");

  return { name, tank_volume_liters, active };
}

pestControlRouter.get("/pest/bogaerts/robots", canMobileView, async (req, res) => {
  const organizationId = req.organizationId;
  const { data, error } = await supabase
    .from("pest_bogaerts_robots")
    .select("*")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true });
  if (error) {
    return sendSafeError(res, 500, "Failed to load robots.", "Bogaerts robots fetch error:", error);
  }
  return res.json(data ?? []);
});

pestControlRouter.post("/pest/bogaerts/robots", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  let payload: BogaertsRobotPayload;
  try {
    payload = validateBogaertsRobotPayload(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }
  const { data, error } = await supabase
    .from("pest_bogaerts_robots")
    .insert({ ...payload, organization_id: organizationId })
    .select("*")
    .single();
  if (error) {
    return sendSafeError(res, 500, "Failed to create robot.", "Bogaerts robot insert error:", error);
  }
  return res.status(201).json(data);
});

pestControlRouter.put("/pest/bogaerts/robots/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;
  let payload: BogaertsRobotPayload;
  try {
    payload = validateBogaertsRobotPayload(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }
  const { data, error } = await supabase
    .from("pest_bogaerts_robots")
    .update({ ...payload, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", organizationId)
    .select("*")
    .single();
  if (error) {
    return sendSafeError(res, 500, "Failed to update robot.", "Bogaerts robot update error:", error);
  }
  return res.json(data);
});

pestControlRouter.delete("/pest/bogaerts/robots/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;
  const { error } = await supabase
    .from("pest_bogaerts_robots")
    .delete()
    .eq("id", id)
    .eq("organization_id", organizationId);
  if (error) {
    return sendSafeError(res, 500, "Failed to delete robot.", "Bogaerts robot delete error:", error);
  }
  return res.status(204).send();
});

// ── Bogaerts nozzle types ─────────────────────────────────────────────────────
// V1: no flow-curve data (see 0126_pest_bogaerts_schema.sql). These records
// exist only to name a nozzle type for planner selection and job records.

type BogaertsNozzleTypePayload = {
  name: string;
  color: string | null;
  spray_tip_code: string | null;
  active: boolean;
};

function validateBogaertsNozzleTypePayload(input: unknown): BogaertsNozzleTypePayload {
  if (!input || typeof input !== "object") throw new Error("Invalid request body");
  const body = input as Record<string, unknown>;

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) throw new Error("name is required");

  const active = body.active === undefined ? true : parseBoolean(body.active, "active");

  return {
    name,
    color: parseOptionalText(body.color),
    spray_tip_code: parseOptionalText(body.spray_tip_code),
    active
  };
}

pestControlRouter.get("/pest/bogaerts/nozzle-types", canMobileView, async (req, res) => {
  const organizationId = req.organizationId;
  const { data, error } = await supabase
    .from("pest_bogaerts_nozzle_types")
    .select("*")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true });
  if (error) {
    return sendSafeError(res, 500, "Failed to load nozzle types.", "Bogaerts nozzle types fetch error:", error);
  }
  return res.json(data ?? []);
});

pestControlRouter.post("/pest/bogaerts/nozzle-types", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  let payload: BogaertsNozzleTypePayload;
  try {
    payload = validateBogaertsNozzleTypePayload(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }
  const { data, error } = await supabase
    .from("pest_bogaerts_nozzle_types")
    .insert({ ...payload, organization_id: organizationId })
    .select("*")
    .single();
  if (error) {
    return sendSafeError(res, 500, "Failed to create nozzle type.", "Bogaerts nozzle type insert error:", error);
  }
  return res.status(201).json(data);
});

pestControlRouter.put("/pest/bogaerts/nozzle-types/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;
  let payload: BogaertsNozzleTypePayload;
  try {
    payload = validateBogaertsNozzleTypePayload(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }
  const { data, error } = await supabase
    .from("pest_bogaerts_nozzle_types")
    .update({ ...payload, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", organizationId)
    .select("*")
    .single();
  if (error) {
    return sendSafeError(res, 500, "Failed to update nozzle type.", "Bogaerts nozzle type update error:", error);
  }
  return res.json(data);
});

pestControlRouter.delete("/pest/bogaerts/nozzle-types/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;
  const { error } = await supabase
    .from("pest_bogaerts_nozzle_types")
    .delete()
    .eq("id", id)
    .eq("organization_id", organizationId);
  if (error) {
    return sendSafeError(res, 500, "Failed to delete nozzle type.", "Bogaerts nozzle type delete error:", error);
  }
  return res.status(204).send();
});

// ── Pest Control Todos ────────────────────────────────────────────────────────

pestControlRouter.get("/pest/todos", canMobileView, async (req, res) => {
  const organizationId = req.organizationId;
  const { status } = req.query;

  let query = supabase
    .from("pest_control_todos")
    .select("*")
    .eq("organization_id", organizationId);

  if (status === "active") {
    // Open jobs: sort by planned application_date first (nulls last), then created_at
    query = query
      .in("status", ["pending", "in_progress"])
      .order("application_date", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: true });
  } else {
    if (status === "pending" || status === "in_progress" || status === "completed" || status === "cancelled") {
      query = query.eq("status", status as string);
    }
    query = query.order("created_at", { ascending: false });
  }

  const { data, error } = await query;
  if (error) {
    return sendSafeError(res, 500, "Failed to load todos.", "Todos fetch error:", error);
  }
  // Open jobs carry their chemical's eligibility (0185): a job whose linked
  // product isn't allowed is on hold (no new tank), shown in the planners and
  // on mobile. The database enforces it either way.
  const rows = (data ?? []) as Array<Record<string, unknown>>;
  const open = rows.filter((t) => (t.status === "pending" || t.status === "in_progress") && typeof t.chemical_id === "string");
  if (open.length === 0) return res.json(rows);
  const eligibility = await loadChemicalEligibility(organizationId as string);
  return res.json(rows.map((t) => {
    const e = typeof t.chemical_id === "string" ? eligibility[t.chemical_id] : undefined;
    return (t.status === "pending" || t.status === "in_progress") && e ? { ...t, chemical_eligibility: e } : t;
  }));
});

type ChemicalEligibility = { status: string; allowed: boolean; reason: string | null; country: string | null } & Record<string, unknown>;

/**
 * Eligibility of the organization's linked chemicals, by chemical id (0185).
 * Unlinked chemicals aren't listed (they are allowed). If it can't be read
 * (for example before 0185 is applied) nothing is added: the database still
 * refuses jobs and tanks for chemicals that aren't allowed.
 */
async function loadChemicalEligibility(organizationId: string): Promise<Record<string, ChemicalEligibility>> {
  const { data, error } = await supabase.rpc("pest_chemicals_eligibility", { p_org: organizationId });
  if (error) {
    console.warn("[pest] chemical eligibility unavailable:", error.message);
    return {};
  }
  return (data ?? {}) as Record<string, ChemicalEligibility>;
}

type TodoPlanFields = {
  type: "spray" | "drench";
  chemical_id: string | null;
  chemical_snapshot: Record<string, unknown>;
  target_snapshot: Record<string, unknown>;
  sprayer_snapshot: Record<string, unknown>;
  tank_snapshot: Record<string, unknown>;
  calculation_snapshot: Record<string, unknown>;
  progress_snapshot: Record<string, unknown>;
  instructions: string | null;
  application_date: string | null;
};

/**
 * A job's plan from a create (POST) or edit (PUT) body: the same validation
 * and snapshot rules for both. Returns the 400 message for an invalid plan.
 */
async function parseTodoPlan(
  organizationId: string,
  body: Record<string, unknown>,
  keptChemicalId: string | null = null
): Promise<{ ok: true; fields: TodoPlanFields } | { ok: false; message: string }> {
  const type = body.type;
  if (type !== "spray" && type !== "drench") {
    return { ok: false, message: "type must be spray or drench" };
  }

  const chemical_id = typeof body.chemical_id === "string" && body.chemical_id ? body.chemical_id : null;
  if (chemical_id) {
    const { data: chem } = await supabase
      .from("pest_chemicals")
      .select("*")
      .eq("id", chemical_id)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (!chem) {
      return { ok: false, message: "Chemical not found" };
    }
    // An inactive chemical can't go on a new job; an open job that already
    // uses it keeps it (the database enforces the same rule, 0183).
    if (chem.active === false && chemical_id !== keptChemicalId) {
      return { ok: false, message: INACTIVE_CHEMICAL_MESSAGE };
    }
  }

  const instructions = typeof body.instructions === "string" ? body.instructions.trim() || null : null;

  // Optional planned application date — must be YYYY-MM-DD if provided
  const application_date: string | null = (() => {
    if (typeof body.application_date !== "string") return null;
    const d = body.application_date.trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
  })();

  // Accept a pre-built progress_snapshot (e.g. valve_drench) sent from the planner.
  // Default to {} so an explicit null from the frontend never hits the NOT NULL constraint.
  let progress_snapshot: Record<string, unknown> = {};
  if (body.progress_snapshot != null) {
    try {
      progress_snapshot = validateProgressSnapshot(body.progress_snapshot);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : "Invalid progress_snapshot" };
    }
  }

  return {
    ok: true,
    fields: {
      type,
      chemical_id,
      chemical_snapshot: pickSnapshotKeys(body.chemical_snapshot, CHEMICAL_SNAP_KEYS),
      target_snapshot: pickSnapshotKeys(body.target_snapshot, TARGET_SNAP_KEYS),
      sprayer_snapshot: pickSnapshotKeys(body.sprayer_snapshot, SPRAYER_SNAP_KEYS),
      tank_snapshot: pickSnapshotKeys(body.tank_snapshot, TANK_SNAP_KEYS),
      calculation_snapshot: pickSnapshotKeys(body.calculation_snapshot, CALC_SNAP_KEYS),
      progress_snapshot,
      instructions,
      application_date
    }
  };
}

pestControlRouter.post("/pest/todos", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const userId = req.userId;

  const plan = await parseTodoPlan(organizationId, req.body as Record<string, unknown>);
  if (!plan.ok) {
    return res.status(400).json({ message: plan.message });
  }

  const { data, error } = await supabase
    .from("pest_control_todos")
    .insert({
      organization_id: organizationId,
      status: "pending",
      ...plan.fields,
      created_by: userId ?? null
    })
    .select("*")
    .single();

  if (error) {
    const mapped = mixErrorStatus(error);
    if (mapped) return res.status(mapped.status).json({ message: mapped.message });
    return sendSafeError(res, 500, "Failed to create todo.", "Todo insert error:", error);
  }
  return res.status(201).json(data);
});

/** Whether Pest Log has checked off any valve, phase or row of a job. */
function progressHasWork(progress: unknown): boolean {
  if (!progress || typeof progress !== "object") return false;
  const snap = progress as { valves?: unknown; phases?: unknown };
  const done = (item: unknown) => Boolean(item && typeof item === "object" && (item as { completed?: unknown }).completed === true);
  if (Array.isArray(snap.valves) && snap.valves.some(done)) return true;
  if (Array.isArray(snap.phases)) {
    for (const phase of snap.phases) {
      if (done(phase)) return true;
      const rows = (phase as { rows?: unknown } | null)?.rows;
      if (Array.isArray(rows) && rows.some(done)) return true;
    }
  }
  return false;
}

const INACTIVE_CHEMICAL_MESSAGE = "This chemical is inactive. Reactivate it in Pest Control Inventory to use it on a job.";

const NOT_EDITABLE = "This job has already been started in Pest Log, so its plan can't be changed.";

// Edit a planned job: replaces its whole plan, validated exactly as POST
// does. Only while nothing has been done on it — still pending, no mixes
// recorded and nothing checked off in Pest Log — so an edit never changes
// work that has begun. Same job id, so links to it (e.g. Dashboard
// reminders) keep working; who planned it and when are kept.
pestControlRouter.put("/pest/todos/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;

  const { data: existing, error: fetchError } = await supabase
    .from("pest_control_todos")
    .select("id, status, progress_snapshot, chemical_id")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (fetchError) {
    return sendSafeError(res, 500, "Failed to load todo.", "Todo edit fetch error:", fetchError);
  }
  if (!existing) {
    return res.status(404).json({ message: "Todo not found" });
  }
  if (existing.status !== "pending" || progressHasWork(existing.progress_snapshot)) {
    return res.status(409).json({ message: NOT_EDITABLE });
  }

  const { data: mixes, error: mixesError } = await supabase
    .from("pest_job_mixes")
    .select("id")
    .eq("todo_id", id)
    .eq("organization_id", organizationId)
    .limit(1);
  if (mixesError) {
    return sendSafeError(res, 500, "Failed to check the job's mixes.", "Todo edit mixes check error:", mixesError);
  }
  if ((mixes ?? []).length > 0) {
    return res.status(409).json({ message: "A mix has already been recorded for this job in Pest Log, so its plan can't be changed." });
  }

  const plan = await parseTodoPlan(organizationId, req.body as Record<string, unknown>,
    (existing.chemical_id as string | null) ?? null);
  if (!plan.ok) {
    return res.status(400).json({ message: plan.message });
  }

  // Conditional on still being pending, so a job started in the meantime is never overwritten.
  const { data, error } = await supabase
    .from("pest_control_todos")
    .update({ ...plan.fields, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", organizationId)
    .eq("status", "pending")
    .select("*")
    .maybeSingle();

  if (error) {
    const mapped = mixErrorStatus(error);
    if (mapped) return res.status(mapped.status).json({ message: mapped.message });
    return sendSafeError(res, 500, "Failed to update todo.", "Todo edit error:", error);
  }
  if (!data) {
    return res.status(409).json({ message: NOT_EDITABLE });
  }
  return res.json(data);
});

pestControlRouter.patch("/pest/todos/:id/status", canMobileWrite, async (req, res) => {
  const organizationId = req.organizationId;
  const userId = req.userId;
  const { id } = req.params;
  const body = req.body as Record<string, unknown>;

  const status = body.status;
  if (status !== "in_progress" && status !== "completed" && status !== "cancelled") {
    return res.status(400).json({ message: "status must be in_progress, completed, or cancelled" });
  }

  const updates: Record<string, unknown> = { status, updated_at: new Date().toISOString() };
  if (status === "completed") {
    updates.completed_by = userId ?? null;
    updates.completed_at = new Date().toISOString();
  }

  const { data, error } = await supabase
    .from("pest_control_todos")
    .update(updates)
    .eq("id", id)
    .eq("organization_id", organizationId)
    .select("*")
    .single();

  if (error) {
    const mapped = mixErrorStatus(error);
    if (mapped) return res.status(mapped.status).json({ message: mapped.message });
    return sendSafeError(res, 500, "Failed to update todo.", "Todo update error:", error);
  }
  if (!data) {
    return res.status(404).json({ message: "Todo not found" });
  }
  return res.json(data);
});

pestControlRouter.patch("/pest/todos/:id/progress", canMobileWrite, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;
  const body = req.body as Record<string, unknown>;

  let progress_snapshot: Record<string, unknown>;
  try {
    progress_snapshot = validateProgressSnapshot(body.progress_snapshot);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid progress_snapshot";
    return res.status(400).json({ message });
  }

  const { data, error } = await supabase
    .from("pest_control_todos")
    .update({
      progress_snapshot,
      updated_at: new Date().toISOString()
    })
    .eq("id", id)
    .eq("organization_id", organizationId)
    .select("id, progress_snapshot")
    .single();

  if (error) {
    return sendSafeError(res, 500, "Failed to save progress.", "Progress update error:", error);
  }
  if (!data) {
    return res.status(404).json({ message: "Todo not found" });
  }
  return res.json(data);
});

// ── Mixes (0158) ─────────────────────────────────────────────────────────────
// Each mix the operator actually makes is its own pest_job_mixes row, created
// or corrected through pest_mix_save() so the history row is written in the
// same transaction. The planned tank count is only a baseline: mixes beyond
// it are recorded as extra, never refused.

const MIX_NOT_SET_UP = new Set(["42883", "PGRST202", "42P01", "PGRST205"]);

function isMixNotSetUp(error: unknown): boolean {
  return MIX_NOT_SET_UP.has(String((error as { code?: string } | null)?.code ?? ""));
}

function mixErrorStatus(error: unknown): { status: number; message: string } | null {
  const e = error as { code?: string; message?: string } | null;
  const message = e?.message ?? "Request failed";
  if (e?.code === "GL404") return { status: 404, message };
  if (e?.code === "GL409") return { status: 409, message };
  if (e?.code === "GL422") return { status: 400, message };
  return null;
}

type JobMixRow = {
  id: string;
  client_key: string;
  mix_number: number;
  status: "active" | "completed";
  is_extra: boolean;
  planned_water_l: number | null;
  planned_chemicals: MixChemicalLine[];
  water_l: number;
  chemicals: MixChemicalLine[];
  /** null = not recorded. */
  leftover_l: number | null;
  amount_source: "recorded" | "planned_estimate";
  started_at: string;
  ended_at: string | null;
  revision: number;
  /** When it was done on the device (0185); null for older tanks. */
  device_started_at?: string | null;
  device_ended_at?: string | null;
  /** applied_record: recorded by an owner or admin after a hold (0185). */
  entry_kind?: "tank" | "applied_record";
};

async function loadJobMixes(
  organizationId: string,
  todoId: string
): Promise<{ available: boolean; mixes: JobMixRow[]; revisions: unknown[]; error?: unknown }> {
  const { data, error } = await supabase.rpc("pest_job_mixes_load", { p_org: organizationId, p_todo: todoId });
  if (error) {
    if (isMixNotSetUp(error)) return { available: false, mixes: [], revisions: [] };
    return { available: false, mixes: [], revisions: [], error };
  }
  const out = (data ?? {}) as { mixes?: JobMixRow[]; revisions?: unknown[] };
  return { available: true, mixes: out.mixes ?? [], revisions: out.revisions ?? [] };
}

function toMixInput(m: JobMixRow): MixInput {
  return {
    mix_number: Number(m.mix_number),
    status: m.status,
    is_extra: Boolean(m.is_extra),
    water_l: Number(m.water_l),
    leftover_l: m.leftover_l == null ? null : Number(m.leftover_l),
    chemicals: (m.chemicals ?? []).map((c) => ({ ...c, amount: Number(c.amount) })),
    estimated: m.amount_source === "planned_estimate"
  };
}

function progressRows(snapshot: unknown): RowInput[] {
  const phases = (snapshot as { phases?: Array<{ rows?: RowInput[] }> } | null)?.phases;
  return Array.isArray(phases) ? phases.flatMap((p) => (Array.isArray(p.rows) ? p.rows : [])) : [];
}

// The planned chemical total in base units (g dry, ml wet), exactly as the
// inventory deduction has always worked out the plan:
//   valve_drench -> sum of the displayed-rounded per-valve amounts
//                   (dry: nearest 5 g; wet: 1 decimal ml)
//   otherwise    -> calculation_snapshot.total_chemical_ml
function plannedChemicalBaseUnits(todo: Record<string, unknown>): { totalBaseUnits: number | null; isDry: boolean } {
  const snap = (todo.progress_snapshot ?? {}) as { type?: string; valves?: Array<{ productAmount: unknown; productUnit: unknown }> };
  const chemSnap = todo.chemical_snapshot as Record<string, unknown> | null;
  const rateUnit = typeof chemSnap?.rate_unit === "string" ? chemSnap.rate_unit : null;
  if (snap.type === "valve_drench" && Array.isArray(snap.valves) && snap.valves.length > 0) {
    const firstUnit = typeof snap.valves[0]?.productUnit === "string" ? snap.valves[0].productUnit : "";
    let sum = 0;
    for (const v of snap.valves) {
      const amt = typeof v.productAmount === "number" ? v.productAmount : 0;
      const unit = typeof v.productUnit === "string" ? v.productUnit : "";
      sum += unit === "g" ? Math.round(amt / 5) * 5 : Math.round(amt * 10) / 10;
    }
    return { totalBaseUnits: sum, isDry: firstUnit === "g" };
  }
  if (rateUnit) {
    const calcSnap = todo.calculation_snapshot as Record<string, unknown> | null;
    return {
      totalBaseUnits: typeof calcSnap?.total_chemical_ml === "number" ? calcSnap.total_chemical_ml : null,
      isDry: rateUnit.startsWith("g_") || rateUnit.startsWith("kg_")
    };
  }
  return { totalBaseUnits: null, isDry: false };
}

// Inventory units are free text typed on the Pest Inventory page (its own
// placeholder suggests "mL"), so match them without regard to case, spacing
// or spelling of the common words.
const INVENTORY_UNIT_ALIASES: Record<string, "ml" | "L" | "g" | "kg"> = {
  ml: "ml", millilitre: "ml", millilitres: "ml", milliliter: "ml", milliliters: "ml",
  l: "L", litre: "L", litres: "L", liter: "L", liters: "L",
  g: "g", gram: "g", grams: "g",
  kg: "kg", kilogram: "kg", kilograms: "kg"
};

export function normalizeInventoryUnit(invUnit: string): "ml" | "L" | "g" | "kg" | null {
  return INVENTORY_UNIT_ALIASES[invUnit.trim().toLowerCase().replace(/\.$/, "")] ?? null;
}

/** Base units (g dry, ml wet) to the chemical's stored inventory unit; null on a unit mismatch. */
export function toInventoryUnits(base: number, isDry: boolean, invUnit: string): number | null {
  const unit = normalizeInventoryUnit(invUnit);
  if (!isDry) {
    if (unit === "ml") return base;
    if (unit === "L") return base / 1000;
  } else {
    if (unit === "g") return base;
    if (unit === "kg") return base / 1000;
  }
  return null;
}

// GET /pest/todos/:id/mixes — mixes, their history and the live summary.
pestControlRouter.get("/pest/todos/:id/mixes", canMobileView, async (req, res) => {
  const organizationId = req.organizationId!;
  const id = String(req.params.id);

  const { data: todo, error: todoErr } = await supabase
    .from("pest_control_todos")
    .select("id, status, chemical_id, chemical_snapshot, calculation_snapshot, progress_snapshot")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (todoErr) return sendSafeError(res, 500, "Failed to load todo.", "Todo fetch error:", todoErr);
  if (!todo) return res.status(404).json({ message: "Todo not found" });

  const state = await loadJobMixes(organizationId, id);
  if (state.error) {
    const mapped = mixErrorStatus(state.error);
    if (mapped) return res.status(mapped.status).json({ message: mapped.message });
    return sendSafeError(res, 500, "Failed to load mixes.", "Mix load error:", state.error);
  }
  const summary = summarizeMixes(
    planFromTodo(todo as Record<string, unknown>),
    state.mixes.map(toMixInput),
    progressRows(todo.progress_snapshot),
    { assumeClosed: todo.status === "completed" }
  );
  return res.json({ available: state.available, mixes: state.mixes, revisions: state.revisions, summary });
});

// POST /pest/todos/:id/mixes — start a mix (new client_key) or correct one
// (known client_key). Same permission as saving progress.
pestControlRouter.post("/pest/todos/:id/mixes", canMobileWrite, async (req, res) => {
  const organizationId = req.organizationId!;
  const { id } = req.params;
  const body = (req.body ?? {}) as Record<string, unknown>;

  const mix: Record<string, unknown> = {};
  for (const key of ["client_key", "mix_number", "water_l", "chemicals", "leftover_l", "status", "reason", "previous_leftover_l", "confirm",
                     "device_recorded_at", "recorded_offline"]) {
    if (key in body) mix[key] = body[key];
  }

  const { data, error } = await supabase.rpc("pest_mix_save", {
    p_org: organizationId,
    p_todo: id,
    p_user: req.userId ?? null,
    p_mix: mix
  });
  if (error) {
    if (isMixNotSetUp(error)) {
      return res.status(409).json({ message: "Mix recording isn't set up yet (migration 0158).", notSetUp: true });
    }
    const mapped = mixErrorStatus(error);
    if (mapped) return res.status(mapped.status).json({ message: mapped.message });
    return sendSafeError(res, 500, "Failed to save mix.", "Mix save error:", error);
  }
  const out = (data ?? {}) as { created?: boolean };
  return res.status(out.created ? 201 : 200).json(data);
});

// POST /pest/todos/:id/mixes/applied — an owner or admin records a tank that
// was applied before the job's chemical was put on hold but never reached
// GrowLink (0185). Entered finished, with when it was applied and why; the
// database refuses it unless the job is open, its chemical is on hold and no
// tank is in use.
pestControlRouter.post("/pest/todos/:id/mixes/applied", canMobileWrite, requireOrgAdmin, async (req, res) => {
  const organizationId = req.organizationId!;
  const { id } = req.params;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const mix: Record<string, unknown> = {};
  for (const key of ["client_key", "mix_number", "water_l", "chemicals", "leftover_l", "applied_at", "reason"]) {
    if (key in body) mix[key] = body[key];
  }
  const { data, error } = await supabase.rpc("pest_mix_record_applied", {
    p_org: organizationId,
    p_todo: id,
    p_user: req.userId ?? null,
    p_mix: mix
  });
  if (error) {
    if ((error as { code?: string }).code === "GL403") return res.status(403).json({ message: error.message });
    const mapped = mixErrorStatus(error);
    if (mapped) return res.status(mapped.status).json({ message: mapped.message });
    return sendSafeError(res, 500, "Failed to record the tank.", "Applied tank record error:", error);
  }
  const out = (data ?? {}) as { created?: boolean };
  return res.status(out.created ? 201 : 200).json(data);
});

// POST /pest/todos/:id/complete — verifies completion, saves record, marks todo completed
pestControlRouter.post("/pest/todos/:id/complete", canMobileWrite, async (req, res) => {
  const organizationId = req.organizationId;
  const userId = req.userId;
  const id = String(req.params.id);
  const body = req.body as Record<string, unknown>;

  // Load the todo
  const { data: todo, error: fetchError } = await supabase
    .from("pest_control_todos")
    .select("*")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (fetchError) {
    return sendSafeError(res, 500, "Failed to load todo.", "Todo fetch error:", fetchError);
  }
  if (!todo) {
    return res.status(404).json({ message: "Todo not found" });
  }

  // Idempotent: already completed — return success without inserting another record
  if (todo.status === "completed") {
    const { data: existingRecord } = await supabase
      .from("pest_control_records")
      .select("id")
      .eq("todo_id", id)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (existingRecord) {
      return res.json({ ok: true, already_completed: true });
    }
  }

  // Verify completion — branch on snapshot type
  type SnapRow = { completed: boolean };
  type SnapPhase = { completed: boolean; rows?: SnapRow[] };
  type SnapValve = { completed: boolean };
  const snap = todo.progress_snapshot as {
    type?: string;
    phases?: SnapPhase[];
    valves?: SnapValve[];
  };

  if (snap.type === "valve_drench") {
    if (!snap.valves || snap.valves.length === 0) {
      return res.status(400).json({ message: "No valves found in plan." });
    }
    if (!snap.valves.every((v) => v.completed)) {
      return res.status(400).json({ message: "All valves must be completed before finishing." });
    }
  } else if (snap.phases && snap.phases.length > 0) {
    const allPhasesComplete = snap.phases.every((p) => p.completed);
    const allRowsComplete = snap.phases.every((p) => (p.rows ?? []).every((r) => r.completed));
    if (!allPhasesComplete || !allRowsComplete) {
      return res.status(400).json({ message: "Job is not fully complete yet." });
    }
  }

  const now = new Date().toISOString();
  const notes = typeof body.notes === "string" ? body.notes.trim() || null : null;
  const chemId = (todo.chemical_id as string | null) ?? null;

  // ── Recorded mixes (0158) ──────────────────────────────────────────────────
  // With mix records the job is completed in one transaction (record, status,
  // inventory), so a retried request can neither write a second record nor
  // deduct inventory twice. Without 0158 the pre-0158 path below runs.
  const mixState = await loadJobMixes(organizationId!, id);
  if (mixState.error) {
    return sendSafeError(res, 500, "Failed to load mixes.", "Mix load error:", mixState.error);
  }

  if (mixState.available) {
    const mixes = mixState.mixes;
    const plannedBase = plannedChemicalBaseUnits(todo);
    const mixSummary = mixes.length > 0
      ? summarizeMixes(planFromTodo(todo), mixes.map(toMixInput), progressRows(todo.progress_snapshot), { assumeClosed: true })
      : null;
    // Chemical leaves the store when it goes into a tank, so a job with
    // recorded mixes deducts what was mixed (including extra mixes and
    // leftovers); a job without mix records deducts the plan, as before.
    const actualBase = mixSummary && chemId
      ? mixSummary.chemicals.find((c) => c.chemical_id === chemId)?.mixed ?? 0
      : null;
    const deductBase = actualBase ?? plannedBase.totalBaseUnits;

    const deductions: Array<{ chemical_id: string; qty: number }> = [];
    if (chemId && deductBase != null && deductBase > 0) {
      const { data: chemRow, error: chemErr } = await supabase
        .from("pest_chemicals")
        .select("inventory_unit")
        .eq("id", chemId)
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (chemErr) {
        return sendSafeError(res, 500, "Failed to load chemical.", "Chemical fetch error:", chemErr);
      }
      if (chemRow) {
        const qty = toInventoryUnits(deductBase, plannedBase.isDry, (chemRow.inventory_unit as string | null) ?? "");
        if (qty != null) deductions.push({ chemical_id: chemId, qty });
        else console.warn(`[pest-complete] Cannot deduct inventory: unit mismatch for chemical ${chemId}`);
      }
    }

    const { data: done, error: completeErr } = await supabase.rpc("pest_job_complete", {
      p_org: organizationId,
      p_todo: id,
      p_user: userId ?? null,
      p_notes: notes,
      p_mix_summary: mixSummary,
      p_deductions: deductions
    });
    if (completeErr) {
      const mapped = mixErrorStatus(completeErr);
      if (mapped) return res.status(mapped.status).json({ message: mapped.message });
      return sendSafeError(res, 500, "Failed to complete job.", "Job complete error:", completeErr);
    }
    const result = (done ?? {}) as { already_completed?: boolean; completed_at?: string };
    if (result.already_completed) {
      return res.json({ ok: true, already_completed: true });
    }
    return res.json({
      ok: true,
      todo: { id, status: "completed", completed_at: result.completed_at ?? now },
      mix_summary: mixSummary
    });
  }


  // Insert permanent record
  const { error: insertError } = await supabase
    .from("pest_control_records")
    .insert({
      organization_id: organizationId,
      todo_id: id,
      type: todo.type as string,
      chemical_id: (todo.chemical_id as string | null) ?? null,
      chemical_snapshot: todo.chemical_snapshot,
      target_snapshot: todo.target_snapshot,
      sprayer_snapshot: todo.sprayer_snapshot,
      tank_snapshot: todo.tank_snapshot,
      calculation_snapshot: todo.calculation_snapshot,
      progress_snapshot: todo.progress_snapshot,
      completed_by: userId ?? null,
      completed_at: now,
      notes
    });

  if (insertError) {
    return sendSafeError(res, 500, "Failed to save record.", "Record insert error:", insertError);
  }

  // Mark todo completed
  const { data: updatedTodo, error: updateError } = await supabase
    .from("pest_control_todos")
    .update({
      status: "completed",
      completed_by: userId ?? null,
      completed_at: now,
      updated_at: now
    })
    .eq("id", id)
    .eq("organization_id", organizationId)
    .select("id, status, completed_at")
    .single();

  if (updateError) {
    return sendSafeError(res, 500, "Failed to complete todo.", "Todo update error:", updateError);
  }

  const legacyPlanned = plannedChemicalBaseUnits(todo);
  if (chemId && legacyPlanned.totalBaseUnits != null && legacyPlanned.totalBaseUnits > 0) {
    const { data: chemRow } = await supabase
      .from("pest_chemicals")
      .select("inventory_qty, inventory_unit")
      .eq("id", chemId)
      .eq("organization_id", organizationId)
      .maybeSingle();

    if (chemRow) {
      const deductInInvUnit = toInventoryUnits(legacyPlanned.totalBaseUnits, legacyPlanned.isDry, (chemRow.inventory_unit as string | null) ?? "");
      if (deductInInvUnit != null) {
        const currentQty = typeof chemRow.inventory_qty === "number" ? chemRow.inventory_qty : 0;
        const newQty = Math.max(0, currentQty - deductInInvUnit);
        await supabase
          .from("pest_chemicals")
          .update({ inventory_qty: newQty, updated_at: now })
          .eq("id", chemId)
          .eq("organization_id", organizationId);
      } else {
        console.warn(`[pest-complete] Cannot deduct inventory: unit mismatch for chemical ${chemId}`);
      }
    }
  }


  return res.json({ ok: true, todo: updatedTodo });
});

// GET /pest/records — org-scoped completed records, newest first
pestControlRouter.get("/pest/records", canMobileView, async (req, res) => {
  const organizationId = req.organizationId;

  const { data, error } = await supabase
    .from("pest_control_records")
    .select("*")
    .eq("organization_id", organizationId)
    .order("completed_at", { ascending: false });

  if (error) {
    return sendSafeError(res, 500, "Failed to load records.", "Records fetch error:", error);
  }

  return res.json(data ?? []);
});

// DELETE /pest/todos/:id — only allows deleting pending/in-progress todos.
// canMobileWrite (not canEdit): MobilePestLogPage's long-press delete is
// presented to anyone who can open the mobile page (canMobileView), so a
// mobile:pest-only worker must actually be able to complete the action they
// were shown — the same permission-key mismatch class as the Irrigation Log
// bug, just for a write action instead of a read.
pestControlRouter.delete("/pest/todos/:id", canMobileWrite, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;

  const { data: todo, error: fetchError } = await supabase
    .from("pest_control_todos")
    .select("id, status")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (fetchError) {
    return sendSafeError(res, 500, "Failed to load todo.", "Todo delete fetch error:", fetchError);
  }
  if (!todo) {
    return res.status(404).json({ message: "Todo not found" });
  }
  if (todo.status === "completed") {
    return res.status(409).json({ message: "Completed plans cannot be deleted." });
  }

  const { error: deleteError } = await supabase
    .from("pest_control_todos")
    .delete()
    .eq("id", id)
    .eq("organization_id", organizationId);

  if (deleteError) {
    return sendSafeError(res, 500, "Failed to delete todo.", "Todo delete error:", deleteError);
  }

  return res.json({ success: true });
});

export { pestControlRouter };
