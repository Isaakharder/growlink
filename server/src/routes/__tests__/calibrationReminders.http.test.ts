// Calibration due dates and Dashboard reminders over HTTP. The real
// pestCalibration router and permission middleware run on PGlite with the
// calibration migrations (0103-0114) applied verbatim, so completions go
// through the real pest_calibration_complete_record RPC.
// Run: node --require tsx/cjs --test src/routes/__tests__/calibrationReminders.http.test.ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { readFileSync } from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";
import { todayInOrgTimezone } from "../foodSafety/services/checklistPeriod";
import { dateToDayIndex } from "../foodSafety/services/backfillGeneration";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const OWNER = "aaaaaaaa-0000-4000-8000-00000000000a";
const VIEWER = "aaaaaaaa-0000-4000-8000-00000000000b"; // calibration:view
const OPERATOR = "aaaaaaaa-0000-4000-8000-00000000000c"; // mobile:calibration
const PEST_ONLY = "aaaaaaaa-0000-4000-8000-00000000000d"; // pest:view, no calibration access

const migration = (name: string) => readFileSync(path.resolve(__dirname, "../../../../supabase/migrations", name), "utf8");

let db: PGlite;
let server: Server;
let baseUrl: string;

before(async () => {
  // PostgREST returns date columns as 'YYYY-MM-DD' text; make PGlite do the same (1082 = date).
  db = new PGlite({ parsers: { 1082: (value: string) => value } });
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table organizations (id uuid primary key, name text not null default '');
    insert into organizations (id, name) values ('${ORG}', 'Test Farm'), ('${OTHER_ORG}', 'Other Farm');
    create table memberships (user_id uuid, organization_id uuid, role text, permissions jsonb);
    insert into memberships values
      ('${OWNER}', '${ORG}', 'owner', '{}'),
      ('${VIEWER}', '${ORG}', 'member', '{"calibration:view": true}'),
      ('${OPERATOR}', '${ORG}', 'member', '{"mobile:calibration": true}'),
      ('${PEST_ONLY}', '${ORG}', 'member', '{"pest:view": true}'),
      ('${OWNER}', '${OTHER_ORG}', 'owner', '{}');
    create function public.is_org_member(org uuid) returns boolean language sql as $$ select true $$;
    create schema auth;
    create table auth.users (id uuid primary key);
    insert into auth.users values ('${OWNER}'), ('${VIEWER}'), ('${OPERATOR}'), ('${PEST_ONLY}');
  `);
  for (const name of [
    "0103_pest_calibration_schema.sql", "0104_pest_calibration_complete_rpc.sql", "0105_pest_calibration_reset.sql",
    "0106_pest_calibration_schema_v2.sql", "0107_pest_calibration_complete_rpc_v2.sql",
    "0108_pest_calibration_conditional_required.sql", "0109_pest_calibration_task_field_model.sql",
    "0110_pest_calibration_complete_rpc_v3.sql", "0111_pest_calibration_remove_overall_result.sql",
    "0112_pest_calibration_complete_rpc_v4.sql", "0113_pest_calibration_effective_date.sql",
    "0114_pest_calibration_complete_rpc_v5.sql"
  ]) await db.exec(migration(name));

  const client = createPgliteSupabase(db) as unknown as { auth: unknown };
  client.auth = {
    admin: {
      getUserById: async (id: string) => ({ data: { user: { id, email: "operator@example.test", user_metadata: { full_name: "Test Operator" } } }, error: null })
    }
  };
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { pestCalibrationRouter } = require("../pestCalibration") as typeof import("../pestCalibration");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = String(req.headers["x-test-user"] ?? OWNER);
    req.organizationId = String(req.headers["x-test-org"] ?? ORG);
    next();
  });
  app.use("/api", pestCalibrationRouter);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server?.close());

beforeEach(async () => {
  await db.exec(`
    -- Records are immutable by trigger; bypass triggers only to reset between tests.
    set session_replication_role = replica;
    delete from pest_calibration_record_repeating_answers; delete from pest_calibration_record_repeating_rows;
    delete from pest_calibration_record_answers; delete from pest_calibration_records;
    set session_replication_role = origin;
    delete from pest_calibration_template_fields; delete from pest_calibration_tasks;
    delete from pest_calibration_templates; delete from pest_calibration_devices;
  `);
});

// ── helpers ──────────────────────────────────────────────────────────────────

async function call(method: string, url: string, body?: unknown, user = OWNER, org = ORG) {
  const res = await fetch(`${baseUrl}/api${url}`, {
    method,
    headers: { "content-type": "application/json", "x-test-user": user, "x-test-org": org },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** YYYY-MM-DD `offset` days from today in the org timezone. */
function day(offset: number): string {
  const idx = dateToDayIndex(todayInOrgTimezone()) + offset;
  return new Date(idx * 86_400_000).toISOString().slice(0, 10);
}

async function createDevice(name: string, frequency: Record<string, unknown>, extra: Record<string, unknown> = {}, org = ORG) {
  const created = await call("POST", "/pest/calibration/devices", { name, area: "Greenhouse", ...frequency, ...extra }, OWNER, org);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const deviceId = created.body.id as string;
  const tpl = await call("PUT", `/pest/calibration/devices/${deviceId}/template`, {
    tasks: [{ client_key: "t1", name: "Pressure", sort_order: 0, is_repeating: false, min_rows: null, max_rows: null,
      fields: [{ client_key: "f1", field_type: "number", label: "PSI", sort_order: 0, is_required: true }] }]
  }, OWNER, org);
  assert.equal(tpl.status, 200, JSON.stringify(tpl.body));
  return deviceId;
}

async function complete(deviceId: string, effectiveDate: string, user = OWNER) {
  const detail = await call("GET", `/pest/calibration/devices/${deviceId}/start`, undefined, user);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  const fieldId = detail.body.fields[0].id as string;
  return call("POST", `/pest/calibration/devices/${deviceId}/complete`, {
    completion_request_id: randomUUID(), effectiveDate, answers: [{ template_field_id: fieldId, value_number: 150 }]
  }, user);
}

/** Inserts a historical record directly (performed more than 300 days ago is not allowed via the API). */
async function insertRecord(deviceId: string, effectiveDate: string, enteredAt = new Date().toISOString()) {
  await db.query(
    `insert into pest_calibration_records (organization_id, device_id, template_id, completion_request_id, device_name_snapshot,
       device_frequency_snapshot, effective_date, completed_by_user_id, completed_by_name, completed_at)
     select d.organization_id, d.id, t.id, gen_random_uuid(), d.name, '{}'::jsonb, $2, $3, 'Test', $4
     from pest_calibration_devices d join pest_calibration_templates t on t.device_id = d.id where d.id = $1`,
    [deviceId, effectiveDate, OWNER, enteredAt]
  );
}

async function reminders(user = OWNER, org = ORG) {
  const res = await call("GET", "/pest/calibration/reminders", undefined, user, org);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body as Array<{ device_id: string; name: string; area: string | null; due_date: string | null; days_until: number | null; due_status: string }>;
}

// ── tests ────────────────────────────────────────────────────────────────────

test("overdue / due today / 7-day boundaries: day 8 and later are left out", async () => {
  const weekly = { frequency_type: "weekly" };
  const ids: Record<string, string> = {};
  // weekly: performed N days ago => due in (7 - N) days.
  for (const [label, performedOffset] of [["overdue3", -10], ["today", -7], ["in1", -6], ["in7", 0]] as const) {
    ids[label] = await createDevice(`Weekly ${label}`, weekly);
    assert.equal((await complete(ids[label], day(performedOffset))).status, 201);
  }
  // in 8 days: custom 8 days, performed today.
  ids.in8 = await createDevice("Custom in8", { frequency_type: "custom", custom_interval_value: 8, custom_interval_unit: "days" });
  assert.equal((await complete(ids.in8, day(0))).status, 201);

  const list = await reminders();
  assert.deepEqual(list.map((r) => [r.name, r.due_status, r.days_until, r.due_date]), [
    ["Weekly overdue3", "overdue", -3, day(-3)],
    ["Weekly today", "due_today", 0, day(0)],
    ["Weekly in1", "due_soon", 1, day(1)],
    ["Weekly in7", "due_soon", 7, day(7)]
  ]);
  assert.equal(list[0].area, "Greenhouse");

  // The Calibration page list uses the same calculation.
  const devices = (await call("GET", "/pest/calibration/devices")).body as Array<{ id: string; due_status: string; days_until: number; due_date: string }>;
  const in8 = devices.find((d) => d.id === ids.in8)!;
  assert.deepEqual([in8.due_status, in8.days_until, in8.due_date], ["ok", 8, day(8)]);
  for (const r of list) {
    const d = devices.find((x) => x.id === r.device_id)!;
    assert.deepEqual([d.due_status, d.days_until, d.due_date], [r.due_status, r.days_until, r.due_date]);
  }
});

test("configured frequencies: monthly, quarterly, annually and custom weeks/months, from the performed date", async () => {
  const cases: Array<[string, Record<string, unknown>, string, string]> = [
    ["Monthly", { frequency_type: "monthly" }, "2026-01-31", "2026-02-28"], // month-end clamp
    ["Quarterly", { frequency_type: "quarterly" }, "2026-06-18", "2026-09-18"],
    ["Quarterly month-end", { frequency_type: "quarterly" }, "2026-11-30", "2027-02-28"],
    ["Annually leap", { frequency_type: "annually" }, "2028-02-29", "2029-02-28"],
    ["Custom 2 weeks", { frequency_type: "custom", custom_interval_value: 2, custom_interval_unit: "weeks" }, "2026-12-25", "2027-01-08"],
    ["Custom 1 month", { frequency_type: "custom", custom_interval_value: 1, custom_interval_unit: "months" }, "2026-03-31", "2026-04-30"]
  ];
  for (const [name, freq, performed] of cases) {
    const id = await createDevice(name, freq);
    await insertRecord(id, performed);
  }
  const devices = (await call("GET", "/pest/calibration/devices")).body as Array<{ name: string; due_date: string; last_performed_date: string }>;
  for (const [name, , performed, due] of cases) {
    const d = devices.find((x) => x.name === name)!;
    assert.equal(d.due_date, due, name);
    assert.equal(d.last_performed_date, performed, name);
  }
});

test("frequency change applies to the reminder; on-demand and never-calibrated devices have no due date", async () => {
  const id = await createDevice("Changed", { frequency_type: "quarterly" });
  assert.equal((await complete(id, day(-30))).status, 201);
  assert.equal((await reminders()).length, 0); // quarterly: due in ~60 days

  const put = await call("PUT", `/pest/calibration/devices/${id}`, { name: "Changed", area: "Greenhouse", frequency_type: "weekly" });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const [r] = await reminders();
  assert.deepEqual([r.name, r.due_status, r.days_until], ["Changed", "overdue", -23]);

  const onDemand = await createDevice("On demand", { frequency_type: "on_demand" });
  assert.equal((await complete(onDemand, day(-5))).status, 201);
  await createDevice("Never", { frequency_type: "monthly" });
  const devices = (await call("GET", "/pest/calibration/devices")).body as Array<{ name: string; due_status: string; due_date: string | null }>;
  assert.deepEqual(devices.filter((d) => d.name !== "Changed").map((d) => [d.name, d.due_status, d.due_date]), [
    ["Never", "never_calibrated", null],
    ["On demand", "on_demand", null]
  ]);
  // The never-calibrated device is listed after the dated reminders, with no due date or count.
  assert.deepEqual((await reminders()).map((x) => [x.name, x.due_status, x.due_date, x.days_until]), [
    ["Changed", "overdue", day(-23), -23],
    ["Never", "never_calibrated", null, null]
  ]);
});

test("never-calibrated: active scheduled devices are listed; inactive and on-demand ones are not; calibrating removes it", async () => {
  await createDevice("B never", { frequency_type: "quarterly" });
  await createDevice("A never", { frequency_type: "custom", custom_interval_value: 10, custom_interval_unit: "days" });
  await createDevice("On demand never", { frequency_type: "on_demand" });
  const inactive = await createDevice("Inactive never", { frequency_type: "monthly" });
  assert.equal((await call("POST", `/pest/calibration/devices/${inactive}/archive`)).status, 204);
  const dueToday = await createDevice("Due today", { frequency_type: "weekly" });
  await insertRecord(dueToday, day(-7));

  const list = await reminders();
  assert.deepEqual(list.map((r) => [r.name, r.due_status, r.due_date, r.days_until]), [
    ["Due today", "due_today", day(0), 0],
    ["A never", "never_calibrated", null, null],
    ["B never", "never_calibrated", null, null]
  ]);

  // Calibrating it today gives it a real due date 10 days out: off the reminders.
  const aNever = list.find((r) => r.name === "A never")!;
  assert.equal((await complete(aNever.device_id, day(0))).status, 201);
  assert.deepEqual((await reminders()).map((r) => r.name), ["Due today", "B never"]);
});

test("a completed calibration refreshes the reminder; starting one without finishing does not clear it", async () => {
  const id = await createDevice("Sprayer 1", { frequency_type: "monthly" });
  await insertRecord(id, day(-40));
  assert.equal((await reminders())[0].due_status, "overdue");

  // Starting (loading the form) and abandoning writes nothing.
  for (let i = 0; i < 2; i++) assert.equal((await call("GET", `/pest/calibration/devices/${id}/start`)).status, 200);
  const stillDue = await reminders();
  assert.deepEqual(stillDue.map((r) => [r.name, r.due_status]), [["Sprayer 1", "overdue"]]);
  const count = async () => (await db.query<{ n: number }>("select count(*)::int as n from pest_calibration_records")).rows[0].n;
  assert.equal(await count(), 1);

  // A rejected (incomplete) submission saves nothing either.
  const detail = await call("GET", `/pest/calibration/devices/${id}/start`);
  const bad = await call("POST", `/pest/calibration/devices/${id}/complete`, { completion_request_id: randomUUID(), effectiveDate: day(0), answers: [] });
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
  assert.ok(detail.body.fields.length > 0);
  assert.equal(await count(), 1);
  assert.equal((await reminders()).length, 1);

  // Completing it moves the due date a month on from the performed date: off the reminders.
  const done = await complete(id, day(0));
  assert.equal(done.status, 201);
  assert.deepEqual(await reminders(), []);
  const device = (await call("GET", "/pest/calibration/devices")).body[0];
  assert.equal(device.last_performed_date, day(0));
  assert.equal(device.due_status, "ok");
});

test("a backdated entry for an older calibration does not pull the due date back", async () => {
  const id = await createDevice("Scale", { frequency_type: "quarterly" });
  await insertRecord(id, day(-10), new Date(Date.now() - 60_000).toISOString());
  await insertRecord(id, day(-200)); // entered later, performed much earlier
  const device = (await call("GET", "/pest/calibration/devices")).body[0];
  assert.equal(device.last_performed_date, day(-10));
  assert.equal(device.due_status, "ok");
  assert.deepEqual(await reminders(), []);
});

test("deactivated devices are hidden; reactivating brings the reminder back", async () => {
  const id = await createDevice("Old sprayer", { frequency_type: "weekly" });
  await insertRecord(id, day(-20));
  assert.equal((await reminders()).length, 1);
  assert.equal((await call("POST", `/pest/calibration/devices/${id}/archive`)).status, 204);
  assert.deepEqual(await reminders(), []);
  assert.equal((await call("POST", `/pest/calibration/devices/${id}/reactivate`)).status, 204);
  assert.equal((await reminders()).length, 1);
});

test("organization isolation and calibration permissions", async () => {
  const mine = await createDevice("Mine", { frequency_type: "weekly" });
  await insertRecord(mine, day(-8));
  const theirs = await createDevice("Theirs", { frequency_type: "weekly" }, {}, OTHER_ORG);
  await db.query(
    `insert into pest_calibration_records (organization_id, device_id, template_id, completion_request_id, device_name_snapshot,
       device_frequency_snapshot, effective_date, completed_by_user_id, completed_by_name, completed_at)
     select d.organization_id, d.id, t.id, gen_random_uuid(), d.name, '{}'::jsonb, $2, $3, 'Test', now()
     from pest_calibration_devices d join pest_calibration_templates t on t.device_id = d.id where d.id = $1`,
    [theirs, day(-8), OWNER]
  );

  assert.deepEqual((await reminders(OWNER, ORG)).map((r) => r.name), ["Mine"]);
  assert.deepEqual((await reminders(OWNER, OTHER_ORG)).map((r) => r.name), ["Theirs"]);
  assert.deepEqual((await reminders(VIEWER)).map((r) => r.name), ["Mine"]);
  assert.deepEqual((await reminders(OPERATOR)).map((r) => r.name), ["Mine"]);

  const denied = await call("GET", "/pest/calibration/reminders", undefined, PEST_ONLY);
  assert.equal(denied.status, 403);
});
