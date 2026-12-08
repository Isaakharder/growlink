// Add planting in one flow (Crop Planner → Plants, migration 0162 preview):
// pick a crop and an existing variety or name a new one (Pencil Peppers →
// Pietro), set the dates, check the rows (Link rows → Save rows writes
// nothing), then Save planting writes the variety, the planting and its rows
// together. A failed save leaves no variety or planting behind; conflicting
// rows are listed and no other planting is changed; the variety can be
// planted again next season; a future planting doesn't change what's in the
// ground today; areas use the measured size in effect on the planting date.
// The real routers run on PGlite with 0148-0155 and 0161-0164 applied verbatim,
// every query as service_role (as PostgREST runs the server's), so grants count.
// Run: node --require tsx/cjs --test src/routes/__tests__/addPlanting.http.test.ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { readFileSync } from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const ORG = "11111111-1111-4111-8111-111111111111"; // Bell Peppers and Pencil Peppers
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const OWNER = "aaaaaaaa-0000-4000-8000-00000000000a";
const VIEWER = "aaaaaaaa-0000-4000-8000-00000000000b";
const CAD = "b0000000-0000-4000-8000-000000000001"; // Cadalora, red Bell Pepper
const P1 = "d0000000-0000-4000-8000-000000000001";
const OTHER_PHASE = "d0000000-0000-4000-8000-000000000009";

// Dates far enough ahead that "today" (whenever the test runs) is before them.
const RESIZE = "2030-01-01";
const SPRING = "2030-03-01";
const NEW_ROW_FROM = "2030-06-01";
const NEXT_SPRING = "2031-03-01";

const migration = (name: string) => readFileSync(path.resolve(__dirname, "../../../../supabase/migrations", name), "utf8");
const MIGRATIONS = [
  "0148_product_catalog.sql",
  "0149_cucumber_product.sql",
  "0150_varieties_product_required.sql",
  "0151_cucumber_pieces.sql",
  "0152_crop_yield_sizes.sql",
  "0153_yield_sizes_product_required.sql",
  "0154_crop_planner.sql",
  "0155_greenhouse_maps.sql",
  "0161_pencil_pepper_product.sql",
  "0162_dated_plantings.sql",
  "0163_row_measurements.sql",
  "0164_planting_helpers_service_role.sql"
].map(migration);

let db: PGlite;
let server: Server;
let baseUrl: string;

async function resetDatabase() {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table organizations (id uuid primary key, name text not null default '');
    insert into organizations (id) values ('${ORG}'), ('${OTHER_ORG}');
    create table memberships (user_id uuid, organization_id uuid, role text, permissions jsonb);
    insert into memberships values
      ('${OWNER}', '${ORG}', 'owner', '{}'), ('${OWNER}', '${OTHER_ORG}', 'owner', '{}'),
      ('${VIEWER}', '${ORG}', 'member', '{"greenhouse_setup:view": true}');
    create table varieties (
      id uuid primary key default gen_random_uuid(), name text not null,
      area_m2 double precision not null default 0, case_kg double precision not null default 0,
      planting_date date, pull_out_date date,
      status text not null default 'active' check (status in ('active', 'inactive')),
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      color text not null default 'red' check (color in ('red', 'orange', 'yellow', 'green')),
      organization_id uuid not null references organizations(id),
      constraint varieties_org_name_key unique (organization_id, name));
    insert into varieties (id, name, case_kg, organization_id) values ('${CAD}', 'Cadalora', 5, '${ORG}');
    create table yield_sizes (id uuid primary key default gen_random_uuid(), organization_id uuid not null, name text not null,
      sort_order int not null default 0, status text not null default 'active',
      created_at timestamptz default now(), updated_at timestamptz default now(),
      constraint yield_sizes_org_name_key unique (organization_id, name));
    alter table yield_sizes enable row level security;
    create table yield_entries (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      variety_id uuid not null references varieties(id), size_kg jsonb not null default '{}');
    create table daily_yield_samples (id uuid primary key default gen_random_uuid(), variety_id uuid not null references varieties(id));
    create table waste_imports (id uuid primary key default gen_random_uuid(), variety_id uuid);
    create table flowmaster_size_rules (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      raw_label text not null, action text not null, target_size_id uuid, distribute_size_ids uuid[] not null default '{}');
    create table greenhouse_groups (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      type text not null, name text not null, status text not null default 'active', created_at timestamptz default now(), updated_at timestamptz default now());
    create table greenhouse_row_sections (id uuid primary key default gen_random_uuid(), organization_id uuid not null, width_meters numeric, length_meters numeric);
    create table greenhouse_rows (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      group_id uuid not null references greenhouse_groups(id) on delete cascade, row_number int not null,
      slab_count int not null default 0, plants_per_slab int not null default 0, stems_per_plant numeric not null default 1,
      section_id uuid, width_meters numeric, length_meters numeric, unique (group_id, row_number));
    create table greenhouse_variety_assignments (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      group_id uuid not null references greenhouse_groups(id) on delete cascade, variety_id uuid not null references varieties(id),
      start_row int not null, end_row int not null, assignment_pattern text, created_at timestamptz not null default now());
    insert into greenhouse_groups (id, organization_id, type, name) values
      ('${P1}', '${ORG}', 'phase', 'Phase 1'), ('${OTHER_PHASE}', '${OTHER_ORG}', 'phase', 'Phase 1');
    -- 10 rows of 1.6 x 62.5 = 100 m², 106 slabs x 3 plants, 2 heads per plant; row 4 has no slabs set.
    insert into greenhouse_rows (organization_id, group_id, row_number, slab_count, plants_per_slab, stems_per_plant, width_meters, length_meters)
      select '${ORG}', '${P1}', n, case when n = 4 then 0 else 106 end, 3, 2, 1.6, 62.5 from generate_series(1, 11) n;
    insert into greenhouse_rows (organization_id, group_id, row_number, slab_count, plants_per_slab, width_meters, length_meters)
      select '${OTHER_ORG}', '${OTHER_PHASE}', n, 50, 2, 2, 50 from generate_series(1, 3) n;
    insert into greenhouse_variety_assignments (organization_id, group_id, variety_id, start_row, end_row, assignment_pattern)
      values ('${ORG}', '${P1}', '${CAD}', 1, 10, 'all');
  `);
  for (const sql of MIGRATIONS) await db.exec(sql);
  // As in Supabase, the server's role can read and write every public table;
  // functions get only the grants the migrations give them.
  await db.exec(`grant select, insert, update, delete on all tables in schema public to service_role;`);
  await db.exec(`
    insert into organization_products (organization_id, product_code, default_unit_code) values ('${ORG}', 'pencil_pepper', 'kg');
    -- Setup → Map sizes: rows 1-10 since the beginning; rows 1-2 lengthened to 70 m from ${RESIZE};
    -- row 11 is built for a later season and exists only from ${NEW_ROW_FROM}.
    insert into greenhouse_row_measurements (organization_id, row_id, width_m, length_m, effective_from, source)
      select organization_id, id, 1.6, 62.5, null, 'greenhouse_setup_row' from greenhouse_rows where group_id = '${P1}' and row_number <= 10;
    insert into greenhouse_row_measurements (organization_id, row_id, width_m, length_m, effective_from, source)
      select organization_id, id, 1.6, 70, '${RESIZE}', 'map_resize' from greenhouse_rows where group_id = '${P1}' and row_number <= 2;
    insert into greenhouse_row_measurements (organization_id, row_id, width_m, length_m, effective_from, source)
      select organization_id, id, 1.6, 62.5, '${NEW_ROW_FROM}', 'map_new_row' from greenhouse_rows where group_id = '${P1}' and row_number = 11;
  `);
}

before(async () => {
  await resetDatabase();
  const client = new Proxy({}, { get: (_t, prop) => (createPgliteSupabase(db, { role: "service_role" }) as unknown as Record<string | symbol, unknown>)[prop] });
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { datedPlantingsRouter } = require("../datedPlantings") as typeof import("../datedPlantings");
  const { cropPlannerRouter } = require("../cropPlanner") as typeof import("../cropPlanner");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = String(req.headers["x-test-user"] ?? OWNER);
    req.organizationId = String(req.headers["x-test-org"] ?? ORG);
    next();
  });
  app.use("/api", datedPlantingsRouter);
  app.use("/api", cropPlannerRouter);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server?.close());
beforeEach(async () => {
  await resetDatabase();
});

type Opts = { user?: string; org?: string; body?: unknown; method?: string };
async function call(pathname: string, { user = OWNER, org = ORG, body, method }: Opts = {}) {
  const res = await fetch(`${baseUrl}/api/crop-planner${pathname}`, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json", "x-test-user": user, "x-test-org": org },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const rows = (...numbers: number[]) => numbers.map((row_number) => ({ group_id: P1, row_number }));
const PIETRO = { name: "Pietro", product_code: "pencil_pepper", case_kg: 4.5 };
const count = async (sql: string) => (await db.query<{ n: number }>(`select count(*)::int as n from ${sql}`)).rows[0].n;
const snapshot = async () =>
  JSON.stringify([
    (await db.query("select id, name, product_code, color, case_kg from varieties order by id")).rows,
    (await db.query("select id, variety_id, planting_date, pull_out_date from plantings order by id")).rows,
    (await db.query("select planting_id, group_id, row_number, pull_out_date from planting_rows order by planting_id, row_number")).rows
  ]);

test("Pietro: a new Pencil Pepper variety, its dates and rows are saved together; Varieties keeps only reusable details", async () => {
  // Link rows → Save rows: the rows are checked and nothing is written.
  const before = await snapshot();
  const check = await call("/dated-plantings/check-rows", { body: { planting_date: SPRING, pull_out_date: null, rows: rows(1, 2, 3, 4) } });
  assert.equal(check.status, 200, JSON.stringify(check.body));
  assert.equal(await snapshot(), before, "checking rows writes nothing");

  const saved = await call("/dated-plantings", {
    body: { new_variety: PIETRO, planting_date: SPRING, pull_out_date: "2030-11-30", rows: rows(1, 2, 3, 4) }
  });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.equal(saved.body.variety_created, true);

  const variety = (await db.query<Record<string, unknown>>(`select * from varieties where id = '${saved.body.variety_id}'`)).rows[0];
  assert.equal(variety.name, "Pietro");
  assert.equal(variety.product_code, "pencil_pepper");
  assert.equal(variety.color, null, "Pencil Peppers have no colour");
  assert.equal(Number(variety.case_kg), 4.5);
  assert.equal(variety.planting_date, null, "the dates belong to the planting, not the variety");
  assert.equal(variety.pull_out_date, null);
  assert.equal(Number(variety.area_m2), 0, "the variety carries no area; rows do");

  const planting = (await db.query<Record<string, unknown>>(`select * from plantings where id = '${saved.body.id}'`)).rows[0];
  assert.equal(planting.variety_id, saved.body.variety_id);
  assert.equal(await count(`planting_rows where planting_id = '${saved.body.id}'`), 4);
  // Greenhouse Setup's live assignments are untouched.
  assert.equal(await count("greenhouse_variety_assignments"), 1);
});

test("An existing variety on future dates (First Light, Dec 7): without 0164's grants the save says why and writes nothing; with them it saves", async () => {
  const PIE = "b0000000-0000-4000-8000-0000000000aa";
  await db.exec(`insert into varieties (id, name, product_code, case_kg, color, organization_id) values ('${PIE}', 'Pietro', 'pencil_pepper', 4.5, null, '${ORG}')`);
  const body = { variety_id: PIE, planting_date: "2030-01-25", pull_out_date: "2030-12-18", rows: rows(3, 4, 5, 6, 7, 8, 9, 10) };
  const check = await call("/dated-plantings/check-rows", { body: { planting_date: body.planting_date, pull_out_date: body.pull_out_date, rows: body.rows } });
  assert.equal(check.status, 200, JSON.stringify(check.body));

  // Production between 0162 and 0164: the server's role can't run the helper functions.
  await db.exec(`
    revoke execute on function public.plantings_lock_organization(uuid) from service_role;
    revoke execute on function public.planting_row_end(date, date) from service_role;
    revoke execute on function public.planting_first_clash(uuid, date, date) from service_role;`);
  const before = await snapshot();
  const refused = await call("/dated-plantings", { body });
  assert.equal(refused.status, 500);
  assert.match(refused.body.message, /^Nothing was saved: the database isn't allowing the server to save plantings yet \(migration 0164 is missing\)\. Your choices are kept/);
  assert.equal(await snapshot(), before, "nothing written: no planting, no rows, no variety");
  const onRefused = await call("/dated-plantings/on");
  assert.equal(onRefused.status, 500);

  // 0164 applied: the same request saves, as Upcoming, with the existing variety.
  await db.exec(readFileSync(path.resolve(__dirname, "../../../../supabase/migrations/0164_planting_helpers_service_role.sql"), "utf8"));
  const saved = await call("/dated-plantings", { body });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.equal(saved.body.variety_id, PIE);
  assert.equal(saved.body.variety_created, false);
  assert.equal(await count(`planting_rows where planting_id = '${saved.body.id}'`), 8);
  assert.equal(await count("varieties where name = 'Pietro'"), 1);
  assert.equal((await call("/dated-plantings/on")).status, 200);
});

test("A future planting is Upcoming: today's counts don't change; on its date the measured sizes in effect then are used and missing inputs flagged", async () => {
  const today = await call("/dated-plantings/on");
  const saved = await call("/dated-plantings", { body: { new_variety: PIETRO, planting_date: SPRING, rows: rows(1, 2, 3, 4) } });
  assert.equal(saved.status, 201);
  const todayAfter = await call("/dated-plantings/on");
  assert.deepEqual(todayAfter.body.totals, today.body.totals, "what is growing today is unchanged");

  const list = await call("/dated-plantings");
  const p = list.body.plantings.find((x: { id: string }) => x.id === saved.body.id);
  assert.ok(p.planting_date > list.body.today, "after today, so the card is Upcoming");

  const onDate = await call(`/dated-plantings/on?date=${SPRING}`);
  const pietro = onDate.body.totals.find((t: { variety_id: string }) => t.variety_id === saved.body.variety_id);
  // Rows 1-2 are 1.6 x 70 from the resize; rows 3-4 are 1.6 x 62.5.
  assert.equal(Math.round(pietro.m2 * 1000) / 1000, 112 * 2 + 100 * 2);
  // Row 4 has no slabs: it is flagged, not counted as zero plants.
  assert.equal(pietro.plants, 318 * 3);
  assert.equal(pietro.heads, 318 * 3 * 2);
  assert.equal(pietro.rows_missing_inputs, 1);

  // Before the resize the same rows read the earlier size.
  const early = await call("/dated-plantings", { body: { variety_id: CAD, planting_date: "2029-06-01", pull_out_date: "2029-10-01", rows: rows(1, 2) } });
  assert.equal(early.status, 201);
  const onEarly = await call("/dated-plantings/on?date=2029-06-01");
  assert.equal(onEarly.body.totals.find((t: { variety_id: string }) => t.variety_id === CAD).m2, 200);
});

test("Pietro is planted again next season from the list: no second variety", async () => {
  const first = await call("/dated-plantings", { body: { new_variety: PIETRO, planting_date: SPRING, pull_out_date: "2030-11-30", rows: rows(1, 2) } });
  assert.equal(first.status, 201);
  const again = await call("/dated-plantings", { body: { variety_id: first.body.variety_id, planting_date: NEXT_SPRING, rows: rows(1, 2) } });
  assert.equal(again.status, 201, JSON.stringify(again.body));
  assert.equal(again.body.variety_created, false);
  assert.equal(await count("varieties where name = 'Pietro'"), 1);
  assert.equal(await count(`plantings where variety_id = '${first.body.variety_id}'`), 2);
});

test("One variety across seasons: each planting keeps its own rows and dates; the variety carries none", async () => {
  const first = await call("/dated-plantings", { body: { new_variety: PIETRO, planting_date: SPRING, pull_out_date: "2030-11-30", rows: rows(1, 2, 3) } });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const pietro = first.body.variety_id as string;
  const second = await call("/dated-plantings", { body: { variety_id: pietro, planting_date: NEXT_SPRING, pull_out_date: "2031-12-18", rows: rows(5, 6, 7, 8) } });
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.equal(second.body.variety_created, false);

  const seasons = (
    await db.query<{ planting_date: string; pull_out_date: string; rows: number[] }>(
      `select p.planting_date::text, p.pull_out_date::text, array_agg(r.row_number order by r.row_number) as rows
         from plantings p join planting_rows r on r.planting_id = p.id
        where p.variety_id = '${pietro}' group by p.id order by p.planting_date`
    )
  ).rows;
  assert.deepEqual(seasons, [
    { planting_date: SPRING, pull_out_date: "2030-11-30", rows: [1, 2, 3] },
    { planting_date: NEXT_SPRING, pull_out_date: "2031-12-18", rows: [5, 6, 7, 8] }
  ]);
  const variety = (await db.query<{ planting_date: string | null; pull_out_date: string | null }>(`select planting_date, pull_out_date from varieties where id = '${pietro}'`)).rows[0];
  assert.deepEqual(variety, { planting_date: null, pull_out_date: null }, "the dates live on the plantings");
  assert.equal(await count("varieties where name = 'Pietro'"), 1);
});

test("Conflicting rows: listed with the planting that holds them; nothing is saved, no variety is left behind, the other planting is unchanged", async () => {
  const cad = await call("/dated-plantings", { body: { variety_id: CAD, planting_date: "2030-01-15", rows: rows(3, 4, 5) } });
  assert.equal(cad.status, 201);
  const before = await snapshot();

  const check = await call("/dated-plantings/check-rows", { body: { planting_date: SPRING, rows: rows(4, 5, 6) } });
  assert.equal(check.status, 409);
  assert.deepEqual(
    check.body.conflicts.map((c: { row_number: number; variety_name: string; planting_id: string }) => [c.row_number, c.variety_name, c.planting_id]),
    [[4, "Cadalora", cad.body.id], [5, "Cadalora", cad.body.id]]
  );

  const saved = await call("/dated-plantings", { body: { new_variety: PIETRO, planting_date: SPRING, rows: rows(4, 5, 6) } });
  assert.equal(saved.status, 409);
  assert.equal(saved.body.conflicts.length, 2);
  assert.match(saved.body.message, /Nothing was saved/);
  assert.equal(await snapshot(), before, "no Pietro, no planting, Cadalora unchanged");

  // Leaving the rows out (resolving it in the form) then saves.
  const resolved = await call("/dated-plantings", { body: { new_variety: PIETRO, planting_date: SPRING, rows: rows(6) } });
  assert.equal(resolved.status, 201);
  assert.equal(await count(`planting_rows where planting_id = '${cad.body.id}'`), 3);
});

test("The database keeps it atomic too: an overlap found inside the transaction removes the new variety with the planting", async () => {
  await call("/dated-plantings", { body: { variety_id: CAD, planting_date: "2030-01-15", rows: rows(3) } });
  const before = await snapshot();
  await assert.rejects(
    db.query(
      `select public.create_planting_with_rows($1, null, $2::jsonb, $3::date, null, null, $4::jsonb, $5)`,
      [ORG, JSON.stringify(PIETRO), SPRING, JSON.stringify(rows(2, 3)), OWNER]
    ),
    (e: { code?: string }) => e.code === "23P01"
  );
  assert.equal(await snapshot(), before);
});

test("New variety rules: a taken name points to the existing one; colour only for Bell Peppers; only enabled crops; refusals write nothing", async () => {
  const before = await snapshot();
  const taken = await call("/dated-plantings", { body: { new_variety: { ...PIETRO, name: " cadalora " }, planting_date: SPRING, rows: [] } });
  assert.equal(taken.status, 409);
  assert.deepEqual(taken.body.existingVariety, { id: CAD, name: "Cadalora", product_code: "bell_pepper" });

  const pepperNoColour = await call("/dated-plantings", { body: { new_variety: { name: "Gina", product_code: "bell_pepper", case_kg: 5 }, planting_date: SPRING } });
  assert.equal(pepperNoColour.status, 400);
  assert.match(pepperNoColour.body.message, /colour/);
  const pencilWithColour = await call("/dated-plantings", { body: { new_variety: { ...PIETRO, color: "red" }, planting_date: SPRING } });
  assert.equal(pencilWithColour.status, 400);
  const cucumber = await call("/dated-plantings", { body: { new_variety: { name: "Bonbon", product_code: "cucumber", case_kg: 12 }, planting_date: SPRING } });
  assert.equal(cucumber.status, 400, "Cucumbers aren't enabled for this organization");
  const noCase = await call("/dated-plantings", { body: { new_variety: { name: "Pietro", product_code: "pencil_pepper" }, planting_date: SPRING } });
  assert.equal(noCase.status, 400);
  const both = await call("/dated-plantings", { body: { variety_id: CAD, new_variety: PIETRO, planting_date: SPRING } });
  assert.equal(both.status, 400);
  const viewer = await call("/dated-plantings", { user: VIEWER, body: { new_variety: PIETRO, planting_date: SPRING } });
  assert.equal(viewer.status, 403);
  assert.equal(await snapshot(), before);

  const gina = await call("/dated-plantings", { body: { new_variety: { name: "Gina", product_code: "bell_pepper", case_kg: 5, color: "Yellow" }, planting_date: SPRING } });
  assert.equal(gina.status, 201, JSON.stringify(gina.body));
  assert.equal((await db.query<{ color: string }>(`select color from varieties where id = '${gina.body.variety_id}'`)).rows[0].color, "yellow");
});

test("Rows that aren't in the greenhouse yet on the planting date, or not in Setup, are refused and nothing is written", async () => {
  const before = await snapshot();
  const notYet = await call("/dated-plantings", { body: { new_variety: PIETRO, planting_date: SPRING, rows: rows(10, 11) } });
  assert.equal(notYet.status, 400);
  assert.deepEqual(notYet.body.rowsNotYetBuilt.map((r: { row_number: number }) => r.row_number), [11]);
  const otherOrg = await call("/dated-plantings", { body: { new_variety: PIETRO, planting_date: SPRING, rows: [{ group_id: OTHER_PHASE, row_number: 1 }] } });
  assert.equal(otherOrg.status, 400);
  assert.ok(otherOrg.body.rowsNotInSetup);
  assert.equal(await snapshot(), before);

  // After it's built, row 11 can be planted.
  const later = await call("/dated-plantings", { body: { new_variety: PIETRO, planting_date: NEW_ROW_FROM, rows: rows(11) } });
  assert.equal(later.status, 201);
});

test("Plans: each row of a plan's greenhouse carries its m² today, for the Total Farm Plan", async () => {
  const plan = await call("/plans", { body: { season: "2027", name: "Draft A" } });
  assert.equal(plan.status, 201, JSON.stringify(plan.body));
  const detail = await call(`/plans/${plan.body.id}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  const area = new Map(detail.body.greenhouse.rows.map((r: { row_number: number; area_m2: number | null }) => [r.row_number, r.area_m2]));
  // Today is before the resize, so rows 1-2 are still 100 m².
  assert.equal(area.get(1), 100);
  assert.equal(area.get(10), 100);
  assert.equal(detail.body.rowSizesAvailable, true);
});
