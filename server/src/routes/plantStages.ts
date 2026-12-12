// Plant Stages (migration 0168): actual propagation dates per batch.
//
// A batch is one sowing of one variety in one season: its label tells it
// apart from the variety's other batches that season. It records when the
// plants were Seeded, First emerged, Transplanted to a larger plug or pot and
// Placed in greenhouse. Every stage is optional (crops skip steps, dates get
// missed); dates that are filled in must be in order and not in the future.
// A batch can be started before any rows are assigned or any planting
// exists, and linked to a planting of its variety later. These are actual
// dates; planned dates stay on plantings and are only shown alongside.
//
// Only varieties with Track plant stages turned on take new batches or new
// dates. Turning it off makes that variety's batches read-only; nothing is
// deleted and the report still shows them.
//
// Permissions: view with plant_stages:view, plant_stages:edit or
// mobile:plant_stages; log with plant_stages:edit or mobile:plant_stages.
// Owners and admins can do both.
import { Router } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requireAnyPermission } from "../middleware/requirePermission";
import { loadCatalogProducts } from "../utils/organizationProducts";
import { fetchAll, isoDate } from "./plantings";
import {
  STAGE_KEYS,
  isIsoDate,
  nextStage,
  organizationToday,
  stageDurations,
  stageLabel,
  stageOrderProblem,
  type StageDates,
  type StageKey
} from "../utils/plantStages";

export const PLANT_STAGES_VIEW_PERMISSIONS = ["plant_stages:view", "plant_stages:edit", "mobile:plant_stages"];
export const PLANT_STAGES_EDIT_PERMISSIONS = ["plant_stages:edit", "mobile:plant_stages"];

const plantStagesRouter = Router();
const canView = requireAnyPermission(PLANT_STAGES_VIEW_PERMISSIONS);
const canEdit = requireAnyPermission(PLANT_STAGES_EDIT_PERMISSIONS);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BATCH_COLUMNS =
  "id, variety_id, planting_id, season, label, seeded_on, first_emerged_on, transplanted_on, placed_in_greenhouse_on, status, notes, created_at, updated_at";

class InputError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

type BatchRow = StageDates & {
  id: string;
  variety_id: string;
  planting_id: string | null;
  season: number;
  label: string;
  status: "active" | "finished";
  notes: string | null;
  created_at: string;
  updated_at: string;
};
type VarietyRow = { id: string; name: string; product_code: string; status: string; track_stages: boolean };
type PlantingRow = { id: string; variety_id: string; planting_date: string; pull_out_date: string | null };

function toBatch(row: Record<string, unknown>): BatchRow {
  const dates = Object.fromEntries(STAGE_KEYS.map((k) => [k, isoDate(row[k])])) as StageDates;
  return {
    ...dates,
    id: String(row.id),
    variety_id: String(row.variety_id),
    planting_id: (row.planting_id as string | null) ?? null,
    season: Number(row.season),
    label: String(row.label),
    status: row.status === "finished" ? "finished" : "active",
    notes: (row.notes as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at)
  };
}

function parseSeason(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n) || n < 2000 || n > 2100) throw new InputError("season must be a year between 2000 and 2100");
  return n;
}

function parseLabel(value: unknown): string {
  const label = typeof value === "string" ? value.trim() : "";
  if (!label) throw new InputError("Batch name is required");
  if (label.length > 60) throw new InputError("Batch name can be at most 60 characters");
  return label;
}

function parseNotes(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new InputError("notes must be text");
  const notes = value.trim();
  if (notes.length > 2000) throw new InputError("Notes can be at most 2,000 characters");
  return notes || null;
}

/** The stage dates this request sets (null clears one); absent stages are left out. */
function parseStageDates(body: Record<string, unknown>, today: string): Partial<StageDates> {
  const out: Partial<StageDates> = {};
  for (const key of STAGE_KEYS) {
    if (!(key in body) || body[key] === undefined) continue;
    const value = body[key];
    if (value === null || value === "") {
      out[key] = null;
    } else if (!isIsoDate(value)) {
      throw new InputError(`${stageLabel(key)} must be a date (YYYY-MM-DD)`);
    } else if (value > today) {
      throw new InputError(`${stageLabel(key)} can't be in the future (today is ${today}).`);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function checkOrder(dates: StageDates) {
  const problem = stageOrderProblem(dates);
  if (problem) throw new InputError(problem);
}

async function loadVariety(id: unknown, organizationId: string): Promise<VarietyRow> {
  if (typeof id !== "string" || !UUID.test(id)) throw new InputError("Choose a variety");
  const { data, error } = await supabase
    .from("varieties")
    .select("id, name, product_code, status, track_stages")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new InputError("Variety not found", 404);
  return data as VarietyRow;
}

function requireTracking(variety: VarietyRow) {
  if (!variety.track_stages) {
    throw new InputError(
      `Track plant stages is off for ${variety.name}. Turn it on in Setup → Varieties to log stages; its history is kept either way.`,
      409
    );
  }
}

async function loadBatch(id: string, organizationId: string): Promise<BatchRow> {
  if (!UUID.test(id)) throw new InputError("Batch not found", 404);
  const { data, error } = await supabase
    .from("plant_stage_batches")
    .select(BATCH_COLUMNS)
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new InputError("Batch not found", 404);
  return toBatch(data as Record<string, unknown>);
}

async function checkPlanting(plantingId: unknown, variety: VarietyRow, organizationId: string): Promise<string | null> {
  if (plantingId === null || plantingId === "") return null;
  if (typeof plantingId !== "string" || !UUID.test(plantingId)) throw new InputError("Planting not found", 404);
  const { data, error } = await supabase
    .from("plantings")
    .select("id, variety_id")
    .eq("id", plantingId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new InputError("Planting not found", 404);
  if ((data as { variety_id: string }).variety_id !== variety.id) {
    throw new InputError(`That planting isn't ${variety.name}. A batch can only be linked to a planting of its own variety.`);
  }
  return plantingId;
}

/** "Batch 1", "Batch 2", …: the first one the variety doesn't use that season. */
async function nextLabel(organizationId: string, varietyId: string, season: number): Promise<string> {
  const { data, error } = await supabase
    .from("plant_stage_batches")
    .select("label")
    .eq("organization_id", organizationId)
    .eq("variety_id", varietyId)
    .eq("season", season);
  if (error) throw error;
  const used = new Set(((data ?? []) as { label: string }[]).map((r) => r.label.toLowerCase()));
  for (let n = 1; ; n += 1) {
    if (!used.has(`batch ${n}`)) return `Batch ${n}`;
  }
}

function handleError(res: Parameters<typeof sendSafeError>[0], error: unknown, message: string, context: string) {
  if (error instanceof InputError) return res.status(error.status).json({ message: error.message });
  const code = (error as { code?: string } | null)?.code;
  if (code === "23505") {
    return res.status(409).json({ message: "This variety already has a batch with that name this season. Choose another name." });
  }
  if (code === "23514") {
    const text = (error as { message?: string }).message ?? "";
    return res.status(400).json({
      message: /stage_order/.test(text) ? "Stage dates must be in order: Seeded, First emerged, Transplanted, Placed in greenhouse." : text
    });
  }
  return sendSafeError(res, 500, message, context, error);
}

async function loadContext(organizationId: string) {
  const [varieties, plantings, catalog] = await Promise.all([
    fetchAll<VarietyRow>((from, to) =>
      supabase
        .from("varieties")
        .select("id, name, product_code, status, track_stages")
        .eq("organization_id", organizationId)
        .order("name", { ascending: true })
        .range(from, to)
    ),
    fetchAll<Record<string, unknown>>((from, to) =>
      supabase
        .from("plantings")
        .select("id, variety_id, planting_date, pull_out_date")
        .eq("organization_id", organizationId)
        .order("planting_date", { ascending: true })
        .range(from, to)
    ),
    loadCatalogProducts()
  ]);
  return {
    varieties: new Map(varieties.map((v) => [v.id, v])),
    varietyList: varieties,
    plantings: new Map<string, PlantingRow>(
      plantings.map((p) => [
        String(p.id),
        { id: String(p.id), variety_id: String(p.variety_id), planting_date: isoDate(p.planting_date) as string, pull_out_date: isoDate(p.pull_out_date) }
      ])
    ),
    cropNames: new Map(catalog.map((c) => [c.code, c.name]))
  };
}

type Context = Awaited<ReturnType<typeof loadContext>>;

function describeBatch(batch: BatchRow, ctx: Context) {
  const variety = ctx.varieties.get(batch.variety_id);
  const planting = batch.planting_id ? ctx.plantings.get(batch.planting_id) ?? null : null;
  return {
    ...batch,
    variety_name: variety?.name ?? "Unknown variety",
    product_code: variety?.product_code ?? null,
    crop_name: variety ? ctx.cropNames.get(variety.product_code) ?? variety.product_code : null,
    tracking: variety?.track_stages === true,
    next_stage: nextStage(batch),
    // Planned dates, from the linked planting: shown next to the actual ones, never mixed in.
    planting: planting ? { id: planting.id, planting_date: planting.planting_date, pull_out_date: planting.pull_out_date } : null,
    ...stageDurations(batch)
  };
}

async function loadBatches(organizationId: string, season: number | null) {
  return fetchAll<Record<string, unknown>>((from, to) => {
    let q = supabase.from("plant_stage_batches").select(BATCH_COLUMNS).eq("organization_id", organizationId);
    if (season !== null) q = q.eq("season", season);
    return q.order("season", { ascending: false }).order("created_at", { ascending: true }).range(from, to);
  }).then((rows) => rows.map(toBatch));
}

async function loadSeasons(organizationId: string): Promise<number[]> {
  const rows = await fetchAll<{ season: number }>((from, to) =>
    supabase.from("plant_stage_batches").select("season").eq("organization_id", organizationId).range(from, to)
  );
  return Array.from(new Set(rows.map((r) => Number(r.season)))).sort((a, b) => b - a);
}

function seasonFilter(value: unknown): number | null {
  if (value === undefined || value === "" || value === "all") return null;
  return parseSeason(value);
}

const byBatchOrder = (a: ReturnType<typeof describeBatch>, b: ReturnType<typeof describeBatch>) =>
  (a.crop_name ?? "").localeCompare(b.crop_name ?? "") ||
  a.variety_name.localeCompare(b.variety_name) ||
  b.season - a.season ||
  (a.seeded_on ?? "9999").localeCompare(b.seeded_on ?? "9999") ||
  a.label.localeCompare(b.label, undefined, { numeric: true });

// Everything a logging screen needs: today, the varieties (with tracking),
// seasons that have batches, and the batches themselves.
plantStagesRouter.get("/plant-stages/batches", canView, async (req, res) => {
  const organizationId = req.organizationId;
  try {
    const season = seasonFilter(req.query.season);
    const status = typeof req.query.status === "string" ? req.query.status : "all";
    if (!["active", "finished", "all"].includes(status)) throw new InputError("status must be active, finished or all");
    const [ctx, batches, seasons] = await Promise.all([loadContext(organizationId), loadBatches(organizationId, season), loadSeasons(organizationId)]);
    const list = batches
      .filter((b) => status === "all" || b.status === status)
      .map((b) => describeBatch(b, ctx))
      .sort(byBatchOrder);
    return res.json({
      today: organizationToday(),
      seasons,
      varieties: ctx.varietyList.map((v) => ({
        id: v.id,
        name: v.name,
        product_code: v.product_code,
        crop_name: ctx.cropNames.get(v.product_code) ?? v.product_code,
        status: v.status,
        track_stages: v.track_stages === true
      })),
      batches: list
    });
  } catch (error) {
    return handleError(res, error, "Failed to load plant stages.", "Plant stage batches fetch error:");
  }
});

plantStagesRouter.post("/plant-stages/batches", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const body = (req.body ?? {}) as Record<string, unknown>;
  try {
    const variety = await loadVariety(body.variety_id, organizationId);
    requireTracking(variety);
    const today = organizationToday();
    const dates = { seeded_on: null, first_emerged_on: null, transplanted_on: null, placed_in_greenhouse_on: null, ...parseStageDates(body, today) };
    checkOrder(dates);
    const season =
      body.season !== undefined && body.season !== null && body.season !== ""
        ? parseSeason(body.season)
        : Number((dates.seeded_on ?? today).slice(0, 4));
    const label = body.label === undefined || body.label === null || body.label === "" ? await nextLabel(organizationId, variety.id, season) : parseLabel(body.label);
    const planting_id = body.planting_id === undefined ? null : await checkPlanting(body.planting_id, variety, organizationId);

    const { data, error } = await supabase
      .from("plant_stage_batches")
      .insert({
        organization_id: organizationId,
        variety_id: variety.id,
        planting_id,
        season,
        label,
        ...dates,
        notes: parseNotes(body.notes),
        created_by: req.userId ?? null,
        updated_by: req.userId ?? null
      })
      .select(BATCH_COLUMNS)
      .single();
    if (error) throw error;
    const ctx = await loadContext(organizationId);
    return res.status(201).json(describeBatch(toBatch(data as Record<string, unknown>), ctx));
  } catch (error) {
    return handleError(res, error, "Failed to start the batch.", "Plant stage batch insert error:");
  }
});

// Log or correct stage dates (null clears one), rename, change season,
// link or unlink a planting, finish or reopen. Absent fields are unchanged.
plantStagesRouter.patch("/plant-stages/batches/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const body = (req.body ?? {}) as Record<string, unknown>;
  try {
    const batch = await loadBatch(String(req.params.id), organizationId);
    const variety = await loadVariety(batch.variety_id, organizationId);
    requireTracking(variety);
    if ("variety_id" in body && body.variety_id !== batch.variety_id) {
      throw new InputError("A batch's variety can't be changed. Start a new batch for the other variety.");
    }

    const changes: Record<string, unknown> = {};
    const stageChanges = parseStageDates(body, organizationToday());
    const dates: StageDates = { ...batch, ...stageChanges };
    checkOrder(dates);
    Object.assign(changes, stageChanges);

    if ("season" in body) changes.season = parseSeason(body.season);
    if ("label" in body) changes.label = parseLabel(body.label);
    if ("notes" in body) changes.notes = parseNotes(body.notes);
    if ("status" in body) {
      if (body.status !== "active" && body.status !== "finished") throw new InputError("status must be active or finished");
      changes.status = body.status;
    }
    if ("planting_id" in body) changes.planting_id = await checkPlanting(body.planting_id, variety, organizationId);

    if (Object.keys(changes).length === 0) throw new InputError("Nothing to change");

    const { data, error } = await supabase
      .from("plant_stage_batches")
      .update({ ...changes, updated_by: req.userId ?? null, updated_at: new Date().toISOString() })
      .eq("id", batch.id)
      .eq("organization_id", organizationId)
      .select(BATCH_COLUMNS)
      .single();
    if (error) throw error;
    const ctx = await loadContext(organizationId);
    return res.json(describeBatch(toBatch(data as Record<string, unknown>), ctx));
  } catch (error) {
    return handleError(res, error, "Failed to save the batch.", "Plant stage batch update error:");
  }
});

plantStagesRouter.delete("/plant-stages/batches/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  try {
    const batch = await loadBatch(String(req.params.id), organizationId);
    requireTracking(await loadVariety(batch.variety_id, organizationId));
    const { error } = await supabase.from("plant_stage_batches").delete().eq("id", batch.id).eq("organization_id", organizationId);
    if (error) throw error;
    return res.status(204).send();
  } catch (error) {
    return handleError(res, error, "Failed to delete the batch.", "Plant stage batch delete error:");
  }
});

// The plantings a batch can be linked to: its own variety's, newest first.
plantStagesRouter.get("/plant-stages/batches/:id/plantings", canView, async (req, res) => {
  const organizationId = req.organizationId;
  try {
    const batch = await loadBatch(String(req.params.id), organizationId);
    const { data, error } = await supabase
      .from("plantings")
      .select("id, planting_date, pull_out_date")
      .eq("organization_id", organizationId)
      .eq("variety_id", batch.variety_id)
      .order("planting_date", { ascending: false });
    if (error) throw error;
    return res.json(
      ((data ?? []) as Record<string, unknown>[]).map((p) => ({
        id: String(p.id),
        planting_date: isoDate(p.planting_date),
        pull_out_date: isoDate(p.pull_out_date)
      }))
    );
  } catch (error) {
    return handleError(res, error, "Failed to load plantings.", "Plant stage plantings fetch error:");
  }
});

// Stage history: one line per batch, grouped by crop and variety, for one
// season or all. Durations are blank when either date is missing; batches of
// the same variety stay separate lines (never averaged together).
plantStagesRouter.get("/plant-stages/report", canView, async (req, res) => {
  const organizationId = req.organizationId;
  try {
    const season = seasonFilter(req.query.season);
    const [ctx, batches, seasons] = await Promise.all([loadContext(organizationId), loadBatches(organizationId, season), loadSeasons(organizationId)]);
    const rows = batches.map((b) => describeBatch(b, ctx)).sort(byBatchOrder);

    type Group = { product_code: string | null; crop_name: string | null; varieties: { variety_id: string; variety_name: string; tracking: boolean; batches: typeof rows }[] };
    const crops: Group[] = [];
    for (const row of rows) {
      let crop = crops.find((c) => c.product_code === row.product_code);
      if (!crop) {
        crop = { product_code: row.product_code, crop_name: row.crop_name, varieties: [] };
        crops.push(crop);
      }
      let variety = crop.varieties.find((v) => v.variety_id === row.variety_id);
      if (!variety) {
        variety = { variety_id: row.variety_id, variety_name: row.variety_name, tracking: row.tracking, batches: [] };
        crop.varieties.push(variety);
      }
      variety.batches.push(row);
    }
    return res.json({ season, seasons, crops });
  } catch (error) {
    return handleError(res, error, "Failed to load the stage history.", "Plant stage report error:");
  }
});

export { plantStagesRouter };
export type { StageKey };
