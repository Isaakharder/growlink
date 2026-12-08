// Dated plantings (migration 0162, PREVIEW for review): a planting is one
// variety on a set of rows from its planting date to its optional pull-out
// date. Add planting is one flow: choose a crop and an existing variety or
// name a new one, set the dates, Link rows (checked, not saved), then Save
// planting writes the new variety (if any), the planting and its rows in one
// transaction (create_planting_with_rows), so a failed save leaves nothing.
// Varieties keep only reusable details (name, crop, case weight, colour); the
// dates and rows belong to the planting, so a variety can be planted again
// next season.
//
// Nothing is ended or replaced silently. Saving rows that another planting
// occupies at an overlapping time (or indefinitely, when it has no pull-out
// date) is refused with 409 and the list of rows and plantings, so the person
// can leave those rows out or set the other planting's pull-out date
// themselves. The database (0162's triggers) backs this up against
// concurrent saves.
//
// "Today" is the organization's local date. GET /dated-plantings/on answers
// "what is in the ground on date D", which is what live reports would read
// for today and historical reports for their own date.
//
// This router never reads or writes greenhouse_variety_assignments.
import { Router, type Response } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requireAnyPermission, requirePermission } from "../middleware/requirePermission";
import { fetchAll, isoDate, loadPlantsGreenhouse } from "./plantings";
import { loadOrganizationProducts } from "../utils/organizationProducts";

const datedPlantingsRouter = Router();
const canView = requireAnyPermission(["greenhouse_setup:view", "greenhouse_setup:edit"]);
const canEdit = requirePermission("greenhouse_setup:edit");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ROWS = 5000;

class InputError extends Error {
  constructor(message: string, readonly status = 400, readonly body: Record<string, unknown> = {}) {
    super(message);
  }
}

type RowRef = { group_id: string; row_number: number };
type PlantingRecord = { id: string; variety_id: string; planting_date: string; pull_out_date: string | null; notes: string | null };
export type RowConflict = {
  group_id: string;
  row_number: number;
  planting_id: string;
  variety_id: string;
  variety_name: string;
  planting_date: string;
  pull_out_date: string | null;
  /** The other planting's own pull-out date for this row (partial pull-out), if any. */
  row_pull_out_date: string | null;
};
type PlantingRow = RowRef & { planting_id: string; pull_out_date: string | null };

const rowKey = (r: RowRef) => `${r.group_id}:${r.row_number}`;

type GreenhouseRow = Awaited<ReturnType<typeof loadPlantsGreenhouse>>["rows"][number];
/** A row's m² on a date: the measured size in effect then (0163), else today's Greenhouse Setup value. */
function areaOn(row: GreenhouseRow, date: string): number | null {
  if (!("measurements" in row) || !row.measurements) return row.area_m2;
  let area: number | null = null;
  let found = false;
  for (const v of row.measurements) {
    if (v.effective_from === null || v.effective_from <= date) {
      area = v.area_m2;
      found = true;
    }
  }
  return found ? area : null;
}

function parseDate(value: unknown, field: string, required: boolean): string | null {
  if (value === undefined || value === null || value === "") {
    if (required) throw new InputError(`${field} is required`);
    return null;
  }
  if (typeof value !== "string" || !ISO_DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new InputError(`${field} must be a date (YYYY-MM-DD)`);
  }
  return value;
}

function parseRows(value: unknown): RowRef[] {
  if (!Array.isArray(value)) throw new InputError("rows must be a list");
  if (value.length > MAX_ROWS) throw new InputError(`At most ${MAX_ROWS} rows`);
  const seen = new Map<string, RowRef>();
  for (const raw of value) {
    const r = raw as Record<string, unknown>;
    const group_id = typeof r?.group_id === "string" ? r.group_id : "";
    const row_number = Number(r?.row_number);
    if (!UUID.test(group_id) || !Number.isInteger(row_number) || row_number < 1) {
      throw new InputError("Each row needs a group_id and a row_number of 1 or more");
    }
    seen.set(rowKey({ group_id, row_number }), { group_id, row_number });
  }
  return Array.from(seen.values());
}

/** Two date ranges overlap; both ends are inclusive and a missing pull-out date runs on indefinitely. */
export function rangesOverlap(aStart: string, aEnd: string | null, bStart: string, bEnd: string | null): boolean {
  return aStart <= (bEnd ?? "9999-12-31") && bStart <= (aEnd ?? "9999-12-31");
}

/** A row's last day in the ground: the earlier of its own pull-out date and its planting's (null = open-ended). */
export function rowEnd(rowPullOut: string | null, plantingPullOut: string | null): string | null {
  if (rowPullOut && plantingPullOut) return rowPullOut < plantingPullOut ? rowPullOut : plantingPullOut;
  return rowPullOut ?? plantingPullOut;
}

function toPlanting(row: Record<string, unknown>): PlantingRecord {
  return {
    id: String(row.id),
    variety_id: String(row.variety_id),
    planting_date: isoDate(row.planting_date) as string,
    pull_out_date: isoDate(row.pull_out_date),
    notes: (row.notes as string | null) ?? null
  };
}

async function loadPlanting(id: string, organizationId: string): Promise<PlantingRecord> {
  if (!UUID.test(id)) throw new InputError("Planting not found", 404);
  const { data, error } = await supabase
    .from("plantings")
    .select("id, variety_id, planting_date, pull_out_date, notes")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new InputError("Planting not found", 404);
  return toPlanting(data as Record<string, unknown>);
}

async function loadAll(organizationId: string) {
  const [plantings, rows] = await Promise.all([
    fetchAll<Record<string, unknown>>((from, to) =>
      supabase
        .from("plantings")
        .select("id, variety_id, planting_date, pull_out_date, notes")
        .eq("organization_id", organizationId)
        .order("planting_date", { ascending: true })
        .range(from, to)
    ),
    fetchAll<Record<string, unknown>>((from, to) =>
      supabase
        .from("planting_rows")
        .select("planting_id, group_id, row_number, pull_out_date")
        .eq("organization_id", organizationId)
        .order("group_id", { ascending: true })
        .order("row_number", { ascending: true })
        .range(from, to)
    )
  ]);
  return {
    plantings: plantings.map(toPlanting),
    rows: rows.map(
      (r): PlantingRow => ({ planting_id: String(r.planting_id), group_id: String(r.group_id), row_number: Number(r.row_number), pull_out_date: isoDate(r.pull_out_date) })
    )
  };
}

/**
 * The rows, of those asked for, that another planting occupies at an
 * overlapping time. Each asked-for row runs from the planting's planting date
 * to its own end (its row pull-out date, if given, else the planting's).
 * Other plantings' rows use their own effective ends, so a row ended early
 * frees the row after that date.
 */
async function findConflicts(
  organizationId: string,
  planting: { id: string | null; planting_date: string; pull_out_date: string | null },
  rows: Array<RowRef & { pull_out_date?: string | null }>
): Promise<RowConflict[]> {
  if (rows.length === 0) return [];
  const wanted = new Map(rows.map((r) => [rowKey(r), rowEnd(r.pull_out_date ?? null, planting.pull_out_date)]));
  const all = await loadAll(organizationId);
  const others = new Map(all.plantings.filter((p) => p.id !== planting.id).map((p) => [p.id, p]));
  const clashing = all.rows.filter((r) => {
    const other = others.get(r.planting_id);
    if (!other || !wanted.has(rowKey(r))) return false;
    return rangesOverlap(planting.planting_date, wanted.get(rowKey(r)) ?? null, other.planting_date, rowEnd(r.pull_out_date, other.pull_out_date));
  });
  if (clashing.length === 0) return [];
  const { data: varieties, error } = await supabase.from("varieties").select("id, name").eq("organization_id", organizationId);
  if (error) throw error;
  const names = new Map((varieties ?? []).map((v: { id: string; name: string }) => [v.id, v.name]));
  return clashing.map((r) => {
    const other = others.get(r.planting_id)!;
    return {
      group_id: r.group_id,
      row_number: r.row_number,
      planting_id: other.id,
      variety_id: other.variety_id,
      variety_name: names.get(other.variety_id) ?? "Unknown variety",
      planting_date: other.planting_date,
      pull_out_date: other.pull_out_date,
      row_pull_out_date: r.pull_out_date
    };
  });
}

/** This planting's own rows, with their own pull-out dates. */
async function ownRows(organizationId: string, plantingId: string): Promise<Array<RowRef & { pull_out_date: string | null }>> {
  const { data, error } = await supabase
    .from("planting_rows")
    .select("group_id, row_number, pull_out_date")
    .eq("organization_id", organizationId)
    .eq("planting_id", plantingId);
  if (error) throw error;
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({ group_id: String(r.group_id), row_number: Number(r.row_number), pull_out_date: isoDate(r.pull_out_date) }));
}

function handleError(res: Response, error: unknown, message: string, context: string) {
  if (error instanceof InputError) return res.status(error.status).json({ message: error.message, ...error.body });
  const code = (error as { code?: string } | null)?.code;
  if (code === "23P01") return res.status(409).json({ message: "Another save changed these rows at the same time. Try again.", conflicts: [] });
  if (code === "23514" || code === "22007" || code === "22008") return res.status(400).json({ message: "Those dates or rows aren't valid." });
  // The server can go out before 0162 is applied (or 0162 can fail): say so instead of a bare 500.
  if (code === "42P01" || code === "PGRST205" || code === "42883" || code === "PGRST202") {
    return res.status(409).json({ message: "Dated plantings aren't set up yet (migration 0162).", notSetUp: true });
  }
  // The server's database role lacks a grant (0162 without 0164): a setup fault, not the person's input.
  // Logged in full; the form keeps what was entered so the same save can be retried once it's fixed.
  if (code === "42501") {
    return sendSafeError(
      res,
      500,
      "Nothing was saved: the database isn't allowing the server to save plantings yet (migration 0164 is missing). Your choices are kept, so you can save again once it's applied.",
      context,
      error
    );
  }
  return sendSafeError(res, 500, message, context, error);
}

// Everything the Plants page needs: the greenhouse and every dated planting with its rows.
datedPlantingsRouter.get("/crop-planner/dated-plantings", canView, async (req, res) => {
  const organizationId = req.organizationId as string;
  try {
    const [greenhouse, all] = await Promise.all([loadPlantsGreenhouse(organizationId), loadAll(organizationId)]);
    const rowsByPlanting = new Map<string, Array<RowRef & { pull_out_date: string | null }>>();
    for (const r of all.rows) {
      rowsByPlanting.set(r.planting_id, [...(rowsByPlanting.get(r.planting_id) ?? []), { group_id: r.group_id, row_number: r.row_number, pull_out_date: r.pull_out_date }]);
    }
    return res.json({ ...greenhouse, plantings: all.plantings.map((p) => ({ ...p, rows: rowsByPlanting.get(p.id) ?? [] })) });
  } catch (error) {
    return handleError(res, error, "Failed to load plantings.", "Dated plantings load error:");
  }
});

// What is in the ground on a date (default: the organization's today), with totals per variety.
datedPlantingsRouter.get("/crop-planner/dated-plantings/on", canView, async (req, res) => {
  const organizationId = req.organizationId as string;
  try {
    const greenhouse = await loadPlantsGreenhouse(organizationId);
    const date = parseDate(req.query.date, "date", false) ?? greenhouse.today;
    const { data, error } = await supabase.rpc("plantings_on", { p_organization_id: organizationId, p_date: date });
    if (error) throw error;
    const rows = ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
      planting_id: String(r.planting_id),
      variety_id: String(r.variety_id),
      group_id: String(r.group_id),
      row_number: Number(r.row_number)
    }));
    const setup = new Map(greenhouse.rows.map((r) => [rowKey(r), r]));
    const byVariety = new Map<string, { variety_id: string; rows: number; m2: number; plants: number; heads: number; rows_missing_inputs: number; non_growing_rows: number }>();
    for (const r of rows) {
      const t = byVariety.get(r.variety_id) ?? { variety_id: r.variety_id, rows: 0, m2: 0, plants: 0, heads: 0, rows_missing_inputs: 0, non_growing_rows: 0 };
      byVariety.set(r.variety_id, t);
      const s = setup.get(rowKey(r));
      // A walkway still linked to a planting is listed but counts towards nothing.
      if (s && "non_growing" in s && s.non_growing) {
        t.non_growing_rows += 1;
        continue;
      }
      t.rows += 1;
      const plants = s && s.slab_count > 0 && s.plants_per_slab > 0 ? s.slab_count * s.plants_per_slab : null;
      const area = s ? areaOn(s, date) : null;
      if (!s || area === null || plants === null || !s.stems_per_plant) t.rows_missing_inputs += 1;
      if (area) t.m2 += area;
      if (plants !== null) {
        t.plants += plants;
        if (s?.stems_per_plant) t.heads += plants * s.stems_per_plant;
      }
    }
    return res.json({ date, today: greenhouse.today, rows, totals: [...byVariety.values()] });
  } catch (error) {
    return handleError(res, error, "Failed to load what is planted.", "Dated plantings on-date error:");
  }
});

/**
 * Rows a planting from plantingDate may use: each must be in Greenhouse Setup
 * and already in the greenhouse on that date (rows added in Setup → Map for a
 * later season exist only from their first measurement's date), and must not
 * be a walkway / non-growing row unless the planting already has it (an
 * existing link is kept until someone leaves it out).
 */
async function checkRowsExist(organizationId: string, rows: RowRef[], plantingDate: string, alreadyLinked: Set<string> = new Set()) {
  if (rows.length === 0) return;
  const greenhouse = await loadPlantsGreenhouse(organizationId);
  const byKey = new Map(greenhouse.rows.map((r) => [rowKey(r), r]));
  const notInSetup = rows.filter((r) => !byKey.has(rowKey(r)));
  if (notInSetup.length) throw new InputError("Some rows aren't in Greenhouse Setup", 400, { rowsNotInSetup: notInSetup });
  const nonGrowing = rows.filter((r) => {
    const s = byKey.get(rowKey(r));
    return s && "non_growing" in s && s.non_growing && !alreadyLinked.has(rowKey(r));
  });
  if (nonGrowing.length) {
    throw new InputError("Some rows are walkways (non-growing) in Greenhouse Setup and can't be linked to a planting. Nothing was saved.", 400, { rowsNonGrowing: nonGrowing });
  }
  const notYetBuilt = rows
    .map((r) => ({ ...r, available_from: (byKey.get(rowKey(r)) as { available_from?: string | null } | undefined)?.available_from ?? null }))
    .filter((r) => r.available_from && r.available_from > plantingDate);
  if (notYetBuilt.length) {
    throw new InputError("Some rows aren't in the greenhouse yet on this planting's date", 400, { rowsNotYetBuilt: notYetBuilt });
  }
}

const VARIETY_COLOURS = ["red", "orange", "yellow", "green"];
type NewVariety = { name: string; product_code: string; case_kg: number; color: string | null };

/**
 * A new variety named in Add planting: a name not already used in the
 * organization (any crop, any case), an enabled crop, a case weight of 0 or
 * more, and a colour exactly when the crop tracks colour (Bell Peppers).
 */
async function parseNewVariety(organizationId: string, value: unknown): Promise<NewVariety> {
  const v = (value ?? {}) as Record<string, unknown>;
  const name = typeof v.name === "string" ? v.name.trim() : "";
  if (!name) throw new InputError("Name the new variety");
  if (name.length > 120) throw new InputError("A variety name must be 120 characters or fewer");
  const code = typeof v.product_code === "string" ? v.product_code : "";
  const product = (await loadOrganizationProducts(organizationId)).find((p) => p.code === code && p.status === "active");
  if (!product) throw new InputError("Choose a crop your organization has enabled");
  const caseKg = v.case_kg === undefined || v.case_kg === null || v.case_kg === "" ? NaN : Number(v.case_kg);
  if (!Number.isFinite(caseKg) || caseKg < 0) throw new InputError("Case weight must be 0 kg or more");
  const colour = typeof v.color === "string" && v.color.trim() ? v.color.trim().toLowerCase() : null;
  if (product.tracksColour && !VARIETY_COLOURS.includes(colour ?? "")) throw new InputError(`Choose a colour for the new ${product.name} variety`);
  if (!product.tracksColour && colour) throw new InputError(`${product.name} varieties have no colour`);

  const { data, error } = await supabase.from("varieties").select("id, name, product_code").eq("organization_id", organizationId);
  if (error) throw error;
  const taken = ((data ?? []) as Array<{ id: string; name: string; product_code: string | null }>).find((x) => x.name.trim().toLowerCase() === name.toLowerCase());
  if (taken) {
    throw new InputError(`There's already a variety called ${taken.name}. Choose it from the list instead.`, 409, {
      existingVariety: { id: taken.id, name: taken.name, product_code: taken.product_code }
    });
  }
  return { name, product_code: product.code, case_kg: caseKg, color: colour };
}

// Link rows, while adding a planting: are these rows free for these dates?
// Writes nothing. 409 lists the rows another planting holds at an overlapping
// time, with that planting, as Save rows does for an existing planting.
datedPlantingsRouter.post("/crop-planner/dated-plantings/check-rows", canEdit, async (req, res) => {
  const organizationId = req.organizationId as string;
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const plantingDate = parseDate(body.planting_date, "planting_date", true) as string;
    const pullOutDate = parseDate(body.pull_out_date, "pull_out_date", false);
    if (pullOutDate && pullOutDate < plantingDate) throw new InputError("The pull-out date can't be before the planting date");
    const rows = parseRows(body.rows);
    await checkRowsExist(organizationId, rows, plantingDate);
    const conflicts = await findConflicts(organizationId, { id: null, planting_date: plantingDate, pull_out_date: pullOutDate }, rows);
    if (conflicts.length) throw new InputError("Some rows are already linked to another planting at that time", 409, { conflicts });
    return res.json({ ok: true, rows });
  } catch (error) {
    return handleError(res, error, "Failed to check the rows.", "Dated planting row check error:");
  }
});

// Save planting: an existing variety (variety_id) or a new one (new_variety),
// the dates, and the rows, written together or not at all.
datedPlantingsRouter.post("/crop-planner/dated-plantings", canEdit, async (req, res) => {
  const organizationId = req.organizationId as string;
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const plantingDate = parseDate(body.planting_date, "planting_date", true) as string;
    const pullOutDate = parseDate(body.pull_out_date, "pull_out_date", false);
    if (pullOutDate && pullOutDate < plantingDate) throw new InputError("The pull-out date can't be before the planting date");
    const notes = typeof body.notes === "string" && body.notes.trim() ? body.notes.trim().slice(0, 2000) : null;
    const rows = body.rows === undefined ? [] : parseRows(body.rows);

    let varietyId: string | null = null;
    let newVariety: NewVariety | null = null;
    if (body.new_variety !== undefined && body.new_variety !== null) {
      if (body.variety_id) throw new InputError("Choose a variety or name a new one, not both");
      newVariety = await parseNewVariety(organizationId, body.new_variety);
    } else {
      varietyId = typeof body.variety_id === "string" ? body.variety_id : "";
      if (!UUID.test(varietyId)) throw new InputError("Choose a variety");
      const { data: variety, error: varietyError } = await supabase.from("varieties").select("id").eq("id", varietyId).eq("organization_id", organizationId).maybeSingle();
      if (varietyError) throw varietyError;
      if (!variety) throw new InputError("Choose a variety");
    }

    await checkRowsExist(organizationId, rows, plantingDate);
    const planned = { id: null, planting_date: plantingDate, pull_out_date: pullOutDate };
    const conflicts = await findConflicts(organizationId, planned, rows);
    if (conflicts.length) throw new InputError("Some rows are already linked to another planting at that time. Nothing was saved.", 409, { conflicts });

    const { data, error } = await supabase.rpc("create_planting_with_rows", {
      p_organization_id: organizationId,
      p_variety_id: varietyId,
      p_new_variety: newVariety,
      p_planting_date: plantingDate,
      p_pull_out_date: pullOutDate,
      p_notes: notes,
      p_rows: rows,
      p_user_id: req.userId ?? null
    });
    if (error) {
      const code = (error as { code?: string }).code;
      if (code === "23P01") {
        // Someone linked these rows between our check and our save; nothing of ours was written.
        const late = await findConflicts(organizationId, planned, rows);
        return res.status(409).json({ message: "Some rows were just linked to another planting. Nothing was saved.", conflicts: late });
      }
      if (code === "23505" && newVariety) {
        return res.status(409).json({ message: `There's already a variety called ${newVariety.name}. Nothing was saved.` });
      }
      throw error;
    }
    const saved = data as { planting_id: string; variety_id: string; variety_created: boolean; rows: number };
    return res.status(201).json({
      id: saved.planting_id,
      variety_id: saved.variety_id,
      variety_created: saved.variety_created,
      planting_date: plantingDate,
      pull_out_date: pullOutDate,
      notes,
      rows
    });
  } catch (error) {
    return handleError(res, error, "Failed to add the planting.", "Dated planting create error:");
  }
});

// Change a planting's dates. Refused (409, with the rows) if the new dates overlap another planting on any of its rows.
datedPlantingsRouter.put("/crop-planner/dated-plantings/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId as string;
  try {
    const current = await loadPlanting(String(req.params.id), organizationId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const plantingDate = "planting_date" in body ? (parseDate(body.planting_date, "planting_date", true) as string) : current.planting_date;
    const pullOutDate = "pull_out_date" in body ? parseDate(body.pull_out_date, "pull_out_date", false) : current.pull_out_date;
    if (pullOutDate && pullOutDate < plantingDate) throw new InputError("The pull-out date can't be before the planting date");
    const notes = "notes" in body ? (typeof body.notes === "string" && body.notes.trim() ? body.notes.trim().slice(0, 2000) : null) : current.notes;

    const mine = await ownRows(organizationId, current.id);
    const endedTooSoon = mine.filter((r) => r.pull_out_date && r.pull_out_date < plantingDate).map(({ group_id, row_number }) => ({ group_id, row_number }));
    if (endedTooSoon.length) throw new InputError("Some rows of this planting were pulled out before that planting date", 400, { rowsEndedBefore: endedTooSoon });
    const conflicts = await findConflicts(organizationId, { id: current.id, planting_date: plantingDate, pull_out_date: pullOutDate }, mine);
    if (conflicts.length) throw new InputError("These dates overlap another planting on some of this planting's rows", 409, { conflicts });

    const { data, error } = await supabase
      .from("plantings")
      .update({ planting_date: plantingDate, pull_out_date: pullOutDate, notes, updated_by: req.userId ?? null, updated_at: new Date().toISOString() })
      .eq("id", current.id)
      .eq("organization_id", organizationId)
      .select("id, variety_id, planting_date, pull_out_date, notes")
      .single();
    if (error) throw error;
    return res.json(toPlanting(data as Record<string, unknown>));
  } catch (error) {
    return handleError(res, error, "Failed to update the planting.", "Dated planting update error:");
  }
});

// Link rows → Save rows: replace the planting's rows with this selection, all or nothing.
datedPlantingsRouter.put("/crop-planner/dated-plantings/:id/rows", canEdit, async (req, res) => {
  const organizationId = req.organizationId as string;
  try {
    const planting = await loadPlanting(String(req.params.id), organizationId);
    const rows = parseRows((req.body ?? {}).rows);

    // Only this planting changes. Rows it keeps keep their own pull-out dates.
    const kept = new Map((await ownRows(organizationId, planting.id)).map((r) => [rowKey(r), r.pull_out_date]));
    await checkRowsExist(organizationId, rows, planting.planting_date, new Set(kept.keys()));

    const asked = rows.map((r) => ({ ...r, pull_out_date: kept.get(rowKey(r)) ?? null }));
    const conflicts = await findConflicts(organizationId, planting, asked);
    if (conflicts.length) throw new InputError("Some rows are already linked to another planting at that time", 409, { conflicts });

    const { data, error } = await supabase.rpc("set_planting_rows", {
      p_organization_id: organizationId,
      p_planting_id: planting.id,
      p_rows: rows,
      p_user_id: req.userId ?? null
    });
    if (error) {
      if ((error as { code?: string }).code === "23P01") {
        // Someone saved overlapping rows between our check and our save: list them now.
        const late = await findConflicts(organizationId, planting, asked);
        return res.status(409).json({ message: "Some rows are already linked to another planting at that time", conflicts: late });
      }
      throw error;
    }
    return res.json({ id: planting.id, rows, saved: data });
  } catch (error) {
    return handleError(res, error, "Failed to save the rows.", "Dated planting rows error:");
  }
});

// Partial pull-out: end (or, with null, un-end) some of this planting's rows on a date.
// Only this planting changes; the planting and its other rows carry on.
datedPlantingsRouter.put("/crop-planner/dated-plantings/:id/rows/pull-out", canEdit, async (req, res) => {
  const organizationId = req.organizationId as string;
  try {
    const planting = await loadPlanting(String(req.params.id), organizationId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rows = parseRows(body.rows);
    if (rows.length === 0) throw new InputError("Choose the rows to change");
    const pullOutDate = parseDate(body.pull_out_date, "pull_out_date", false);
    if (pullOutDate && pullOutDate < planting.planting_date) throw new InputError("A row can't be pulled out before the planting date");
    if (pullOutDate && planting.pull_out_date && pullOutDate > planting.pull_out_date) {
      throw new InputError("That's after the planting's own pull-out date; change the planting's dates instead");
    }
    const mine = new Map((await ownRows(organizationId, planting.id)).map((r) => [rowKey(r), r]));
    const notLinked = rows.filter((r) => !mine.has(rowKey(r)));
    if (notLinked.length) throw new InputError("Some rows aren't linked to this planting", 400, { rowsNotLinked: notLinked });

    // Un-ending a row, or moving its end later, can run into another planting.
    const conflicts = await findConflicts(organizationId, planting, rows.map((r) => ({ ...r, pull_out_date: pullOutDate })));
    if (conflicts.length) throw new InputError("Those rows would overlap another planting", 409, { conflicts });

    const { data, error } = await supabase.rpc("set_planting_rows_pull_out", {
      p_organization_id: organizationId,
      p_planting_id: planting.id,
      p_rows: rows,
      p_pull_out_date: pullOutDate,
      p_user_id: req.userId ?? null
    });
    if (error) throw error;
    return res.json({ id: planting.id, rows, pull_out_date: pullOutDate, saved: data });
  } catch (error) {
    return handleError(res, error, "Failed to change the rows' pull-out date.", "Dated planting row pull-out error:");
  }
});

datedPlantingsRouter.delete("/crop-planner/dated-plantings/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId as string;
  try {
    const planting = await loadPlanting(String(req.params.id), organizationId);
    const { error } = await supabase.from("plantings").delete().eq("id", planting.id).eq("organization_id", organizationId);
    if (error) throw error;
    return res.status(204).send();
  } catch (error) {
    return handleError(res, error, "Failed to delete the planting.", "Dated planting delete error:");
  }
});

export { datedPlantingsRouter };
