import { Router } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requirePermission, requireAnyPermission } from "../middleware/requirePermission";
import { resolveActor } from "./foodSafety/services/actorIdentity";
import {
  calculateSampleMetrics,
  parseBinFillPercent,
  parseRequiredNumber
} from "./mobileDailyYieldSampleMath";
import {
  casesBasisFor,
  projectVariety,
  sumKgPerStem,
  validKgPerStem,
  type CaseSettings
} from "./dailyYieldProjectionMath";
import { currentOrgWeek, weekOfDate } from "../utils/orgWeek";

type RowRecord = {
  id: string;
  group_id: string;
  row_number: number;
  slab_count: number;
  plants_per_slab: number;
  stems_per_plant: number;
};

type GroupRecord = {
  id: string;
  name: string;
};

type AssignmentRecord = {
  variety_id: string;
  group_id: string;
  start_row: number;
  end_row: number;
};

type MobileYieldSamplePayload = {
  variety_id: string;
  row_id: string;
  phase_id: string | null;
  phase_name: string | null;
  row_label: string | null;
  row_number: number | null;
  percent_full: number;
  kg_per_full_bin: number;
  kg_per_case: number;
  calculated_sample_kg: number;
  calculated_kg_per_stem: number;
  sample_date: string;
  session_year: number;
  session_week: number;
};

const DEFAULT_CASES_PER_BIN = 38;
const DEFAULT_KG_PER_FULL_BIN = 0;
const DEFAULT_KG_PER_CASE = 0;

function isMissingSettingsStorageError(error: { code?: string; message?: string }) {
  const message = (error.message ?? "").toLowerCase();
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    message.includes("daily_yield_bin_settings") && message.includes("does not exist")
  );
}

function parseNonNegativeNumber(value: unknown, fieldName: string): number {
  const parsed = parseRequiredNumber(value, fieldName);

  if (parsed < 0) {
    throw new Error(`${fieldName} must be 0 or greater`);
  }

  return parsed;
}

function parseOptionalString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseOptionalInteger(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed)) {
    throw new Error("row_number must be a whole number");
  }

  return parsed;
}

function parseRequiredInteger(value: unknown, fieldName: string): number {
  const parsed = typeof value === "number" ? value : Number(value);

  if (!Number.isInteger(parsed)) {
    throw new Error(`${fieldName} is required`);
  }

  return parsed;
}

function parseSampleDate(value: unknown): string {
  const parsed = typeof value === "string" ? value.trim() : "";

  if (!/^\d{4}-\d{2}-\d{2}$/.test(parsed)) {
    throw new Error("sample_date must be YYYY-MM-DD");
  }

  return parsed;
}

function parseCasesPerBin(value: unknown): number {
  const parsed = parseRequiredNumber(value, "cases_per_bin");

  if (parsed <= 0) {
    throw new Error("cases_per_bin must be greater than 0");
  }

  return parsed;
}

function parseId(value: unknown, fieldName: string): string {
  const parsed = typeof value === "string" ? value.trim() : "";

  if (!parsed) {
    throw new Error(`${fieldName} is required`);
  }

  return parsed;
}

function validateSamplePayload(input: unknown): MobileYieldSamplePayload {
  if (!input || typeof input !== "object") {
    throw new Error("Invalid request body");
  }

  const body = input as Record<string, unknown>;
  const sampleDate = parseSampleDate(body.sample_date);
  const sampleWeek = weekOfDate(sampleDate);

  return {
    variety_id: parseId(body.variety_id, "variety_id"),
    row_id: parseId(body.row_id, "row_id"),
    phase_id: parseOptionalString(body.phase_id),
    phase_name: parseOptionalString(body.phase_name),
    row_label: parseOptionalString(body.row_label),
    row_number: parseOptionalInteger(body.row_number),
    percent_full: parseBinFillPercent(body.percent_full ?? body.bin_fill_percent),
    kg_per_full_bin: parseNonNegativeNumber(body.kg_per_full_bin, "kg_per_full_bin"),
    kg_per_case: parseNonNegativeNumber(body.kg_per_case, "kg_per_case"),
    calculated_sample_kg: parseNonNegativeNumber(
      body.calculated_sample_kg,
      "calculated_sample_kg"
    ),
    calculated_kg_per_stem: parseNonNegativeNumber(
      body.calculated_kg_per_stem,
      "calculated_kg_per_stem"
    ),
    sample_date: sampleDate,
    // The week always follows the sample date (ISO, Monday–Sunday), the rule
    // the projection and the retention cleanup use. Clients still send their
    // own session_year/session_week; it is the same for a correct device
    // clock and is not trusted otherwise.
    session_year: sampleWeek.year,
    session_week: sampleWeek.week
  };
}

type BinSettings = {
  casesPerBin: number;
  pickingBinKg: number | null;
  caseKg: number | null;
};

export async function getCurrentBinSettings(organizationId: string): Promise<BinSettings> {
  const { data, error } = await supabase
    .from("daily_yield_bin_settings")
    .select("cases_per_bin, picking_bin_kg, case_kg")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    if (isMissingSettingsStorageError(error)) {
      return { casesPerBin: DEFAULT_CASES_PER_BIN, pickingBinKg: null, caseKg: null };
    }

    console.error("Bin settings fetch error:", error);
    throw new Error("Failed to load bin settings.");
  }

  if (!data) {
    return { casesPerBin: DEFAULT_CASES_PER_BIN, pickingBinKg: null, caseKg: null };
  }

  const casesPerBin = Number(data.cases_per_bin);
  const rawPickingBinKg = data.picking_bin_kg !== null && data.picking_bin_kg !== undefined
    ? Number(data.picking_bin_kg) : null;
  const rawCaseKg = data.case_kg !== null && data.case_kg !== undefined
    ? Number(data.case_kg) : null;

  return {
    casesPerBin: Number.isFinite(casesPerBin) && casesPerBin > 0 ? casesPerBin : DEFAULT_CASES_PER_BIN,
    pickingBinKg: rawPickingBinKg !== null && Number.isFinite(rawPickingBinKg) && rawPickingBinKg > 0
      ? rawPickingBinKg : null,
    caseKg: rawCaseKg !== null && Number.isFinite(rawCaseKg) && rawCaseKg > 0
      ? rawCaseKg : null
  };
}

export async function fetchRowsLinkedToActiveVarieties(organizationId: string) {
  const [varietiesResult, assignmentsResult, rowsResult, groupsResult] = await Promise.all([
    supabase
      .from("varieties")
      .select("id, name, color, status")
      .eq("organization_id", organizationId)
      .eq("status", "active")
      .order("name", { ascending: true }),
    supabase
      .from("greenhouse_variety_assignments")
      .select("variety_id, group_id, start_row, end_row")
      .eq("organization_id", organizationId),
    supabase
      .from("greenhouse_rows")
      .select("id, group_id, row_number, slab_count, plants_per_slab, stems_per_plant")
      .eq("organization_id", organizationId)
      .order("row_number", { ascending: true }),
    supabase
      .from("greenhouse_groups")
      .select("id, name")
      .eq("organization_id", organizationId)
  ]);

  if (varietiesResult.error) {
    console.error("Varieties fetch error:", varietiesResult.error);
    throw new Error("Failed to load varieties.");
  }

  if (assignmentsResult.error) {
    console.error("Variety assignments fetch error:", assignmentsResult.error);
    throw new Error("Failed to load variety assignments.");
  }

  if (rowsResult.error) {
    console.error("Greenhouse rows fetch error:", rowsResult.error);
    throw new Error("Failed to load greenhouse rows.");
  }

  if (groupsResult.error) {
    console.error("Greenhouse groups fetch error:", groupsResult.error);
    throw new Error("Failed to load greenhouse groups.");
  }

  // Daily yield sampling projects pepper cases by colour. Varieties without a
  // colour (Cucumbers, migration 0149) aren't part of it yet: mobile cucumber
  // entry comes later.
  const varieties = (varietiesResult.data ?? []).filter((variety) => variety.color);
  const activeVarietyIds = new Set(varieties.map((variety) => variety.id));
  const assignments = (assignmentsResult.data ?? []).filter((assignment) =>
    activeVarietyIds.has(assignment.variety_id)
  ) as AssignmentRecord[];

  const rowsByGroupId = new Map<string, RowRecord[]>();
  for (const row of (rowsResult.data ?? []) as RowRecord[]) {
    const groupRows = rowsByGroupId.get(row.group_id) ?? [];
    groupRows.push(row);
    rowsByGroupId.set(row.group_id, groupRows);
  }

  const groupNameById = new Map<string, string>();
  for (const group of (groupsResult.data ?? []) as GroupRecord[]) {
    groupNameById.set(group.id, group.name);
  }

  const varietyNameById = new Map<string, string>();
  for (const variety of varieties) {
    varietyNameById.set(variety.id, variety.name);
  }

  const linkedRows: Array<{
    row_id: string;
    row_number: number;
    phase_id: string;
    phase_name: string;
    variety_id: string;
    variety_name: string;
    slab_count: number;
    plants_per_slab: number;
    stems_per_plant: number;
    total_plants: number;
    total_stems: number;
  }> = [];

  const seen = new Set<string>();

  for (const assignment of assignments) {
    const groupRows = rowsByGroupId.get(assignment.group_id) ?? [];

    for (const row of groupRows) {
      if (row.row_number < assignment.start_row || row.row_number > assignment.end_row) {
        continue;
      }

      const key = `${assignment.variety_id}:${row.id}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);

      const slabCount = Number(row.slab_count);
      const plantsPerSlab = Number(row.plants_per_slab);
      const stemsPerPlant = Number(row.stems_per_plant);
      const totalPlants = slabCount * plantsPerSlab;
      const totalStems = totalPlants * stemsPerPlant;

      linkedRows.push({
        row_id: row.id,
        row_number: row.row_number,
        phase_id: row.group_id,
        phase_name: groupNameById.get(row.group_id) ?? "Unknown",
        variety_id: assignment.variety_id,
        variety_name: varietyNameById.get(assignment.variety_id) ?? "Unknown variety",
        slab_count: slabCount,
        plants_per_slab: plantsPerSlab,
        stems_per_plant: stemsPerPlant,
        total_plants: totalPlants,
        total_stems: totalStems
      });
    }
  }

  linkedRows.sort((a, b) => a.row_number - b.row_number);

  return {
    varieties,
    rows: linkedRows
  };
}

/** Total stems on the rows linked to each variety. */
export function linkedStemsByVariety(rows: Array<{ variety_id: string; total_stems: number }>): Map<string, number> {
  const stems = new Map<string, number>();
  for (const row of rows) {
    stems.set(row.variety_id, (stems.get(row.variety_id) ?? 0) + row.total_stems);
  }
  return stems;
}

async function ensureRowLinkedToVariety(
  varietyId: string,
  rowId: string,
  organizationId: string
) {
  const { data: varietyData, error: varietyError } = await supabase
    .from("varieties")
    .select("id, color")
    .eq("id", varietyId)
    .eq("organization_id", organizationId)
    .single();

  if (varietyError || !varietyData) {
    throw new Error("Selected variety was not found");
  }

  if (!(varietyData as { color?: string | null }).color) {
    throw new Error("Daily yield samples are recorded for pepper varieties only");
  }

  const { data: rowData, error: rowError } = await supabase
    .from("greenhouse_rows")
    .select("id, group_id, row_number")
    .eq("id", rowId)
    .eq("organization_id", organizationId)
    .single();

  if (rowError || !rowData) {
    throw new Error("Selected row was not found");
  }

  const { data: assignmentData, error: assignmentError } = await supabase
    .from("greenhouse_variety_assignments")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("variety_id", varietyId)
    .eq("group_id", rowData.group_id)
    .lte("start_row", rowData.row_number)
    .gte("end_row", rowData.row_number)
    .limit(1)
    .maybeSingle();

  if (assignmentError) {
    console.error("Row assignment validation error:", assignmentError);
    throw new Error("Failed to validate row assignment.");
  }

  if (!assignmentData) {
    throw new Error("Selected row is not linked to the selected variety");
  }
}

async function getRowTotalStems(rowId: string, organizationId: string): Promise<number> {
  const { data, error } = await supabase
    .from("greenhouse_rows")
    .select("slab_count, plants_per_slab, stems_per_plant")
    .eq("id", rowId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (error) {
    console.error("Greenhouse row fetch error (daily yield sample edit):", error);
    throw new Error("Failed to load row details.");
  }

  if (!data) {
    throw new Error("Selected row was not found");
  }

  const slabCount = Number(data.slab_count);
  const plantsPerSlab = Number(data.plants_per_slab);
  const stemsPerPlant = Number(data.stems_per_plant);

  if (
    !Number.isFinite(slabCount) ||
    slabCount < 0 ||
    !Number.isFinite(plantsPerSlab) ||
    plantsPerSlab < 0 ||
    !Number.isFinite(stemsPerPlant) ||
    stemsPerPlant <= 0
  ) {
    throw new Error("Selected row does not have a valid stem count.");
  }

  const totalPlants = slabCount * plantsPerSlab;
  const totalStems = totalPlants * stemsPerPlant;

  if (!Number.isFinite(totalStems) || totalStems <= 0) {
    throw new Error("Selected row does not have a valid stem count.");
  }

  return totalStems;
}

// Suppress unused constants warning — kept for clarity in case of future use.
void DEFAULT_KG_PER_FULL_BIN;
void DEFAULT_KG_PER_CASE;

const mobileDailyYieldRouter = Router();

// Reads: mobile:daily_yield lets field pickers load their options and review samples.
// yield:view / yield:edit also grant access so desktop supervisors can review.
const canView = requireAnyPermission(["mobile:daily_yield", "yield:view", "yield:edit"]);

// Writes: mobile:daily_yield lets pickers submit samples and adjust settings.
// yield:edit also grants access for supervisors.
const canWrite = requireAnyPermission(["mobile:daily_yield", "yield:edit"]);

mobileDailyYieldRouter.get("/mobile/daily-yield/options", canView, async (req, res) => {
  const organizationId = req.organizationId;

  try {
    const [options, binSettings] = await Promise.all([
      fetchRowsLinkedToActiveVarieties(organizationId),
      getCurrentBinSettings(organizationId)
    ]);

    return res.json({
      varieties: options.varieties,
      rows: options.rows,
      casesPerBin: binSettings.casesPerBin
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load options";
    return res.status(500).json({ message });
  }
});

mobileDailyYieldRouter.get("/mobile/daily-yield/settings", canView, async (req, res) => {
  const organizationId = req.organizationId;

  try {
    const settings = await getCurrentBinSettings(organizationId);
    return res.json({
      cases_per_bin: settings.casesPerBin,
      kg_per_full_bin: settings.pickingBinKg ?? 0,
      kg_per_case: settings.caseKg ?? 0
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load settings";
    return res.status(500).json({ message });
  }
});

mobileDailyYieldRouter.put("/mobile/daily-yield/settings", canWrite, async (req, res) => {
  const organizationId = req.organizationId;
  let casesPerBin: number;

  try {
    const body = req.body as Record<string, unknown>;
    casesPerBin = parseCasesPerBin(body.cases_per_bin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }

  const now = new Date().toISOString();

  const { data: currentSetting, error: currentError } = await supabase
    .from("daily_yield_bin_settings")
    .select("id")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (currentError) {
    return sendSafeError(res, 500, "Failed to load bin settings.", "Bin settings fetch error:", currentError);
  }

  if (currentSetting) {
    const { data, error } = await supabase
      .from("daily_yield_bin_settings")
      .update({ cases_per_bin: casesPerBin, updated_at: now })
      .eq("id", currentSetting.id)
      .eq("organization_id", organizationId)
      .select("id, cases_per_bin, created_at, updated_at")
      .single();

    if (error) {
      return sendSafeError(res, 500, "Failed to update bin settings.", "Bin settings update error:", error);
    }

    return res.json(data);
  }

  const { data, error } = await supabase
    .from("daily_yield_bin_settings")
    .insert({ organization_id: organizationId, cases_per_bin: casesPerBin, updated_at: now })
    .select("id, cases_per_bin, created_at, updated_at")
    .single();

  if (error) {
    return sendSafeError(res, 500, "Failed to create bin settings.", "Bin settings insert error:", error);
  }

  return res.status(201).json(data);
});

mobileDailyYieldRouter.post("/mobile/daily-yield/samples", canWrite, async (req, res) => {
  const organizationId = req.organizationId;
  let payload: MobileYieldSamplePayload;

  try {
    payload = validateSamplePayload(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }

  try {
    await ensureRowLinkedToVariety(payload.variety_id, payload.row_id, organizationId);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid row/variety selection";
    return res.status(400).json({ message });
  }

  const { data, error } = await supabase
    .from("daily_yield_samples")
    .insert({
      organization_id: organizationId,
      variety_id: payload.variety_id,
      row_id: payload.row_id,
      phase_id: payload.phase_id,
      phase_name: payload.phase_name,
      row_label: payload.row_label,
      row_number: payload.row_number,
      bin_fill_percent: payload.percent_full,
      percent_full: payload.percent_full,
      kg_per_full_bin: payload.kg_per_full_bin,
      kg_per_case: payload.kg_per_case,
      calculated_sample_kg: payload.calculated_sample_kg,
      calculated_kg_per_stem: payload.calculated_kg_per_stem,
      sample_date: payload.sample_date,
      session_year: payload.session_year,
      session_week: payload.session_week,
      created_by: req.userId ?? null
    })
    .select("*")
    .single();

  if (error) {
    return sendSafeError(res, 500, "Failed to save yield sample.", "Daily yield sample insert error:", error);
  }

  return res.status(201).json(data);
});

mobileDailyYieldRouter.patch("/mobile/daily-yield/samples/:id", canWrite, async (req, res) => {
  const organizationId = req.organizationId;
  let sampleId: string;
  let nextPercent: number;

  try {
    sampleId = parseId(req.params.id, "id");
    const body = req.body as Record<string, unknown>;
    nextPercent = parseBinFillPercent(body.percent_full ?? body.bin_fill_percent);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }

  const { data: existing, error: existingError } = await supabase
    .from("daily_yield_samples")
    .select("id, row_id, kg_per_full_bin")
    .eq("id", sampleId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (existingError) {
    return sendSafeError(
      res,
      500,
      "Failed to load yield sample.",
      "Daily yield sample fetch error:",
      existingError
    );
  }

  if (!existing) {
    return res.status(404).json({ message: "Yield sample not found." });
  }

  const kgPerFullBin = Number(existing.kg_per_full_bin ?? 0);
  if (!Number.isFinite(kgPerFullBin) || kgPerFullBin < 0) {
    return res.status(400).json({ message: "Saved sample has an invalid kg_per_full_bin value." });
  }

  let totalStems: number;
  try {
    totalStems = await getRowTotalStems(existing.row_id, organizationId);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load row details.";
    return res.status(400).json({ message });
  }

  const { calculatedSampleKg, calculatedKgPerStem } = calculateSampleMetrics(
    nextPercent,
    kgPerFullBin,
    totalStems
  );

  const { data: updated, error: updateError } = await supabase
    .from("daily_yield_samples")
    .update({
      bin_fill_percent: nextPercent,
      percent_full: nextPercent,
      calculated_sample_kg: calculatedSampleKg,
      calculated_kg_per_stem: calculatedKgPerStem
    })
    .eq("id", sampleId)
    .eq("organization_id", organizationId)
    .select("*")
    .single();

  if (updateError) {
    return sendSafeError(
      res,
      500,
      "Failed to update yield sample.",
      "Daily yield sample update error:",
      updateError
    );
  }

  return res.json(updated);
});

mobileDailyYieldRouter.get("/mobile/daily-yield/samples", canView, async (req, res) => {
  const organizationId = req.organizationId;

  try {
    const varietyId = parseId(req.query.variety_id, "variety_id");
    const sessionYear = parseRequiredInteger(req.query.session_year, "session_year");
    const sessionWeek = parseRequiredInteger(req.query.session_week, "session_week");

    const { data, error } = await supabase
      .from("daily_yield_samples")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("variety_id", varietyId)
      .eq("session_year", sessionYear)
      .eq("session_week", sessionWeek)
      .order("created_at", { ascending: true });

    if (error) {
      return sendSafeError(res, 500, "Failed to load yield samples.", "Daily yield samples fetch error:", error);
    }

    return res.json(data ?? []);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load samples";
    return res.status(400).json({ message });
  }
});

mobileDailyYieldRouter.delete("/mobile/daily-yield/samples/:id", canWrite, async (req, res) => {
  const organizationId = req.organizationId;

  try {
    const sampleId = parseId(req.params.id, "id");

    const { error } = await supabase
      .from("daily_yield_samples")
      .delete()
      .eq("id", sampleId)
      .eq("organization_id", organizationId);

    if (error) {
      return sendSafeError(res, 500, "Failed to delete yield sample.", "Daily yield sample delete error:", error);
    }

    return res.status(204).send();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to delete sample";
    return res.status(400).json({ message });
  }
});

mobileDailyYieldRouter.delete("/mobile/daily-yield/samples", canWrite, async (req, res) => {
  const organizationId = req.organizationId;

  try {
    const varietyId = parseId(req.query.variety_id, "variety_id");
    const sessionYear = parseRequiredInteger(req.query.session_year, "session_year");
    const sessionWeek = parseRequiredInteger(req.query.session_week, "session_week");

    const { error } = await supabase
      .from("daily_yield_samples")
      .delete()
      .eq("organization_id", organizationId)
      .eq("variety_id", varietyId)
      .eq("session_year", sessionYear)
      .eq("session_week", sessionWeek);

    if (error) {
      return sendSafeError(res, 500, "Failed to delete yield samples.", "Daily yield samples delete error:", error);
    }

    return res.status(204).send();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to reset samples";
    return res.status(400).json({ message });
  }
});

export class ProjectionSamplesError extends Error {
  constructor(readonly details: unknown) {
    super("Projection samples fetch error");
  }
}

export type TodayProjectionEntry = {
  varietyId: string;
  varietyName: string;
  color: string;
  projectedKg: number;
  projectedCases: number;
  sampledRowCount: number;
  lastSampleDate: string;
  lastUpdatedAt: string;
  lastEnteredByName: string | null;
  lastEnteredByInitials: string | null;
};

export type TodayProjection =
  | { hasProjection: false }
  | {
      hasProjection: true;
      sessionYear: number;
      sessionWeek: number;
      sampledRowCount: number;
      byVariety: TodayProjectionEntry[];
      byColor: Array<{ color: string; totalCases: number }>;
      grandTotal: number;
    };

/**
 * This week's Daily Yield Projection: the average kg per stem of this week's
 * samples × the variety's linked stems, in kg and cases. Shared by the mobile
 * route below and the desktop Daily Yield page, so both show the same numbers.
 */
export async function computeTodayProjection(
  organizationId: string,
  now: Date = new Date()
): Promise<TodayProjection> {
  // This week is the organization's Monday–Sunday week (America/Toronto),
  // and a sample belongs to the week of its sample date — the same rule the
  // retention cleanup uses — never the server's UTC clock.
  const orgWeek = currentOrgWeek(now);
  const sessionWeek = orgWeek.week;
  const sessionYear = orgWeek.year;

  {
    const [samplesResult, optionsResult, binSettings] = await Promise.all([
      supabase
        .from("daily_yield_samples")
        .select("variety_id, calculated_kg_per_stem, sample_date, created_at, created_by")
        .eq("organization_id", organizationId)
        .gte("sample_date", orgWeek.start)
        .lte("sample_date", orgWeek.end),
      fetchRowsLinkedToActiveVarieties(organizationId),
      getCurrentBinSettings(organizationId)
    ]);

    if (samplesResult.error) {
      throw new ProjectionSamplesError(samplesResult.error);
    }

    const samples = samplesResult.data ?? [];
    const varieties = optionsResult.varieties;
    const linkedRows = optionsResult.rows;

    const settings: CaseSettings = {
      kgPerCase: binSettings.caseKg,
      kgPerFullBin: binSettings.pickingBinKg,
      casesPerBin: binSettings.casesPerBin
    };

    if (!casesBasisFor(settings)) {
      return { hasProjection: false };
    }

    const samplesByVariety = new Map<string, number[]>();
    const latestSampleByVariety = new Map<
      string,
      { sampleDate: string; createdAt: string; createdBy: string | null }
    >();
    for (const sample of samples) {
      const kg = validKgPerStem(sample.calculated_kg_per_stem);
      if (kg === null) continue;
      const list = samplesByVariety.get(sample.variety_id) ?? [];
      list.push(kg);
      samplesByVariety.set(sample.variety_id, list);

      const current = latestSampleByVariety.get(sample.variety_id);
      if (!current || sample.created_at > current.createdAt) {
        latestSampleByVariety.set(sample.variety_id, {
          sampleDate: sample.sample_date,
          createdAt: sample.created_at,
          createdBy: sample.created_by
        });
      }
    }

    const stemsByVariety = linkedStemsByVariety(linkedRows);

    const varietyColorById = new Map<string, string>();
    const varietyNameById = new Map<string, string>();
    for (const variety of varieties) {
      if (variety.color) varietyColorById.set(variety.id, variety.color);
      varietyNameById.set(variety.id, variety.name);
    }

    let totalSampledRows = 0;
    const byVariety: Array<{
      varietyId: string;
      varietyName: string;
      color: string;
      projectedKg: number;
      projectedCases: number;
      sampledRowCount: number;
      lastSampleDate: string;
      lastUpdatedAt: string;
      lastEnteredByUserId: string | null;
    }> = [];
    const colorTotals = new Map<string, number>();

    // Every variety with at least one valid sample this week and a complete
    // projection gets its own card — see MobileDailyYieldPage.tsx for the
    // separate, unrelated 4-sample threshold of the mobile picker's preview.
    for (const [varietyId, kgValues] of samplesByVariety.entries()) {
      const projection = projectVariety({
        validSampleCount: kgValues.length,
        kgPerStemSum: sumKgPerStem(kgValues),
        linkedStems: stemsByVariety.get(varietyId) ?? 0,
        settings
      });
      if (projection.projectedKg === null || projection.projectedCases === null) continue;
      const { projectedKg, projectedCases } = projection;
      totalSampledRows += kgValues.length;
      const color = varietyColorById.get(varietyId) ?? "unknown";
      const latest = latestSampleByVariety.get(varietyId);
      byVariety.push({
        varietyId,
        varietyName: varietyNameById.get(varietyId) ?? "Unknown",
        color,
        projectedKg,
        projectedCases,
        sampledRowCount: kgValues.length,
        lastSampleDate: latest?.sampleDate ?? "",
        lastUpdatedAt: latest?.createdAt ?? "",
        lastEnteredByUserId: latest?.createdBy ?? null
      });
      colorTotals.set(color, (colorTotals.get(color) ?? 0) + projectedCases);
    }

    if (byVariety.length === 0) {
      return { hasProjection: false };
    }

    const enteredByUserIds = Array.from(
      new Set(byVariety.map((entry) => entry.lastEnteredByUserId).filter((id): id is string => !!id))
    );
    const identityByUserId = new Map<string, { name: string; initials: string }>();
    await Promise.all(
      enteredByUserIds.map(async (userId) => {
        try {
          const actor = await resolveActor(userId);
          identityByUserId.set(userId, { name: actor.name, initials: actor.initials });
        } catch {
          // Leave unresolved — surfaced as null below rather than failing the whole projection.
        }
      })
    );

    const byColor = Array.from(colorTotals.entries())
      .map(([color, totalCases]) => ({ color, totalCases }))
      .sort((a, b) => a.color.localeCompare(b.color));

    const grandTotal = byColor.reduce((sum, e) => sum + e.totalCases, 0);

    return {
      hasProjection: true,
      sessionYear,
      sessionWeek,
      sampledRowCount: totalSampledRows,
      byVariety: byVariety
        .sort((a, b) => a.color.localeCompare(b.color) || a.varietyName.localeCompare(b.varietyName))
        .map(({ lastEnteredByUserId, ...entry }) => ({
          ...entry,
          lastEnteredByName: lastEnteredByUserId ? identityByUserId.get(lastEnteredByUserId)?.name ?? null : null,
          lastEnteredByInitials: lastEnteredByUserId
            ? identityByUserId.get(lastEnteredByUserId)?.initials ?? null
            : null
        })),
      byColor,
      grandTotal
    };
  }
}

mobileDailyYieldRouter.get("/mobile/daily-yield/today-projection", canView, async (req, res) => {
  try {
    return res.json(await computeTodayProjection(req.organizationId));
  } catch (error) {
    if (error instanceof ProjectionSamplesError) {
      return sendSafeError(res, 500, "Failed to load yield projection.", "Projection samples fetch error:", error.details);
    }
    const message = error instanceof Error ? error.message : "Failed to load yield projection";
    return res.status(500).json({ message });
  }
});

export { mobileDailyYieldRouter };
