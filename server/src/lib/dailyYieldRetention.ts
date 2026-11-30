// Daily Yield sample retention: raw samples are kept for the current week
// only. Each earlier week is finalized per organization: one snapshot per
// variety keeps the week's projection, size breakdown, source harvest and
// calculation version, and only then are that week's samples deleted — both
// in one database transaction (public.daily_yield_finalize_week, 0160).
//
// Weeks are Monday–Sunday in the organization's time zone, and a sample
// belongs to the week of its sample_date (never its created_at). Samples
// without a sample_date are never deleted. Harvest records are only read.
//
// Retries are safe: a week that failed is left exactly as it was and is
// picked up by the next run; a week already finalized has no samples left.
// A sample added later to a finalized week is added to that week's
// snapshot's counts (its stored inputs are reused), then deleted.
import { supabase } from "../config/supabase";
import { DEFAULT_ORG_TIMEZONE } from "../config/orgTimezone";
import { addDays, currentOrgWeek, weekOfDate, type OrgWeek } from "../utils/orgWeek";
import {
  PROJECTION_CALCULATION_VERSION,
  projectVariety,
  projectionStatus,
  sumKgPerStem,
  validKgPerStem,
  type CaseSettings,
  type IncompleteReason
} from "../routes/dailyYieldProjectionMath";
import {
  buildProjectedSizeBreakdown,
  type CropSizeDef,
  type ProjectedSizeBreakdown
} from "../routes/dailyYieldSizeBreakdown";
import {
  fetchRowsLinkedToActiveVarieties,
  getCurrentBinSettings,
  linkedStemsByVariety
} from "../routes/mobileDailyYield";
import { loadSizeSources, type SizeSource } from "./dailyYieldSizeSources";

/** The harvest a snapshot's size mix came from, copied so later edits don't change it. */
export type SnapshotSourceHarvest =
  | {
      unit: "kg";
      yieldEntryId: string;
      year: number;
      week: number;
      packedDate: string | null;
      totalKg: number;
      sizeKg: Record<string, unknown>;
      /** The crop's sizes named in sizeKg, as they were. */
      sizes: CropSizeDef[];
    }
  | { unit: "pieces"; year: number; week: number; packedDate: string | null };

export type SnapshotSizeBreakdown =
  | ProjectedSizeBreakdown
  | { status: "not_calculated"; reason: "projection_incomplete" };

/** The stored inputs of a snapshot: everything its results are calculated from. */
export type SnapshotInputs = {
  variety_id: string;
  week_year: number;
  week: number;
  week_start: string;
  week_end: string;
  time_zone: string;
  variety_name: string;
  variety_color: string | null;
  product_code: string | null;
  sample_count: number;
  valid_sample_count: number;
  kg_per_stem_sum: number;
  linked_stems: number;
  kg_per_case: number | null;
  kg_per_full_bin: number | null;
  cases_per_bin: number | null;
  source_harvest: SnapshotSourceHarvest | null;
  first_sample_date: string | null;
  last_sample_date: string | null;
};

/** The stored results, always recalculable from the inputs. */
export type SnapshotResults = {
  calculation_version: string;
  status: "ready" | "preliminary" | "incomplete";
  incomplete_reasons: IncompleteReason[];
  avg_kg_per_stem: number | null;
  cases_basis: "kg_per_case" | "kg_per_bin" | null;
  projected_kg: number | null;
  projected_cases: number | null;
  size_breakdown: SnapshotSizeBreakdown;
};

export type Snapshot = SnapshotInputs & SnapshotResults;

const compareWeek = (a: { year: number; week: number }, b: { year: number; week: number }) =>
  a.year - b.year || a.week - b.week;

/** Copies the harvest the size breakdown is taken from (the same choice buildProjectedSizeBreakdown makes). */
export function toSourceHarvest(source: SizeSource | undefined): SnapshotSourceHarvest | null {
  if (!source) return null;
  const { latestKgHarvest: kg, latestPieceHarvest: pieces } = source;
  if (pieces && (!kg || compareWeek(pieces, kg) > 0)) {
    return { unit: "pieces", year: pieces.year, week: pieces.week, packedDate: pieces.packedDate };
  }
  if (!kg) return null;
  const sizeKg = kg.sizeKg ?? {};
  return {
    unit: "kg",
    yieldEntryId: kg.id,
    year: kg.year,
    week: kg.week,
    packedDate: kg.packedDate,
    totalKg: kg.totalKg,
    sizeKg,
    sizes: source.sizes.filter((size) => Object.prototype.hasOwnProperty.call(sizeKg, size.id))
  };
}

/** Calculates a snapshot's results from its stored inputs alone. */
export function calculateSnapshotResults(inputs: SnapshotInputs): SnapshotResults {
  const settings: CaseSettings = {
    kgPerCase: inputs.kg_per_case,
    kgPerFullBin: inputs.kg_per_full_bin,
    casesPerBin: inputs.cases_per_bin ?? 0
  };
  const projection = projectVariety({
    validSampleCount: inputs.valid_sample_count,
    kgPerStemSum: inputs.kg_per_stem_sum,
    linkedStems: inputs.linked_stems,
    settings
  });

  const source = inputs.source_harvest;
  const sizeBreakdown: SnapshotSizeBreakdown =
    projection.projectedKg === null
      ? { status: "not_calculated", reason: "projection_incomplete" }
      : buildProjectedSizeBreakdown({
          projectedKg: projection.projectedKg,
          productCode: inputs.product_code,
          latestKgHarvest:
            source?.unit === "kg"
              ? {
                  id: source.yieldEntryId,
                  varietyId: inputs.variety_id,
                  year: source.year,
                  week: source.week,
                  packedDate: source.packedDate,
                  sizeKg: source.sizeKg,
                  totalKg: source.totalKg
                }
              : null,
          latestPieceHarvest:
            source?.unit === "pieces"
              ? { varietyId: inputs.variety_id, year: source.year, week: source.week, packedDate: source.packedDate }
              : null,
          sizes: source?.unit === "kg" ? source.sizes : []
        });

  return {
    calculation_version: PROJECTION_CALCULATION_VERSION,
    status: projectionStatus(projection),
    incomplete_reasons: projection.incompleteReasons,
    avg_kg_per_stem: projection.avgKgPerStem,
    cases_basis: projection.casesBasis,
    projected_kg: projection.projectedKg,
    projected_cases: projection.projectedCases,
    size_breakdown: sizeBreakdown
  };
}

const RESULT_KEYS: Array<keyof SnapshotResults> = [
  "status",
  "incomplete_reasons",
  "avg_kg_per_stem",
  "cases_basis",
  "projected_kg",
  "projected_cases",
  "size_breakdown"
];

/**
 * True when a snapshot's stored results are exactly what its stored inputs
 * give under the version it names. Snapshots of another calculation version
 * are left as they are (they can't be recalculated with this code).
 */
export function snapshotReproduces(snapshot: Snapshot): boolean {
  if (snapshot.calculation_version !== PROJECTION_CALCULATION_VERSION) return false;
  const again = calculateSnapshotResults(snapshot);
  return RESULT_KEYS.every((key) => canonicalJson(again[key]) === canonicalJson(snapshot[key]));
}

/** JSON with object keys sorted: jsonb does not keep key order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

type SampleRow = { id: string; variety_id: string; sample_date: string; calculated_kg_per_stem: unknown };

type StoredSnapshot = Snapshot & { revision: number };

export type WeekOutcome = {
  organizationId: string;
  weekStart: string;
  weekYear: number;
  week: number;
  sampleCount: number;
  snapshots: Snapshot[];
  result: "dry_run" | "finalized" | "failed";
  error?: string;
};

export type RetentionScope = {
  /** The one organization to clean up. */
  organizationId: string;
  /** Monday (YYYY-MM-DD) of the one week to clean up; must be before the current week. */
  weekStart: string;
};

export type RetentionReport = {
  apply: boolean;
  timeZone: string;
  /** Monday of the current week: samples dated before it are cleaned up. */
  keepFrom: string;
  /** Set when the run was limited to one organization and one week. */
  scope: (RetentionScope & { weekEnd: string; weekYear: number; week: number }) | null;
  undatedSamples: number;
  /**
   * Dry run only: the snapshot table (migration 0160) isn't there yet, so
   * every week is treated as having no snapshots. --apply needs 0160.
   */
  snapshotTableMissing: boolean;
  weeks: WeekOutcome[];
};

export class RetentionScopeError extends Error {}

/** PostgREST / Postgres "table does not exist". */
function isMissingTable(error: { code?: string; message?: string }): boolean {
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /does not exist|could not find the table/i.test(error.message ?? "")
  );
}

const PAGE = 1000;

async function fetchOldSamples(organizationId: string, lastOldDate: string, firstDate: string | null): Promise<SampleRow[]> {
  const rows: SampleRow[] = [];
  for (let offset = 0; ; offset += PAGE) {
    let query = supabase
      .from("daily_yield_samples")
      .select("id, variety_id, sample_date, calculated_kg_per_stem")
      .eq("organization_id", organizationId)
      .lte("sample_date", lastOldDate);
    if (firstDate) query = query.gte("sample_date", firstDate);
    const { data, error } = await query.order("id", { ascending: true }).range(offset, offset + PAGE - 1);
    if (error) throw error;
    rows.push(...((data ?? []) as SampleRow[]));
    if (!data || data.length < PAGE) return rows;
  }
}

function snapshotFromRow(row: Record<string, unknown>): StoredSnapshot {
  const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
  const date = (value: unknown) => (value === null || value === undefined ? null : String(value).slice(0, 10));
  return {
    variety_id: String(row.variety_id),
    week_year: Number(row.week_year),
    week: Number(row.week),
    week_start: date(row.week_start)!,
    week_end: date(row.week_end)!,
    time_zone: String(row.time_zone),
    variety_name: String(row.variety_name),
    variety_color: (row.variety_color as string | null) ?? null,
    product_code: (row.product_code as string | null) ?? null,
    sample_count: Number(row.sample_count),
    valid_sample_count: Number(row.valid_sample_count),
    kg_per_stem_sum: Number(row.kg_per_stem_sum),
    linked_stems: Number(row.linked_stems),
    kg_per_case: num(row.kg_per_case),
    kg_per_full_bin: num(row.kg_per_full_bin),
    cases_per_bin: num(row.cases_per_bin),
    source_harvest: (row.source_harvest as SnapshotSourceHarvest | null) ?? null,
    first_sample_date: date(row.first_sample_date),
    last_sample_date: date(row.last_sample_date),
    calculation_version: String(row.calculation_version),
    status: row.status as Snapshot["status"],
    incomplete_reasons: (row.incomplete_reasons as IncompleteReason[]) ?? [],
    avg_kg_per_stem: num(row.avg_kg_per_stem),
    cases_basis: (row.cases_basis as Snapshot["cases_basis"]) ?? null,
    projected_kg: num(row.projected_kg),
    projected_cases: num(row.projected_cases),
    size_breakdown: row.size_breakdown as SnapshotSizeBreakdown,
    revision: Number(row.revision)
  };
}

/** Reads the stored snapshots of one organization and week. */
export async function loadWeekSnapshots(
  organizationId: string,
  weekStart: string,
  onMissingTable?: () => void
): Promise<StoredSnapshot[]> {
  const { data, error } = await supabase
    .from("daily_yield_projection_snapshots")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("week_start", weekStart);
  if (error) {
    if (onMissingTable && isMissingTable(error)) {
      onMissingTable();
      return [];
    }
    throw error;
  }
  return (data ?? []).map((row) => snapshotFromRow(row as Record<string, unknown>));
}

async function finalizeWeek(
  organizationId: string,
  orgWeek: OrgWeek,
  samples: SampleRow[],
  context: {
    varieties: Map<string, { name: string; color: string | null; productCode: string | null }>;
    stems: Map<string, number>;
    settings: CaseSettings;
  },
  apply: boolean,
  onMissingSnapshotTable?: () => void
): Promise<WeekOutcome> {
  const outcome: WeekOutcome = {
    organizationId,
    weekStart: orgWeek.start,
    weekYear: orgWeek.year,
    week: orgWeek.week,
    sampleCount: samples.length,
    snapshots: [],
    result: apply ? "finalized" : "dry_run"
  };

  try {
    const byVariety = new Map<string, SampleRow[]>();
    for (const sample of samples) {
      const list = byVariety.get(sample.variety_id) ?? [];
      list.push(sample);
      byVariety.set(sample.variety_id, list);
    }
    const varietyIds = Array.from(byVariety.keys()).sort();

    // A dry run may run before migration 0160: no table means no snapshots yet.
    const existing = new Map(
      (await loadWeekSnapshots(organizationId, orgWeek.start, apply ? undefined : onMissingSnapshotTable)).map((s) => [
        s.variety_id,
        s
      ])
    );
    const needSources = varietyIds.filter((id) => !existing.has(id));
    const sources = await loadSizeSources(organizationId, needSources, { year: orgWeek.year, week: orgWeek.week });

    const payload: Array<Snapshot & { expected_revision: number; sample_ids: string[] }> = [];
    for (const varietyId of varietyIds) {
      const rows = byVariety.get(varietyId)!;
      const valid = rows.map((row) => validKgPerStem(row.calculated_kg_per_stem)).filter((v): v is number => v !== null);
      const dates = rows.map((row) => row.sample_date).sort();
      const prior = existing.get(varietyId);
      const variety = context.varieties.get(varietyId);

      // A late sample for a finalized week EXTENDS the snapshot; it never
      // replaces it. The original samples are gone, but their contribution is
      // in the stored counts and kg-per-stem sum, so the late samples are
      // added to those:
      //   sample_count       = stored + late rows
      //   valid_sample_count = stored + late valid rows   (readiness uses the total)
      //   kg_per_stem_sum    = stored sum + late valid kg per stem
      // and the result is recalculated with the snapshot's OWN stored linked
      // stems, case/bin weights and source harvest (size mix), not today's.
      if (prior && prior.calculation_version !== PROJECTION_CALCULATION_VERSION) {
        throw new Error(
          `variety ${varietyId}: snapshot was calculated with ${prior.calculation_version}; ` +
            `late samples can't be added with ${PROJECTION_CALCULATION_VERSION} — they are kept until that is handled`
        );
      }
      const inputs: SnapshotInputs = prior
        ? {
            ...prior,
            sample_count: prior.sample_count + rows.length,
            valid_sample_count: prior.valid_sample_count + valid.length,
            kg_per_stem_sum: prior.kg_per_stem_sum + sumKgPerStem(valid),
            first_sample_date: [prior.first_sample_date, dates[0]].filter(Boolean).sort()[0] ?? null,
            last_sample_date: [prior.last_sample_date, dates[dates.length - 1]].filter(Boolean).sort().pop() ?? null
          }
        : {
            variety_id: varietyId,
            week_year: orgWeek.year,
            week: orgWeek.week,
            week_start: orgWeek.start,
            week_end: orgWeek.end,
            time_zone: DEFAULT_ORG_TIMEZONE,
            variety_name: variety?.name ?? "Unknown variety",
            variety_color: variety?.color ?? null,
            product_code: variety?.productCode ?? null,
            sample_count: rows.length,
            valid_sample_count: valid.length,
            kg_per_stem_sum: sumKgPerStem(valid),
            linked_stems: context.stems.get(varietyId) ?? 0,
            kg_per_case: context.settings.kgPerCase,
            kg_per_full_bin: context.settings.kgPerFullBin,
            cases_per_bin: context.settings.casesPerBin,
            source_harvest: toSourceHarvest(sources.get(varietyId)),
            first_sample_date: dates[0] ?? null,
            last_sample_date: dates[dates.length - 1] ?? null
          };

      const snapshot: Snapshot = { ...pickInputs(inputs), ...calculateSnapshotResults(inputs) };
      // Guard: what is about to be saved must recalculate to itself after a
      // JSON round trip (the form it is stored and read back in).
      if (!snapshotReproduces(JSON.parse(JSON.stringify(snapshot)) as Snapshot)) {
        throw new Error(`snapshot for variety ${varietyId} does not reproduce`);
      }
      outcome.snapshots.push(snapshot);
      payload.push({ ...snapshot, expected_revision: prior?.revision ?? 0, sample_ids: rows.map((row) => row.id) });
    }

    if (!apply) return outcome;

    const { error } = await supabase.rpc("daily_yield_finalize_week", {
      p_organization_id: organizationId,
      p_week_start: orgWeek.start,
      p_payload: { snapshots: payload }
    });
    if (error) throw new Error(error.message);
    return outcome;
  } catch (error) {
    return { ...outcome, result: "failed", error: error instanceof Error ? error.message : String(error) };
  }
}

function pickInputs(inputs: SnapshotInputs): SnapshotInputs {
  return {
    variety_id: inputs.variety_id,
    week_year: inputs.week_year,
    week: inputs.week,
    week_start: inputs.week_start,
    week_end: inputs.week_end,
    time_zone: inputs.time_zone,
    variety_name: inputs.variety_name,
    variety_color: inputs.variety_color,
    product_code: inputs.product_code,
    sample_count: inputs.sample_count,
    valid_sample_count: inputs.valid_sample_count,
    kg_per_stem_sum: inputs.kg_per_stem_sum,
    linked_stems: inputs.linked_stems,
    kg_per_case: inputs.kg_per_case,
    kg_per_full_bin: inputs.kg_per_full_bin,
    cases_per_bin: inputs.cases_per_bin,
    source_harvest: inputs.source_harvest,
    first_sample_date: inputs.first_sample_date,
    last_sample_date: inputs.last_sample_date
  };
}

/** Finalizes every week before the current one, one organization and week at a time. */
/**
 * Finalizes past weeks, one organization and week at a time.
 *
 * With `scope`, exactly one organization and one past week are read and,
 * with `apply`, cleaned up: every other week (older, current, later) and
 * every other organization is left as it is.
 */
export async function runDailyYieldRetention(options: {
  apply: boolean;
  now?: Date;
  organizationIds?: string[];
  scope?: RetentionScope;
}): Promise<RetentionReport> {
  const keepFrom = currentOrgWeek(options.now ?? new Date()).start;
  let lastOldDate = addDays(keepFrom, -1);
  let firstDate: string | null = null;
  const report: RetentionReport = {
    apply: options.apply,
    timeZone: DEFAULT_ORG_TIMEZONE,
    keepFrom,
    scope: null,
    undatedSamples: 0,
    snapshotTableMissing: false,
    weeks: []
  };
  const onMissingSnapshotTable = () => {
    report.snapshotTableMissing = true;
  };

  let organizationIds = options.organizationIds;
  if (options.scope) {
    const { organizationId, weekStart } = options.scope;
    let week: OrgWeek;
    try {
      week = weekOfDate(weekStart);
    } catch {
      throw new RetentionScopeError(`--week ${weekStart} is not a valid date`);
    }
    if (week.start !== weekStart) {
      throw new RetentionScopeError(`--week ${weekStart} is not a Monday (that week starts ${week.start})`);
    }
    if (week.start >= keepFrom) {
      throw new RetentionScopeError(
        `--week ${weekStart} is the current or a future week (the current week starts ${keepFrom}); only past weeks can be cleaned up`
      );
    }
    const { data: org, error: orgError } = await supabase
      .from("organizations")
      .select("id")
      .eq("id", organizationId)
      .maybeSingle();
    if (orgError) throw orgError;
    if (!org) throw new RetentionScopeError(`organization ${organizationId} was not found`);
    organizationIds = [organizationId];
    firstDate = week.start;
    lastOldDate = week.end;
    report.scope = { organizationId, weekStart: week.start, weekEnd: week.end, weekYear: week.year, week: week.week };
  }
  if (!organizationIds) {
    const { data, error } = await supabase.from("organizations").select("id").order("id", { ascending: true });
    if (error) throw error;
    organizationIds = (data ?? []).map((row) => String(row.id));
  }

  for (const organizationId of organizationIds) {
    const { count, error: undatedError } = await supabase
      .from("daily_yield_samples")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .is("sample_date", null);
    if (undatedError) throw undatedError;
    report.undatedSamples += count ?? 0;

    const samples = await fetchOldSamples(organizationId, lastOldDate, firstDate);
    if (samples.length === 0) continue;

    const [linked, binSettings, varietiesResult] = await Promise.all([
      fetchRowsLinkedToActiveVarieties(organizationId),
      getCurrentBinSettings(organizationId),
      supabase.from("varieties").select("id, name, color, product_code").eq("organization_id", organizationId)
    ]);
    if (varietiesResult.error) throw varietiesResult.error;
    const context = {
      varieties: new Map(
        (varietiesResult.data ?? []).map((row) => [
          String(row.id),
          {
            name: String(row.name),
            color: (row.color as string | null) ?? null,
            productCode: (row.product_code as string | null) ?? null
          }
        ])
      ),
      stems: linkedStemsByVariety(linked.rows),
      settings: { kgPerCase: binSettings.caseKg, kgPerFullBin: binSettings.pickingBinKg, casesPerBin: binSettings.casesPerBin }
    };

    const byWeek = new Map<string, { week: OrgWeek; rows: SampleRow[] }>();
    for (const sample of samples) {
      const week = weekOfDate(String(sample.sample_date).slice(0, 10));
      const entry = byWeek.get(week.start) ?? { week, rows: [] };
      entry.rows.push(sample);
      byWeek.set(week.start, entry);
    }

    for (const start of Array.from(byWeek.keys()).sort()) {
      const { week, rows } = byWeek.get(start)!;
      report.weeks.push(await finalizeWeek(organizationId, week, rows, context, options.apply, onMissingSnapshotTable));
    }
  }

  return report;
}
