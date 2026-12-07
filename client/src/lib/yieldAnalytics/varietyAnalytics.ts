// Yield Analytics calculations, shared by the desktop Yield Analytics page and
// any other view that must report the same figures (e.g. the compact iOS
// Yield page). Moved here unchanged from pages/YieldAnalyticsPage.tsx; the
// page's results are pinned by
// pages/__tests__/YieldAnalyticsPage.calculations.regression.test.tsx.
//
// analyzeYieldAnalytics() is the one place the pieces are put together: the
// crop filter, kg vs piece counts, the year/week period, waste, sizes,
// farm-wide kg/m² and pieces/m², the Variety Summary and the chart series.
// Shipped yield comes from the shared shipped-yield calculation
// (lib/shippedYield.ts, GET /api/shipped-yield); shippedRangeFor() turns the
// period into its week range and buildReconciliationRows() sets it against
// harvested kg by colour.
//
// Known behaviour kept as-is here: a missing average_fruit_weight_g (null)
// is read with Number(), so it counts as 0 g in a variety's AFW and in the
// AFW chart. Changing that changes reported averages and is a separate fix.

import { roundTo } from "../roundTo";
import type { ShippedYieldResponse, WeekRangeParams } from "../shippedYield";
import { computeFarmKgPerM2, type AreaFootprints, type FarmKgPerM2 } from "./farmKgPerM2";

export { roundTo };

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type YieldSize = {
  id: string;
  name: string;
  sort_order: number;
  /** The crop the size belongs to (migration 0152); absent from a server before it, where every size is Bell Peppers. */
  product_code?: string;
};

export type AnalyticsRow = {
  variety_id: string;
  variety_name: string;
  entries_count: number;
  total_kg: number;
  waste_pct: number;
  avg_fruit_weight_g: number | null;
  kg_per_m2: number | null;
  size_pct: Record<string, number>;
  /** The share recorded without a size, for a crop whose sizes are optional. */
  unsized_pct?: number;
};

export type WasteImport = {
  id: string;
  variety_id: string | null;
  year: number;
  week: number;
  waste_kg: number;
};

/** An enabled product (crop) and what its yield records carry. */
export type CropOption = {
  code: string;
  name: string;
  tracksColour: boolean;
  tracksSizes: boolean;
  status: "active" | "inactive";
  defaultUnitCode?: string;
};

/** GET /api/yield-analytics/summary. */
export type AnalyticsSummary = {
  sizes: YieldSize[];
  rows: AnalyticsRow[];
  products?: CropOption[];
};

/** One row of GET /api/yield-entries?units=all. */
export type YieldEntry = {
  id: string;
  variety_id: string;
  variety_name: string;
  year: number;
  week: number;
  kg_per_m2: number;
  total_kg: number;
  average_fruit_weight_g: number | null;
  size_kg?: Record<string, number>;
  /** The variety's product; absent from a server that predates products. */
  product_code?: string | null;
  /** "pcs" for a piece count (migration 0151): its kg fields are null and never counted as kg. */
  unit_code?: "kg" | "pcs";
  total_pieces?: number;
  /** Pieces per size of the crop's own sizes (migration 0152). */
  size_pieces?: Record<string, number>;
  pieces_per_m2?: number | null;
};

/** One variety's piece counts for the selected period. */
export type PieceRow = {
  variety_id: string;
  variety_name: string;
  entries_count: number;
  total_pieces: number;
  pieces_per_m2: number | null;
  /** Pieces per size, summed over the period. */
  size_pieces_sum: Record<string, number>;
};

export type ChartPoint = {
  label: string;
  sortKey: number;
  [varietyId: string]: number | string;
};

export type ChartSeries = { points: ChartPoint[]; varietyIds: string[] };

export type VarietyColor = "red" | "orange" | "yellow" | "green";

export const COLOR_ORDER: VarietyColor[] = ["red", "orange", "yellow", "green"];

export type VarietyMeta = {
  id: string;
  name: string;
  area_m2: number;
  color: VarietyColor | null;
  case_kg: number;
};

export type ReconciliationRow = {
  color: VarietyColor;
  harvestedKg: number;
  /** Single-colour shipping cases (mixed packs are counted once, separately). */
  shippedCases: number;
  /** From the shipped-yield calculation: measured cases only. */
  shippedKg: number;
  remainingKg: number;
};

export type WeekFilterMode = "full-year" | "single-week" | "week-range";

/** The page's year and week filter. */
export type WeekFilter = {
  year: number;
  mode: WeekFilterMode;
  singleWeek: number;
  fromWeek: number;
  toWeek: number;
};

export type VarietySummary = {
  sizes: YieldSize[];
  rows: AnalyticsRow[];
  averageRow: AnalyticsRow | null;
  showUnsized: boolean;
};

export type PieceSummary = { rows: PieceRow[]; total: PieceRow | null };

// ---------------------------------------------------------------------------
// Formatting, as the Variety Summary, its exports and the KPI cards show it
// ---------------------------------------------------------------------------

export function formatWholePercent(value: number) {
  return `${Math.round(value || 0)}%`;
}

export function formatKgPerM2(value: number | null) {
  if (value === null || !Number.isFinite(Number(value))) {
    return "-";
  }

  return Number(value).toFixed(1);
}

/** Numerator / denominator shown under the farm kg/m2 — grouped, with the precision the figures carry. */
export function formatKgFigure(value: number) {
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function formatAreaFigure(value: number) {
  return value.toLocaleString(undefined, { maximumFractionDigits: 1 });
}

export function formatWastePct(value: number) {
  return `${value.toFixed(1)}%`;
}

export function formatAvgFruitWeight(value: number | null) {
  if (value === null || !Number.isFinite(Number(value))) {
    return "-";
  }

  return String(Math.round(Number(value)));
}

// ---------------------------------------------------------------------------
// Varieties and crops
// ---------------------------------------------------------------------------

export function normalizeColor(value: unknown): VarietyColor | null {
  const color = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (color === "red" || color === "orange" || color === "yellow" || color === "green") {
    return color;
  }

  return null;
}

/** GET /api/varieties → the varieties with a numeric area and case weight. */
export function parseVarietyMeta(
  rawVarieties: Array<{ id: string; name: string; area_m2: unknown; color: unknown; case_kg: unknown }>
): VarietyMeta[] {
  return rawVarieties
    .map((item) => {
      const color = normalizeColor(item.color);
      const caseKg = Number(item.case_kg);
      const areaM2 = Number(item.area_m2);

      if (!Number.isFinite(caseKg) || !Number.isFinite(areaM2)) {
        return null;
      }

      return {
        id: item.id,
        name: item.name,
        area_m2: areaM2,
        color,
        case_kg: caseKg
      };
    })
    .filter((item): item is VarietyMeta => item !== null);
}

/** Bell Peppers when the organization grows them, else its first crop. */
export function defaultCropCode(crops: CropOption[]) {
  return crops.find((crop) => crop.code === "bell_pepper")?.code ?? crops[0]?.code ?? null;
}

/** The chosen crop while it is still offered, else the default one; null without crop information. */
export function resolveCropCode(crops: CropOption[], selectedCropCode: string | null) {
  return selectedCropCode && crops.some((crop) => crop.code === selectedCropCode) ? selectedCropCode : defaultCropCode(crops);
}

/** Entries of one crop; an entry without a product is Bell Peppers. No crop: every entry. */
export function filterEntriesByCrop<T extends Pick<YieldEntry, "product_code">>(entries: T[], cropCode: string | null): T[] {
  if (!cropCode) return entries;
  return entries.filter((entry) => (entry.product_code ?? "bell_pepper") === cropCode);
}

/** Weighed (kg) entries and piece counts, which are never combined. */
export function splitEntriesByUnit<T extends Pick<YieldEntry, "unit_code">>(entries: T[]): { kgEntries: T[]; pieceEntries: T[] } {
  return {
    kgEntries: entries.filter((entry) => entry.unit_code !== "pcs"),
    pieceEntries: entries.filter((entry) => entry.unit_code === "pcs")
  };
}

/** The selected crop's own sizes; with no crop chosen, every size. */
export function sizesForCrop(sizes: YieldSize[], crop: CropOption | null): YieldSize[] {
  return sizes.filter((size) => !crop || (size.product_code ?? "bell_pepper") === crop.code);
}

// ---------------------------------------------------------------------------
// Weeks and the period filter
// ---------------------------------------------------------------------------

function getWeekStartSunday(year: number, week: number) {
  const jan1 = new Date(year, 0, 1);
  const start = new Date(jan1);
  start.setDate(jan1.getDate() - jan1.getDay() + (week - 1) * 7);
  return start;
}

function formatMonthDay(date: Date) {
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "2-digit"
  });
}

export function createWeekOptions(year: number) {
  const options: Array<{ value: number; label: string }> = [];

  for (let week = 1; week <= 53; week += 1) {
    const start = getWeekStartSunday(year, week);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);

    options.push({
      value: week,
      label: `Week ${week} - ${formatMonthDay(start)} to ${formatMonthDay(end)}`
    });
  }

  return options;
}

export function getCurrentWeek(year: number) {
  const now = new Date();
  const jan1 = new Date(year, 0, 1);
  const weekOneStart = new Date(jan1);
  weekOneStart.setDate(jan1.getDate() - jan1.getDay());

  const diffMs = now.getTime() - weekOneStart.getTime();
  const week = Math.floor(diffMs / (7 * 24 * 60 * 60 * 1000)) + 1;

  return Math.min(Math.max(week, 1), 53);
}

export function getWeekFilterLabel(mode: WeekFilterMode, singleWeek: number, fromWeek: number, toWeek: number) {
  if (mode === "single-week") {
    return `Week ${singleWeek}`;
  }

  if (mode === "week-range") {
    const start = Math.min(fromWeek, toWeek);
    const end = Math.max(fromWeek, toWeek);
    return `Weeks ${start}-${end}`;
  }

  return "Full Year";
}

/** Whether a record's year and week fall in the filter; a range may be entered either way round. */
export function isInPeriod(record: { year: unknown; week: unknown }, filter: WeekFilter): boolean {
  const year = Number(record.year);
  const week = Number(record.week);
  if (!Number.isInteger(year) || !Number.isInteger(week) || year !== filter.year) return false;
  if (filter.mode === "single-week") return week === filter.singleWeek;
  if (filter.mode === "week-range") {
    return week >= Math.min(filter.fromWeek, filter.toWeek) && week <= Math.max(filter.fromWeek, filter.toWeek);
  }
  return true;
}

/** The current year plus every year with kg or piece entries, newest first. */
export function yearOptionsFor(entries: Array<{ year: unknown }>, currentYear: number): number[] {
  const years = new Set<number>();
  years.add(currentYear);

  for (const entry of entries) {
    const year = Number(entry.year);
    if (Number.isInteger(year)) {
      years.add(year);
    }
  }

  return Array.from(years).sort((a, b) => b - a);
}

/** The filter as an ISO week range for the shipped-yield calculation (GET /api/shipped-yield). */
export function shippedRangeFor(filter: WeekFilter): WeekRangeParams {
  if (filter.mode === "single-week") {
    return { fromYear: filter.year, fromWeek: filter.singleWeek, toYear: filter.year, toWeek: filter.singleWeek };
  }
  if (filter.mode === "week-range") {
    return { fromYear: filter.year, fromWeek: Math.min(filter.fromWeek, filter.toWeek), toYear: filter.year, toWeek: Math.max(filter.fromWeek, filter.toWeek) };
  }
  return { fromYear: filter.year, fromWeek: 1, toYear: filter.year };
}

// ---------------------------------------------------------------------------
// Waste
// ---------------------------------------------------------------------------

/** Waste kg per variety in the period; rows without a variety, or with negative or non-numeric kg, are left out. */
export function wasteKgByVariety(wasteImports: WasteImport[], filter: WeekFilter): Map<string, number> {
  const map = new Map<string, number>();

  for (const row of wasteImports) {
    if (!row.variety_id) continue;
    if (!isInPeriod(row, filter)) continue;

    const wasteKg = Number(row.waste_kg);
    if (!Number.isFinite(wasteKg) || wasteKg < 0) continue;

    map.set(row.variety_id, (map.get(row.variety_id) ?? 0) + wasteKg);
  }

  return map;
}

// ---------------------------------------------------------------------------
// Variety Summary (kg)
// ---------------------------------------------------------------------------

/**
 * The Variety Summary for the period's kg entries of one crop: per-variety
 * total kg, waste %, AFW, kg/m² and size mix, plus the Average row (farm-wide
 * kg/m², harmonic combined AFW).
 */
export function buildVarietySummary(input: {
  /** The period's kg entries of the selected crop. */
  entries: YieldEntry[];
  /** Every size from the summary endpoint; narrowed to the crop's own here. */
  sizes: YieldSize[];
  crop: CropOption | null;
  varieties: VarietyMeta[];
  wasteKgByVarietyId: Map<string, number>;
  farmKgPerM2: FarmKgPerM2;
}): VarietySummary {
  const { entries: filteredEntries, crop: selectedCrop, varieties: varietyMeta, wasteKgByVarietyId: filteredWasteKgByVarietyId, farmKgPerM2 } = input;

  // The selected crop's own sizes (each crop has its own list). A crop
  // with no sizes (Cucumbers until it gets some) has no size mix columns.
  const sizes = sizesForCrop(input.sizes ?? [], selectedCrop);
  // A crop whose sizes are optional can hold kg recorded without a size;
  // its share gets its own "Not sized" column so the mix adds up to 100%.
  const showUnsized = !!selectedCrop && !selectedCrop.tracksSizes && sizes.length > 0;
  const varietiesById = new Map<string, VarietyMeta>();
  for (const variety of varietyMeta) {
    varietiesById.set(variety.id, variety);
  }

  type SummaryAccumulator = {
    variety_id: string;
    variety_name: string;
    entries_count: number;
    total_kg: number;
    weighted_fw_sum: number;
    weighted_fw_kg: number;
    fruit_count_sum: number;
    fruit_count_kg: number;
    area_m2: number;
    size_kg_sum: Record<string, number>;
  };

  const byVariety = new Map<string, SummaryAccumulator>();

  for (const entry of filteredEntries) {
    const varietyId = entry.variety_id;
    if (!varietyId) {
      continue;
    }

    const variety = varietiesById.get(varietyId);
    const totalKg = Number(entry.total_kg);
    const avgFruitWeightG = Number(entry.average_fruit_weight_g);

    if (!byVariety.has(varietyId)) {
      byVariety.set(varietyId, {
        variety_id: varietyId,
        variety_name: variety?.name ?? entry.variety_name ?? "-",
        entries_count: 0,
        total_kg: 0,
        weighted_fw_sum: 0,
        weighted_fw_kg: 0,
        fruit_count_sum: 0,
        fruit_count_kg: 0,
        area_m2: variety?.area_m2 ?? 0,
        size_kg_sum: {}
      });
    }

    const bucket = byVariety.get(varietyId)!;
    bucket.entries_count += 1;

    if (Number.isFinite(totalKg)) {
      bucket.total_kg += totalKg;
    }

    if (Number.isFinite(avgFruitWeightG) && Number.isFinite(totalKg) && totalKg > 0) {
      bucket.weighted_fw_sum += avgFruitWeightG * totalKg;
      bucket.weighted_fw_kg += totalKg;
    }

    // Fruit count derived per entry (kg -> g / AFW g-per-fruit), kept separate from the
    // arithmetic weighted_fw_sum/kg above since combining mass/count across entries requires
    // a harmonic-style ratio (total kg / total fruit count), not an average of AFW values.
    if (Number.isFinite(avgFruitWeightG) && avgFruitWeightG > 0 && Number.isFinite(totalKg) && totalKg > 0) {
      bucket.fruit_count_sum += (totalKg * 1000) / avgFruitWeightG;
      bucket.fruit_count_kg += totalKg;
    }

    const sizeKg = (entry.size_kg ?? {}) as Record<string, number>;
    for (const [sizeId, kgRaw] of Object.entries(sizeKg)) {
      const kg = Number(kgRaw);
      if (!Number.isFinite(kg)) {
        continue;
      }

      bucket.size_kg_sum[sizeId] = (bucket.size_kg_sum[sizeId] ?? 0) + kg;
    }
  }

  const rows: AnalyticsRow[] = Array.from(byVariety.values())
    .map((item) => {
      const sizePct: Record<string, number> = {};

      let sizedKg = 0;
      for (const size of sizes) {
        const sizeKg = item.size_kg_sum[size.id] ?? 0;
        sizedKg += sizeKg;
        sizePct[size.id] = item.total_kg > 0 ? (sizeKg / item.total_kg) * 100 : 0;
      }

      const wasteKg = filteredWasteKgByVarietyId.get(item.variety_id) ?? 0;
      const waste_pct = item.total_kg > 0 ? (wasteKg / item.total_kg) * 100 : 0;

      return {
        variety_id: item.variety_id,
        variety_name: item.variety_name,
        entries_count: item.entries_count,
        total_kg: item.total_kg,
        waste_pct,
        avg_fruit_weight_g:
          item.weighted_fw_kg > 0 ? item.weighted_fw_sum / item.weighted_fw_kg : null,
        kg_per_m2: item.area_m2 > 0 ? item.total_kg / item.area_m2 : null,
        size_pct: sizePct,
        ...(showUnsized ? { unsized_pct: item.total_kg > 0 ? Math.max(0, ((item.total_kg - sizedKg) / item.total_kg) * 100) : 0 } : {})
      };
    })
    .sort((a, b) => a.variety_name.localeCompare(b.variety_name));

  let averageRow: AnalyticsRow | null = null;

  if (byVariety.size > 0) {
    let totalEntriesCount = 0;
    let totalKg = 0;
    let totalWasteKg = 0;
    let totalFruitCount = 0;
    let totalFruitCountKg = 0;
    const sizeKgTotals: Record<string, number> = {};

    for (const item of byVariety.values()) {
      totalEntriesCount += item.entries_count;
      totalKg += item.total_kg;
      totalWasteKg += filteredWasteKgByVarietyId.get(item.variety_id) ?? 0;
      totalFruitCount += item.fruit_count_sum;
      totalFruitCountKg += item.fruit_count_kg;

      for (const [sizeId, kg] of Object.entries(item.size_kg_sum)) {
        sizeKgTotals[sizeId] = (sizeKgTotals[sizeId] ?? 0) + kg;
      }
    }

    // Denominator is the total kg actually classified into a size bucket, not the
    // variety's overall total_kg (which can include waste/unclassified kg) — otherwise
    // the size percentages would under-total instead of summing to ~100%.
    let totalClassifiedSizeKg = 0;
    for (const size of sizes) {
      totalClassifiedSizeKg += sizeKgTotals[size.id] ?? 0;
    }

    // With a "Not sized" column the denominator is all kg, so sizes and
    // Not sized add up to 100%; Bell Peppers keep the classified-kg mix.
    const averageDenominator = showUnsized ? totalKg : totalClassifiedSizeKg;
    const averageSizePct: Record<string, number> = {};
    for (const size of sizes) {
      const sizeKg = sizeKgTotals[size.id] ?? 0;
      averageSizePct[size.id] = averageDenominator > 0 ? (sizeKg / averageDenominator) * 100 : 0;
    }

    averageRow = {
      variety_id: "__average__",
      variety_name: "Average",
      entries_count: totalEntriesCount,
      total_kg: totalKg,
      waste_pct: totalKg > 0 ? (totalWasteKg / totalKg) * 100 : 0,
      // Combined AFW = total kg / total estimated fruit count (a mass-weighted harmonic
      // mean), not a simple kg-weighted average of AFW values — those diverge whenever
      // entries with very different fruit sizes are combined.
      avg_fruit_weight_g: totalFruitCount > 0 ? (totalFruitCountKg * 1000) / totalFruitCount : null,
      // Farm-wide: all qualifying kg over unique physical growing area (see farmKgPerM2.ts),
      // never a sum of variety area_m2, which double-counts renamed or split varieties.
      kg_per_m2: farmKgPerM2.kgPerM2,
      size_pct: averageSizePct,
      ...(showUnsized ? { unsized_pct: totalKg > 0 ? Math.max(0, ((totalKg - totalClassifiedSizeKg) / totalKg) * 100) : 0 } : {})
    };
  }

  return { sizes, rows, averageRow, showUnsized };
}

// ---------------------------------------------------------------------------
// Piece counts
// ---------------------------------------------------------------------------

/** Farm-wide pieces/m²: the period's piece counts over unique growing area, as kg/m² is. */
export function computeFarmPiecesPerM2(pieceEntries: YieldEntry[], areaFootprints: AreaFootprints | null): FarmKgPerM2 {
  return computeFarmKgPerM2(
    pieceEntries.map((entry) => ({ variety_id: entry.variety_id, total_kg: Number(entry.total_pieces ?? 0), year: Number(entry.year), week: Number(entry.week) })),
    areaFootprints
  );
}

/**
 * Piece counts per variety for the period: total pieces, and pieces/m² over
 * the variety's area (none without one). The total row's pieces/m² is
 * farm-wide over unique growing area, as kg/m² is.
 */
export function buildPieceSummary(pieceEntries: YieldEntry[], varietyMeta: VarietyMeta[], farmPiecesPerM2: FarmKgPerM2): PieceSummary {
  const areaById = new Map(varietyMeta.map((variety) => [variety.id, variety]));
  const byVariety = new Map<string, PieceRow>();
  for (const entry of pieceEntries) {
    const pieces = Number(entry.total_pieces ?? 0);
    if (!Number.isFinite(pieces)) continue;
    const row = byVariety.get(entry.variety_id) ?? {
      variety_id: entry.variety_id,
      variety_name: areaById.get(entry.variety_id)?.name ?? entry.variety_name ?? "-",
      entries_count: 0,
      total_pieces: 0,
      pieces_per_m2: null,
      size_pieces_sum: {}
    };
    row.entries_count += 1;
    row.total_pieces += pieces;
    for (const [sizeId, count] of Object.entries(entry.size_pieces ?? {})) {
      const value = Number(count);
      if (Number.isFinite(value)) row.size_pieces_sum[sizeId] = (row.size_pieces_sum[sizeId] ?? 0) + value;
    }
    byVariety.set(entry.variety_id, row);
  }
  const rows = Array.from(byVariety.values())
    .map((row) => {
      const area = areaById.get(row.variety_id)?.area_m2 ?? 0;
      return { ...row, pieces_per_m2: area > 0 ? row.total_pieces / area : null };
    })
    .sort((a, b) => a.variety_name.localeCompare(b.variety_name));
  const total: PieceRow | null = rows.length
    ? {
        variety_id: "__average__",
        variety_name: "Average",
        entries_count: rows.reduce((sum, row) => sum + row.entries_count, 0),
        total_pieces: rows.reduce((sum, row) => sum + row.total_pieces, 0),
        pieces_per_m2: farmPiecesPerM2.kgPerM2,
        size_pieces_sum: rows.reduce<Record<string, number>>((sums, row) => {
          for (const [sizeId, count] of Object.entries(row.size_pieces_sum)) sums[sizeId] = (sums[sizeId] ?? 0) + count;
          return sums;
        }, {})
      }
    : null;
  return { rows, total };
}

// ---------------------------------------------------------------------------
// Chart series (every recorded week; not affected by the period filter)
// ---------------------------------------------------------------------------

/** One point per week, each variety's value rounded to 3 decimals (kg/m² by default). */
export function buildChartData(
  entries: YieldEntry[],
  valueOf: (entry: YieldEntry) => number | null | undefined = (entry) => entry.kg_per_m2
): ChartSeries {
  const labelMap = new Map<string, ChartPoint>();
  const varietyIdSet = new Set<string>();

  for (const entry of entries) {
    const label = `W${entry.week} ${entry.year}`;
    const sortKey = entry.year * 100 + entry.week;

    if (!labelMap.has(label)) {
      labelMap.set(label, { label, sortKey });
    }

    const point = labelMap.get(label)!;
    const value = valueOf(entry);
    if (value === null || value === undefined || !Number.isFinite(Number(value))) continue;
    point[entry.variety_id] = roundTo(Number(value), 3);
    varietyIdSet.add(entry.variety_id);
  }

  const points = Array.from(labelMap.values()).sort((a, b) => a.sortKey - b.sortKey);
  const varietyIds = Array.from(varietyIdSet);

  return { points, varietyIds };
}

/** Weekly AFW per variety: kg-weighted, or a simple mean when no entry has kg. */
export function buildAverageFruitWeightChartData(entries: YieldEntry[]): ChartSeries {
  type VarietyWeightAggregate = {
    weightedFruitWeightSum: number;
    weightedKgTotal: number;
    simpleFruitWeightSum: number;
    simpleCount: number;
  };

  type WeekAggregate = {
    label: string;
    sortKey: number;
    byVariety: Map<string, VarietyWeightAggregate>;
  };

  const byWeek = new Map<string, WeekAggregate>();

  for (const entry of entries) {
    const fruitWeight = Number(entry.average_fruit_weight_g);
    if (!Number.isFinite(fruitWeight)) {
      continue;
    }

    const weekKey = `${entry.year}-${entry.week}`;
    const label = `W${entry.week} ${entry.year}`;
    const sortKey = entry.year * 100 + entry.week;

    if (!byWeek.has(weekKey)) {
      byWeek.set(weekKey, {
        label,
        sortKey,
        byVariety: new Map<string, VarietyWeightAggregate>()
      });
    }

    const weekAggregate = byWeek.get(weekKey)!;
    if (!weekAggregate.byVariety.has(entry.variety_id)) {
      weekAggregate.byVariety.set(entry.variety_id, {
        weightedFruitWeightSum: 0,
        weightedKgTotal: 0,
        simpleFruitWeightSum: 0,
        simpleCount: 0
      });
    }

    const varietyAggregate = weekAggregate.byVariety.get(entry.variety_id)!;
    const totalKg = Number(entry.total_kg);

    if (Number.isFinite(totalKg) && totalKg > 0) {
      varietyAggregate.weightedFruitWeightSum += fruitWeight * totalKg;
      varietyAggregate.weightedKgTotal += totalKg;
    }

    varietyAggregate.simpleFruitWeightSum += fruitWeight;
    varietyAggregate.simpleCount += 1;
  }

  const varietyIdSet = new Set<string>();
  const points = Array.from(byWeek.values())
    .sort((a, b) => a.sortKey - b.sortKey)
    .map((weekAggregate) => {
      const point: ChartPoint = {
        label: weekAggregate.label,
        sortKey: weekAggregate.sortKey
      };

      for (const [varietyId, aggregate] of weekAggregate.byVariety.entries()) {
        const value = aggregate.weightedKgTotal > 0
          ? aggregate.weightedFruitWeightSum / aggregate.weightedKgTotal
          : aggregate.simpleCount > 0
            ? aggregate.simpleFruitWeightSum / aggregate.simpleCount
            : null;

        if (value !== null && Number.isFinite(value)) {
          point[varietyId] = roundTo(value, 3);
          varietyIdSet.add(varietyId);
        }
      }

      return point;
    });

  return {
    points,
    varietyIds: Array.from(varietyIdSet)
  };
}

// ---------------------------------------------------------------------------
// Harvest vs Shipped
// ---------------------------------------------------------------------------

/** Harvested kg by colour for the period's kg entries, against the same weeks' shipped cases and kg. */
export function buildReconciliationRows(
  entries: YieldEntry[],
  varietyMeta: VarietyMeta[],
  shipped: ShippedYieldResponse | null
): ReconciliationRow[] {
  const harvestedByColor: Record<VarietyColor, number> = { red: 0, orange: 0, yellow: 0, green: 0 };
  const colorByVarietyId = new Map(varietyMeta.map((v) => [v.id, v.color]));

  for (const entry of entries) {
    const harvestedKg = Number(entry.total_kg);
    const color = colorByVarietyId.get(entry.variety_id);
    if (!color || !Number.isFinite(harvestedKg) || harvestedKg <= 0) continue;
    harvestedByColor[color] += harvestedKg;
  }

  return COLOR_ORDER.map((color) => {
    const harvestedKg = harvestedByColor[color];
    const shippedKg = shipped?.totals.colors[color].kg ?? 0;
    return {
      color,
      harvestedKg,
      shippedCases: shipped?.totals.colors[color].cases ?? 0,
      shippedKg,
      remainingKg: harvestedKg - shippedKg
    };
  });
}

// ---------------------------------------------------------------------------
// Everything together
// ---------------------------------------------------------------------------

/** What Yield Analytics loads: the summary endpoint, all entries (kg and pieces), varieties, waste and area footprints. */
export type YieldAnalyticsData = {
  /** GET /api/yield-analytics/summary; null until loaded. */
  summary: AnalyticsSummary | null;
  /** GET /api/yield-entries?units=all. */
  entries: YieldEntry[];
  varieties: VarietyMeta[];
  wasteImports: WasteImport[];
  /** Null when they could not be loaded: only the farm-wide per-m² figures are then unavailable. */
  areaFootprints: AreaFootprints | null;
};

export type YieldAnalyticsSelection = {
  /** The chosen crop; null or no longer offered → the default crop. */
  cropCode: string | null;
  filter: WeekFilter;
  currentYear: number;
};

export type YieldAnalyticsResult = {
  crops: CropOption[];
  /** The crop every figure is for; null when the server has no crop information (nothing is filtered by crop). */
  cropCode: string | null;
  crop: CropOption | null;
  /** All kg entries / piece counts of the crop, every year (the charts use these). */
  cropEntries: YieldEntry[];
  cropPieceEntries: YieldEntry[];
  /** The crop's kg entries / piece counts in the selected period. */
  filteredEntries: YieldEntry[];
  filteredPieceEntries: YieldEntry[];
  yearOptions: number[];
  wasteKgByVarietyId: Map<string, number>;
  farmKgPerM2: FarmKgPerM2;
  farmPiecesPerM2: FarmKgPerM2;
  varietySummary: VarietySummary;
  pieceSummary: PieceSummary;
  charts: { kgm2: ChartSeries; afw: ChartSeries; pcsm2: ChartSeries };
  /** The period as an ISO week range for GET /api/shipped-yield. */
  shippedRange: WeekRangeParams;
};

/** Every Yield Analytics figure for a crop and period, exactly as the desktop page reports it. */
export function analyzeYieldAnalytics(data: YieldAnalyticsData, selection: YieldAnalyticsSelection): YieldAnalyticsResult {
  const { summary, entries, varieties, wasteImports, areaFootprints } = data;
  const { filter } = selection;

  // Crops: the organization's enabled products. A server or organization
  // without products information is treated as one crop (no filtering).
  const crops = summary?.products ?? [];
  const cropCode = resolveCropCode(crops, selection.cropCode);
  const crop = crops.find((option) => option.code === cropCode) ?? null;

  // Every kg figure — totals, kg/m², waste, size mix, charts — is computed
  // from cropEntries, so they always agree and one crop's kg never lands in
  // another's. Piece counts are never in it: they have no kg.
  const { kgEntries, pieceEntries } = splitEntriesByUnit(entries);
  const cropEntries = filterEntriesByCrop(kgEntries, cropCode);
  const cropPieceEntries = filterEntriesByCrop(pieceEntries, cropCode);

  const filteredEntries = cropEntries.filter((entry) => isInPeriod(entry, filter));
  const filteredPieceEntries = cropPieceEntries.filter((entry) => isInPeriod(entry, filter));
  const wasteByVariety = wasteKgByVariety(wasteImports, filter);
  const farmKgPerM2 = computeFarmKgPerM2(filteredEntries, areaFootprints);
  const farmPiecesPerM2 = computeFarmPiecesPerM2(filteredPieceEntries, areaFootprints);

  const varietySummary: VarietySummary = summary
    ? buildVarietySummary({
        entries: filteredEntries,
        sizes: summary.sizes ?? [],
        crop,
        varieties,
        wasteKgByVarietyId: wasteByVariety,
        farmKgPerM2
      })
    : { sizes: [], rows: [], averageRow: null, showUnsized: false };

  return {
    crops,
    cropCode,
    crop,
    cropEntries,
    cropPieceEntries,
    filteredEntries,
    filteredPieceEntries,
    yearOptions: yearOptionsFor([...cropEntries, ...cropPieceEntries], selection.currentYear),
    wasteKgByVarietyId: wasteByVariety,
    farmKgPerM2,
    farmPiecesPerM2,
    varietySummary,
    pieceSummary: buildPieceSummary(filteredPieceEntries, varieties, farmPiecesPerM2),
    charts: {
      kgm2: buildChartData(cropEntries),
      afw: buildAverageFruitWeightChartData(cropEntries),
      pcsm2: buildChartData(cropPieceEntries, (entry) => entry.pieces_per_m2)
    },
    shippedRange: shippedRangeFor(filter)
  };
}
