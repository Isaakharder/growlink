// Calibration form saves can only touch the caller's own device form: task and
// field ids from another organization (or another task) are refused before any
// write, and every read is scoped to the caller's organization. PGlite.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "../../__tests__/testHelpers/pgliteSupabase";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const OWNER = "aaaaaaaa-0000-4000-8000-00000000000a";

const DEVICE = "d0000000-0000-4000-8000-000000000001";
const TEMPLATE = "e0000000-0000-4000-8000-000000000001";
const TASK = "f0000000-0000-4000-8000-000000000001";
const TASK_2 = "f0000000-0000-4000-8000-000000000002";
const FIELD = "a0000000-0000-4000-8000-000000000001";
const FIELD_ON_TASK_2 = "a0000000-0000-4000-8000-000000000002";

const OTHER_DEVICE = "d0000000-0000-4000-8000-000000000009";
const OTHER_TEMPLATE = "e0000000-0000-4000-8000-000000000009";
const OTHER_TASK = "f0000000-0000-4000-8000-000000000009";
const OTHER_FIELD = "a0000000-0000-4000-8000-000000000009";

let db: PGlite;
let server: Server;
let baseUrl: string;

async function resetDatabase() {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table organizations (id uuid primary key, name text not null default '');
    insert into organizations values ('${ORG}', 'Northfield'), ('${OTHER_ORG}', 'Harbor Demo');
    create table memberships (user_id uuid, organization_id uuid, role text, permissions jsonb);
    insert into memberships values ('${OWNER}', '${ORG}', 'owner', '{}');
    create table pest_calibration_devices (id uuid primary key, organization_id uuid not null, name text not null default 'Device');
    create table pest_calibration_templates (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      device_id uuid not null references pest_calibration_devices(id) on delete cascade, updated_at timestamptz default now());
    create table pest_calibration_tasks (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      template_id uuid not null references pest_calibration_templates(id) on delete cascade, name text not null,
      sort_order int not null default 0, is_repeating boolean not null default false, min_rows int, max_rows int,
      updated_at timestamptz default now());
    create table pest_calibration_template_fields (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      task_id uuid not null references pest_calibration_tasks(id) on delete cascade, field_type text not null, label text not null,
      help_text text, is_required boolean default false, placeholder text, unit text, min_value numeric, max_value numeric,
      decimal_precision int, choice_options jsonb, sort_order int not null default 0, updated_at timestamptz default now());
    grant select, insert, update, delete on all tables in schema public to service_role;

    insert into pest_calibration_devices (id, organization_id) values ('${DEVICE}', '${ORG}'), ('${OTHER_DEVICE}', '${OTHER_ORG}');
    insert into pest_calibration_templates (id, organization_id, device_id) values
      ('${TEMPLATE}', '${ORG}', '${DEVICE}'), ('${OTHER_TEMPLATE}', '${OTHER_ORG}', '${OTHER_DEVICE}');
    insert into pest_calibration_tasks (id, organization_id, template_id, name, sort_order) values
      ('${TASK}', '${ORG}', '${TEMPLATE}', 'Pressure', 0), ('${TASK_2}', '${ORG}', '${TEMPLATE}', 'Flow', 1),
      ('${OTHER_TASK}', '${OTHER_ORG}', '${OTHER_TEMPLATE}', 'Their task', 0);
    insert into pest_calibration_template_fields (id, organization_id, task_id, field_type, label, sort_order) values
      ('${FIELD}', '${ORG}', '${TASK}', 'short_text', 'Reading', 0),
      ('${FIELD_ON_TASK_2}', '${ORG}', '${TASK_2}', 'short_text', 'Litres', 0),
      ('${OTHER_FIELD}', '${OTHER_ORG}', '${OTHER_TASK}', 'short_text', 'Their field', 0);
  `);
}

before(async () => {
  await resetDatabase();
  const client = new Proxy({}, { get: (_t, prop) => (createPgliteSupabase(db, { role: "service_role" }) as unknown as Record<string | symbol, unknown>)[prop] });
  const id = require.resolve("../../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { devicesRouter } = require("../devices") as typeof import("../devices");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = OWNER;
    req.organizationId = ORG;
    next();
  });
  app.use("/api", devicesRouter);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server?.close());
beforeEach(resetDatabase);

const field = (over: Record<string, unknown> = {}) => ({ field_type: "short_text", label: "Reading", sort_order: 0, ...over });
const task = (over: Record<string, unknown> = {}) => ({ name: "Pressure", sort_order: 0, is_repeating: false, min_rows: null, max_rows: null, ...over });

async function saveTemplate(tasks: unknown[]) {
  const res = await fetch(`${baseUrl}/api/pest/calibration/devices/${DEVICE}/template`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tasks })
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

async function otherOrgSnapshot() {
  const { rows } = await db.query(
    `select t.id, t.name, f.id fid, f.label from pest_calibration_tasks t left join pest_calibration_template_fields f on f.task_id = t.id
      where t.organization_id = $1 order by f.id`, [OTHER_ORG]
  );
  const { rows: count } = await db.query<{ n: number }>(`select count(*)::int n from pest_calibration_template_fields where task_id = $1`, [OTHER_TASK]);
  return { rows, n: count[0].n };
}

async function ownSnapshot() {
  const { rows } = await db.query(`select id, label, task_id from pest_calibration_template_fields where organization_id = $1 order by id`, [ORG]);
  return rows;
}

test("a normal save of the caller's own form still works", async () => {
  const r = await saveTemplate([
    task({ id: TASK, fields: [field({ id: FIELD, label: "Reading (bar)" }), field({ client_key: "new-1", label: "Notes", sort_order: 1 })] }),
    task({ id: TASK_2, name: "Flow", sort_order: 1, fields: [field({ id: FIELD_ON_TASK_2, label: "Litres" })] })
  ]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const labels = (r.body.fields as { label: string }[]).map((f) => f.label).sort();
  assert.deepEqual(labels, ["Litres", "Notes", "Reading (bar)"]);
});

test("adding a field under another organization's task id is refused; nothing is written anywhere", async () => {
  const before = await otherOrgSnapshot();
  const ownBefore = await ownSnapshot();
  const r = await saveTemplate([
    task({ id: TASK, fields: [field({ id: FIELD })] }),
    task({ id: OTHER_TASK, name: "Their task", sort_order: 1, fields: [field({ client_key: "inject", label: "Injected" })] })
  ]);
  assert.equal(r.status, 400);
  assert.deepEqual(await otherOrgSnapshot(), before);
  assert.deepEqual(await ownSnapshot(), ownBefore, "the caller's own form is untouched too (rejected before any write)");
  const { rows } = await db.query(`select 1 from pest_calibration_tasks where id = $1 and organization_id = $2`, [TASK_2, ORG]);
  assert.equal(rows.length, 1, "own task not deleted by the refused request");
});

test("rewriting another organization's field (with its task id) is refused", async () => {
  const before = await otherOrgSnapshot();
  const r = await saveTemplate([task({ id: OTHER_TASK, fields: [field({ id: OTHER_FIELD, label: "Overwritten" })] })]);
  assert.equal(r.status, 400);
  assert.deepEqual(await otherOrgSnapshot(), before);
});

test("another organization's field id sent under the caller's own task is refused", async () => {
  const before = await otherOrgSnapshot();
  const r = await saveTemplate([task({ id: TASK, fields: [field({ id: OTHER_FIELD, label: "Overwritten" })] })]);
  assert.equal(r.status, 400);
  assert.deepEqual(await otherOrgSnapshot(), before);
});

test("a field may only be saved under the task it belongs to", async () => {
  const ownBefore = await ownSnapshot();
  const r = await saveTemplate([
    task({ id: TASK, fields: [field({ id: FIELD_ON_TASK_2, label: "Moved" })] }),
    task({ id: TASK_2, name: "Flow", sort_order: 1, fields: [] })
  ]);
  assert.equal(r.status, 400);
  assert.deepEqual(await ownSnapshot(), ownBefore);
});

test("the form shown to an organization never includes another organization's fields", async () => {
  // Simulate a field row pointing at this org's task but owned by another org
  // (as the old bug could create): it must not be shown or editable.
  await db.query(
    `insert into pest_calibration_template_fields (organization_id, task_id, field_type, label) values ($1, $2, 'short_text', 'Planted')`,
    [OTHER_ORG, TASK]
  );
  const res = await fetch(`${baseUrl}/api/pest/calibration/devices/${DEVICE}`);
  const body = (await res.json()) as { fields: { label: string }[] };
  assert.equal(res.status, 200);
  assert.ok(!body.fields.some((f) => f.label === "Planted"));
  const theirs = await fetch(`${baseUrl}/api/pest/calibration/devices/${OTHER_DEVICE}`);
  assert.equal(theirs.status, 404);
});
