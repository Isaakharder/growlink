// Daily Yield sample retention: snapshot a past week per variety, then
// delete that week's samples (Monday–Sunday, America/Toronto). See
// lib/dailyYieldRetention.ts and lib/dailyYieldRetentionCli.ts.
//
//   node dist/scripts/dailyYieldRetention.js --org <uuid> --week 2026-11-23           # dry run (default)
//   node dist/scripts/dailyYieldRetention.js --org <uuid> --week 2026-W48             # same, ISO week
//   node dist/scripts/dailyYieldRetention.js --apply --org <uuid> --week 2026-11-23   # needs migration 0160
//
// A dry run is read-only: the database clients are loaded in read-only mode
// (GROWLINK_DB_READ_ONLY=1), so any write or RPC is refused before it is sent.
// --apply needs both --org and --week. Exits 1 if any week failed; a failed
// week is left exactly as it was.
import "dotenv/config";
import { parseRetentionArgs, RetentionArgsError, summarizeReport, USAGE } from "../lib/dailyYieldRetentionCli";
import { READ_ONLY_ENV } from "../config/testDatabaseGuard";

async function main() {
  let args;
  try {
    args = parseRetentionArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof RetentionArgsError) {
      console.error(`${error.message}\n\n${USAGE}`);
      process.exitCode = 2;
      return;
    }
    throw error;
  }

  // Before the database client is loaded: a dry run can only read.
  if (!args.apply) process.env[READ_ONLY_ENV] = "1";
  const { runDailyYieldRetention } = await import("../lib/dailyYieldRetention");

  const report = await runDailyYieldRetention({ apply: args.apply, scope: args.scope ?? undefined });
  console.log(JSON.stringify(summarizeReport(report), null, 2));
  if (report.weeks.some((week) => week.result === "failed")) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
