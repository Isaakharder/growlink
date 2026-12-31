// IPM foundation (A1, migration 0177): sites, row entrances, units/currency
// settings and the location lookup the IPM module builds on.
//
// Access, in order:
//   1. requireOrganizationContext (app.ts): a signed-in member of the org.
//   2. requireIpmEnabled (below): IPM must be enabled for the organization
//      by GrowLink, in log mode as well as enforce mode. IPM is "coming soon"
//      and can't be granted yet, so these routes answer 403 for every
//      customer until it launches.
//   3. Permissions: ipm:view to read, ipm:edit to change entrances; the
//      organization-wide settings and sites are owner/admin only. A user's own
//      display preferences need ipm:view.
//
// Every query is filtered by the request's organization; the tables are
// service_role only (no customer grants), so this router is the only way in.
//
// Values are stored in standard units (m, m², L, kg, °C). Settings choose how
// they are shown; nothing is converted here, and currency is never converted.
import { Router, type NextFunction, type Request, type Response } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requirePermission } from "../middleware/requirePermission";
import { featureCheckFailed, featureNotEnabled } from "../middleware/requireFeature";
import { getRequestFeatures } from "../lib/featureAccess";
import { orgToday } from "../utils/orgWeek";
import { fetchAll } from "./plantings";

export const ipmRouter = Router();

// ── constants ────────────────────────────────────────────────────────────────

export const CURRENCIES = ["CAD", "USD", "EUR"] as const;
export const ENTRANCE_ENDS = ["north", "south", "east", "west"] as const;
export const UNIT_OPTIONS = {
  length_unit: ["m", "ft"],
  area_unit: ["m2", "ft2", "ha", "acre"],
  volume_unit: ["L", "US_gal"],
  mass_unit: ["kg", "lb"],
  temperature_unit: ["C", "F"]
} as const;
type UnitKey = keyof typeof UNIT_OPTIONS;
const UNIT_KEYS = Object.keys(UNIT_OPTIONS) as UnitKey[];

// An organization without a settings row uses these.
export const DEFAULT_SETTINGS = {
  currency: "CAD",
  length_unit: "m",
  area_unit: "m2",
  volume_unit: "L",
  mass_unit: "kg",
  temperature_unit: "C"
} as const;

const SETTINGS_COLUMNS = "currency, length_unit, area_unit, volume_unit, mass_unit, temperature_unit, updated_at";
const PREFERENCE_COLUMNS = "length_unit, area_unit, volume_unit, mass_unit, temperature_unit, updated_at";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const isOneOf = <T extends string>(options: readonly T[], v: unknown): v is T => typeof v === "string" && (options as readonly string[]).includes(v);

function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function parseRowNumber(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 100000 ? n : null;
}

const badRequest = (res: Response, message: string) => res.status(400).json({ message });
const notFound = (res: Response, message: string) => res.status(404).json({ message });

// ── access ───────────────────────────────────────────────────────────────────

/** IPM must be enabled for the organization, whatever the enforcement mode. */
export async function requireIpmEnabled(req: Request, res: Response, next: NextFunction) {
  if (!req.organizationId) return res.status(401).json({ message: "Authentication is required." });
  const features = await getRequestFeatures(req);
  if (!features.ok) return featureCheckFailed(res);
  if (!features.enabled.has("ipm")) return featureNotEnabled(res, "ipm");
  return next();
}

ipmRouter.use("/ipm", requireIpmEnabled);

const canView = requirePermission("ipm:view");
const canEdit = requirePermission("ipm:edit");

/** Organization-wide IPM configuration: owners and admins only. */
export async function requireOrgAdmin(req: Request, res: Response, next: NextFunction) {
  const { data, error } = await supabase
    .from("memberships")
    .select("role")
    .eq("user_id", req.userId as string)
    .eq("organization_id", req.organizationId)
    .maybeSingle();
  if (error) return sendSafeError(res, 500, "Couldn't check your role. Please try again.", "IPM role lookup error:", error);
  const role = (data as { role?: string } | null)?.role;
  if (role !== "owner" && role !== "admin") {
    return res.status(403).json({ message: "Only owners and admins can change this." });
  }
  return next();
}

// ── settings ─────────────────────────────────────────────────────────────────

type Settings = Record<"currency" | UnitKey, string>;
type Preferences = Partial<Record<UnitKey, string | null>>;

async function loadSettings(organizationId: string): Promise<{ settings: Settings; is_default: boolean }> {
  const { data, error } = await supabase
    .from("organization_settings")
    .select(SETTINGS_COLUMNS)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return { settings: { ...DEFAULT_SETTINGS }, is_default: true };
  const row = data as Record<string, string>;
  return {
    settings: {
      currency: row.currency,
      length_unit: row.length_unit,
      area_unit: row.area_unit,
      volume_unit: row.volume_unit,
      mass_unit: row.mass_unit,
      temperature_unit: row.temperature_unit
    },
    is_default: false
  };
}

async function loadPreferences(organizationId: string, userId: string): Promise<Record<UnitKey, string | null>> {
  const { data, error } = await supabase
    .from("user_display_preferences")
    .select(PREFERENCE_COLUMNS)
    .eq("organization_id", organizationId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  const row = (data ?? {}) as Record<string, string | null>;
  return Object.fromEntries(UNIT_KEYS.map((k) => [k, row[k] ?? null])) as Record<UnitKey, string | null>;
}

async function settingsResponse(organizationId: string, userId: string) {
  const [{ settings, is_default }, preferences] = await Promise.all([
    loadSettings(organizationId),
    loadPreferences(organizationId, userId)
  ]);
  const display = Object.fromEntries(UNIT_KEYS.map((k) => [k, preferences[k] ?? settings[k]]));
  return {
    organization: { ...settings, is_default },
    preferences,
    display: { currency: settings.currency, ...display },
    options: { currency: CURRENCIES, ...UNIT_OPTIONS },
    storage_units: { length: "m", area: "m2", volume: "L", mass: "kg", temperature: "C" }
  };
}

ipmRouter.get("/ipm/settings", canView, async (req, res) => {
  try {
    return res.json(await settingsResponse(req.organizationId, req.userId as string));
  } catch (error) {
    return sendSafeError(res, 500, "Failed to load IPM settings.", "IPM settings load error:", error);
  }
});

ipmRouter.put("/ipm/settings/organization", canEdit, requireOrgAdmin, async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const update: Partial<Settings> = {};
  if (body.currency !== undefined) {
    if (!isOneOf(CURRENCIES, body.currency)) return badRequest(res, `currency must be one of ${CURRENCIES.join(", ")}.`);
    update.currency = body.currency;
  }
  for (const key of UNIT_KEYS) {
    if (body[key] === undefined) continue;
    if (!isOneOf(UNIT_OPTIONS[key], body[key])) return badRequest(res, `${key} must be one of ${UNIT_OPTIONS[key].join(", ")}.`);
    update[key] = body[key] as string;
  }
  if (Object.keys(update).length === 0) return badRequest(res, "Nothing to change.");
  try {
    const { settings } = await loadSettings(req.organizationId);
    const { error } = await supabase.from("organization_settings").upsert(
      {
        organization_id: req.organizationId,
        ...settings,
        ...update,
        updated_by: req.userId,
        updated_at: new Date().toISOString()
      },
      { onConflict: "organization_id" }
    );
    if (error) throw error;
    return res.json(await settingsResponse(req.organizationId, req.userId as string));
  } catch (error) {
    return sendSafeError(res, 500, "Failed to save IPM settings.", "IPM settings save error:", error);
  }
});

// A user's own display units. null clears a preference (follow the organization).
ipmRouter.put("/ipm/settings/me", canView, async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const update: Preferences = {};
  for (const key of UNIT_KEYS) {
    if (body[key] === undefined) continue;
    if (body[key] !== null && !isOneOf(UNIT_OPTIONS[key], body[key])) {
      return badRequest(res, `${key} must be one of ${UNIT_OPTIONS[key].join(", ")}, or null.`);
    }
    update[key] = body[key] as string | null;
  }
  if (body.currency !== undefined) return badRequest(res, "Currency is set for the whole organization.");
  if (Object.keys(update).length === 0) return badRequest(res, "Nothing to change.");
  try {
    const current = await loadPreferences(req.organizationId, req.userId as string);
    const { error } = await supabase.from("user_display_preferences").upsert(
      {
        organization_id: req.organizationId,
        user_id: req.userId,
        ...current,
        ...update,
        updated_at: new Date().toISOString()
      },
      { onConflict: "organization_id,user_id" }
    );
    if (error) throw error;
    return res.json(await settingsResponse(req.organizationId, req.userId as string));
  } catch (error) {
    return sendSafeError(res, 500, "Failed to save your display preferences.", "IPM preferences save error:", error);
  }
});

// ── layout: phases, sites, entrances ─────────────────────────────────────────

type Phase = { id: string; name: string; status: string; site_id: string | null };
type Site = { id: string; name: string; status: string; sort_order: number };
type RowEntrance = { group_id: string; row_number: number; entrance_end: string };

async function loadPhases(organizationId: string): Promise<Phase[]> {
  const { data, error } = await supabase
    .from("greenhouse_groups")
    .select("id, name, status, site_id")
    .eq("organization_id", organizationId)
    .eq("type", "phase")
    .order("name");
  if (error) throw error;
  return (data ?? []) as Phase[];
}

async function loadPhase(organizationId: string, groupId: string): Promise<Phase | null> {
  const { data, error } = await supabase
    .from("greenhouse_groups")
    .select("id, name, status, site_id")
    .eq("organization_id", organizationId)
    .eq("id", groupId)
    .eq("type", "phase")
    .maybeSingle();
  if (error) throw error;
  return (data as Phase | null) ?? null;
}

async function loadSites(organizationId: string): Promise<Site[]> {
  const { data, error } = await supabase
    .from("organization_sites")
    .select("id, name, status, sort_order")
    .eq("organization_id", organizationId)
    .order("sort_order")
    .order("name");
  if (error) throw error;
  return (data ?? []) as Site[];
}

async function loadEntrances(organizationId: string) {
  const [phase, rows] = await Promise.all([
    supabase.from("greenhouse_phase_entrances").select("group_id, entrance_end").eq("organization_id", organizationId),
    fetchAll<RowEntrance>((from, to) =>
      supabase
        .from("greenhouse_row_entrances")
        .select("group_id, row_number, entrance_end")
        .eq("organization_id", organizationId)
        .order("group_id")
        .order("row_number")
        .range(from, to)
    )
  ]);
  if (phase.error) throw phase.error;
  return {
    byPhase: new Map(((phase.data ?? []) as { group_id: string; entrance_end: string }[]).map((p) => [p.group_id, p.entrance_end])),
    rows
  };
}

ipmRouter.get("/ipm/layout", canView, async (req, res) => {
  try {
    const [phases, sites, entrances] = await Promise.all([
      loadPhases(req.organizationId),
      loadSites(req.organizationId),
      loadEntrances(req.organizationId)
    ]);
    return res.json({
      sites,
      phases: phases.map((p) => ({
        ...p,
        entrance_end: entrances.byPhase.get(p.id) ?? null,
        row_entrances: entrances.rows.filter((r) => r.group_id === p.id).map(({ row_number, entrance_end }) => ({ row_number, entrance_end }))
      })),
      entrance_options: ENTRANCE_ENDS
    });
  } catch (error) {
    return sendSafeError(res, 500, "Failed to load the greenhouse layout.", "IPM layout load error:", error);
  }
});

function parseSiteName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const name = v.trim().replace(/\s+/g, " ");
  return name.length >= 1 && name.length <= 120 ? name : null;
}

const isUniqueViolation = (error: unknown) => (error as { code?: string } | null)?.code === "23505";

ipmRouter.post("/ipm/sites", canEdit, requireOrgAdmin, async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const name = parseSiteName(body.name);
  if (!name) return badRequest(res, "A site needs a name of 1 to 120 characters.");
  const sortOrder = body.sort_order === undefined ? 0 : Number(body.sort_order);
  if (!Number.isInteger(sortOrder) || Math.abs(sortOrder) > 100000) return badRequest(res, "sort_order must be a whole number.");
  const { data, error } = await supabase
    .from("organization_sites")
    .insert({ organization_id: req.organizationId, name, sort_order: sortOrder, created_by: req.userId, updated_by: req.userId })
    .select("id, name, status, sort_order")
    .single();
  if (isUniqueViolation(error)) return res.status(409).json({ message: "A site with this name already exists." });
  if (error) return sendSafeError(res, 500, "Failed to add the site.", "IPM site create error:", error);
  return res.status(201).json({ site: data });
});

// Rename, reorder, archive or restore a site. Sites are archived, not deleted.
ipmRouter.patch("/ipm/sites/:siteId", canEdit, requireOrgAdmin, async (req, res) => {
  const siteId = req.params.siteId;
  if (!isUuid(siteId)) return notFound(res, "Site not found.");
  const body = (req.body ?? {}) as Record<string, unknown>;
  const update: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const name = parseSiteName(body.name);
    if (!name) return badRequest(res, "A site needs a name of 1 to 120 characters.");
    update.name = name;
  }
  if (body.status !== undefined) {
    if (!isOneOf(["active", "archived"] as const, body.status)) return badRequest(res, "status must be active or archived.");
    update.status = body.status;
  }
  if (body.sort_order !== undefined) {
    const sortOrder = Number(body.sort_order);
    if (!Number.isInteger(sortOrder) || Math.abs(sortOrder) > 100000) return badRequest(res, "sort_order must be a whole number.");
    update.sort_order = sortOrder;
  }
  if (Object.keys(update).length === 0) return badRequest(res, "Nothing to change.");
  const { data, error } = await supabase
    .from("organization_sites")
    .update({ ...update, updated_by: req.userId, updated_at: new Date().toISOString() })
    .eq("organization_id", req.organizationId)
    .eq("id", siteId)
    .select("id, name, status, sort_order")
    .maybeSingle();
  if (isUniqueViolation(error)) return res.status(409).json({ message: "A site with this name already exists." });
  if (error) return sendSafeError(res, 500, "Failed to save the site.", "IPM site update error:", error);
  if (!data) return notFound(res, "Site not found.");
  return res.json({ site: data });
});

// Put a phase in a site (an active site of the organization), or take it out (null).
ipmRouter.put("/ipm/phases/:groupId/site", canEdit, requireOrgAdmin, async (req, res) => {
  const groupId = req.params.groupId;
  const siteId = (req.body ?? {}).site_id as unknown;
  if (!isUuid(groupId)) return notFound(res, "Phase not found.");
  if (siteId !== null && !isUuid(siteId)) return badRequest(res, "site_id must be a site id or null.");
  try {
    const phase = await loadPhase(req.organizationId, groupId);
    if (!phase) return notFound(res, "Phase not found.");
    if (siteId !== null) {
      const { data: site, error } = await supabase
        .from("organization_sites")
        .select("id, status")
        .eq("organization_id", req.organizationId)
        .eq("id", siteId)
        .maybeSingle();
      if (error) throw error;
      if (!site) return notFound(res, "Site not found.");
      if ((site as { status: string }).status !== "active") return badRequest(res, "This site is archived.");
    }
    const { error } = await supabase
      .from("greenhouse_groups")
      .update({ site_id: siteId })
      .eq("organization_id", req.organizationId)
      .eq("id", groupId)
      .eq("type", "phase");
    if (error) throw error;
    return res.json({ phase: { ...phase, site_id: siteId } });
  } catch (error) {
    return sendSafeError(res, 500, "Failed to save the phase's site.", "IPM phase site error:", error);
  }
});

// A phase's entrance end; null removes it.
ipmRouter.put("/ipm/phases/:groupId/entrance", canEdit, async (req, res) => {
  const groupId = req.params.groupId;
  const end = (req.body ?? {}).entrance_end as unknown;
  if (!isUuid(groupId)) return notFound(res, "Phase not found.");
  if (end !== null && !isOneOf(ENTRANCE_ENDS, end)) return badRequest(res, `entrance_end must be one of ${ENTRANCE_ENDS.join(", ")}, or null.`);
  try {
    const phase = await loadPhase(req.organizationId, groupId);
    if (!phase) return notFound(res, "Phase not found.");
    const { error } =
      end === null
        ? await supabase.from("greenhouse_phase_entrances").delete().eq("organization_id", req.organizationId).eq("group_id", groupId)
        : await supabase.from("greenhouse_phase_entrances").upsert(
            { organization_id: req.organizationId, group_id: groupId, entrance_end: end, updated_by: req.userId, updated_at: new Date().toISOString() },
            { onConflict: "group_id" }
          );
    if (error) throw error;
    return res.json({ group_id: groupId, entrance_end: end });
  } catch (error) {
    return sendSafeError(res, 500, "Failed to save the entrance.", "IPM phase entrance error:", error);
  }
});

// One row's entrance, overriding its phase; null removes the override.
ipmRouter.put("/ipm/phases/:groupId/rows/:rowNumber/entrance", canEdit, async (req, res) => {
  const groupId = req.params.groupId;
  const rowNumber = parseRowNumber(req.params.rowNumber);
  const end = (req.body ?? {}).entrance_end as unknown;
  if (!isUuid(groupId)) return notFound(res, "Phase not found.");
  if (rowNumber === null) return notFound(res, "Row not found.");
  if (end !== null && !isOneOf(ENTRANCE_ENDS, end)) return badRequest(res, `entrance_end must be one of ${ENTRANCE_ENDS.join(", ")}, or null.`);
  try {
    const phase = await loadPhase(req.organizationId, groupId);
    if (!phase) return notFound(res, "Phase not found.");
    if (end !== null) {
      const { data: row, error } = await supabase
        .from("greenhouse_rows")
        .select("id")
        .eq("organization_id", req.organizationId)
        .eq("group_id", groupId)
        .eq("row_number", rowNumber)
        .maybeSingle();
      if (error) throw error;
      if (!row) return notFound(res, "Row not found.");
    }
    const { error } =
      end === null
        ? await supabase
            .from("greenhouse_row_entrances")
            .delete()
            .eq("organization_id", req.organizationId)
            .eq("group_id", groupId)
            .eq("row_number", rowNumber)
        : await supabase.from("greenhouse_row_entrances").upsert(
            {
              organization_id: req.organizationId,
              group_id: groupId,
              row_number: rowNumber,
              entrance_end: end,
              updated_by: req.userId,
              updated_at: new Date().toISOString()
            },
            { onConflict: "group_id,row_number" }
          );
    if (error) throw error;
    return res.json({ group_id: groupId, row_number: rowNumber, entrance_end: end });
  } catch (error) {
    return sendSafeError(res, 500, "Failed to save the row entrance.", "IPM row entrance error:", error);
  }
});

// ── locations ────────────────────────────────────────────────────────────────

type GreenhouseRow = { group_id: string; row_number: number; non_growing?: boolean | null };

/**
 * Where each row is and what grows on it on a date: site, phase, row,
 * entrance (row override, else phase, else null) and the dated planting's
 * variety (plantings_on, 0162). Only rows of the organization's phases.
 */
export async function resolveLocations(
  organizationId: string,
  date: string,
  filter: { groupId?: string; rowNumber?: number } = {}
) {
  const [phases, sites, entrances, rows, planted] = await Promise.all([
    loadPhases(organizationId),
    loadSites(organizationId),
    loadEntrances(organizationId),
    fetchAll<GreenhouseRow>((from, to) => {
      let q = supabase
        .from("greenhouse_rows")
        .select("group_id, row_number, non_growing")
        .eq("organization_id", organizationId);
      if (filter.groupId) q = q.eq("group_id", filter.groupId);
      if (filter.rowNumber) q = q.eq("row_number", filter.rowNumber);
      return q.order("group_id").order("row_number").range(from, to);
    }),
    supabase.rpc("plantings_on", { p_organization_id: organizationId, p_date: date })
  ]);
  if (planted.error) throw planted.error;

  const phaseById = new Map(phases.map((p) => [p.id, p]));
  const siteById = new Map(sites.map((s) => [s.id, s]));
  const rowEntrance = new Map(entrances.rows.map((r) => [`${r.group_id}:${r.row_number}`, r.entrance_end]));
  const plantingByRow = new Map(
    ((planted.data ?? []) as Array<Record<string, unknown>>).map((p) => [
      `${p.group_id}:${p.row_number}`,
      { planting_id: String(p.planting_id), variety_id: String(p.variety_id) }
    ])
  );

  const varietyIds = [...new Set([...plantingByRow.values()].map((p) => p.variety_id))];
  const varietyNames = new Map<string, string>();
  if (varietyIds.length > 0) {
    const { data, error } = await supabase
      .from("varieties")
      .select("id, name")
      .eq("organization_id", organizationId)
      .in("id", varietyIds);
    if (error) throw error;
    for (const v of (data ?? []) as { id: string; name: string }[]) varietyNames.set(v.id, v.name);
  }

  return rows
    .filter((r) => phaseById.has(r.group_id))
    .map((r) => {
      const phase = phaseById.get(r.group_id) as Phase;
      const site = phase.site_id ? siteById.get(phase.site_id) ?? null : null;
      const key = `${r.group_id}:${r.row_number}`;
      const ownEnd = rowEntrance.get(key);
      const phaseEnd = entrances.byPhase.get(r.group_id);
      const planting = plantingByRow.get(key);
      return {
        site: site ? { id: site.id, name: site.name, status: site.status } : null,
        phase: { id: phase.id, name: phase.name },
        row_number: r.row_number,
        non_growing: Boolean(r.non_growing),
        entrance_end: ownEnd ?? phaseEnd ?? null,
        entrance_source: ownEnd ? "row" : phaseEnd ? "phase" : null,
        planting: planting
          ? { ...planting, variety_name: varietyNames.get(planting.variety_id) ?? null }
          : null
      };
    });
}

// GET /api/ipm/locations?date=YYYY-MM-DD[&group_id=&row_number=]
ipmRouter.get("/ipm/locations", canView, async (req, res) => {
  const { date: rawDate, group_id: rawGroup, row_number: rawRow } = req.query;
  if (rawDate !== undefined && !isIsoDate(rawDate)) return badRequest(res, "date must be YYYY-MM-DD.");
  if (rawGroup !== undefined && !isUuid(rawGroup)) return badRequest(res, "group_id must be a phase id.");
  const rowNumber = rawRow === undefined ? undefined : parseRowNumber(rawRow);
  if (rowNumber === null) return badRequest(res, "row_number must be a whole number from 1.");
  if (rowNumber !== undefined && rawGroup === undefined) return badRequest(res, "row_number needs group_id.");
  const date = (rawDate as string | undefined) ?? orgToday();
  try {
    if (rawGroup !== undefined && !(await loadPhase(req.organizationId, rawGroup as string))) {
      return notFound(res, "Phase not found.");
    }
    const locations = await resolveLocations(req.organizationId, date, { groupId: rawGroup as string | undefined, rowNumber });
    if (rowNumber !== undefined && locations.length === 0) return notFound(res, "Row not found.");
    return res.json({ date, locations });
  } catch (error) {
    return sendSafeError(res, 500, "Failed to look up locations.", "IPM locations error:", error);
  }
});
