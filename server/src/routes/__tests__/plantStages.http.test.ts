// Track plant stages (migration 0168) end to end over HTTP: a variety opts in
// with Track plant stages (off by default, for existing and new varieties);
// stage dates live on batches, never on the variety; a batch can be started
// at seeding before any rows or planting exist and linked to a planting
// later; one variety can have several batches in a season; stages can be
// skipped or corrected but must stay in order and can't be in the future;
// permissions hold; turning tracking off keeps every date and the report.
// The real varieties, plant-stages and dated-plantings routers and
// permission middleware run on PGlite with 0148-0155 and 0161-0164 and 0168 applied
// verbatim, every query as service_role. No server, Docker or network.
// Run: node --require tsx/cjs --test src/routes/__tests__/plantStages.http.test.ts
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
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const OWNER = "aaaaaaaa-0000-4000-8000-00000000000a";
const STAGE_VIEWER = "aaaaaaaa-0000-4000-8000-00000000000b"; // plant_stages:view
const STAGE_EDITOR = "aaaaaaaa-0000-4000-8000-00000000000c"; // plant_stages:edit
const MOBILE_LOGGER = "aaaaaaaa-0000-4000-8000-00000000000d"; // mobile:access + mobile:plant_stages
const SETUP_EDITOR = "aaaaaaaa-0000-4000-8000-00000000000e"; // greenhouse_setup:edit only
const DAILY_ONLY = "aaaaaaaa-0000-4000-8000-00000000000f"; // mobile:access + mobile:daily_yield

const CAD = "b0000000-0000-4000-8000-000000000001"; // Cadalora (Bell Pepper)
const FOX = "b0000000-0000-4000-8000-000000000002"; // Foxtrot (Bell Pepper)
const OTHER_VARIETY = "b0000000-0000-4000-8000-000000000009"; // the other organization's
const P1 = "d0000000-0000-4000-8000-000000000001";
const PLANTING_CAD = "e0000000-0000-4000-8000-000000000001";
const PLANTING_FOX = "e0000000-0000-4000-8000-000000000002";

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
const m0168 = migration("0168_plant_stage_batches.sql");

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
      ('${STAGE_VIEWER}', '${ORG}', 'member', '{"plant_stages:view": true}'),
      ('${STAGE_EDITOR}', '${ORG}', 'member', '{"plant_stages:edit": true}'),
      ('${MOBILE_LOGGER}', '${ORG}', 'member', '{"mobile:access": true, "mobile:plant_stages": true}'),
      ('${SETUP_EDITOR}', '${ORG}', 'member', '{"greenhouse_setup:edit": true}'),
      ('${DAILY_ONLY}', '${ORG}', 'member', '{"mobile:access": true, "mobile:daily_yield": true}');
    create table varieties (
      id uuid primary key default gen_random_uuid(), name text not null,
      area_m2 double precision not null default 0, case_kg double precision not null default 0,
      planting_date date, pull_out_date date,
      status text not null default 'active' check (status in ('active', 'inactive')),
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      color text not null default 'red' check (color in ('red', 'orange', 'yellow', 'green')),
      organization_id uuid not null references organizations(id),
      constraint varieties_org_name_key unique (organization_id, name));
    insert into varieties (id, name, case_kg, organization_id, planting_date) values
      ('${CAD}', 'Cadalora', 5, '${ORG}', '2025-01-15'), ('${FOX}', 'Foxtrot', 5, '${ORG}', null),
      ('${OTHER_VARIETY}', 'Other', 5, '${OTHER_ORG}', null);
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
    insert into greenhouse_groups (id, organization_id, type, name) values ('${P1}', '${ORG}', 'phase', 'Phase 1');
  `);
  for (const sql of MIGRATIONS) await db.exec(sql);
  await db.exec(m0168);
  await db.exec(`grant select, insert, update, delete on all tables in schema public to service_role;`);
  // Planned plantings (0162): what the Crop Planner records. Batches only link to them.
  await db.exec(`
    insert into plantings (id, organization_id, variety_id, planting_date) values
      ('${PLANTING_CAD}', '${ORG}', '${CAD}', '2025-03-20'), ('${PLANTING_FOX}', '${ORG}', '${FOX}', '2025-03-20');
  `);
}

before(async () => {
  await resetDatabase();
  const client = new Proxy({}, { get: (_t, prop) => (createPgliteSupabase(db, { role: "service_role" }) as unknown as Record<string | symbol, unknown>)[prop] });
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { plantStagesRouter } = require("../plantStages") as typeof import("../plantStages");
  const { varietiesRouter } = require("../varieties") as typeof import("../varieties");
  const { datedPlantingsRouter } = require("../datedPlantings") as typeof import("../datedPlantings");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = String(req.headers["x-test-user"] ?? OWNER);
    req.organizationId = String(req.headers["x-test-org"] ?? ORG);
    next();
  });
  app.use("/api", plantStagesRouter);
  app.use("/api", varietiesRouter);
  app.use("/api", datedPlantingsRouter);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server?.close());
beforeEach(async () => {
  await resetDatabase();
});

type Opts = { user?: string; org?: string; body?: unknown; method?: string };
async function call(pathname: string, { user = OWNER, org = ORG, body, method }: Opts = {}) {
  const res = await fetch(`${baseUrl}/api${pathname}`, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json", "x-test-user": user, "x-test-org": org },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
}

const CADALORA = { name: "Cadalora", case_kg: 5, status: "active", product_code: "bell_pepper", color: "red" };
const setTracking = (on: boolean, id = CAD, body: Record<string, unknown> = CADALORA) =>
  call(`/varieties/${id}`, { method: "PUT", body: { ...body, track_stages: on } });
const patch = (id: string, body: Record<string, unknown>, user = OWNER) => call(`/plant-stages/batches/${id}`, { method: "PATCH", body, user });
const count = async (sql: string) => (await db.query<{ n: number }>(`select count(*)::int as n from ${sql}`)).rows[0].n;

async function startBatch(body: Record<string, unknown>, user = OWNER) {
  const res = await call("/plant-stages/batches", { body: { variety_id: CAD, ...body }, user });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

test("0168: Track plant stages is off for existing and new varieties; nothing else about a variety changes", async () => {
  const rows = (await db.query<{ name: string; track_stages: boolean; planting_date: string | null }>(
    "select name, track_stages, planting_date::text from varieties order by name"
  )).rows;
  assert.deepEqual(rows.map((r) => [r.name, r.track_stages]), [["Cadalora", false], ["Foxtrot", false], ["Other", false]]);
  assert.equal(rows[0].planting_date, "2025-01-15");
  assert.equal(await count("plant_stage_batches"), 0);

  const created = await call("/varieties", { body: { name: "Kaitlin", case_kg: 5, status: "active", product_code: "bell_pepper", color: "yellow" } });
  assert.equal(created.status, 201);
  assert.equal(created.body.track_stages, false);

  // Running it again changes nothing.
  await db.exec(m0168);
  assert.equal(await count("varieties where track_stages"), 0);
});

test("Turning tracking on and off; an edit that leaves it out keeps it", async () => {
  assert.equal((await setTracking(true)).body.track_stages, true);
  const edited = await call(`/varieties/${CAD}`, { method: "PUT", body: { ...CADALORA, case_kg: 6 } });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.track_stages, true);
  assert.equal((await call(`/varieties/${CAD}`, { method: "PUT", body: { ...CADALORA, track_stages: "yes" } })).status, 400);
  assert.equal((await setTracking(false)).body.track_stages, false);
});

test("A batch can't be started for a variety that doesn't track stages", async () => {
  const res = await call("/plant-stages/batches", { body: { variety_id: CAD, seeded_on: "2025-02-01" } });
  assert.equal(res.status, 409);
  assert.match(res.body.message, /Track plant stages is off for Cadalora/);
  assert.equal(await count("plant_stage_batches"), 0);
});

test("Two batches of one variety in one season stay separate, before any rows or planting exist", async () => {
  await setTracking(true);
  const a = await startBatch({ seeded_on: "2025-02-01" });
  const b = await startBatch({ seeded_on: "2025-02-15" });
  assert.deepEqual([a.label, b.label], ["Batch 1", "Batch 2"]);
  assert.deepEqual([a.season, b.season], [2025, 2025]);
  assert.equal(a.planting_id, null);
  assert.equal(a.next_stage, "first_emerged_on");
  // No dates are written to the variety.
  assert.deepEqual((await db.query("select planting_date::text, pull_out_date from varieties where id = $1", [CAD])).rows, [{ planting_date: "2025-01-15", pull_out_date: null }]);

  assert.equal((await patch(a.id, { first_emerged_on: "2025-02-08" })).status, 200);
  assert.equal((await patch(b.id, { first_emerged_on: "2025-02-25" })).status, 200);

  const report = await call("/plant-stages/report?season=2025");
  assert.equal(report.status, 200);
  const [crop] = report.body.crops;
  assert.equal(crop.crop_name, "Bell Peppers");
  const [variety] = crop.varieties;
  assert.equal(variety.variety_name, "Cadalora");
  assert.deepEqual(
    variety.batches.map((x: any) => [x.label, x.seeded_on, x.first_emerged_on, x.days_to_emergence]),
    [["Batch 1", "2025-02-01", "2025-02-08", 7], ["Batch 2", "2025-02-15", "2025-02-25", 10]]
  );

  // A named batch, and a name already used that season, is refused.
  const named = await startBatch({ label: "Spring trial", seeded_on: "2025-03-01" });
  assert.equal(named.label, "Spring trial");
  const dup = await call("/plant-stages/batches", { body: { variety_id: CAD, label: "Batch 1", season: 2025 } });
  assert.equal(dup.status, 409);
  // The same name in another season is fine.
  assert.equal((await call("/plant-stages/batches", { body: { variety_id: CAD, label: "Batch 1", season: 2026 } })).status, 201);
});

test("Linking a batch to a planting later; only its own variety's plantings; deleting the planting keeps the dates", async () => {
  await setTracking(true);
  const batch = await startBatch({ seeded_on: "2025-02-01" });

  const options = await call(`/plant-stages/batches/${batch.id}/plantings`);
  assert.deepEqual(options.body.map((p: any) => p.id), [PLANTING_CAD]);

  const wrong = await patch(batch.id, { planting_id: PLANTING_FOX });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.message, /isn't Cadalora/);

  const linked = await patch(batch.id, { planting_id: PLANTING_CAD, placed_in_greenhouse_on: "2025-03-20" });
  assert.equal(linked.status, 200);
  // Planned dates come from the planting and are shown apart from the actual ones.
  assert.deepEqual(linked.body.planting, { id: PLANTING_CAD, planting_date: "2025-03-20", pull_out_date: null });
  assert.equal(linked.body.placed_in_greenhouse_on, "2025-03-20");

  // The database refuses a cross-variety link too.
  await assert.rejects(db.query(`update plant_stage_batches set planting_id = '${PLANTING_FOX}' where id = $1`, [batch.id]), /same variety/);

  await db.query(`delete from plantings where id = '${PLANTING_CAD}'`);
  const after = (await db.query<any>("select planting_id, seeded_on::text, placed_in_greenhouse_on::text from plant_stage_batches")).rows;
  assert.deepEqual(after, [{ planting_id: null, seeded_on: "2025-02-01", placed_in_greenhouse_on: "2025-03-20" }]);

  assert.equal((await patch(batch.id, { planting_id: null })).status, 200);
});

test("Skipped stages: blanks are allowed and durations are blank when either date is missing", async () => {
  await setTracking(true);
  const batch = await startBatch({ seeded_on: "2025-02-01" });
  const res = await patch(batch.id, { placed_in_greenhouse_on: "2025-03-15" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(
    [res.body.first_emerged_on, res.body.transplanted_on, res.body.days_to_emergence, res.body.days_emergence_to_transplant, res.body.days_seeding_to_greenhouse, res.body.next_stage],
    [null, null, null, null, 42, null]
  );

  // A batch can be started with no dates at all (the seeding date was missed).
  const blank = await startBatch({ season: 2025 });
  assert.equal(blank.seeded_on, null);
  assert.equal(blank.next_stage, "seeded_on");
  const late = await patch(blank.id, { transplanted_on: "2025-03-01" });
  assert.equal(late.status, 200);
  assert.equal(late.body.next_stage, "placed_in_greenhouse_on");
  assert.equal(late.body.days_emergence_to_transplant, null);
});

test("Corrections: a date can be changed or cleared; out-of-order and future dates are refused", async () => {
  await setTracking(true);
  const batch = await startBatch({ seeded_on: "2025-02-01" });
  await patch(batch.id, { first_emerged_on: "2025-02-09", transplanted_on: "2025-02-20" });

  const corrected = await patch(batch.id, { first_emerged_on: "2025-02-07" });
  assert.equal(corrected.status, 200);
  assert.equal(corrected.body.days_to_emergence, 6);
  assert.equal(corrected.body.days_emergence_to_transplant, 13);

  const before = (await db.query("select * from plant_stage_batches")).rows;
  const backwards = await patch(batch.id, { first_emerged_on: "2025-01-30" });
  assert.equal(backwards.status, 400);
  assert.equal(backwards.body.message, "First emerged (2025-01-30) can't be before Seeded (2025-02-01).");
  const skipBackwards = await patch(batch.id, { placed_in_greenhouse_on: "2025-02-15" });
  assert.equal(skipBackwards.status, 400);
  assert.match(skipBackwards.body.message, /Placed in greenhouse \(2025-02-15\) can't be before Transplanted/);
  const future = await patch(batch.id, { placed_in_greenhouse_on: "2099-01-01" });
  assert.equal(future.status, 400);
  assert.match(future.body.message, /can't be in the future/);
  assert.equal((await patch(batch.id, { seeded_on: "2025-02-30" })).status, 400);
  assert.deepEqual((await db.query("select * from plant_stage_batches")).rows, before);

  // The database enforces the order on its own, blanks skipped.
  await assert.rejects(
    db.query("update plant_stage_batches set transplanted_on = null, placed_in_greenhouse_on = '2025-01-01' where id = $1", [batch.id]),
    /stage_order/
  );

  const cleared = await patch(batch.id, { transplanted_on: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.transplanted_on, null);
  assert.equal(cleared.body.days_emergence_to_transplant, null);

  // Finish and reopen; the variety can't be swapped.
  assert.equal((await patch(batch.id, { status: "finished" })).body.status, "finished");
  assert.equal((await patch(batch.id, { status: "active" })).body.status, "active");
  assert.equal((await patch(batch.id, { variety_id: FOX })).status, 400);
});

test("Permissions: view, log from desktop or mobile, and everyone else refused; other organizations can't see a batch", async () => {
  await setTracking(true);
  const batch = await startBatch({ seeded_on: "2025-02-01" });

  for (const user of [STAGE_VIEWER, STAGE_EDITOR, MOBILE_LOGGER]) {
    assert.equal((await call("/plant-stages/batches", { user })).status, 200, user);
    assert.equal((await call("/plant-stages/report", { user })).status, 200, user);
  }
  for (const user of [SETUP_EDITOR, DAILY_ONLY]) {
    assert.equal((await call("/plant-stages/batches", { user })).status, 403, user);
    assert.equal((await call("/plant-stages/report", { user })).status, 403, user);
  }

  const before = await count("plant_stage_batches");
  for (const user of [STAGE_VIEWER, SETUP_EDITOR, DAILY_ONLY]) {
    assert.equal((await call("/plant-stages/batches", { user, body: { variety_id: CAD } })).status, 403, user);
    assert.equal((await patch(batch.id, { first_emerged_on: "2025-02-05" }, user)).status, 403, user);
    assert.equal((await call(`/plant-stages/batches/${batch.id}`, { method: "DELETE", user })).status, 403, user);
  }
  assert.equal(await count("plant_stage_batches"), before);
  assert.equal(await count("plant_stage_batches where first_emerged_on is not null"), 0);

  assert.equal((await patch(batch.id, { first_emerged_on: "2025-02-05" }, MOBILE_LOGGER)).status, 200);
  assert.equal((await patch(batch.id, { transplanted_on: "2025-02-20" }, STAGE_EDITOR)).status, 200);
  assert.equal((await call("/plant-stages/batches", { user: STAGE_EDITOR, body: { variety_id: CAD } })).status, 201);
  // Tracking is variety setup: a stage logger can't turn it on.
  assert.equal((await call(`/varieties/${FOX}`, { method: "PUT", user: MOBILE_LOGGER, body: { name: "Foxtrot", case_kg: 5, status: "active", color: "red", track_stages: true } })).status, 403);

  // Another organization: not found, unchanged, and its list doesn't include it.
  assert.equal((await call(`/plant-stages/batches/${batch.id}`, { method: "PATCH", org: OTHER_ORG, body: { seeded_on: "2025-01-02" } })).status, 404);
  assert.equal(await count("plant_stage_batches where seeded_on = '2025-01-02'"), 0);
  assert.deepEqual((await call("/plant-stages/batches", { org: OTHER_ORG })).body.batches, []);
  assert.equal((await call("/plant-stages/batches", { org: OTHER_ORG, body: { variety_id: CAD } })).status, 404);
});

test("Turning tracking off keeps every batch, date and report line; the batches become read-only", async () => {
  await setTracking(true);
  const a = await startBatch({ seeded_on: "2025-02-01" });
  await patch(a.id, { first_emerged_on: "2025-02-08", placed_in_greenhouse_on: "2025-03-20" });
  await startBatch({ seeded_on: "2025-02-15" });
  const before = (await db.query("select * from plant_stage_batches order by label")).rows;
  const reportBefore = (await call("/plant-stages/report?season=2025")).body;

  assert.equal((await setTracking(false)).status, 200);
  assert.deepEqual((await db.query("select * from plant_stage_batches order by label")).rows, before);

  const reportAfter = (await call("/plant-stages/report?season=2025")).body;
  const strip = (r: any) => r.crops.map((c: any) => c.varieties.map((v: any) => v.batches.map((b: any) => [b.label, b.seeded_on, b.first_emerged_on, b.placed_in_greenhouse_on, b.days_to_emergence, b.days_seeding_to_greenhouse])));
  assert.deepEqual(strip(reportAfter), strip(reportBefore));
  assert.equal(reportAfter.crops[0].varieties[0].tracking, false);

  const blocked = await patch(a.id, { transplanted_on: "2025-03-01" });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.message, /history is kept/);
  assert.equal((await call(`/plant-stages/batches/${a.id}`, { method: "DELETE" })).status, 409);
  assert.equal((await call("/plant-stages/batches", { body: { variety_id: CAD } })).status, 409);

  // A variety with batches can't be deleted; it can be made inactive instead.
  const del = await call(`/varieties/${CAD}`, { method: "DELETE" });
  assert.equal(del.status, 409);
  assert.match(del.body.message, /Set it to Inactive/);
  assert.equal(await count("plant_stage_batches"), 2);

  // Back on: logging resumes on the same batches.
  await setTracking(true);
  assert.equal((await patch(a.id, { transplanted_on: "2025-03-01" })).status, 200);
});

test("Report: season filter and seasons list; batches of other seasons stay out", async () => {
  await setTracking(true);
  await setTracking(true, FOX, { name: "Foxtrot", case_kg: 5, status: "active", product_code: "bell_pepper", color: "red" });
  await startBatch({ seeded_on: "2025-02-01" });
  await startBatch({ seeded_on: "2026-02-01" });
  await startBatch({ variety_id: FOX, seeded_on: "2025-02-03" });

  const all = await call("/plant-stages/report");
  assert.deepEqual(all.body.seasons, [2026, 2025]);
  const y2025 = (await call("/plant-stages/report?season=2025")).body;
  assert.deepEqual(
    y2025.crops[0].varieties.map((v: any) => [v.variety_name, v.batches.map((b: any) => b.season)]),
    [["Cadalora", [2025]], ["Foxtrot", [2025]]]
  );
  assert.equal((await call("/plant-stages/report?season=abc")).status, 400);

  const active = (await call("/plant-stages/batches?status=active")).body;
  assert.equal(active.batches.length, 3);
  assert.match(active.today, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(active.varieties.filter((v: any) => v.track_stages).map((v: any) => v.name), ["Cadalora", "Foxtrot"]);
});
