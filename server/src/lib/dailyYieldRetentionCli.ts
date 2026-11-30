// Argument parsing and report formatting for scripts/dailyYieldRetention.ts.
// Pure: no database access, so it can be tested on its own.
import { mondayOfIsoWeek, weekOfDate } from "../utils/orgWeek";
import type { RetentionReport, RetentionScope } from "./dailyYieldRetention";

export type RetentionArgs = { apply: boolean; scope: RetentionScope | null };

export class RetentionArgsError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const USAGE = `Daily Yield sample retention (weeks are Monday-Sunday, America/Toronto).

  Dry run (default, read-only):
    dailyYieldRetention --org <organization uuid> --week <YYYY-MM-DD Monday | YYYY-Www>
    dailyYieldRetention                      (every organization, every past week)

  Apply (snapshot, then delete that week's samples, in one transaction):
    dailyYieldRetention --apply --org <organization uuid> --week <Monday | YYYY-Www>

--apply always needs both --org and --week: one organization and one past week per run.`;

/** "2026-11-23" (a Monday) or "2026-W48" → the Monday, YYYY-MM-DD. */
export function parseWeekArg(value: string): string {
  const iso = /^(\d{4})-W(\d{1,2})$/i.exec(value.trim());
  if (iso) {
    try {
      return mondayOfIsoWeek(Number(iso[1]), Number(iso[2]));
    } catch (error) {
      throw new RetentionArgsError(`--week ${value}: ${(error as Error).message}`);
    }
  }
  let week;
  try {
    week = weekOfDate(value.trim());
  } catch {
    throw new RetentionArgsError(`--week ${value} is not a date (YYYY-MM-DD) or ISO week (YYYY-Www)`);
  }
  if (week.start !== value.trim()) {
    throw new RetentionArgsError(`--week ${value} is not a Monday; that week starts ${week.start}`);
  }
  return week.start;
}

export function parseRetentionArgs(argv: string[]): RetentionArgs {
  let apply = false;
  let org: string | null = null;
  let week: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") apply = true;
    else if (arg === "--dry-run") apply = false;
    else if (arg === "--org" || arg === "--week") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new RetentionArgsError(`${arg} needs a value`);
      if (arg === "--org") org = value;
      else week = value;
      i += 1;
    } else {
      throw new RetentionArgsError(`Unknown argument ${arg}`);
    }
  }
  if (org !== null && !UUID.test(org)) throw new RetentionArgsError(`--org ${org} is not an organization id`);
  if ((org === null) !== (week === null)) throw new RetentionArgsError("--org and --week go together");
  if (apply && (org === null || week === null)) {
    throw new RetentionArgsError("--apply needs --org and --week: one organization and one past week per run");
  }
  return { apply, scope: org && week ? { organizationId: org, weekStart: parseWeekArg(week) } : null };
}

/** The dry-run / apply report as plain JSON for review. */
export function summarizeReport(report: RetentionReport) {
  return {
    mode: report.apply ? "apply" : "dry-run (read-only)",
    timeZone: report.timeZone,
    currentWeekStarts: report.keepFrom,
    scope: report.scope,
    snapshotTable: report.snapshotTableMissing
      ? "not present (migration 0160 not applied): every week is treated as having no snapshots yet"
      : "present",
    undatedSamplesKept: report.undatedSamples,
    weeks: report.weeks.map((week) => ({
      organizationId: week.organizationId,
      week: `${week.weekYear}-W${String(week.week).padStart(2, "0")}`,
      weekStart: week.weekStart,
      samplesToDelete: week.sampleCount,
      result: week.result,
      error: week.error,
      snapshots: week.snapshots.map((s) => ({
        variety: s.variety_name,
        varietyId: s.variety_id,
        status: s.status,
        incompleteReasons: s.incomplete_reasons,
        samples: s.sample_count,
        sampledRows: s.valid_sample_count,
        sampleDates: [s.first_sample_date, s.last_sample_date],
        avgKgPerStem: s.avg_kg_per_stem,
        projectedKg: s.projected_kg,
        projectedCases: s.projected_cases,
        reconstructedWith: {
          linkedStems: s.linked_stems,
          casesBasis: s.cases_basis,
          kgPerCase: s.kg_per_case,
          kgPerFullBin: s.kg_per_full_bin,
          casesPerBin: s.cases_per_bin,
          sourceHarvest:
            s.source_harvest === null
              ? null
              : s.source_harvest.unit === "kg"
                ? {
                    unit: "kg",
                    week: `${s.source_harvest.year}-W${String(s.source_harvest.week).padStart(2, "0")}`,
                    packedDate: s.source_harvest.packedDate,
                    totalKg: s.source_harvest.totalKg,
                    sizes: s.source_harvest.sizes.map((size) => size.name)
                  }
                : { unit: "pieces", week: `${s.source_harvest.year}-W${String(s.source_harvest.week).padStart(2, "0")}` }
        },
        sizeBreakdown:
          s.size_breakdown.status === "available"
            ? s.size_breakdown.rows.map((row) => ({ size: row.name, sharePercent: row.sharePercent, projectedKg: row.projectedKgRounded }))
            : s.size_breakdown
      }))
    }))
  };
}
