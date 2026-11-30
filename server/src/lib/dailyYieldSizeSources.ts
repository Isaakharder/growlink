// What the Daily Yield size breakdown is built from, per variety: the
// variety's crop, its own latest kg harvest and latest piece-count harvest
// up to a given week, and its crop's sizes in the organization. Read-only:
// harvest records are never written here.
import { supabase } from "../config/supabase";
import type { CropSizeDef, KgHarvest, PieceHarvest } from "../routes/dailyYieldSizeBreakdown";

export type SizeSource = {
  productCode: string | null;
  latestKgHarvest: KgHarvest | null;
  latestPieceHarvest: PieceHarvest | null;
  /** The organization's sizes of this variety's crop. */
  sizes: CropSizeDef[];
};

export type WeekRef = { year: number; week: number };

// Enough rows to step over any later weeks of the same year.
const LOOKBACK_ROWS = 60;

const notAfter = (row: { year: unknown; week: unknown }, asOf: WeekRef) =>
  Number(row.year) < asOf.year || (Number(row.year) === asOf.year && Number(row.week) <= asOf.week);

/**
 * Loads each variety's size source. Only harvests in or before `asOf` count,
 * so a past week's snapshot uses the latest harvest as of that week, the
 * same one the page showed then.
 */
export async function loadSizeSources(
  organizationId: string,
  varietyIds: string[],
  asOf: WeekRef
): Promise<Map<string, SizeSource>> {
  const result = new Map<string, SizeSource>();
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

  const [kgResults, pieceResults, sizesResult] = await Promise.all([
    Promise.all(
      varietyIds.map((varietyId) =>
        supabase
          .from("yield_entries")
          .select("id, variety_id, year, week, packed_date, size_kg, total_kg")
          .eq("organization_id", organizationId)
          .eq("variety_id", varietyId)
          .lte("year", asOf.year)
          .order("year", { ascending: false })
          .order("week", { ascending: false })
          .limit(LOOKBACK_ROWS)
      )
    ),
    Promise.all(
      varietyIds.map((varietyId) =>
        supabase
          .from("yield_piece_entries")
          .select("variety_id, year, week, packed_date")
          .eq("organization_id", organizationId)
          .eq("variety_id", varietyId)
          .lte("year", asOf.year)
          .order("year", { ascending: false })
          .order("week", { ascending: false })
          .limit(LOOKBACK_ROWS)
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
    const row = (kgResult.data ?? []).find((candidate) => notAfter(candidate, asOf));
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
    const row = (pieceResult.data ?? []).find((candidate) => notAfter(candidate, asOf));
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
  const harvests = Array.from(latestKg.values());
  if (harvests.length > 0) {
    const { data: days, error: daysError } = await supabase
      .from("yield_entry_daily_breakdown")
      .select("yield_entry_id, packed_date")
      .eq("organization_id", organizationId)
      .in("yield_entry_id", harvests.map((harvest) => harvest.id));
    if (daysError) throw daysError;
    const harvestById = new Map(harvests.map((harvest) => [harvest.id, harvest]));
    for (const day of days ?? []) {
      const harvest = harvestById.get(day.yield_entry_id as string);
      const packed = (day.packed_date as string | null) ?? null;
      if (harvest && packed && (!harvest.packedDate || packed > harvest.packedDate)) harvest.packedDate = packed;
    }
  }

  for (const varietyId of varietyIds) {
    const productCode = productCodeByVariety.get(varietyId) ?? null;
    result.set(varietyId, {
      productCode,
      latestKgHarvest: latestKg.get(varietyId) ?? null,
      latestPieceHarvest: latestPieces.get(varietyId) ?? null,
      sizes: sizes.filter((size) => productCode !== null && size.productCode === productCode)
    });
  }
  return result;
}
