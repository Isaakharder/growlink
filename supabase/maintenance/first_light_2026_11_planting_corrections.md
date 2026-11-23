# First Light planting corrections (decided 2026-11-23, NOT yet applied)

Organization: First Light Greenhouses inc. Source: the read-only GrowLink /
LabourLink audit of 2026-11-23 and the owner's physical inspection the same
day. Nothing here has been applied to either production database.

## Decisions

### Phase 2 (confirmed)

| Crop (LabourLink reporting) | GrowLink variety | Rows | Plants |
|---|---|---|---|
| Orange | Silverstone | 501-573, 575, 577-598 (96 rows) | 49,536 |
| Orange | 0704 | 600, 602, 604 (3 rows) | 1,494 |
| Yellow | 0699 | 599, 601, 603 (3 rows) | 1,494 |
| Yellow | Levente Phase 2 | 605-644 (40 rows) | 19,920 |
| **Orange total** | | **99 rows** | **51,030** |
| **Yellow total** | | **43 rows** | **21,414** |
| **Phase 2** | | **142 rows** | **72,444** |

Rows 574 and 576 don't exist (walkway). GrowLink varieties 0704 and 0699 are
kept as they are (not renamed or deleted); LabourLink reports them under
Silverstone Orange and Levente Yellow through an explicit mapping.

Per-row plants are unchanged: even rows 502-572 are 330 ft (100.58 m),
182 slabs x 3 = 546; every other Phase 2 row is 300 ft (91.44 m),
166 x 3 = 498.

### Phase 3

- Rows 735 and 736 are 180 ft (54.86 m). **Confirmed.**
- Their slab count is **provisional** (believed 49 slabs x 6 = 294 plants
  each, to be physically confirmed). Leave slabs at 65 (390 plants) until
  then. If confirmed, Phase 3 becomes 28,470 - 2 x 96 = 28,278 plants.
- Row 701 stays at 130 slabs x 6 = 780 plants (two troughs). **Confirmed.**

## Changes to make in GrowLink (after the section safeguards are deployed)

All through Greenhouse Setup's own editors. No section is re-saved.

1. Variety assignment Silverstone, Phase 2, rows 577-589 (all): change the
   end row to **598**. Adds rows 590-598 (9 rows, 4,482 plants).
2. Variety assignment 0699, Phase 2, rows 597-603 (every other): change the
   start row to **599** (599, 601, 603). Row 597 moves to Silverstone via
   change 1.
3. Phase 3 rows 735 and 736: edit each row's length to **54.86 m**. With the
   safeguards (migration 0156) each is recorded as a corrected row, so a later
   Phase 3 section save keeps it. Slabs unchanged until confirmed.

Unchanged: 0704 (600-604 every other), Levente Phase 2 (605-644), all other
assignments, every row's slabs and plants.

## Changes to make in LabourLink ("2026 End of Season")

Through Basic Data -> Varieties:

1. Assign Phase 2 rows 590-598 to **Silverstone** (they are currently under
   "Levete Phase 2").
2. Plants planted: Silverstone **51,030**; Levete Phase 2 **21,414**.
3. Optional: rename "Levete Phase 2" to "Levente Phase 2" (typo).

LabourLink already has rows 735/736 at 180 ft (layout and season snapshot).

## Read-only verification (GrowLink, after the changes)

Expected: Silverstone 96 / 49,536; 0704 3 / 1,494; 0699 3 / 1,494;
Levente Phase 2 40 / 19,920; no Phase 2 row with zero or two assignments;
rows 735/736 at 54.86 m with `overridden_fields = {length_meters}`.

```sql
-- READ-ONLY
with org as (select id from organizations where name = 'First Light Greenhouses inc'),
p2 as (select g.id from greenhouse_groups g, org where g.organization_id = org.id and g.name = 'Phase 2'),
hits as (
  select r.row_number, r.slab_count * r.plants_per_slab as plants, v.name as variety
  from greenhouse_rows r
  join p2 on r.group_id = p2.id
  left join greenhouse_variety_assignments a
    on a.group_id = r.group_id and r.row_number between a.start_row and a.end_row
   and (a.assignment_pattern = 'all' or (r.row_number - a.start_row) % 2 = 0)
  left join varieties v on v.id = a.variety_id
)
select coalesce(variety, '(none)') as variety, count(*) as rows, sum(plants) as plants
from hits group by 1 order by 1;

select row_number, length_meters, slab_count, overridden_fields
from greenhouse_rows r join greenhouse_groups g on g.id = r.group_id
where g.name = 'Phase 3' and r.row_number in (701, 735, 736)
  and r.organization_id = (select id from organizations where name = 'First Light Greenhouses inc');
```

## Still open (not decided)

- Phase 1 rows 79, 81 (no slabs) and 83 (half planted): present in GrowLink,
  absent from LabourLink's layout.
- Lavreysen (Phase 1, 14 rows) is folded into Cadalora in LabourLink.
- LabourLink season dates (Nov 1 - Dec 26 2026) vs GrowLink planting dates
  (Jan 26 / Feb 2 2026).
- Hand-entered variety areas (`varieties.area_m2`) that differ from row areas.
- GrowLink's "Default Organization" holds an older copy of First Light data.
