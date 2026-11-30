// Daily Yield retention CLI arguments: dry run by default, and --apply only
// with one explicit organization and one week.
// Run: node --require tsx/cjs --test src/lib/__tests__/dailyYieldRetentionCli.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRetentionArgs, parseWeekArg, RetentionArgsError } from "../dailyYieldRetentionCli";

const FIRST_LIGHT = "e1b8a6cf-032c-48f0-852a-982dd58b9f9c";

test("dry run is the default; the pilot scope parses from a Monday or an ISO week", () => {
  assert.deepEqual(parseRetentionArgs([]), { apply: false, scope: null });
  assert.deepEqual(parseRetentionArgs(["--org", FIRST_LIGHT, "--week", "2026-11-23"]), {
    apply: false,
    scope: { organizationId: FIRST_LIGHT, weekStart: "2026-11-23" }
  });
  assert.deepEqual(parseRetentionArgs(["--week", "2026-W48", "--org", FIRST_LIGHT, "--dry-run"]), {
    apply: false,
    scope: { organizationId: FIRST_LIGHT, weekStart: "2026-11-23" }
  });
  assert.deepEqual(parseRetentionArgs(["--apply", "--org", FIRST_LIGHT, "--week", "2026-11-23"]), {
    apply: true,
    scope: { organizationId: FIRST_LIGHT, weekStart: "2026-11-23" }
  });
});

test("--apply is refused without both --org and --week", () => {
  for (const argv of [["--apply"], ["--apply", "--org", FIRST_LIGHT], ["--apply", "--week", "2026-11-23"]]) {
    assert.throws(() => parseRetentionArgs(argv), RetentionArgsError, argv.join(" "));
  }
});

test("bad arguments are refused", () => {
  assert.throws(() => parseRetentionArgs(["--org", FIRST_LIGHT]), /go together/);
  assert.throws(() => parseRetentionArgs(["--org", "first-light", "--week", "2026-11-23"]), /not an organization id/);
  assert.throws(() => parseRetentionArgs(["--org", FIRST_LIGHT, "--week"]), /needs a value/);
  assert.throws(() => parseRetentionArgs(["--org", FIRST_LIGHT, "--week", "2026-11-23", "--all"]), /Unknown argument/);
});

test("--week must be a Monday or a real ISO week", () => {
  assert.equal(parseWeekArg("2026-11-23"), "2026-11-23");
  assert.equal(parseWeekArg("2026-W48"), "2026-11-23");
  assert.equal(parseWeekArg("2026-w53"), "2026-12-28");
  assert.throws(() => parseWeekArg("2026-11-29"), /not a Monday; that week starts 2026-11-23/);
  assert.throws(() => parseWeekArg("2027-W53"), /no ISO week 53/);
  assert.throws(() => parseWeekArg("2026-13-01"), /not a date/);
  assert.throws(() => parseWeekArg("last week"), /not a date/);
});
