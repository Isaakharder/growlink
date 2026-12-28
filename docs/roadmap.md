# Roadmap

## Current priority: IPM

Integrated Pest Management stays "Coming Soon" until its phases ship:

1. A3b: product libraries (A3b-1 deployed; A3b-2 is CSV import)
2. A3c
3. A3d
4. A4
5. Costing

Feature-access enforcement must be switched on before IPM goes live.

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
