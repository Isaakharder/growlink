// Walkway / non-growing rows (migration 0165) over HTTP, on PGlite with the
// real routers and 0162-0165 applied verbatim. Mirrors First Light Phase 1:
// two walkway rows (slab count 0, but a measured size) linked to a planting
// next to a real half-row (53 slabs). Marking the walkways in Greenhouse
// Setup leaves them linked and keeps their size, but takes them out of the
// planting's m², plants, heads and warnings, out of farm kg/m² footprints,
// and out of new selections; the half-row stays selectable and counted.
// Run: node --require tsx/cjs --test src/routes/__tests__/walkwayRows.http.test.ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { readFileSync } from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const ORG = "11111111-1111-4111-8111-111111111111";
const OWNER = "aaaaaaaa-0000-4000-8000-00000000000a";
const MATHIEU = "b0000000-0000-4000-8000-000000000001";
const LEVENTE = "b0000000-0000-4000-8000-000000000002";
const P1 = "d0000000-0000-4000-8000-000000000001";
const WALKWAYS = [7, 9];
const HALF_ROW = 8;

const migration = (name: string) => readFileSync(path.resolve(__dirname, "../../../../supabase/migrations", name), "utf8");

let db: PGlite;
let server: Server;
let baseUrl: string;

async function resetDatabase({ with0165 = true } = {}) {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table organizations (id uuid primary key, name text not null default '');
    insert into organizations (id) values ('${ORG}');
    create table memberships (user_id uuid, organization_id uuid, role text, permissions jsonb);
    insert into memberships values ('${OWNER}', '${ORG}', 'owner', '{}');
    create table varieties (
      id uuid primary key default gen_random_uuid(), name text not null,
      area_m2 double precision not null default 0, case_kg double precision not null default 0,
      planting_date date, pull_out_date date,
      status text not null default 'active' check (status in ('active', 'inactive')),
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      color text not null default 'red' check (color in ('red', 'orange', 'yellow', 'green')),
      organization_id uuid not null references organizations(id),
      constraint varieties_org_name_key unique (organization_id, name));
    insert into varieties (id, name, organization_id) values ('${MATHIEU}', 'Mathieu', '${ORG}'), ('${LEVENTE}', 'Levente', '${ORG}');
    create table yield_entries (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      variety_id uuid not null references varieties(id), size_kg jsonb not null default '{}');
    create table daily_yield_samples (id uuid primary key default gen_random_uuid(), variety_id uuid not null references varieties(id));
    create table waste_imports (id uuid primary key default gen_random_uuid(), variety_id uuid);
    create table greenhouse_groups (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      type text not null, name text not null, status text not null default 'active', created_at timestamptz default now(), updated_at timestamptz default now());
    create table greenhouse_row_sections (id uuid primary key default gen_random_uuid(), organization_id uuid not null, group_id uuid,
      start_row int, end_row int, row_pattern text, slab_count int, plants_per_slab int, stems_per_plant numeric,
      width_meters numeric, length_meters numeric, created_at timestamptz default now());
    create table greenhouse_rows (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      group_id uuid not null references greenhouse_groups(id) on delete cascade, row_number int not null,
      slab_count int not null default 0, plants_per_slab int not null default 0, stems_per_plant numeric not null default 1,
      section_id uuid, width_meters numeric, length_meters numeric,
      created_at timestamptz default now(), updated_at timestamptz default now(), unique (group_id, row_number));
    create table greenhouse_variety_assignments (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      group_id uuid not null references greenhouse_groups(id) on delete cascade, variety_id uuid not null references varieties(id),
      start_row int not null, end_row int not null, assignment_pattern text, created_at timestamptz not null default now());
    insert into greenhouse_groups (id, organization_id, type, name) values ('${P1}', '${ORG}', 'phase', 'Phase 1');
    -- Rows 1-10 of 100 m², 106 slabs x 3 plants, 2 heads per plant; rows 7 and 9 are walkways
    -- with no slabs but a size, row 8 is a real half-row with 53 slabs.
    insert into greenhouse_rows (organization_id, group_id, row_number, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
      select '${ORG}', '${P1}', n, case when n in (7, 9) then 0 when n = 8 then 53 else 106 end, 3, 2, 1.6, 62.5 from generate_series(1, 10) n;
    -- Setup's Mathieu assignment spans the walkways, as First Light's 1-120 does.
    insert into greenhouse_variety_assignments (organization_id, group_id, variety_id, start_row, end_row, assignment_pattern)
      values ('${ORG}', '${P1}', '${MATHIEU}', 1, 10, 'all');
  `);
  for (const name of ["0148_product_catalog.sql", "0149_cucumber_product.sql", "0150_varieties_product_required.sql"]) await db.exec(migration(name));
  await db.exec(migration("0162_dated_plantings.sql"));
  await db.exec(migration("0163_row_measurements.sql"));
  await db.exec(migration("0164_planting_helpers_service_role.sql"));
  if (with0165) await db.exec(migration("0165_greenhouse_rows_non_growing.sql"));
  await db.exec(`grant select, insert, update, delete on all tables in schema public to service_role;`);
}

before(async () => {
  await resetDatabase();
  const client = new Proxy({}, { get: (_t, prop) => (createPgliteSupabase(db, { role: "service_role" }) as unknown as Record<string | symbol, unknown>)[prop] });
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { datedPlantingsRouter } = require("../datedPlantings") as typeof import("../datedPlantings");
  const { greenhouseSetupRouter } = require("../greenhouseSetup") as typeof import("../greenhouseSetup");
  const { plantingsRouter } = require("../plantings") as typeof import("../plantings");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = OWNER;
    req.organizationId = ORG;
    next();
  });
  app.use("/api", datedPlantingsRouter);
  app.use("/api", greenhouseSetupRouter);
  app.use("/api", plantingsRouter);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server?.close());
beforeEach(async () => {
  await resetDatabase();
});

async function call(pathname: string, { body, method }: { body?: unknown; method?: string } = {}) {
  const res = await fetch(`${baseUrl}/api${pathname}`, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
}
const refs = (nums: number[]) => nums.map((row_number) => ({ group_id: P1, row_number }));
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

async function addPlanting(variety_id: string, planting_date: string, pull_out_date: string | null, rows: number[]) {
  const res = await call("/crop-planner/dated-plantings", { body: { variety_id, planting_date, pull_out_date, rows: refs(rows) } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.id as string;
}
async function rowId(n: number) {
  return (await db.query<{ id: string }>(`select id from greenhouse_rows where group_id = '${P1}' and row_number = ${n}`)).rows[0].id;
}
/** Greenhouse Setup → Rows → Edit rows → Walkway, saved as the page saves a row. */
async function markWalkway(n: number, value = true) {
  return call(`/greenhouse-rows/${await rowId(n)}`, {
    method: "PUT",
    body: { row_number: n, slab_count: n === HALF_ROW ? 53 : WALKWAYS.includes(n) ? 0 : 106, plants_per_slab: 3, stems_per_plant: 2, width_meters: 1.6, length_meters: 62.5, non_growing: value }
  });
}
const snapshot = async () =>
  (
    await db.query<{ f: string }>(
      `select md5(coalesce(string_agg(x, '|' order by x), '')) f from (
         select concat_ws(',', planting_id, row_number, pull_out_date) x from planting_rows
         union all select concat_ws(',', row_number, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters) from greenhouse_rows
         union all select concat_ws(',', variety_id, start_row, end_row) from greenhouse_variety_assignments) t`
    )
  ).rows[0].f;
const totalsFor = (body: any, variety: string) => body.totals.find((t: any) => t.variety_id === variety);
const fullRowPlants = 106 * 3;

test("before marking: the walkways count 100 m² each and warn; plants and heads already leave them out", async () => {
  await addPlanting(MATHIEU, "2026-01-26", "2026-12-15", range(1, 10));
  await addPlanting(LEVENTE, "2027-01-25", null, range(1, 10));
  const m = totalsFor((await call("/crop-planner/dated-plantings/on?date=2026-06-01")).body, MATHIEU);
  assert.deepEqual(m, { variety_id: MATHIEU, rows: 10, m2: 1000, plants: 7 * fullRowPlants + 159, heads: 2 * (7 * fullRowPlants + 159), rows_missing_inputs: 2, non_growing_rows: 0 });
});

test("marking rows 7 and 9 as walkways: still linked, same size, left out of m², plants, heads and warnings; half-row 8 still counted", async () => {
  const mathieu = await addPlanting(MATHIEU, "2026-01-26", "2026-12-15", range(1, 10));
  const levente = await addPlanting(LEVENTE, "2027-01-25", null, range(1, 10));
  const before = await snapshot();

  for (const n of WALKWAYS) assert.equal((await markWalkway(n)).status, 200);
  // Only the flag changed: no row unlinked, resized or re-counted, no assignment touched.
  assert.equal(await snapshot(), before);
  assert.deepEqual((await db.query<{ n: number }>(`select row_number n from greenhouse_rows where non_growing order by 1`)).rows.map((r) => r.n), WALKWAYS);

  const expected = { rows: 8, m2: 800, plants: 7 * fullRowPlants + 159, heads: 2 * (7 * fullRowPlants + 159), rows_missing_inputs: 0, non_growing_rows: 2 };
  assert.deepEqual(totalsFor((await call("/crop-planner/dated-plantings/on?date=2026-06-01")).body, MATHIEU), { variety_id: MATHIEU, ...expected });
  assert.deepEqual(totalsFor((await call("/crop-planner/dated-plantings/on?date=2027-06-01")).body, LEVENTE), { variety_id: LEVENTE, ...expected });

  // Both plantings keep all 10 links until someone leaves the walkways out in Link rows.
  for (const id of [mathieu, levente]) {
    assert.equal((await db.query<{ c: number }>(`select count(*)::int c from planting_rows where planting_id = '${id}'`)).rows[0].c, 10);
  }

  // Plants (cards and Link rows) and Greenhouse Setup see the flag.
  const plants = (await call("/crop-planner/plantings")).body;
  const flagged = plants.rows.filter((r: any) => r.non_growing).map((r: any) => r.row_number);
  assert.deepEqual(flagged, WALKWAYS);
  assert.equal(plants.rows.find((r: any) => r.row_number === HALF_ROW).non_growing, undefined);
  const setup = (await call("/greenhouse-setup")).body;
  assert.deepEqual(setup.rows.filter((r: any) => r.non_growing).map((r: any) => r.row_number), WALKWAYS);
});

test("a planting that already has a walkway can save it again, or leave it out; nothing new can link one", async () => {
  const mathieu = await addPlanting(MATHIEU, "2026-01-26", "2026-12-15", range(1, 10));
  for (const n of WALKWAYS) await markWalkway(n);

  // Save rows with the walkways still in the selection: kept, as they were.
  const keep = await call(`/crop-planner/dated-plantings/${mathieu}/rows`, { method: "PUT", body: { rows: refs(range(1, 10)) } });
  assert.equal(keep.status, 200, JSON.stringify(keep.body));

  // Leave them out: the planting has the 8 growing rows.
  const leave = await call(`/crop-planner/dated-plantings/${mathieu}/rows`, { method: "PUT", body: { rows: refs([1, 2, 3, 4, 5, 6, 8, 10]) } });
  assert.equal(leave.status, 200, JSON.stringify(leave.body));
  // Adding one back is now a new link, and refused with nothing saved.
  const back = await call(`/crop-planner/dated-plantings/${mathieu}/rows`, { method: "PUT", body: { rows: refs([1, 2, 3, 4, 5, 6, 7, 8, 10]) } });
  assert.equal(back.status, 400);
  assert.deepEqual(back.body.rowsNonGrowing, refs([7]));
  assert.equal((await db.query<{ c: number }>(`select count(*)::int c from planting_rows where planting_id = '${mathieu}'`)).rows[0].c, 8);

  // A new planting: the walkway is refused and nothing is written; the half-row is fine.
  const plantingsBefore = (await db.query<{ c: number }>(`select count(*)::int c from plantings`)).rows[0].c;
  const add = await call("/crop-planner/dated-plantings", { body: { variety_id: LEVENTE, planting_date: "2027-01-25", rows: refs([7, 8, 9]) } });
  assert.equal(add.status, 400);
  assert.deepEqual(add.body.rowsNonGrowing, refs([7, 9]));
  assert.equal((await db.query<{ c: number }>(`select count(*)::int c from plantings`)).rows[0].c, plantingsBefore);
  const check = await call("/crop-planner/dated-plantings/check-rows", { body: { planting_date: "2027-01-25", rows: refs([9]) } });
  assert.equal(check.status, 400);
  await addPlanting(LEVENTE, "2027-01-25", null, [HALF_ROW]);
});

test("unmarking a walkway makes it a growing row again (zero slabs warn again)", async () => {
  await addPlanting(MATHIEU, "2026-01-26", "2026-12-15", range(1, 10));
  await markWalkway(7);
  await markWalkway(7, false);
  const m = totalsFor((await call("/crop-planner/dated-plantings/on?date=2026-06-01")).body, MATHIEU);
  assert.equal(m.rows, 10);
  assert.equal(m.rows_missing_inputs, 2);
  assert.equal(m.non_growing_rows, 0);
});

test("a Setup row save that doesn't name the walkway setting leaves it as it is", async () => {
  await markWalkway(7);
  const res = await call(`/greenhouse-rows/${await rowId(7)}`, {
    method: "PUT",
    body: { row_number: 7, slab_count: 0, plants_per_slab: 3, stems_per_plant: 2, width_meters: 1.6, length_meters: 62.5 }
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.non_growing, true);
  const bad = await call(`/greenhouse-rows/${await rowId(7)}`, {
    method: "PUT",
    body: { row_number: 7, slab_count: 0, plants_per_slab: 3, stems_per_plant: 2, width_meters: 1.6, length_meters: 62.5, non_growing: "yes" }
  });
  assert.equal(bad.status, 400);
});

test("farm kg/m² footprints leave walkways out, even inside an assignment that spans them", async () => {
  const { loadVarietyFootprints } = require("../../utils/loadVarietyFootprints") as typeof import("../../utils/loadVarietyFootprints");
  const area = (f: Awaited<ReturnType<typeof loadVarietyFootprints>>) => {
    const byKey = new Map(f.rows.map((r) => [r.key, r.areaM2 ?? 0]));
    return Math.round(f.footprints[MATHIEU].reduce((sum, k) => sum + (byKey.get(k) ?? 0), 0) * 100) / 100;
  };
  const before = await loadVarietyFootprints(ORG);
  assert.equal(before.footprints[MATHIEU].length, 10);
  assert.equal(area(before), 1000);
  for (const n of WALKWAYS) await markWalkway(n);
  const after = await loadVarietyFootprints(ORG);
  assert.equal(after.footprints[MATHIEU].length, 8);
  assert.equal(area(after), 800);
  const numbers = after.footprints[MATHIEU].map((k) => Number(k.split(/[:|]/).pop())).sort((a, b) => a - b);
  assert.deepEqual(numbers, [1, 2, 3, 4, 5, 6, 8, 10]);
});

test("before 0165 is applied: everything counts as before, and marking a walkway is refused with nothing saved", async () => {
  await resetDatabase({ with0165: false });
  await addPlanting(MATHIEU, "2026-01-26", "2026-12-15", range(1, 10));
  const before = await snapshot();
  const res = await markWalkway(7);
  assert.equal(res.status, 409);
  assert.match(res.body.message, /0165/);
  assert.equal(await snapshot(), before);
  const m = totalsFor((await call("/crop-planner/dated-plantings/on?date=2026-06-01")).body, MATHIEU);
  assert.equal(m.m2, 1000);
  assert.equal(m.rows_missing_inputs, 2);
  assert.equal((await call("/crop-planner/plantings")).status, 200);
  const { loadVarietyFootprints } = require("../../utils/loadVarietyFootprints") as typeof import("../../utils/loadVarietyFootprints");
  assert.equal((await loadVarietyFootprints(ORG)).footprints[MATHIEU].length, 10);
});
