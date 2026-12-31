# Roadmap

## Current priority: IPM

Integrated Pest Management stays "Coming Soon" until its phases ship:

1. A3b: product libraries (deployed)
2. A3c: customer catalog and product requests (deployed)
3. A3d: linking Pest Control chemicals to catalog products (deployed);
   chemicals are deactivated, never deleted
4. Regulatory eligibility: jobs refuse chemicals linked to products that
   aren't legally usable in the organization's country
5. A4: annual pricing (A4a price foundation, A4b bulk tools and CSV,
   A4c application cost snapshots)
6. Biological release recording and its costs

Feature-access enforcement must be switched on before IPM goes live.

## Planned: inventory movement ledger (not started)

An auditable ledger of every inventory movement for chemicals and
biologicals: opening balances, restocks, consumption, waste, usable returns,
adjustments and corrections. Today stock is a single quantity per chemical.
When the ledger starts, it begins from a recorded opening balance. Past
transactions are never invented to fill the history. Actual purchase
(invoice) costs come with or after the ledger and stay separate from A4's
negotiated standard prices.

## Planned: LabourLink integration (not started)

Goal: one GrowLink interface for growers who also use LabourLink, without
merging the two products.

Preferred architecture:

- **Unified GrowLink interface.** LabourLink features appear inside GrowLink's
  navigation and design. Users don't need to switch apps.
- **Shared authentication.** One sign-in covers both. GrowLink identifies the
  user, and LabourLink trusts that identity through an explicit, scoped
  mechanism. It must not share database credentials or service keys.
- **Organization mapping.** An explicit, auditable link between a GrowLink
  organization and its LabourLink organization. Nothing is inferred from names.
  Every request between the two systems is checked against that link.
- **Independent LabourLink backend.** LabourLink keeps its own services and
  database. GrowLink reads and writes LabourLink data only through LabourLink's
  API, never through its database.
- **Standalone LabourLink keeps working.** Customers who use only LabourLink
  are unaffected, and LabourLink must not depend on GrowLink being available.

Before implementation starts:

- design review of the identity hand-off and the organization-mapping model
- a decision on which LabourLink screens appear in GrowLink first
- a threat review of the cross-system calls

Do not start implementation until IPM is further along and this design has
been approved.

## Technical debt

### Tests

The current list of failures and flakes, with details, is in
[`testing/known-test-failures.md`](testing/known-test-failures.md).

- **CSS contract tests depend on line endings.** Six client tests read
  `client/src/index.css` with regular expressions and fail when the file is
  checked out with CRLF line endings (Windows, `core.autocrlf=true`):
  `yieldAnalyticsPage.styles` (2), `maintenance/tabBarStyles` (1), iOS
  `PestPlannerPage` narrow-phone styles (2) and iOS `OverviewYieldByColor` page
  styles (1). Fix: normalize line endings when the tests read the file, or
  pin `*.css` to LF in `.gitattributes`.
- **Date-dependent test.** iOS `PestPlannerPage`, *creating a plan…*, expects
  "planned for November" and fails in every other month. Fix: set the test
  clock (fake timers) instead of using today's date.
- **Intermittent client test.** `IosWorkspaceShell`, *navigates and closes
  itself after each pick…*, sometimes can't find the "Yield" heading.
- **Server files that need Supabase settings.** 17 test files fail on import
  without `SUPABASE_URL`. Move them to the PGlite helpers or make the client
  lazy.
- **Rate limiter assertions.** Two `rateLimiters` tests expect a 429 for CSV
  template routes and don't get one. Diagnose before relying on the strict
  limiter there.
- **Generated iOS config.** `nativeRoutes.structural` needs
  `ios/App/App/capacitor.config.json` from `npx cap sync ios`.
