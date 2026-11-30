// What-if Harvest % for the Daily Yield page, and estimated case
// equivalents. Pure functions: the page keeps the percentages in component
// state only (no API, storage or URL), and nothing here changes the
// projection, the samples or any saved snapshot.

export const DEFAULT_HARVEST_PERCENT = 100;

export type HarvestPercentInput = { ok: true; value: number } | { ok: false; error: string };

/** Accepts 0–100, decimals allowed ("85", "72.5", "100.0"). Anything else is refused, never clamped. */
export function parseHarvestPercent(raw: string): HarvestPercentInput {
  const text = raw.trim();
  if (text === "") return { ok: false, error: "Enter a Harvest % from 0 to 100." };
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(text)) return { ok: false, error: "Harvest % must be a number from 0 to 100." };
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    return { ok: false, error: "Harvest % must be from 0 to 100." };
  }
  return { ok: true, value };
}

/** kg × Harvest %, unrounded. */
export function applyHarvestPercent(kg: number, percent: number): number {
  return (kg * percent) / 100;
}

/**
 * Rounds non-negative values to whole units (× scale) so they add up to
 * round(target × scale), giving leftover units to the largest remainders
 * (ties to the earlier row) — the same rule the server uses at 100%.
 */
export function allocateRounded(values: number[], target: number, scale = 1): number[] {
  const targetUnits = Math.round(target * scale);
  const scaled = values.map((value) => Math.max(0, value) * scale);
  const units = scaled.map((value) => Math.floor(value));
  let remaining = targetUnits - units.reduce((sum, value) => sum + value, 0);
  const order = scaled
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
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

export type AdjustedSizeRow = {
  /** Unrounded adjusted kg for this size. */
  kg: number;
  /** Whole kg; the rows add up to the rounded adjusted total. */
  kgRounded: number;
  /** Case equivalents from the unrounded kg, or null without a case weight. */
  cases: number | null;
};

/**
 * Applies Harvest % to each size's projected kg (from the unrounded server
 * value). Size shares are not touched: every size scales by the same factor.
 */
export function adjustSizeRows(
  rows: Array<{ projectedKg: number }>,
  projectedTotalKg: number,
  percent: number,
  caseKg: number | null
): { rows: AdjustedSizeRow[]; totalKg: number; totalKgRounded: number; totalCases: number | null } {
  const kgs = rows.map((row) => applyHarvestPercent(row.projectedKg, percent));
  const totalKg = applyHarvestPercent(projectedTotalKg, percent);
  const rounded = allocateRounded(kgs, totalKg);
  return {
    rows: kgs.map((kg, index) => ({ kg, kgRounded: rounded[index], cases: caseEquivalents(kg, caseKg) })),
    totalKg,
    totalKgRounded: rounded.reduce((sum, value) => sum + value, 0),
    totalCases: caseEquivalents(totalKg, caseKg)
  };
}

/** kg ÷ the variety's configured case weight; null when no usable weight is set. */
export function caseEquivalents(kg: number, caseKg: number | null): number | null {
  if (caseKg === null || !Number.isFinite(caseKg) || caseKg <= 0) return null;
  return kg / caseKg;
}

/** One decimal place, rounded only for display. */
export function formatCases(cases: number | null): string {
  return cases === null ? "—" : cases.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function formatCaseWeight(caseKg: number): string {
  return `${caseKg.toLocaleString(undefined, { maximumFractionDigits: 3 })} kg/case`;
}

export function formatPercent(value: number): string {
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
}
