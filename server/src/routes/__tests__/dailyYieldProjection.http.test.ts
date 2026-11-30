// GET /api/daily-yield/projection — the desktop Daily Yield page: this week's
// projection (identical to the mobile today-projection numbers) with each
// variety's projected kg split by its own latest harvest's size shares.
// Real routers and permission middleware on PGlite; no server or network.
// Run: node --require tsx/cjs --test src/routes/__tests__/dailyYieldProjection.http.test.ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const OWNER = "aaaaaaaa-0000-4000-8000-00000000000a";
const VIEWER = "aaaaaaaa-0000-4000-8000-00000000000b"; // yield:view
const PICKER = "aaaaaaaa-0000-4000-8000-00000000000c"; // mobile:daily_yield only

const RED = "b0000000-0000-4000-8000-000000000001"; // Alpha Red
const YEL = "b0000000-0000-4000-8000-000000000002"; // Charlie Yellow
const ORA = "b0000000-0000-4000-8000-000000000003"; // Delta Orange — harvested, never sampled
const GRN = "b0000000-0000-4000-8000-000000000004"; // Echo Green — sampled, never harvested
const OTHER_RED = "b0000000-0000-4000-8000-000000000009";

const LG = "c0000000-0000-4000-8000-000000000001";
const XL = "c0000000-0000-4000-8000-000000000002";
const MD = "c0000000-0000-4000-8000-000000000003";
const OTHER_LG = "c0000000-0000-4000-8000-000000000009"; // another organization's "Large"

const G1 = "d0000000-0000-4000-8000-000000000001";

let db: PGlite;
let server: Server;
let baseUrl: string;

async function resetDatabase() {
  db = new PGlite();
  await db.exec(`
    create table memberships (user_id uuid, organization_id uuid, role text, permissions jsonb);
    insert into memberships values
      ('${OWNER}', '${ORG}', 'owner', '{}'),
      ('${VIEWER}', '${ORG}', 'member', '{"yield:view": true}'),
      ('${PICKER}', '${ORG}', 'member', '{"mobile:daily_yield": true}');

    create table varieties (id uuid primary key, organization_id uuid not null, name text not null, color text,
      status text not null default 'active', product_code text not null default 'bell_pepper', case_kg double precision not null default 0);
    insert into varieties (id, organization_id, name, color) values
      ('${RED}', '${ORG}', 'Alpha Red', 'red'), ('${YEL}', '${ORG}', 'Charlie Yellow', 'yellow'),
      ('${ORA}', '${ORG}', 'Delta Orange', 'orange'), ('${GRN}', '${ORG}', 'Echo Green', 'green'),
      ('${OTHER_RED}', '${OTHER_ORG}', 'Foxtrot Red', 'red');
    -- Case weights from Setup -> Varieties: Yellow has none (0).
    update varieties set case_kg = 5.15 where id = '${RED}';
    update varieties set case_kg = 4 where id = '${GRN}';

    create table yield_sizes (id uuid primary key, organization_id uuid not null, name text not null, sort_order int not null,
      status text not null default 'active', product_code text not null);
    insert into yield_sizes values
      ('${LG}', '${ORG}', 'Large', 1, 'active', 'bell_pepper'), ('${XL}', '${ORG}', 'Extra Large', 2, 'inactive', 'bell_pepper'),
      ('${MD}', '${ORG}', 'Medium', 3, 'active', 'bell_pepper'), ('${OTHER_LG}', '${OTHER_ORG}', 'Other Large', 1, 'active', 'bell_pepper');

    create table yield_entries (id uuid primary key default gen_random_uuid(), organization_id uuid not null, variety_id uuid not null,
      year int not null, week int not null, size_kg jsonb not null default '{}', total_kg double precision not null default 0,
      packed_date text, unique (organization_id, variety_id, year, week));
    create table yield_entry_daily_breakdown (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      yield_entry_id uuid not null, packed_date text, size_kg jsonb not null default '{}', total_kg double precision not null default 0);
    create table yield_piece_entries (id uuid primary key default gen_random_uuid(), organization_id uuid not null, variety_id uuid not null,
      year int not null, week int not null, total_pieces int not null, packed_date text);

    create table daily_yield_samples (id uuid primary key default gen_random_uuid(), organization_id uuid not null, variety_id uuid not null,
      session_year int not null, session_week int not null, calculated_kg_per_stem double precision, sample_date text, created_at text, created_by uuid);
    create table daily_yield_bin_settings (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      cases_per_bin double precision, picking_bin_kg double precision, case_kg double precision, created_at timestamptz not null);
    create table greenhouse_groups (id uuid primary key, organization_id uuid not null, name text not null);
    create table greenhouse_rows (id uuid primary key default gen_random_uuid(), organization_id uuid not null, group_id uuid not null,
      row_number int not null, slab_count double precision, plants_per_slab double precision, stems_per_plant double precision);
    create table greenhouse_variety_assignments (organization_id uuid not null, variety_id uuid not null, group_id uuid not null,
      start_row int not null, end_row int not null);

    insert into daily_yield_bin_settings (organization_id, cases_per_bin, picking_bin_kg, case_kg, created_at)
      values ('${ORG}', 38, 400, 5, '2026-01-01T00:00:00Z');
    insert into greenhouse_groups values ('${G1}', '${ORG}', 'Phase 1');
    -- 60 stems per row; RED rows 1-2 (120 stems), YEL row 3, GRN row 4.
    insert into greenhouse_rows (organization_id, group_id, row_number, slab_count, plants_per_slab, stems_per_plant) values
      ('${ORG}', '${G1}', 1, 10, 3, 2), ('${ORG}', '${G1}', 2, 10, 3, 2), ('${ORG}', '${G1}', 3, 10, 3, 2), ('${ORG}', '${G1}', 4, 10, 3, 2);
    insert into greenhouse_variety_assignments values
      ('${ORG}', '${RED}', '${G1}', 1, 2), ('${ORG}', '${YEL}', '${G1}', 3, 3), ('${ORG}', '${GRN}', '${G1}', 4, 4);

    -- This week (ISO 2026-W48): RED avg 0.5 kg/stem × 120 = 60 kg; YEL 0.5 × 60 = 30 kg; GRN 1 × 60 = 60 kg.
    insert into daily_yield_samples (organization_id, variety_id, session_year, session_week, calculated_kg_per_stem, sample_date, created_at) values
      ('${ORG}', '${RED}', 2026, 48, 0.4, '2026-11-24', '2026-11-24T12:00:00Z'),
      ('${ORG}', '${RED}', 2026, 48, 0.6, '2026-11-25', '2026-11-25T12:00:00Z'),
      ('${ORG}', '${YEL}', 2026, 48, 0.5, '2026-11-25', '2026-11-25T12:00:00Z'),
      ('${ORG}', '${GRN}', 2026, 48, 1, '2026-11-25', '2026-11-25T12:00:00Z');
  `);
}

before(async () => {
  await resetDatabase();
  const client = new Proxy({}, { get: (_t, prop) => (createPgliteSupabase(db) as Record<string | symbol, unknown>)[prop] });
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { dailyYieldSamplesRouter } = require("../dailyYieldSamples") as typeof import("../dailyYieldSamples");
  const { mobileDailyYieldRouter } = require("../mobileDailyYield") as typeof import("../mobileDailyYield");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = String(req.headers["x-test-user"] ?? OWNER);
    req.organizationId = String(req.headers["x-test-org"] ?? ORG);
    next();
  });
  app.use("/api", dailyYieldSamplesRouter);
  app.use("/api", mobileDailyYieldRouter);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server?.close());
beforeEach(async () => {
  await resetDatabase();
});

async function call(pathname: string, user = OWNER, org = ORG) {
  const res = await fetch(`${baseUrl}/api${pathname}`, { headers: { "x-test-user": user, "x-test-org": org } });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
}

const byName = (body: any, name: string) => body.byVariety.find((v: any) => v.varietyName === name);

test("same projection numbers as the mobile route, plus each variety's own latest size breakdown", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-26T15:00:00Z") }); // ISO 2026-W48
  await db.exec(`
    -- RED: W47 is the latest harvest (Large 100, Extra Large (retired) 60, 40 unsized); W46 is older and ignored.
    insert into yield_entries (id, organization_id, variety_id, year, week, size_kg, total_kg, packed_date) values
      ('e0000000-0000-4000-8000-000000000001', '${ORG}', '${RED}', 2026, 47, '{"${LG}": 100, "${XL}": 60}', 200, '2026-11-17'),
      ('e0000000-0000-4000-8000-000000000002', '${ORG}', '${RED}', 2026, 46, '{"${MD}": 500}', 500, '2026-11-10');
    insert into yield_entry_daily_breakdown (organization_id, yield_entry_id, packed_date, total_kg) values
      ('${ORG}', 'e0000000-0000-4000-8000-000000000001', '2026-11-17', 120),
      ('${ORG}', 'e0000000-0000-4000-8000-000000000001', '2026-11-20', 80);
    -- YEL: latest harvest W48 has no sizes; the sized W45 harvest must not be substituted.
    insert into yield_entries (organization_id, variety_id, year, week, size_kg, total_kg, packed_date) values
      ('${ORG}', '${YEL}', 2026, 48, '{}', 90, '2026-11-24'),
      ('${ORG}', '${YEL}', 2026, 45, '{"${LG}": 50}', 50, '2026-11-03');
    -- ORA is harvested but not sampled this week; its sizes must not reach anyone else.
    insert into yield_entries (organization_id, variety_id, year, week, size_kg, total_kg) values
      ('${ORG}', '${ORA}', 2026, 48, '{"${MD}": 999}', 999);
    -- Another organization: a newer harvest for its own variety, and its own size.
    insert into yield_entries (organization_id, variety_id, year, week, size_kg, total_kg) values
      ('${OTHER_ORG}', '${OTHER_RED}', 2026, 49, '{"${OTHER_LG}": 10}', 10);
  `);

  const mobile = await call("/mobile/daily-yield/today-projection");
  const desktop = await call("/daily-yield/projection");
  assert.equal(desktop.status, 200, JSON.stringify(desktop.body));

  // The projection itself is unchanged: strip the new field and compare.
  assert.deepEqual(
    { ...desktop.body, byVariety: desktop.body.byVariety.map(({ sizeBreakdown, caseKg, ...rest }: any) => rest) },
    mobile.body
  );
  assert.deepEqual(desktop.body.byVariety.map((v: any) => [v.varietyName, v.projectedKg]), [
    ["Echo Green", 60],
    ["Alpha Red", 60],
    ["Charlie Yellow", 30]
  ]);

  // Each variety's configured case weight; 0 (not set) is sent as null, never guessed.
  assert.deepEqual(desktop.body.byVariety.map((v: any) => [v.varietyName, v.caseKg]), [
    ["Echo Green", 4],
    ["Alpha Red", 5.15],
    ["Charlie Yellow", null]
  ]);

  assert.deepEqual(byName(desktop.body, "Alpha Red").sizeBreakdown, {
    status: "available",
    source: { year: 2026, week: 47, packedDate: "2026-11-20" },
    rows: [
      { kind: "size", sizeId: LG, name: "Large", share: 0.5, sharePercent: 50, projectedKg: 30, projectedKgRounded: 30 },
      { kind: "size", sizeId: XL, name: "Extra Large", share: 0.3, sharePercent: 30, projectedKg: 18, projectedKgRounded: 18 },
      { kind: "not_sized", sizeId: null, name: "Not sized", share: 0.2, sharePercent: 20, projectedKg: 12, projectedKgRounded: 12 }
    ]
  });
  assert.deepEqual(byName(desktop.body, "Charlie Yellow").sizeBreakdown, {
    status: "unavailable",
    reason: "no_size_breakdown",
    source: { year: 2026, week: 48, packedDate: "2026-11-24" }
  });
  assert.deepEqual(byName(desktop.body, "Echo Green").sizeBreakdown, { status: "unavailable", reason: "no_harvest", source: null });
  assert.equal(byName(desktop.body, "Delta Orange"), undefined);

  // Nothing about actual harvests was changed by reading them.
  const totals = await db.query<{ n: number; kg: number }>(`select count(*)::int as n, sum(total_kg) as kg from yield_entries`);
  assert.deepEqual(totals.rows[0], { n: 6, kg: 1849 });
});

test("a harvest from another organization is never used, even for a matching week", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-26T15:00:00Z") });
  // Same variety id written under another organization (bad data) must be ignored.
  await db.exec(`
    insert into yield_entries (organization_id, variety_id, year, week, size_kg, total_kg) values
      ('${OTHER_ORG}', '${RED}', 2026, 48, '{"${OTHER_LG}": 10}', 10);
  `);
  const res = await call("/daily-yield/projection");
  assert.deepEqual(byName(res.body, "Alpha Red").sizeBreakdown, { status: "unavailable", reason: "no_harvest", source: null });
});

test("a newer piece-count harvest makes the breakdown unavailable instead of using an older kg one", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-26T15:00:00Z") });
  await db.exec(`
    insert into yield_entries (organization_id, variety_id, year, week, size_kg, total_kg) values ('${ORG}', '${RED}', 2026, 46, '{"${LG}": 10}', 10);
    insert into yield_piece_entries (organization_id, variety_id, year, week, total_pieces, packed_date) values ('${ORG}', '${RED}', 2026, 47, 100, '2026-11-18');
  `);
  const res = await call("/daily-yield/projection");
  assert.deepEqual(byName(res.body, "Alpha Red").sizeBreakdown, {
    status: "unavailable",
    reason: "latest_in_pieces",
    source: { year: 2026, week: 47, packedDate: "2026-11-18" }
  });
});

test("no projection this week returns hasProjection false; access needs yield:view or yield:edit", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-08T15:00:00Z") }); // W50, no samples
  assert.deepEqual((await call("/daily-yield/projection")).body, { hasProjection: false });
  assert.equal((await call("/daily-yield/projection", VIEWER)).status, 200);
  assert.equal((await call("/daily-yield/projection", PICKER)).status, 403);
});
