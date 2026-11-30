// Daily Yield sample retention on a real Postgres (PGlite) with migration 0160
// applied verbatim: snapshots reproduce what the Daily Yield page showed,
// samples are deleted only together with their saved snapshots, weeks are
// Monday–Sunday in America/Toronto by sample date, retries are safe,
// organizations stay separate and harvest records are never touched.
// Run: node --require tsx/cjs --test src/routes/__tests__/dailyYieldRetention.pglite.test.ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { readFileSync } from "fs";
import path from "path";
import { PGlite, types } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const m0160 = readFileSync(
  path.resolve(__dirname, "../../../../supabase/migrations/0160_daily_yield_projection_snapshots.sql"),
  "utf8"
);

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const OWNER = "aaaaaaaa-0000-4000-8000-00000000000a";

const RED = "b0000000-0000-4000-8000-000000000001"; // Alpha Red: 4 samples → ready, sized harvest
const YEL = "b0000000-0000-4000-8000-000000000002"; // Charlie Yellow: 2 samples → preliminary, harvest without sizes
const GRN = "b0000000-0000-4000-8000-000000000003"; // Echo Green: 1 valid + 1 invalid → preliminary, no harvest
const ORA = "b0000000-0000-4000-8000-000000000004"; // Delta Orange: sampled, no linked rows → incomplete
const OTHER_RED = "b0000000-0000-4000-8000-000000000009";

const LG = "c0000000-0000-4000-8000-000000000001";
const XL = "c0000000-0000-4000-8000-000000000002";
const MD = "c0000000-0000-4000-8000-000000000003";

const G1 = "d0000000-0000-4000-8000-000000000001";
const ROW1 = "e1000000-0000-4000-8000-000000000001";
const RED_W47_HARVEST = "f0000000-0000-4000-8000-000000000047";

// Sun 2026-11-29 23:30 in Toronto — already Monday 04:30 in UTC.
const SUNDAY_NIGHT = new Date("2026-11-30T04:30:00Z");
// Mon 2026-11-30 00:30 in Toronto.
const MONDAY_EARLY = new Date("2026-11-30T05:30:00Z");

let db: PGlite;
let server: Server;
let baseUrl: string;
let retention: typeof import("../../lib/dailyYieldRetention");

async function resetDatabase() {
  // Dates come back as "YYYY-MM-DD" strings, as PostgREST returns them.
  db = new PGlite({ parsers: { [types.DATE]: (value: string) => value } });
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table organizations (id uuid primary key);
    insert into organizations values ('${ORG}'), ('${OTHER_ORG}');
    create table memberships (user_id uuid, organization_id uuid, role text, permissions jsonb);
    insert into memberships values ('${OWNER}', '${ORG}', 'owner', '{}');

    create table varieties (id uuid primary key, organization_id uuid not null references organizations(id), name text not null,
      color text, status text not null default 'active', product_code text not null default 'bell_pepper',
      case_kg double precision not null default 0);
    insert into varieties (id, organization_id, name, color) values
      ('${RED}', '${ORG}', 'Alpha Red', 'red'), ('${YEL}', '${ORG}', 'Charlie Yellow', 'yellow'),
      ('${GRN}', '${ORG}', 'Echo Green', 'green'), ('${ORA}', '${ORG}', 'Delta Orange', 'orange'),
      ('${OTHER_RED}', '${OTHER_ORG}', 'Foxtrot Red', 'red');
    update varieties set case_kg = 5.15 where id = '${RED}';

    create table yield_sizes (id uuid primary key, organization_id uuid not null, name text not null, sort_order int not null,
      status text not null default 'active', product_code text not null);
    insert into yield_sizes values
      ('${LG}', '${ORG}', 'Large', 1, 'active', 'bell_pepper'), ('${XL}', '${ORG}', 'Extra Large', 2, 'active', 'bell_pepper'),
      ('${MD}', '${ORG}', 'Medium', 3, 'active', 'bell_pepper');

    create table yield_entries (id uuid primary key default gen_random_uuid(), organization_id uuid not null, variety_id uuid not null,
      year int not null, week int not null, size_kg jsonb not null default '{}', total_kg double precision not null default 0,
      packed_date text, unique (organization_id, variety_id, year, week));
    create table yield_entry_daily_breakdown (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      yield_entry_id uuid not null, packed_date text, size_kg jsonb not null default '{}', total_kg double precision not null default 0);
    create table yield_piece_entries (id uuid primary key default gen_random_uuid(), organization_id uuid not null, variety_id uuid not null,
      year int not null, week int not null, total_pieces int not null, packed_date text);
    create table waste_imports (id uuid primary key default gen_random_uuid(), variety_id uuid);

    create table daily_yield_samples (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      variety_id uuid not null references varieties(id), row_id uuid, phase_id uuid, phase_name text, row_label text, row_number int,
      bin_fill_percent double precision, percent_full double precision, kg_per_full_bin double precision, kg_per_case double precision,
      calculated_sample_kg double precision, calculated_kg_per_stem double precision, sample_date date,
      session_year int, session_week int, created_at text, created_by uuid);
    create table daily_yield_bin_settings (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      cases_per_bin double precision, picking_bin_kg double precision, case_kg double precision, created_at timestamptz not null);
    create table greenhouse_groups (id uuid primary key, organization_id uuid not null, name text not null);
    create table greenhouse_rows (id uuid primary key default gen_random_uuid(), organization_id uuid not null, group_id uuid not null,
      row_number int not null, slab_count double precision, plants_per_slab double precision, stems_per_plant double precision);
    create table greenhouse_variety_assignments (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      variety_id uuid not null, group_id uuid not null, start_row int not null, end_row int not null);
  `);
  await db.exec(m0160);
  await db.exec(`
    insert into daily_yield_bin_settings (organization_id, cases_per_bin, picking_bin_kg, case_kg, created_at)
      values ('${ORG}', 38, 400, 5, '2026-01-01T00:00:00Z');
    insert into greenhouse_groups values ('${G1}', '${ORG}', 'Phase 1');
    -- 60 stems per row: RED rows 1-2 (120 stems), YEL row 3, GRN row 4. ORA has no rows.
    insert into greenhouse_rows (id, organization_id, group_id, row_number, slab_count, plants_per_slab, stems_per_plant) values
      ('${ROW1}', '${ORG}', '${G1}', 1, 10, 3, 2);
    insert into greenhouse_rows (organization_id, group_id, row_number, slab_count, plants_per_slab, stems_per_plant) values
      ('${ORG}', '${G1}', 2, 10, 3, 2), ('${ORG}', '${G1}', 3, 10, 3, 2), ('${ORG}', '${G1}', 4, 10, 3, 2);
    insert into greenhouse_variety_assignments (organization_id, variety_id, group_id, start_row, end_row) values
      ('${ORG}', '${RED}', '${G1}', 1, 2), ('${ORG}', '${YEL}', '${G1}', 3, 3), ('${ORG}', '${GRN}', '${G1}', 4, 4);

    -- Harvests: RED W47 sized (Large 100, Extra Large 60, 40 unsized); YEL W48 without sizes.
    insert into yield_entries (id, organization_id, variety_id, year, week, size_kg, total_kg, packed_date) values
      ('${RED_W47_HARVEST}', '${ORG}', '${RED}', 2026, 47, '{"${LG}": 100, "${XL}": 60}', 200, '2026-11-17'),
      (gen_random_uuid(), '${ORG}', '${RED}', 2026, 46, '{"${MD}": 300}', 300, '2026-11-10'),
      (gen_random_uuid(), '${ORG}', '${YEL}', 2026, 48, '{}', 90, '2026-11-24');
    insert into yield_entry_daily_breakdown (organization_id, yield_entry_id, packed_date, total_kg) values
      ('${ORG}', '${RED_W47_HARVEST}', '2026-11-20', 80);

    insert into daily_yield_samples (organization_id, variety_id, calculated_kg_per_stem, sample_date, session_year, session_week, created_at) values
      -- Week 48 (Mon 2026-11-23 – Sun 2026-11-29)
      ('${ORG}', '${RED}', 0.4, '2026-11-24', 2026, 48, '2026-11-24T12:00:00Z'),
      ('${ORG}', '${RED}', 0.6, '2026-11-25', 2026, 48, '2026-11-25T12:00:00Z'),
      ('${ORG}', '${RED}', 0.5, '2026-11-26', 2026, 48, '2026-11-26T12:00:00Z'),
      ('${ORG}', '${RED}', 0.7, '2026-11-27', 2026, 48, '2026-11-27T12:00:00Z'),
      ('${ORG}', '${YEL}', 0.5, '2026-11-25', 2026, 48, '2026-11-25T12:00:00Z'),
      -- Sunday evening in Toronto, entered when UTC was already Monday: still week 48.
      ('${ORG}', '${YEL}', 0.5, '2026-11-29', 2026, 49, '2026-11-30T04:10:00Z'),
      ('${ORG}', '${GRN}', 1, '2026-11-25', 2026, 48, '2026-11-25T12:00:00Z'),
      ('${ORG}', '${GRN}', -1, '2026-11-25', 2026, 48, '2026-11-25T13:00:00Z'),
      ('${ORG}', '${ORA}', 0.3, '2026-11-25', 2026, 48, '2026-11-25T12:00:00Z'),
      -- Week 47, by sample date, although created on Monday UTC.
      ('${ORG}', '${RED}', 0.9, '2026-11-22', 2026, 47, '2026-11-23T03:00:00Z'),
      -- Week 49 (current after Monday 00:00 Toronto): always kept.
      ('${ORG}', '${RED}', 0.8, '2026-11-30', 2026, 49, '2026-11-30T14:00:00Z'),
      -- No sample date: never deleted.
      ('${ORG}', '${RED}', 0.8, null, null, null, '2026-10-01T14:00:00Z'),
      -- Another organization.
      ('${OTHER_ORG}', '${OTHER_RED}', 2, '2026-11-25', 2026, 48, '2026-11-25T12:00:00Z');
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
  retention = require("../../lib/dailyYieldRetention") as typeof import("../../lib/dailyYieldRetention");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = OWNER;
    req.organizationId = ORG;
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

async function call(pathname: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api${pathname}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
}

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const harvestState = () =>
  rows(`select id, organization_id, variety_id, year, week, size_kg::text as size_kg, total_kg, packed_date from yield_entries order by id`);
const breakdownState = () => rows(`select id, yield_entry_id, packed_date, total_kg from yield_entry_daily_breakdown order by id`);
const sampleDates = async (org = ORG) =>
  (await rows<{ d: string | null }>(`select sample_date::text as d from daily_yield_samples where organization_id = $1 order by sample_date nulls last`, [org])).map((r) => r.d);

test("live projection uses the Toronto week: Sunday 23:30 is still week 48, including that day's sample", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: SUNDAY_NIGHT.getTime() });
  const live = await call("/daily-yield/projection");
  assert.equal(live.body.sessionWeek, 48);
  const yellow = live.body.byVariety.find((v: any) => v.varietyId === YEL);
  assert.equal(yellow.sampledRowCount, 2);
  assert.equal(yellow.lastSampleDate, "2026-11-29");

  t.mock.timers.setTime(MONDAY_EARLY.getTime());
  const monday = await call("/daily-yield/projection");
  assert.equal(monday.body.sessionWeek, 49);
  assert.deepEqual(monday.body.byVariety.map((v: any) => [v.varietyName, v.sampledRowCount]), [["Alpha Red", 1]]);
});

test("a new sample's week comes from its sample date, not the week the device sent", async () => {
  const res = await call("/mobile/daily-yield/samples", {
    variety_id: RED, row_id: ROW1, percent_full: 50, kg_per_full_bin: 400, kg_per_case: 5,
    calculated_sample_kg: 200, calculated_kg_per_stem: 3.3, sample_date: "2026-11-29", session_year: 2026, session_week: 49
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.deepEqual([res.body.session_year, res.body.session_week], [2026, 48]);
  assert.equal((await call("/mobile/daily-yield/samples", { ...{}, variety_id: RED, row_id: ROW1, percent_full: 1, kg_per_full_bin: 1,
    kg_per_case: 1, calculated_sample_kg: 1, calculated_kg_per_stem: 1, sample_date: "2026-02-30", session_year: 2026, session_week: 9 })).status, 400);
});

test("snapshots reproduce the page's results before the samples are deleted; harvests untouched", async (t) => {
  // What the Daily Yield page shows at the end of week 48.
  t.mock.timers.enable({ apis: ["Date"], now: SUNDAY_NIGHT.getTime() });
  const live = (await call("/daily-yield/projection")).body;
  assert.equal(live.sessionWeek, 48);

  // A week-49 harvest saved later must not change the week-48 snapshot's size mix.
  await db.exec(`insert into yield_entries (organization_id, variety_id, year, week, size_kg, total_kg) values ('${ORG}', '${RED}', 2026, 49, '{"${MD}": 500}', 500)`);
  const harvestsBefore = await harvestState();
  const breakdownsBefore = await breakdownState();

  t.mock.timers.setTime(MONDAY_EARLY.getTime());
  const report = await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY });
  assert.equal(report.keepFrom, "2026-11-30");
  assert.equal(report.timeZone, "America/Toronto");
  assert.equal(report.undatedSamples, 1);
  assert.deepEqual(
    report.weeks.map((w) => [w.organizationId, w.weekStart, w.sampleCount, w.result, w.error]),
    [
      [ORG, "2026-11-16", 1, "finalized", undefined],
      [ORG, "2026-11-23", 9, "finalized", undefined],
      [OTHER_ORG, "2026-11-23", 1, "finalized", undefined]
    ]
  );

  const stored = await retention.loadWeekSnapshots(ORG, "2026-11-23");
  const byVariety = new Map(stored.map((s) => [s.variety_id, s]));

  // Every variety the page showed: same kg, cases, row count and size breakdown.
  assert.equal(live.byVariety.length, 3);
  // The live page gets #51's configured case weight (Red 5.15 kg; the others have none set) ...
  assert.deepEqual(live.byVariety.map((v: any) => [v.varietyId, v.caseKg]).sort(), [[GRN, null], [RED, 5.15], [YEL, null]].sort());
  for (const entry of live.byVariety) {
    const snapshot = byVariety.get(entry.varietyId)!;
    assert.equal(snapshot.projected_kg, entry.projectedKg, entry.varietyName);
    assert.equal(snapshot.projected_cases, entry.projectedCases, entry.varietyName);
    assert.equal(snapshot.valid_sample_count, entry.sampledRowCount, entry.varietyName);
    assert.deepEqual(snapshot.size_breakdown, entry.sizeBreakdown, entry.varietyName);
  }

  // ... but a snapshot stores no case weight, est. cases or what-if Harvest %: only the
  // projection, its inputs and the historical size breakdown.
  for (const snapshot of stored) {
    assert.ok(!/caseKg|case_kg|harvest_?percent|what_?if/i.test(JSON.stringify(snapshot)), snapshot.variety_name);
  }

  // Honest labels.
  assert.deepEqual(
    stored
      .sort((a, b) => a.variety_name.localeCompare(b.variety_name))
      .map((s) => [s.variety_name, s.status, s.incomplete_reasons, s.sample_count, s.valid_sample_count]),
    [
      ["Alpha Red", "ready", [], 4, 4],
      ["Charlie Yellow", "preliminary", [], 2, 2],
      ["Delta Orange", "incomplete", ["no_linked_stems"], 1, 1],
      ["Echo Green", "preliminary", [], 2, 1]
    ]
  );
  const orange = byVariety.get(ORA)!;
  assert.equal(orange.projected_kg, null);
  assert.equal(orange.projected_cases, null);
  assert.deepEqual(orange.size_breakdown, { status: "not_calculated", reason: "projection_incomplete" });

  const red = byVariety.get(RED)!;
  assert.equal(red.calculation_version, "daily-yield-projection/v1");
  assert.deepEqual([red.week_year, red.week, red.week_start, red.week_end, red.time_zone], [2026, 48, "2026-11-23", "2026-11-29", "America/Toronto"]);
  assert.deepEqual([red.first_sample_date, red.last_sample_date, red.linked_stems, red.kg_per_case, red.cases_basis], ["2026-11-24", "2026-11-27", 120, 5, "kg_per_case"]);
  assert.deepEqual(red.source_harvest, {
    unit: "kg", yieldEntryId: RED_W47_HARVEST, year: 2026, week: 47, packedDate: "2026-11-20", totalKg: 200,
    sizeKg: { [LG]: 100, [XL]: 60 },
    sizes: [
      { id: LG, name: "Large", sortOrder: 1, productCode: "bell_pepper" },
      { id: XL, name: "Extra Large", sortOrder: 2, productCode: "bell_pepper" }
    ]
  });

  // Stored snapshots recalculate to themselves from their stored inputs.
  for (const snapshot of [...stored, ...(await retention.loadWeekSnapshots(ORG, "2026-11-16"))]) {
    assert.ok(retention.snapshotReproduces(snapshot), snapshot.variety_name);
  }
  // Even after the source harvest is edited.
  await db.exec(`update yield_entries set size_kg = '{}' where id = '${RED_W47_HARVEST}'`);
  assert.ok(retention.snapshotReproduces((await retention.loadWeekSnapshots(ORG, "2026-11-23")).find((s) => s.variety_id === RED)!));
  await db.exec(`update yield_entries set size_kg = '{"${LG}": 100, "${XL}": 60}' where id = '${RED_W47_HARVEST}'`);

  // Week 47 and 48 samples are gone; this week's and the undated sample stay.
  assert.deepEqual(await sampleDates(), ["2026-11-30", null]);
  assert.deepEqual(await sampleDates(OTHER_ORG), []);
  assert.deepEqual(
    (await rows<{ n: number }>(`select samples_deleted as n from daily_yield_projection_snapshots where organization_id = $1 order by variety_name, week_start`, [ORG])).map((r) => r.n),
    [1, 4, 2, 1, 2] // Alpha Red W47, Alpha Red W48, Charlie Yellow, Delta Orange, Echo Green
  );

  // Harvest records are exactly as they were.
  assert.deepEqual(await harvestState(), harvestsBefore);
  assert.deepEqual(await breakdownState(), breakdownsBefore);
});

test("before Monday 00:00 Toronto, the week that just ended is kept (no UTC cutoff)", async () => {
  const report = await retention.runDailyYieldRetention({ apply: true, now: SUNDAY_NIGHT, organizationIds: [ORG] });
  assert.equal(report.keepFrom, "2026-11-23");
  assert.deepEqual(report.weeks.map((w) => [w.weekStart, w.result]), [["2026-11-16", "finalized"]]);
  assert.equal((await sampleDates()).filter((d) => d && d >= "2026-11-23" && d <= "2026-11-29").length, 9);
});

test("a dry run reports the snapshots and writes nothing", async () => {
  const before = await rows(`select id from daily_yield_samples order by id`);
  const report = await retention.runDailyYieldRetention({ apply: false, now: MONDAY_EARLY });
  assert.deepEqual(report.weeks.map((w) => w.result), ["dry_run", "dry_run", "dry_run"]);
  assert.equal(report.weeks[1].snapshots.length, 4);
  assert.deepEqual(await rows(`select id from daily_yield_samples order by id`), before);
  assert.deepEqual(await rows(`select id from daily_yield_projection_snapshots`), []);
});

test("if any snapshot of a week can't be saved, none of that week's samples are deleted; a retry finishes it", async () => {
  const harvestsBefore = await harvestState();
  const breakdownsBefore = await breakdownState();
  const week48Before = await rows(`select * from daily_yield_samples where sample_date between '2026-11-23' and '2026-11-29' order by id`);
  await db.exec(`
    create function fail_yellow() returns trigger language plpgsql as $$
    begin
      if new.variety_name = 'Charlie Yellow' then raise exception 'disk full'; end if;
      return new;
    end $$;
    create trigger fail_yellow before insert on daily_yield_projection_snapshots for each row execute function fail_yellow();
  `);
  const failed = await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, organizationIds: [ORG] });
  assert.deepEqual(failed.weeks.map((w) => [w.weekStart, w.result]), [["2026-11-16", "finalized"], ["2026-11-23", "failed"]]);
  assert.match(failed.weeks[1].error!, /disk full/);
  // Alpha Red's week-48 snapshot was written before the failure and rolled back with it:
  // the failed week saved nothing and deleted nothing.
  assert.deepEqual(await rows(`select variety_name from daily_yield_projection_snapshots where week = 48`), []);
  assert.deepEqual(await rows(`select * from daily_yield_samples where sample_date between '2026-11-23' and '2026-11-29' order by id`), week48Before);
  // The current week's sample and the undated one are kept, and harvests are byte-for-byte unchanged.
  assert.deepEqual(await sampleDates(), ["2026-11-24", "2026-11-25", "2026-11-25", "2026-11-25", "2026-11-25", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-29", "2026-11-30", null]);
  assert.deepEqual(await harvestState(), harvestsBefore);
  assert.deepEqual(await breakdownState(), breakdownsBefore);

  await db.exec(`drop trigger fail_yellow on daily_yield_projection_snapshots`);
  const retried = await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, organizationIds: [ORG] });
  assert.deepEqual(retried.weeks.map((w) => [w.weekStart, w.result]), [["2026-11-23", "finalized"]]);
  assert.deepEqual(await sampleDates(), ["2026-11-30", null]);
  assert.deepEqual(await harvestState(), harvestsBefore);
  assert.deepEqual(await breakdownState(), breakdownsBefore);

  // Running again changes nothing.
  const again = await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY });
  assert.deepEqual(again.weeks.map((w) => [w.organizationId, w.result]), [[OTHER_ORG, "finalized"]]);
  assert.deepEqual(
    (await rows<{ r: number }>(`select distinct revision as r from daily_yield_projection_snapshots`)).map((r) => r.r),
    [1]
  );
});

test("late samples extend an already-snapshotted week: originals' contribution, readiness and size source are kept", async () => {
  await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, organizationIds: [ORG] });
  const firstRun = new Map((await retention.loadWeekSnapshots(ORG, "2026-11-23")).map((s) => [s.variety_id, s]));
  const yel0 = firstRun.get(YEL)!;
  const grn0 = firstRun.get(GRN)!;
  const red0 = firstRun.get(RED)!;
  // The week's original samples are gone; only the snapshot remembers them.
  assert.equal((await rows(`select 1 from daily_yield_samples where organization_id = '${ORG}' and sample_date between '2026-11-23' and '2026-11-29'`)).length, 0);
  assert.deepEqual([yel0.status, yel0.sample_count, yel0.valid_sample_count, yel0.kg_per_stem_sum, yel0.linked_stems], ["preliminary", 2, 2, 1, 60]);

  // Everything a fresh calculation would read has changed since: linked rows and the case
  // weight; Yellow's week-48 harvest got sizes and a sized week-49 harvest exists; Red's
  // source harvest was deleted. Then late samples (e.g. from an offline phone) arrive for week 48.
  await db.exec(`
    delete from greenhouse_variety_assignments where variety_id in ('${YEL}', '${RED}');
    insert into daily_yield_bin_settings (organization_id, cases_per_bin, picking_bin_kg, case_kg, created_at) values ('${ORG}', 38, 400, 9, '2026-12-01T00:00:00Z');
    update yield_entries set size_kg = '{"${LG}": 90}' where variety_id = '${YEL}' and week = 48;
    insert into yield_entries (organization_id, variety_id, year, week, size_kg, total_kg) values ('${ORG}', '${YEL}', 2026, 49, '{"${MD}": 70}', 70);
    delete from yield_entry_daily_breakdown where yield_entry_id = '${RED_W47_HARVEST}';
    delete from yield_entries where id = '${RED_W47_HARVEST}';
    insert into daily_yield_samples (organization_id, variety_id, calculated_kg_per_stem, sample_date, created_at) values
      ('${ORG}', '${YEL}', 1, '2026-11-28', '2026-12-01T10:00:00Z'),
      ('${ORG}', '${YEL}', 1, '2026-11-29', '2026-12-01T10:01:00Z'),
      ('${ORG}', '${GRN}', -5, '2026-11-27', '2026-12-01T10:02:00Z'),
      ('${ORG}', '${RED}', 0.3, '2026-11-26', '2026-12-01T10:03:00Z');
  `);

  const report = await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, organizationIds: [ORG] });
  assert.deepEqual(report.weeks.map((w) => [w.weekStart, w.sampleCount, w.result, w.error]), [["2026-11-23", 4, "finalized", undefined]]);
  const merged = new Map((await retention.loadWeekSnapshots(ORG, "2026-11-23")).map((s) => [s.variety_id, s]));

  // Yellow: 2 original + 2 late rows = 4, so Ready. Readiness counts all rows, not just the late ones.
  const yel = merged.get(YEL)!;
  assert.deepEqual([yel.revision, yel.status, yel.sample_count, yel.valid_sample_count], [2, "ready", 4, 4]);
  assert.equal(yel.kg_per_stem_sum, yel0.kg_per_stem_sum + 2);
  // Average over all four rows (0.5, 0.5, 1, 1) x the stored 60 stems, not the late rows alone (1 x 60 = 60).
  assert.equal(yel.projected_kg, 45);
  assert.notEqual(yel.projected_kg, 60);
  // Stored stems and case weight (5), not today's (no rows, 9 kg).
  assert.deepEqual([yel.linked_stems, yel.kg_per_case, yel.projected_cases], [60, 5, 9]);
  // Size source: still the week-48 harvest as it was (no sizes), not today's sized version or week 49.
  assert.deepEqual(yel.source_harvest, yel0.source_harvest);
  assert.deepEqual(yel.size_breakdown, {
    status: "unavailable",
    reason: "no_size_breakdown",
    source: { year: 2026, week: 48, packedDate: "2026-11-24" }
  });
  assert.deepEqual([yel.first_sample_date, yel.last_sample_date], ["2026-11-25", "2026-11-29"]);

  // Green: a late invalid row counts as a sample but not a sampled row; the projection is unchanged.
  const grn = merged.get(GRN)!;
  assert.deepEqual([grn.status, grn.sample_count, grn.valid_sample_count, grn.projected_kg], ["preliminary", 3, 1, grn0.projected_kg]);

  // Red: its source harvest was deleted, but the snapshot keeps that harvest's size mix and applies it to the new total.
  const red = merged.get(RED)!;
  assert.deepEqual([red.status, red.sample_count, red.linked_stems], ["ready", 5, 120]);
  assert.equal(red.projected_kg, ((red0.kg_per_stem_sum + 0.3) / 5) * 120);
  assert.deepEqual(red.source_harvest, red0.source_harvest);
  const shares = (s: typeof red) => (s.size_breakdown as any).rows.map((r: any) => [r.name, r.share]);
  assert.deepEqual(shares(red), shares(red0));
  assert.equal((red.size_breakdown as any).rows.reduce((t: number, r: any) => t + r.projectedKgRounded, 0), Math.round(red.projected_kg!));

  // Varieties without late samples are not rewritten; every snapshot still recalculates to itself.
  assert.equal(merged.get(ORA)!.revision, 1);
  for (const snapshot of merged.values()) assert.ok(retention.snapshotReproduces(snapshot), snapshot.variety_name);
  assert.equal((await rows(`select 1 from daily_yield_samples where organization_id = '${ORG}' and sample_date between '2026-11-23' and '2026-11-29'`)).length, 0);
});

test("projected cases keep the conversion they were made with; later setting or variety case-weight changes don't touch it", async () => {
  // Cases come from the Daily Yield bin/case settings (the card's original Projected cases), not
  // from varieties.case_kg (#51's Est. cases). Here the organization converts by bin: 400 kg / 38 cases.
  await db.exec(`
    delete from daily_yield_bin_settings;
    insert into daily_yield_bin_settings (organization_id, cases_per_bin, picking_bin_kg, case_kg, created_at) values ('${ORG}', 38, 400, null, '2026-01-01T00:00:00Z');
  `);
  await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, organizationIds: [ORG] });
  const red0 = (await retention.loadWeekSnapshots(ORG, "2026-11-23")).find((s) => s.variety_id === RED)!;
  assert.deepEqual([red0.cases_basis, red0.kg_per_case, red0.kg_per_full_bin, red0.cases_per_bin], ["kg_per_bin", null, 400, 38]);
  assert.equal(red0.projected_cases, (red0.projected_kg! / 400) * 38);

  // Afterwards: the settings switch to 5 kg per case and bins change, and Red's variety case weight changes.
  await db.exec(`
    insert into daily_yield_bin_settings (organization_id, cases_per_bin, picking_bin_kg, case_kg, created_at) values ('${ORG}', 40, 500, 5, '2026-12-01T00:00:00Z');
    update varieties set case_kg = 9.99 where id = '${RED}';
    insert into daily_yield_samples (organization_id, variety_id, calculated_kg_per_stem, sample_date) values ('${ORG}', '${RED}', 0.3, '2026-11-28');
  `);
  await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, organizationIds: [ORG] });
  const red = (await retention.loadWeekSnapshots(ORG, "2026-11-23")).find((s) => s.variety_id === RED)!;
  assert.equal(red.revision, 2);
  // Same conversion as when the snapshot was made: by bin, 400 kg / 38 cases.
  assert.deepEqual([red.cases_basis, red.kg_per_case, red.kg_per_full_bin, red.cases_per_bin], ["kg_per_bin", null, 400, 38]);
  assert.equal(red.projected_kg, ((red0.kg_per_stem_sum + 0.3) / 5) * 120);
  assert.equal(red.projected_cases, (red.projected_kg! / 400) * 38);
  assert.notEqual(red.projected_cases, red.projected_kg! / 5);
  assert.ok(retention.snapshotReproduces(red));
  // The variety's case weight is never stored in a snapshot.
  assert.ok(!/9\.99|caseKg|case_kg/.test(JSON.stringify(red)));

  // The live page, by contrast, uses today's settings and today's variety case weight.
  await db.exec(`insert into daily_yield_samples (organization_id, variety_id, calculated_kg_per_stem, sample_date) values ('${ORG}', '${RED}', 0.5, '2026-11-30')`);
  const realDateNow = Date.now;
  Date.now = () => MONDAY_EARLY.getTime();
  const RealDate = Date;
  const live = await (async () => {
    // computeTodayProjection reads new Date(); pin it to Monday of week 49.
    (globalThis as any).Date = class extends RealDate {
      constructor(...args: any[]) {
        super(...((args.length ? args : [MONDAY_EARLY.getTime()]) as [number]));
      }
      static now() {
        return MONDAY_EARLY.getTime();
      }
    };
    try {
      return (await call("/daily-yield/projection")).body;
    } finally {
      (globalThis as any).Date = RealDate;
      Date.now = realDateNow;
    }
  })();
  const liveRed = live.byVariety.find((v: any) => v.varietyId === RED);
  assert.equal(liveRed.caseKg, 9.99);
  assert.equal(liveRed.projectedCases, liveRed.projectedKg / 5);
});

test("a late sample is kept, not merged, when the snapshot was made with another calculation version", async () => {
  await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, organizationIds: [ORG] });
  await db.exec(`
    update daily_yield_projection_snapshots set calculation_version = 'daily-yield-projection/v0' where variety_id = '${YEL}' and week = 48;
    insert into daily_yield_samples (organization_id, variety_id, calculated_kg_per_stem, sample_date) values ('${ORG}', '${YEL}', 1, '2026-11-28');
  `);
  const report = await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, organizationIds: [ORG] });
  assert.equal(report.weeks[0].result, "failed");
  assert.match(report.weeks[0].error!, /calculated with daily-yield-projection\/v0/);
  assert.equal((await rows(`select 1 from daily_yield_samples where sample_date = '2026-11-28'`)).length, 1);
  const yel = (await retention.loadWeekSnapshots(ORG, "2026-11-23")).find((s) => s.variety_id === YEL)!;
  assert.deepEqual([yel.revision, yel.sample_count], [1, 2]);
});

test("snapshots hold no Yield Analytics harvest % or filter state: size shares come only from the source harvest", async () => {
  await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, organizationIds: [ORG] });
  const columns = (
    await rows<{ c: string }>(
      `select column_name as c from information_schema.columns where table_name = 'daily_yield_projection_snapshots' order by column_name`
    )
  ).map((r) => r.c);
  assert.deepEqual(columns, [
    "avg_kg_per_stem", "calculation_version", "cases_basis", "cases_per_bin", "created_at", "first_sample_date",
    "id", "incomplete_reasons", "kg_per_case", "kg_per_full_bin", "kg_per_stem_sum", "last_sample_date", "linked_stems",
    "organization_id", "product_code", "projected_cases", "projected_kg", "revision", "sample_count", "samples_deleted",
    "size_breakdown", "source_harvest", "status", "time_zone", "updated_at", "valid_sample_count", "variety_color",
    "variety_id", "variety_name", "week", "week_end", "week_start", "week_year"
  ]);
  // Red's mix is its week-47 harvest alone (Large 50%, Extra Large 30%, Not sized 20%), not a
  // multi-week mix like Yield Analytics shows for a selected period (weeks 46-47 would include Medium).
  const red = (await retention.loadWeekSnapshots(ORG, "2026-11-23")).find((s) => s.variety_id === RED)!;
  assert.deepEqual(
    (red.size_breakdown as any).rows.map((r: any) => [r.name, r.sharePercent]),
    [["Large", 50], ["Extra Large", 30], ["Not sized", 20]]
  );
  const keys = (value: unknown): string[] =>
    value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => [k, ...keys(v)]) : [];
  assert.ok(!keys(red).some((k) => /harvest_?percent|analytics|filter/i.test(k)), "no Analytics fields");

  // Extra keys a caller might add to the payload are not stored anywhere.
  await db.exec(
    `insert into daily_yield_samples (organization_id, variety_id, calculated_kg_per_stem, sample_date) values ('${ORG}', '${GRN}', 1, '2026-10-27')`
  );
  const [sample] = await rows<{ id: string }>(`select id from daily_yield_samples where sample_date = '2026-10-27'`);
  await db.query(`select public.daily_yield_finalize_week($1, '2026-10-26', $2)`, [
    ORG,
    JSON.stringify({
      snapshots: [
        {
          variety_id: GRN, week_year: 2026, week: 44, week_start: "2026-10-26", time_zone: "America/Toronto",
          calculation_version: "daily-yield-projection/v1", status: "preliminary", incomplete_reasons: [],
          variety_name: "Echo Green", sample_count: 1, valid_sample_count: 1, kg_per_stem_sum: 1, linked_stems: 60,
          size_breakdown: {}, expected_revision: 0, sample_ids: [sample.id],
          harvest_percent: { Large: 22 }, analytics_filter: { mode: "single" }
        }
      ]
    })
  ]);
  const stored = await rows(`select * from daily_yield_projection_snapshots where week = 44`);
  assert.equal(stored.length, 1);
  assert.ok(!/harvest_percent|analytics_filter/.test(JSON.stringify(stored)));
});

test("organizations stay separate: one org's run leaves another's samples; the function refuses foreign varieties", async () => {
  await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, organizationIds: [ORG] });
  assert.deepEqual(await sampleDates(OTHER_ORG), ["2026-11-25"]);
  assert.deepEqual(await rows(`select 1 from daily_yield_projection_snapshots where organization_id = '${OTHER_ORG}'`), []);

  const [otherSample] = await rows<{ id: string }>(`select id from daily_yield_samples where organization_id = '${OTHER_ORG}'`);
  const snapshot = {
    variety_id: OTHER_RED, week_year: 2026, week: 48, week_start: "2026-11-23", time_zone: "America/Toronto",
    calculation_version: "daily-yield-projection/v1", status: "incomplete", incomplete_reasons: [], variety_name: "x",
    sample_count: 1, valid_sample_count: 1, kg_per_stem_sum: 2, linked_stems: 0, size_breakdown: {},
    expected_revision: 0, sample_ids: [otherSample.id]
  };
  await assert.rejects(
    db.query(`select public.daily_yield_finalize_week($1, '2026-11-23', $2)`, [ORG, JSON.stringify({ snapshots: [snapshot] })]),
    /not in this organization/
  );
  assert.deepEqual(await sampleDates(OTHER_ORG), ["2026-11-25"]);
});

test("the function deletes nothing if the week still has a sample that no snapshot covers", async () => {
  const [redSample] = await rows<{ id: string }>(`select id from daily_yield_samples where variety_id = '${RED}' and sample_date = '2026-11-22'`);
  const snapshot = {
    variety_id: RED, week_year: 2026, week: 47, week_start: "2026-11-16", time_zone: "America/Toronto",
    calculation_version: "daily-yield-projection/v1", status: "preliminary", incomplete_reasons: [], variety_name: "Alpha Red",
    sample_count: 1, valid_sample_count: 1, kg_per_stem_sum: 0.9, linked_stems: 120, size_breakdown: {},
    expected_revision: 0, sample_ids: [redSample.id]
  };
  await db.exec(`insert into daily_yield_samples (organization_id, variety_id, calculated_kg_per_stem, sample_date) values ('${ORG}', '${YEL}', 0.2, '2026-11-21')`);
  await assert.rejects(
    db.query(`select public.daily_yield_finalize_week($1, '2026-11-16', $2)`, [ORG, JSON.stringify({ snapshots: [snapshot] })]),
    /still has samples/
  );
  assert.equal((await rows(`select 1 from daily_yield_samples where sample_date between '2026-11-16' and '2026-11-22'`)).length, 2);
  assert.deepEqual(await rows(`select 1 from daily_yield_projection_snapshots`), []);

  // A stale revision is refused too.
  await assert.rejects(
    db.query(`select public.daily_yield_finalize_week($1, '2026-11-16', $2)`, [
      ORG,
      JSON.stringify({ snapshots: [{ ...snapshot, expected_revision: 1 }] })
    ]),
    /retry/
  );
});

const allSamples = () =>
  rows(`select id, organization_id, variety_id, calculated_kg_per_stem, sample_date::text as d from daily_yield_samples order by id`);

test("pilot scope: one organization and one past week only; older weeks, the current week and other organizations untouched", async () => {
  // An older week too (week 46), so "older weeks untouched" is tested, not just week 47.
  await db.exec(`insert into daily_yield_samples (organization_id, variety_id, calculated_kg_per_stem, sample_date) values ('${ORG}', '${RED}', 0.45, '2026-11-10')`);
  const before = await allSamples();
  const harvestsBefore = await harvestState();
  const breakdownsBefore = await breakdownState();
  const inPilot = (r: any) => r.organization_id === ORG && r.d >= "2026-11-23" && r.d <= "2026-11-29";

  // Dry run (default): reports the pilot week only and writes nothing.
  const dry = await retention.runDailyYieldRetention({ apply: false, now: MONDAY_EARLY, scope: { organizationId: ORG, weekStart: "2026-11-23" } });
  assert.deepEqual(dry.scope, { organizationId: ORG, weekStart: "2026-11-23", weekEnd: "2026-11-29", weekYear: 2026, week: 48 });
  assert.deepEqual(dry.weeks.map((w) => [w.organizationId, w.weekStart, w.sampleCount, w.result]), [[ORG, "2026-11-23", 9, "dry_run"]]);
  assert.equal(dry.weeks[0].snapshots.length, 4);
  assert.deepEqual(await allSamples(), before);
  assert.deepEqual(await rows(`select 1 from daily_yield_projection_snapshots`), []);

  // Apply: exactly the 9 pilot samples go, with their 4 snapshots.
  const applied = await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, scope: { organizationId: ORG, weekStart: "2026-11-23" } });
  assert.deepEqual(applied.weeks.map((w) => [w.organizationId, w.weekStart, w.sampleCount, w.result, w.error]), [[ORG, "2026-11-23", 9, "finalized", undefined]]);
  const after = await allSamples();
  assert.deepEqual(after, before.filter((r) => !inPilot(r)));
  assert.equal(before.length - after.length, 9);
  // Left alone: week 46 and week 47 (older), week 49 (current), the undated sample, the other organization.
  assert.deepEqual(after.filter((r: any) => r.organization_id === ORG).map((r: any) => r.d).sort(), ["2026-11-10", "2026-11-22", "2026-11-30", null].sort());
  assert.deepEqual(after.filter((r: any) => r.organization_id === OTHER_ORG).map((r: any) => r.d), ["2026-11-25"]);
  assert.deepEqual(
    await rows(`select organization_id, week_start::text as w, count(*)::int as n from daily_yield_projection_snapshots group by 1, 2`),
    [{ organization_id: ORG, w: "2026-11-23", n: 4 }]
  );
  assert.deepEqual(await harvestState(), harvestsBefore);
  assert.deepEqual(await breakdownState(), breakdownsBefore);

  // Running the same pilot again changes nothing.
  const again = await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, scope: { organizationId: ORG, weekStart: "2026-11-23" } });
  assert.deepEqual(again.weeks, []);
  assert.deepEqual(await allSamples(), after);
});

test("pilot scope refuses the current week, a future week, a non-Monday and an unknown organization", async () => {
  const before = await allSamples();
  const run = (organizationId: string, weekStart: string) =>
    retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, scope: { organizationId, weekStart } });
  await assert.rejects(run(ORG, "2026-11-30"), /current or a future week/);
  await assert.rejects(run(ORG, "2026-12-07"), /current or a future week/);
  await assert.rejects(run(ORG, "2026-11-24"), /not a Monday/);
  await assert.rejects(run("33333333-3333-4333-8333-333333333333", "2026-11-23"), /was not found/);
  // On Sunday night in Toronto, week 48 is still the current week.
  await assert.rejects(
    retention.runDailyYieldRetention({ apply: true, now: SUNDAY_NIGHT, scope: { organizationId: ORG, weekStart: "2026-11-23" } }),
    /current or a future week/
  );
  assert.deepEqual(await allSamples(), before);
  assert.deepEqual(await rows(`select 1 from daily_yield_projection_snapshots`), []);
});

test("before migration 0160 a dry run still works (no snapshots yet); --apply fails and deletes nothing", async () => {
  await db.exec(`drop function public.daily_yield_finalize_week(uuid, date, jsonb); drop table public.daily_yield_projection_snapshots;`);
  const before = await allSamples();
  const dry = await retention.runDailyYieldRetention({ apply: false, now: MONDAY_EARLY, scope: { organizationId: ORG, weekStart: "2026-11-23" } });
  assert.equal(dry.snapshotTableMissing, true);
  assert.deepEqual(dry.weeks.map((w) => [w.sampleCount, w.result, w.snapshots.length]), [[9, "dry_run", 4]]);

  const applied = await retention.runDailyYieldRetention({ apply: true, now: MONDAY_EARLY, scope: { organizationId: ORG, weekStart: "2026-11-23" } });
  assert.equal(applied.snapshotTableMissing, false);
  assert.equal(applied.weeks[0].result, "failed");
  assert.deepEqual(await allSamples(), before);
});
