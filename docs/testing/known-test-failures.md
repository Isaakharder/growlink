# Known test failures and timing flakes

This is the baseline to compare against when you run the full suites. A
failure listed here is not caused by your change. Anything else is.

Last recorded on 2026-12-31 at `main` = bf6a09c (after #92), on Windows 11
with Node 24, running the suites one after the other on a clean `main`
worktree. First recorded on 2026-12-28 at 9e80353 (after #85).

| Suite | Command | 2026-12-31 (bf6a09c) | 2026-12-28 (9e80353) |
|---|---|---|---|
| Server | `cd server && node --require tsx/cjs --test "src/**/__tests__/**/*.test.ts"` | 1045 / 1065 pass: 19 known failures + 1 flake | 958 / 978 pass: 19 known + 1 flake |
| Client | `cd client && npx vitest run` | 1176 / 1184 pass: 8 failures (LF `index.css`, see below) | 1122 / 1145 pass: 15 known + up to 8 timing flakes |

**Why the client count dropped from 15 to 8 or 9.** Nothing was fixed. Six of
the 15 are the CSS contract tests below, and they depend on how
`client/src/index.css` is checked out. In the worktree used on 2026-12-31,
`index.css` had LF line endings (it had been rewritten with LF), so all six
passed. Converting the same file to CRLF and re-running the four files brought
all six failures back. With a CRLF checkout, expect 14 or 15. The ninth
failure seen on a feature branch the same day (`IosWorkspaceShell`) passed on
`main`, so it is intermittent; see below.

Run the server suite **without** a `server/.env`. Never point it at the
production project; see "Tests never touch production" in `CLAUDE.md`.

## Server: known failures (19)

### Test files that can't start without Supabase settings (17 files)

When `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are unset, these files fail
on import with `Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment
variables`. That happens before any test runs. Most of them are the older
integration tests that need a real database. They only work against an
isolated test project named in `GROWLINK_TEST_SUPABASE_URL`.

Setting dummy local values doesn't help. The files load, then every test fails
because no database answers at the local address (about 94 failures).

- `src/__tests__/corsCapacitorOrigin.test.ts`
- `src/routes/__tests__/adminUploadKeysDataSourceType.test.ts`
- `src/routes/__tests__/agentPdfImportCsvTemplate.integration.test.ts`
- `src/routes/__tests__/agentPendingImports.test.ts`
- `src/routes/__tests__/csvMappingTemplates.test.ts`
- `src/routes/__tests__/csvPendingWeeklyCards.integration.test.ts`
- `src/routes/__tests__/csvTemplatesSavedList.test.ts`
- `src/routes/__tests__/flowMasterCsvTemplateRegression.test.ts`
- `src/routes/__tests__/kgEntriesCsvRouting.test.ts`
- `src/routes/__tests__/pdfImport.test.ts`
- `src/routes/__tests__/yieldEntriesRecent.test.ts`
- `src/routes/foodSafety/services/__tests__/currentChecklists.test.ts`
- `src/routes/foodSafety/services/__tests__/reportGeneration.test.ts`
- `src/routes/maintenance/__tests__/maintenance.integration.test.ts`
- `src/routes/maintenance/__tests__/validation.test.ts`
- `src/routes/maintenance/__tests__/workLogs.integration.test.ts`
- `src/routes/pestCalibration/__tests__/devices.test.ts`

Some of these (for example `corsCapacitorOrigin` and `validation`) don't
really need a database. They only import a module that builds the Supabase
client. Moving them to the PGlite helpers, or making the client lazy, would
bring them back. That work is not done yet.

### Rate limiter assertions (2), not yet diagnosed

In `src/middleware/__tests__/rateLimiters.test.ts`:

- *strict limiter is not weakened globally: a non-preview route under the same
  prefix still caps at 20 per window*
- *skip() only excludes the exact preview path, not a hypothetical sibling path*

Both expect a 429 within 21 requests to a `/api/csv-templates/...` route and
don't get one. They fail the same way on `main`. Either the test is stale or
the strict limiter doesn't cover those routes. The second case would matter,
so diagnose these before relying on the strict limiter for CSV templates.

## Server: flaky (1)

Seen again on 2026-12-31 at bf6a09c; the file passed 8/8 on its own.

- `src/routes/__tests__/pencilPeppers.http.test.ts`: *Pencil Peppers can be
  turned off once its varieties are inactive…* sometimes fails in the full
  run with `fetch failed` / `ECONNRESET`, a connection reset under load. It
  passes on its own (3/3) and alongside the heaviest PGlite files (41/41).

## Client: known failures (15)

### CSS contract tests and Windows line endings (6, only with CRLF)

These tests read `client/src/index.css` with regular expressions. On Windows
checkouts with `core.autocrlf=true`, the CSS has CRLF line endings and the
rules aren't found (`No rule for …`, or an empty match). They pass when
`index.css` has LF line endings (confirmed 2026-12-31 by running them against
both). Check with `git ls-files --eol client/src/index.css`.

- `src/pages/__tests__/yieldAnalyticsPage.styles.test.ts` (2 tests)
- `src/pages/maintenance/__tests__/tabBarStyles.test.ts` (1)
- `src/pages/iosWorkspace/__tests__/PestPlannerPage.test.tsx`, *narrow-phone styles* (2)
- `src/pages/iosWorkspace/__tests__/OverviewYieldByColor.test.tsx`, *page styles* (1)

### Generated iOS config not present (3)

`src/router/__tests__/nativeRoutes.structural.test.ts` reads
`client/ios/App/App/capacitor.config.json`, which `npx cap sync ios` creates
and which isn't in the repository: `ENOENT`. These pass after a sync.

### iOS workspace behaviour tests (5)

These fail the same way on `main`:

- `PestPlannerPage.test.tsx`, *creating a plan…*: expects the text "planned for
  November". It depends on the date and fails outside November (still failing
  in December 2026).
- `OverviewYieldByColor.test.tsx`: 3 tests (*loading state…*, *keeps the last
  data…*, *shows the last data at once…*). The text content doesn't match.
  Not yet diagnosed.
- `IosWorkspaceShell.test.tsx`, *navigates and closes itself after each pick…*:
  the "Yield" heading isn't found. Not yet diagnosed. **Intermittent:** it
  failed in a full run on 2026-12-31 on a feature branch but passed in the
  full run on `main` (bf6a09c) the same day.

### `src/lib/__tests__/testNetworkGuard.test.ts` (1)

*the app's Supabase client is built against the local test address* times
out (5 s) in full runs, on `main` as well.

## Client: timing flakes (up to 8; none on 2026-12-31)

These time out at Vitest's 5-second limit when the whole suite runs at once.
They pass when their files run alone:

- `src/pages/iosWorkspace/__tests__/PestPlannerPage.parity.test.tsx` (up to 7 tests)
- `src/pages/iosWorkspace/__tests__/PestPlannerPage.concentration.test.tsx`
- `src/pages/__tests__/GreenhouseMapBuilderPage.postLine.test.tsx`
- `src/components/layout/__tests__/MobileLayout.desktopLink.test.tsx`

To check one, run the file on its own, for example
`npx vitest run src/pages/iosWorkspace/__tests__/PestPlannerPage.parity.test.tsx`.

## Build check

The server's production build (`npm run build` = `tsc -p tsconfig.json`) also
type-checks test files. A test that type-checks under Vitest or tsx can still
fail it; this happened with #85. Run `npm run build` in `server/` and
`client/` before merging, not only the test suites.
