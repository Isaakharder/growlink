// Daily Yield sample retention: snapshot and clean up every week before the
// current one (Monday–Sunday, America/Toronto). See lib/dailyYieldRetention.ts.
//
//   npx tsx src/scripts/dailyYieldRetention.ts                  # dry run: report only, writes nothing
//   npx tsx src/scripts/dailyYieldRetention.ts --org <uuid>     # dry run for one organization
//   npx tsx src/scripts/dailyYieldRetention.ts --apply [--org <uuid>]
//
// --apply writes snapshots and deletes the snapshotted samples, one
// organization and week per transaction. Requires migration 0160.
// Exits 1 if any week failed; failed weeks are left untouched for a retry.
import "dotenv/config";
import { runDailyYieldRetention } from "../lib/dailyYieldRetention";

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const orgIndex = args.indexOf("--org");
  const organizationIds = orgIndex >= 0 && args[orgIndex + 1] ? [args[orgIndex + 1]] : undefined;

  const report = await runDailyYieldRetention({ apply, organizationIds });
  const summary = {
    mode: apply ? "apply" : "dry-run",
    timeZone: report.timeZone,
    keepFrom: report.keepFrom,
    undatedSamplesKept: report.undatedSamples,
    weeks: report.weeks.map((week) => ({
      organizationId: week.organizationId,
      week: `${week.weekYear}-W${String(week.week).padStart(2, "0")}`,
      weekStart: week.weekStart,
      samples: week.sampleCount,
      result: week.result,
      error: week.error,
      snapshots: week.snapshots.map((s) => ({
        variety: s.variety_name,
        status: s.status,
        incompleteReasons: s.incomplete_reasons,
        projectedKg: s.projected_kg,
        projectedCases: s.projected_cases,
        sizeBreakdown: s.size_breakdown.status
      }))
    }))
  };
  console.log(JSON.stringify(summary, null, 2));
  if (report.weeks.some((week) => week.result === "failed")) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
