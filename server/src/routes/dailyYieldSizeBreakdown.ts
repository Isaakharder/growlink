// Projected kg by size for the Daily Yield page.
//
// A variety's projected kg (from this week's bin samples) is split by the
// size shares of that same variety's latest saved harvest:
//
//   projected kg for a size = projected variety kg × (size kg / harvest total kg)
//
// Rules:
//   * Only the variety's own harvests are read (matched by variety id), and
//     only its own crop's sizes are named. A size key that is not one of the
//     crop's sizes in the organization is never named; its share is kept as
//     "Unknown size" so the total still adds up.
//   * Only the latest harvest counts. If it has no usable breakdown the
//     result is "unavailable" — an older harvest is never used instead.
//   * Harvests are in kg (yield_entries). If the variety's latest harvest is
//     a piece count (yield_piece_entries) there is no kg breakdown for it, so
//     the result is "unavailable" rather than falling back to an older kg one.
//   * The unsized part of the harvest (total − sum of sizes) is kept as
//     "Not sized", so the rows always account for the full projected total.
//
// These are projections, not harvested kg. Nothing here reads or writes
// actual yield.

export type KgHarvest = {
  id: string;
  varietyId: string;
  year: number;
  week: number;
  /** Latest packed date recorded for the harvest week, if any. */
  packedDate: string | null;
  sizeKg: Record<string, unknown> | null;
  totalKg: number;
};

export type PieceHarvest = {
  varietyId: string;
  year: number;
  week: number;
  packedDate: string | null;
};

export type CropSizeDef = {
  id: string;
  name: string;
  sortOrder: number;
  productCode: string;
};

export type SizeBreakdownRow = {
  kind: "size" | "unknown_size" | "not_sized";
  sizeId: string | null;
  name: string;
  /** Share of the harvest, 0–1, unrounded. */
  share: number;
  /** Share in percent, rounded to 0.1 so the rows add up to exactly 100.0. */
  sharePercent: number;
  /** projectedKg × share, unrounded. */
  projectedKg: number;
  /** Whole kg, rounded so the rows add up to the rounded projected total. */
  projectedKgRounded: number;
};

export type SizeBreakdownSource = { year: number; week: number; packedDate: string | null };

export type SizeBreakdownUnavailableReason =
  | "no_harvest"
  | "no_size_breakdown"
  | "zero_total"
  | "latest_in_pieces";

export type ProjectedSizeBreakdown =
  | {
      status: "available";
      source: SizeBreakdownSource;
      rows: SizeBreakdownRow[];
    }
  | {
      status: "unavailable";
      reason: SizeBreakdownUnavailableReason;
      source: SizeBreakdownSource | null;
    };

const compareWeek = (a: { year: number; week: number }, b: { year: number; week: number }) =>
  a.year - b.year || a.week - b.week;

/**
 * Rounds non-negative values to whole units (scaled by `scale`) so they add
 * up to `round(target × scale)`, giving leftover units to the largest
 * remainders (ties to the earlier row).
 */
export function allocateRounded(values: number[], target: number, scale = 1): number[] {
  const targetUnits = Math.round(target * scale);
  const scaled = values.map((value) => Math.max(0, value) * scale);
  const floors = scaled.map((value) => Math.floor(value));
  let remaining = targetUnits - floors.reduce((sum, value) => sum + value, 0);
  const order = scaled
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  const units = [...floors];
  for (let i = 0; remaining > 0 && order.length > 0; i = (i + 1) % order.length) {
    units[order[i].index] += 1;
    remaining -= 1;
  }
  for (let i = order.length - 1; remaining < 0 && i >= 0; i -= 1) {
    const index = order[i].index;
    if (units[index] > 0) {
      units[index] -= 1;
      remaining += 1;
    }
  }
  return units.map((value) => value / scale);
}

function toKg(value: unknown): number {
  const kg = typeof value === "number" ? value : Number(value);
  return Number.isFinite(kg) && kg > 0 ? kg : 0;
}

export function buildProjectedSizeBreakdown(input: {
  projectedKg: number;
  /** The variety's crop (varieties.product_code). */
  productCode: string | null;
  /** The variety's latest kg harvest, or null. Must be this variety's own. */
  latestKgHarvest: KgHarvest | null;
  /** The variety's latest piece-count harvest, or null. */
  latestPieceHarvest: PieceHarvest | null;
  /** Sizes of the organization; only those of `productCode` are used. */
  sizes: CropSizeDef[];
}): ProjectedSizeBreakdown {
  const { projectedKg, productCode, latestKgHarvest, latestPieceHarvest, sizes } = input;

  if (latestPieceHarvest && (!latestKgHarvest || compareWeek(latestPieceHarvest, latestKgHarvest) > 0)) {
    return {
      status: "unavailable",
      reason: "latest_in_pieces",
      source: { year: latestPieceHarvest.year, week: latestPieceHarvest.week, packedDate: latestPieceHarvest.packedDate }
    };
  }

  if (!latestKgHarvest) {
    return { status: "unavailable", reason: "no_harvest", source: null };
  }

  const source: SizeBreakdownSource = {
    year: latestKgHarvest.year,
    week: latestKgHarvest.week,
    packedDate: latestKgHarvest.packedDate
  };

  const totalKg = toKg(latestKgHarvest.totalKg);
  if (totalKg <= 0) {
    return { status: "unavailable", reason: "zero_total", source };
  }

  const cropSizes = new Map(
    sizes.filter((size) => productCode !== null && size.productCode === productCode).map((size) => [size.id, size])
  );

  const known: Array<{ size: CropSizeDef; kg: number }> = [];
  let unknownKg = 0;
  for (const [key, value] of Object.entries(latestKgHarvest.sizeKg ?? {})) {
    const kg = toKg(value);
    if (kg <= 0) continue;
    const size = cropSizes.get(key);
    if (size) known.push({ size, kg });
    else unknownKg += kg;
  }

  const sizedKg = known.reduce((sum, item) => sum + item.kg, 0) + unknownKg;
  if (sizedKg <= 0) {
    return { status: "unavailable", reason: "no_size_breakdown", source };
  }

  // A harvest's sizes never exceed its total; if stored data says otherwise,
  // shares are taken over the sized kg so they still add up to 100%.
  const denominator = Math.max(totalKg, sizedKg);
  const notSizedKg = denominator - sizedKg;

  known.sort((a, b) => a.size.sortOrder - b.size.sortOrder || a.size.name.localeCompare(b.size.name));

  const parts: Array<Omit<SizeBreakdownRow, "sharePercent" | "projectedKg" | "projectedKgRounded">> = [
    ...known.map(({ size, kg }) => ({ kind: "size" as const, sizeId: size.id, name: size.name, share: kg / denominator })),
    ...(unknownKg > 0 ? [{ kind: "unknown_size" as const, sizeId: null, name: "Unknown size", share: unknownKg / denominator }] : []),
    ...(notSizedKg > 1e-9 ? [{ kind: "not_sized" as const, sizeId: null, name: "Not sized", share: notSizedKg / denominator }] : [])
  ];

  const kgValues = parts.map((part) => projectedKg * part.share);
  const kgRounded = allocateRounded(kgValues, projectedKg);
  const percentRounded = allocateRounded(parts.map((part) => part.share * 100), 100, 10);

  return {
    status: "available",
    source,
    rows: parts.map((part, index) => ({
      ...part,
      sharePercent: percentRounded[index],
      projectedKg: kgValues[index],
      projectedKgRounded: kgRounded[index]
    }))
  };
}
