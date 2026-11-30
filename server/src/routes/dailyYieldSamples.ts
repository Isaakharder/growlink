import { Router } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requireAnyPermission } from "../middleware/requirePermission";
import { resolveActor } from "./foodSafety/services/actorIdentity";
import { computeTodayProjection, ProjectionSamplesError } from "./mobileDailyYield";
import {
  buildProjectedSizeBreakdown,
  type CropSizeDef,
  type KgHarvest,
  type PieceHarvest,
  type ProjectedSizeBreakdown
} from "./dailyYieldSizeBreakdown";

const dailyYieldSamplesRouter = Router();

// Desktop-only, organization-wide review of raw mobile Daily Yield samples.
// Gated by the same desktop yield permission as the other Yield pages —
// deliberately does NOT accept mobile:daily_yield, which only grants mobile
// entry rights and must not by itself unlock this org-wide desktop view.
const canViewSamples = requireAnyPermission(["yield:view", "yield:edit"]);

dailyYieldSamplesRouter.get("/daily-yield-samples", canViewSamples, async (req, res) => {
  const organizationId = req.organizationId;

  const { data, error } = await supabase
    .from("daily_yield_samples")
    .select(
      "id, variety_id, phase_name, row_label, row_number, sample_date, session_year, session_week, percent_full, kg_per_full_bin, kg_per_case, calculated_sample_kg, calculated_kg_per_stem, created_at, created_by"
    )
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false });

  if (error) {
    return sendSafeError(
      res,
      500,
      "Failed to load daily yield samples.",
      "Daily yield samples list fetch error:",
      error
    );
  }

  const rows = data ?? [];

  const varietyIds = Array.from(new Set(rows.map((row) => row.variety_id)));
  const { data: varietyRows, error: varietyError } = await supabase
    .from("varieties")
    .select("id, name, color")
    .in("id", varietyIds.length > 0 ? varietyIds : ["00000000-0000-0000-0000-000000000000"]);

  if (varietyError) {
    return sendSafeError(
      res,
      500,
      "Failed to load varieties.",
      "Varieties fetch error (daily yield samples):",
      varietyError
    );
  }

  const varietyById = new Map((varietyRows ?? []).map((variety) => [variety.id, variety]));

  const creatorIds = Array.from(
    new Set(rows.map((row) => row.created_by).filter((id): id is string => !!id))
  );
  const identityByUserId = new Map<string, { name: string; initials: string }>();
  await Promise.all(
    creatorIds.map(async (userId) => {
      try {
        const actor = await resolveActor(userId);
        identityByUserId.set(userId, { name: actor.name, initials: actor.initials });
      } catch {
        // Leave unresolved — surfaced as null below rather than failing the whole list.
      }
    })
  );

  const result = rows.map((row) => {
    const variety = varietyById.get(row.variety_id);
    const identity = row.created_by ? identityByUserId.get(row.created_by) : undefined;

    return {
      id: row.id,
      varietyId: row.variety_id,
      varietyName: variety?.name ?? "Unknown variety",
      varietyColor: variety?.color ?? null,
      phaseName: row.phase_name,
      rowLabel: row.row_label,
      rowNumber: row.row_number,
      sampleDate: row.sample_date,
      sessionYear: row.session_year,
      sessionWeek: row.session_week,
      binFillPercent: row.percent_full,
      kgPerFullBin: row.kg_per_full_bin,
      kgPerCase: row.kg_per_case,
      calculatedSampleKg: row.calculated_sample_kg,
      calculatedKgPerStem: row.calculated_kg_per_stem,
      createdAt: row.created_at,
      enteredByName: identity?.name ?? null,
      enteredByInitials: identity?.initials ?? null
    };
  });

  return res.json(result);
});

/**
 * The Daily Yield page: this week's projection (the same numbers as the
 * mobile today-projection route) with each variety's projected kg split by
 * the size shares of that variety's own latest saved harvest.
 */
dailyYieldSamplesRouter.get("/daily-yield/projection", canViewSamples, async (req, res) => {
  const organizationId = req.organizationId;

  try {
    const projection = await computeTodayProjection(organizationId);
    if (!projection.hasProjection) return res.json(projection);

    const varietyIds = projection.byVariety.map((entry) => entry.varietyId);
    const breakdowns = await loadSizeBreakdowns(
      organizationId,
      projection.byVariety.map((entry) => ({ varietyId: entry.varietyId, projectedKg: entry.projectedKg })),
      varietyIds
    );

    // Each variety's configured case weight (Setup -> Varieties), for the
    // page's estimated case equivalents. 0 means not set: sent as null.
    const { data: caseRows, error: caseError } = await supabase
      .from("varieties")
      .select("id, case_kg")
      .eq("organization_id", organizationId)
      .in("id", varietyIds);
    if (caseError) throw caseError;
    const caseKgByVariety = new Map(
      (caseRows ?? []).map((row) => {
        const kg = Number(row.case_kg);
        return [row.id as string, Number.isFinite(kg) && kg > 0 ? kg : null] as const;
      })
    );

    return res.json({
      ...projection,
      byVariety: projection.byVariety.map((entry) => ({
        ...entry,
        caseKg: caseKgByVariety.get(entry.varietyId) ?? null,
        sizeBreakdown: breakdowns.get(entry.varietyId) ?? { status: "unavailable", reason: "no_harvest", source: null }
      }))
    });
  } catch (error) {
    if (error instanceof ProjectionSamplesError) {
      return sendSafeError(res, 500, "Failed to load yield projection.", "Projection samples fetch error:", error.details);
    }
    return sendSafeError(res, 500, "Failed to load yield projection.", "Daily Yield projection error:", error);
  }
});

async function loadSizeBreakdowns(
  organizationId: string,
  entries: Array<{ varietyId: string; projectedKg: number }>,
  varietyIds: string[]
): Promise<Map<string, ProjectedSizeBreakdown>> {
  const result = new Map<string, ProjectedSizeBreakdown>();
  if (varietyIds.length === 0) return result;

  const { data: varietyRows, error: varietyError } = await supabase
    .from("varieties")
    .select("id, product_code")
    .eq("organization_id", organizationId)
    .in("id", varietyIds);
  if (varietyError) throw varietyError;
  const productCodeByVariety = new Map(
    (varietyRows ?? []).map((row) => [row.id as string, (row.product_code as string | null) ?? null])
  );

  const productCodes = Array.from(
    new Set(Array.from(productCodeByVariety.values()).filter((code): code is string => !!code))
  );

  // Each variety's own latest harvest: one row per variety, newest week first.
  const [kgResults, pieceResults, sizesResult] = await Promise.all([
    Promise.all(
      varietyIds.map((varietyId) =>
        supabase
          .from("yield_entries")
          .select("id, variety_id, year, week, packed_date, size_kg, total_kg")
          .eq("organization_id", organizationId)
          .eq("variety_id", varietyId)
          .order("year", { ascending: false })
          .order("week", { ascending: false })
          .limit(1)
      )
    ),
    Promise.all(
      varietyIds.map((varietyId) =>
        supabase
          .from("yield_piece_entries")
          .select("variety_id, year, week, packed_date")
          .eq("organization_id", organizationId)
          .eq("variety_id", varietyId)
          .order("year", { ascending: false })
          .order("week", { ascending: false })
          .limit(1)
      )
    ),
    productCodes.length > 0
      ? supabase
          .from("yield_sizes")
          .select("id, name, sort_order, product_code")
          .eq("organization_id", organizationId)
          .in("product_code", productCodes)
      : Promise.resolve({ data: [], error: null })
  ]);

  const latestKg = new Map<string, KgHarvest>();
  for (const kgResult of kgResults) {
    if (kgResult.error) throw kgResult.error;
    const row = (kgResult.data ?? [])[0];
    if (!row) continue;
    latestKg.set(row.variety_id as string, {
      id: row.id as string,
      varietyId: row.variety_id as string,
      year: Number(row.year),
      week: Number(row.week),
      packedDate: (row.packed_date as string | null) ?? null,
      sizeKg: (row.size_kg as Record<string, unknown> | null) ?? null,
      totalKg: Number(row.total_kg)
    });
  }

  const latestPieces = new Map<string, PieceHarvest>();
  for (const pieceResult of pieceResults) {
    if (pieceResult.error) throw pieceResult.error;
    const row = (pieceResult.data ?? [])[0];
    if (!row) continue;
    latestPieces.set(row.variety_id as string, {
      varietyId: row.variety_id as string,
      year: Number(row.year),
      week: Number(row.week),
      packedDate: (row.packed_date as string | null) ?? null
    });
  }

  if (sizesResult.error) throw sizesResult.error;
  const sizes: CropSizeDef[] = (sizesResult.data ?? []).map((row) => ({
    id: row.id as string,
    name: row.name as string,
    sortOrder: Number(row.sort_order),
    productCode: row.product_code as string
  }));

  // The newest packed day in each chosen harvest week, for the "from" label.
  const harvestIds = Array.from(latestKg.values()).map((harvest) => harvest.id);
  if (harvestIds.length > 0) {
    const { data: days, error: daysError } = await supabase
      .from("yield_entry_daily_breakdown")
      .select("yield_entry_id, packed_date")
      .eq("organization_id", organizationId)
      .in("yield_entry_id", harvestIds);
    if (daysError) throw daysError;
    const harvestById = new Map(Array.from(latestKg.values()).map((harvest) => [harvest.id, harvest]));
    for (const day of days ?? []) {
      const harvest = harvestById.get(day.yield_entry_id as string);
      const packed = (day.packed_date as string | null) ?? null;
      if (harvest && packed && (!harvest.packedDate || packed > harvest.packedDate)) harvest.packedDate = packed;
    }
  }

  for (const { varietyId, projectedKg } of entries) {
    result.set(
      varietyId,
      buildProjectedSizeBreakdown({
        projectedKg,
        productCode: productCodeByVariety.get(varietyId) ?? null,
        latestKgHarvest: latestKg.get(varietyId) ?? null,
        latestPieceHarvest: latestPieces.get(varietyId) ?? null,
        sizes
      })
    );
  }
  return result;
}

export { dailyYieldSamplesRouter };
