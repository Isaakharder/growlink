-- Migration 0165: mark a Greenhouse Setup row as a walkway (non-growing)
--
-- Some Setup rows are walkways or other non-growing space: they exist in the
-- row numbering, and may have a measured size, but nothing is planted there.
-- Until now there was no way to say so, so a walkway linked to a planting
-- added its m² to the planting's area and to farm kg/m² footprints, and
-- raised a missing-input warning for its zero slabs.
--
-- non_growing = true:
--   * the row can't be newly linked to a planting (existing links are kept,
--     shown as "walkway, not counted", and can be left out in Link rows);
--   * it is left out of planting m², plants and heads, of missing-input
--     warnings, of Greenhouse Setup totals and of farm kg/m² footprints.
--
-- It is set only by a person, per row, in Greenhouse Setup. Nothing infers it
-- from slab count: a growing row with incomplete setup still warns.
--
-- The column is additive with a default; no existing row, planting link,
-- measurement or stored yield figure changes. The table's RLS and grants are
-- unchanged (service_role already has SELECT/INSERT/UPDATE/DELETE).

begin;

alter table public.greenhouse_rows
  add column if not exists non_growing boolean not null default false;

comment on column public.greenhouse_rows.non_growing is
  'Walkway or other non-growing row: not selectable for new plantings, left out of planted area, plants, heads and kg/m² footprints.';

commit;
