# Rollout: Plants one flow (PR #61): migrations 0162 and 0163

PR #61 (merge commit `d9c9d90`) adds dated plantings (0162) and dated row measurements (0163). It supersedes draft #46. **Never push #46's `0156_dated_plantings.sql` / `0157_row_measurements.sql`**: they are the same drafts under old numbers.

Each step checks something before going further. Stop on any difference.

## 1. Preconditions (read-only)

**Railway (server service):**
- The active deployment is `d9c9d90` or a later commit that contains it.
- `ROW_SIZES_FUTURE_DATES` is absent. Only the exact value `on` enables future-dated row sizes (`server/src/routes/rowMeasurements.ts`). Keep it unset until it is approved separately.
- The new server is safe before the migrations. Without 0162/0163, Plants says "not set up yet" and every report falls back to Greenhouse Setup sizes. This was rehearsed.

**Supabase**, from a clean checkout of `main` linked to the production project:

```sh
git fetch origin && git checkout main && git pull --ff-only
git rev-parse HEAD:supabase/migrations/0162_dated_plantings.sql   # 37c1b293ac47e27bc562bf6237042927589f0848
git rev-parse HEAD:supabase/migrations/0163_row_measurements.sql  # 08cd78a72ada8b79c26184a329f474442729467f
ls supabase/migrations | grep -E '^015[67]_'                       # must print nothing
supabase migration list --linked                                  # remote ends at 0161; 0162/0163 local only
supabase db push --linked --dry-run                               # exactly: 0162_dated_plantings.sql, 0163_row_measurements.sql
```

If the remote already lists 0162 and 0163, they are applied: don't re-run them, go to step 3. If the dry run lists anything else, stop.

## 2. Snapshot, then apply

Take a read-only snapshot of each organization you'll check: the query is below, with `:org_id` replaced. Keep the output off GitHub.

Then:

```sh
supabase db push --linked
supabase migration list --linked                                  # remote now ends at 0163
```

Each file is one transaction. A failure rolls that file back completely, which was rehearsed.

## 3. Verify (read-only)

- The tables `plantings`, `planting_rows` and `greenhouse_row_measurements` exist and are empty.
- The functions `create_planting_with_rows`, `plantings_on`, `set_planting_rows`, `set_planting_rows_pull_out`, `row_measurements_on` and `copy_row_measurements_from_setup` exist.
- Re-run the snapshot query. Every value must equal the one from before the push.
- Signed in as an organization owner, open Setup → Map and look at the `GET /api/setup/map/measurements` response in the browser's Network tab. It should show:
  - `"available": true`
  - `"future_dates_enabled": false`
  - `"copied": false` (until step 4)

  The "Applies from" and "In the greenhouse from" date fields stop at today.
- Greenhouse Setup totals, Yield Analytics area and CropLink area are the same as before the push.

## 4. Copy row measurements (in the app, per organization)

Do this only after the new server is live. The older server's Greenhouse Setup section save would rewrite measured rows.

Setup → Map → **Copy measurements from Greenhouse Setup**. Expect:
- 0 rows missing, with every row copied from its own size;
- the Setup → Map comparison showing 0 area changes;
- the step 3 report figures unchanged.

Running the copy again adds nothing.

## Afterwards

- **`ROW_SIZES_FUTURE_DATES`** stays unset until it is approved separately.
- **"Today"** is calculated in America/Toronto (`DEFAULT_ORG_TIMEZONE`). Organizations in other time zones need the organization time-zone work (#46, cutover A) before they use dated plantings.
- **Existing assignments** stay in Greenhouse Setup. Dated plantings start empty; moving assignments into them is a separate, later step.

## Rollback

Redeploy the previous server and client. The older server ignores the new tables, even after the copy (rehearsed), so the tables can stay.

The commented `drop` lines at the end of each migration are only for a full removal. Never run them while plantings or measurements exist.

## Snapshot query (read-only)

Run it with `supabase db query --linked -f snapshot.sql` after replacing `:org_id`. It gives fingerprints of the organization's existing data, area by phase (Greenhouse Setup rule: the row's own size, else its section's), area by variety from the live assignments, and whole-project counts.

```sql
with o as (select ':org_id'::uuid id),
ra as (
  select r.group_id, r.row_number,
    coalesce(case when r.width_meters > 0 and r.length_meters > 0 then r.width_meters * r.length_meters end,
             case when s.width_meters > 0 and s.length_meters > 0 then s.width_meters * s.length_meters end) m2
  from greenhouse_rows r left join greenhouse_row_sections s on s.id = r.section_id
  where r.organization_id = (select id from o))
select jsonb_build_object(
 'fp', jsonb_build_object(
   'varieties', (select count(*)||' '||md5(string_agg(x::text, ',' order by x::text)) from (select id, name, product_code, color, status, planting_date, pull_out_date, area_m2, case_kg from varieties where organization_id=(select id from o)) x),
   'groups', (select count(*)||' '||md5(string_agg(x::text, ',' order by x::text)) from (select id, type, name, status from greenhouse_groups where organization_id=(select id from o)) x),
   'sections', (select count(*)||' '||md5(string_agg(x::text, ',' order by x::text)) from (select id, group_id, start_row, end_row, row_pattern, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters from greenhouse_row_sections where organization_id=(select id from o)) x),
   'rows', (select count(*)||' '||md5(string_agg(x::text, ',' order by x::text)) from (select id, group_id, row_number, section_id, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters from greenhouse_rows where organization_id=(select id from o)) x),
   'assignments', (select count(*)||' '||md5(string_agg(x::text, ',' order by x::text)) from (select id, group_id, variety_id, start_row, end_row, assignment_pattern from greenhouse_variety_assignments where organization_id=(select id from o)) x),
   'links', (select count(*) from variety_area_links where organization_id=(select id from o)),
   'org_products', (select string_agg(product_code||':'||status, ',' order by product_code) from organization_products where organization_id=(select id from o))),
 'phase_m2', (select jsonb_object_agg(g.name, jsonb_build_array(t.n, round(t.m2, 4))) from (select group_id, count(*) n, sum(coalesce(m2,0)) m2 from ra group by group_id) t join greenhouse_groups g on g.id=t.group_id),
 'variety_m2', (select jsonb_object_agg(v.name, jsonb_build_array(t.n, round(t.m2, 4))) from (
     select a.variety_id, count(*) n, sum(ra.m2) m2 from greenhouse_variety_assignments a
     join ra on ra.group_id = a.group_id and ra.row_number between a.start_row and a.end_row
      and (coalesce(a.assignment_pattern,'all') <> 'every_other' or (ra.row_number - a.start_row) % 2 = 0)
     where a.organization_id=(select id from o) group by a.variety_id) t join varieties v on v.id=t.variety_id),
 'all_orgs', jsonb_build_object('crop_plans', (select count(*) from crop_plans), 'varieties', (select count(*) from varieties),
   'greenhouse_rows', (select count(*) from greenhouse_rows), 'assignments', (select count(*) from greenhouse_variety_assignments),
   'new_tables', (select string_agg(t, ',') from unnest(array['plantings','planting_rows','greenhouse_row_measurements']) t where to_regclass('public.'||t) is not null))
) snap;
```
