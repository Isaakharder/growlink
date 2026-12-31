// Migration 0183 and the chemical status routes, on PGlite with the real Pest
// Control migrations (0028–0159), 0171 and 0183 and production's default
// privileges. Chemicals are deactivated, never deleted:
//   - deletes and truncates are refused at the database level, for everyone;
//   - deactivate / reactivate need pest:edit and a reason, and are recorded
//     (who, when, why) in an append-only history;
//   - an open job blocks deactivation, and an inactive chemical can't go on
//     a new job, be moved onto one, or come back with a reopened job;
//   - ids, stock, jobs, spray records and mixes are left exactly as they were.
// No server, Docker or network.
// Run: node --require tsx/cjs --test src/routes/__tests__/pestChemicalStatus.http.test.ts
import { test, before, after } from "node:test";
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
const PLANNER = "aaaaaaaa-0000-4000-8000-00000000000d"; // pest:edit
const VIEWER = "aaaaaaaa-0000-4000-8000-00000000000c"; // pest:view only
const OPERATOR = "aaaaaaaa-0000-4000-8000-00000000000b"; // mobile:pest only

const migration = (name: string) => readFileSync(path.resolve(__dirname, "../../../../supabase/migrations", name), "utf8");

let db: PGlite;
let server: Server;
let baseUrl: string;

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table organizations (id uuid primary key, name text not null default '');
    insert into organizations (id, name) values ('${ORG}', 'Test Farm'), ('${OTHER_ORG}', 'Other');
    create table memberships (user_id uuid, organization_id uuid, role text, permissions jsonb);
    insert into memberships values
      ('${OWNER}', '${ORG}', 'owner', '{}'),
      ('${PLANNER}', '${ORG}', 'member', '{"pest:view": true, "pest:edit": true}'),
      ('${VIEWER}', '${ORG}', 'member', '{"pest:view": true}'),
      ('${OPERATOR}', '${ORG}', 'member', '{"mobile:pest": true}'),
      ('${OWNER}', '${OTHER_ORG}', 'owner', '{}');
    create function public.is_org_member(org uuid) returns boolean language sql as $$ select true $$;
    grant select on table organizations, memberships to service_role;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table food_safety_h1_logs (id uuid primary key default gen_random_uuid(), organization_id uuid, pest_job_id uuid);
    -- 0173's truncate guard, which 0183 reuses.
    create function public.prevent_history_truncate() returns trigger language plpgsql as $$
    begin
      raise exception 'TRUNCATE is not allowed on %: it holds append-only history.', tg_table_name using errcode = '42501';
    end $$;
    -- Production's default privileges for new tables in public.
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  `);
  for (const name of [
    "0028_pest_sprayers.sql", "0029_pest_chemicals.sql", "0030_pest_chemicals_update.sql",
    "0031_pest_sprayers_speed_range.sql", "0032_pest_control_todos.sql", "0033_pest_todos_progress.sql",
    "0034_pest_control_records.sql", "0039_pest_sprayer_calibrations.sql", "0048_pest_todos_application_date.sql",
    "0126_pest_bogaerts_schema.sql", "0158_pest_job_mixes.sql", "0159_pest_job_mixes_tighten_grants.sql",
    "0171_pest_data_hardening.sql"
  ]) await db.exec(migration(name));
  // Production's server privileges on chemicals (the original grant all).
  await db.exec(`grant all on table pest_chemicals to service_role`);
  await db.exec(migration("0183_pest_chemical_deactivation.sql"));

  const actorId = require.resolve("../foodSafety/services/actorIdentity");
  require.cache[actorId] = {
    id: actorId, filename: actorId, loaded: true,
    exports: { resolveActor: async (userId: string) => ({ userId, name: userId === OWNER ? "Pat Owner" : "Sam Planner", initials: "P" }) }
  } as unknown as NodeJS.Module;
  const client = createPgliteSupabase(db, { role: "service_role" });
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { pestControlRouter } = require("../pestControl") as typeof import("../pestControl");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = String(req.headers["x-test-user"] ?? OWNER);
    req.organizationId = String(req.headers["x-test-org"] ?? ORG);
    next();
  });
  app.use("/api", pestControlRouter);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server?.close());

async function call(method: string, url: string, body?: unknown, user = OWNER, org = ORG) {
  const res = await fetch(`${baseUrl}/api${url}`, {
    method,
    headers: { "content-type": "application/json", "x-test-user": user, "x-test-org": org },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

async function asRole<T>(role: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec(`set role ${role}`);
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.exec("reset role");
  }
}

let n = 0;
async function newChemical(org = ORG, qty = 20) {
  n += 1;
  const res = await call("POST", "/pest/chemicals", {
    name: `Test product ${n}`, inventory_qty: qty, inventory_unit: "L", pest_target: "Aphids", registration_number: `9${n}`
  }, OWNER, org);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body as { id: string; active: boolean; inventory_qty: number };
}

function plan(chemicalId: string) {
  return {
    type: "drench",
    application_date: "2026-11-26",
    chemical_id: chemicalId,
    chemical_snapshot: { id: chemicalId, name: "Test product", rate_value: "1.5", rate_unit: "L_per_acre" },
    target_snapshot: { target_mode: "valve", valve_ids: ["valve-a"], valve_names: ["Valve A"], total_m2: 400, total_row_length_meters: 200 },
    sprayer_snapshot: {},
    tank_snapshot: {},
    calculation_snapshot: { total_chemical_ml: 148.26, total_chemical_l: 0.14826, rate_value: 1.5, rate_unit: "L_per_acre", type: "drench" },
    progress_snapshot: {
      type: "valve_drench",
      valves: [{ valveId: "valve-a", valveName: "Valve A", areaM2: 400, productAmount: 148.26, productUnit: "ml", completed: false, completedAt: null }]
    }
  };
}

async function newJob(chemicalId: string) {
  const res = await call("POST", "/pest/todos", plan(chemicalId));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body as { id: string };
}

/** Checks off the job's valve in Pest Log and completes it. */
async function finish(jobId: string, notes: string) {
  const base = plan("x").progress_snapshot;
  const progress = { ...base, valves: base.valves.map((v) => ({ ...v, completed: true, completedAt: "2026-11-26T10:00:00Z" })) };
  const p = await call("PATCH", `/pest/todos/${jobId}/progress`, { progress_snapshot: progress });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  return call("POST", `/pest/todos/${jobId}/complete`, { notes });
}

/** Everything a status change must leave alone, for one chemical. */
async function history(chemicalId: string) {
  const rows = async (sql: string) => (await db.query(sql, [chemicalId])).rows;
  return {
    chemical: await rows(`select id, organization_id, name, inventory_qty, inventory_unit, registration_number, label_pdf_path
                            from pest_chemicals where id = $1`),
    jobs: await rows(`select * from pest_control_todos where chemical_id = $1 order by id`),
    records: await rows(`select * from pest_control_records where chemical_id = $1 order by id`),
    mixes: await rows(`select m.* from pest_job_mixes m join pest_control_todos t on t.id = m.todo_id where t.chemical_id = $1 order by m.id`)
  };
}

test("0183's end state: deletes and truncates are gone from the server, customers can't reach the history", async () => {
  const has = async (role: string, table: string, priv: string) =>
    (await db.query<{ ok: boolean }>(`select has_table_privilege($1, $2, $3) ok`, [role, `public.${table}`, priv])).rows[0].ok;
  for (const priv of ["SELECT", "INSERT", "UPDATE"]) assert.equal(await has("service_role", "pest_chemicals", priv), true, priv);
  for (const priv of ["DELETE", "TRUNCATE"]) assert.equal(await has("service_role", "pest_chemicals", priv), false, priv);
  for (const priv of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) assert.equal(await has("authenticated", "pest_chemicals", priv), false, priv);
  assert.equal(await has("service_role", "pest_chemical_status_events", "SELECT"), true);
  for (const priv of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
    assert.equal(await has("service_role", "pest_chemical_status_events", priv), false, priv);
  }
  for (const role of ["anon", "authenticated"]) {
    for (const priv of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
      assert.equal(await has(role, "pest_chemical_status_events", priv), false, `${role} ${priv}`);
    }
    const { rows } = await db.query<{ ok: boolean }>(
      `select has_function_privilege($1, 'public.pest_chemical_set_active(uuid, uuid, boolean, text, uuid, text)', 'execute') ok`, [role]);
    assert.equal(rows[0].ok, false, role);
  }
});

test("nothing existing is deactivated or changed by 0183, and it is safe to re-run", async () => {
  const chem = await newChemical();
  const before = await history(chem.id);
  await db.exec(migration("0183_pest_chemical_deactivation.sql"));
  assert.deepEqual(await history(chem.id), before);
  const { rows } = await db.query<{ n: number }>(`select count(*)::int n from pest_chemicals where not active`);
  assert.equal(rows[0].n, 0);
});

test("a chemical can't be deleted: the route refuses, the database refuses everyone, truncate too", async () => {
  const chem = await newChemical();
  const res = await call("DELETE", `/pest/chemicals/${chem.id}`);
  assert.equal(res.status, 409);
  assert.match(res.body.message, /can't be deleted\. Deactivate it instead/);

  await assert.rejects(asRole("service_role", `delete from pest_chemicals where id = $1`, [chem.id]), /permission denied/);
  // Even the owner role (migrations, dashboard SQL) is stopped by the trigger.
  await assert.rejects(db.query(`delete from pest_chemicals where id = $1`, [chem.id]), /can't be deleted/);
  await assert.rejects(db.query(`truncate pest_chemicals cascade`), /TRUNCATE is not allowed/);
  await assert.rejects(asRole("authenticated", `delete from pest_chemicals`), /permission denied/);

  const { rows } = await db.query(`select id from pest_chemicals where id = $1`, [chem.id]);
  assert.equal(rows.length, 1);
});

test("deactivate and reactivate: pest:edit and a reason; who, when and why are kept; stock is untouched", async () => {
  const chem = await newChemical(ORG, 12.5);

  assert.equal((await call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "Old stock" }, VIEWER)).status, 403);
  assert.equal((await call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "Old stock" }, OPERATOR)).status, 403);
  const noReason = await call("POST", `/pest/chemicals/${chem.id}/deactivate`, {});
  assert.equal(noReason.status, 400);
  assert.match(noReason.body.message, /reason/);
  assert.equal((await call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "  " })).status, 400);
  assert.equal((await call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "x".repeat(501) })).status, 400);

  const off = await call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "  Label expired  " }, PLANNER);
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal(off.body.active, false);
  assert.equal(Number(off.body.inventory_qty), 12.5);

  const again = await call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "Twice" });
  assert.equal(again.status, 409);
  assert.match(again.body.message, /already inactive/);

  const on = await call("POST", `/pest/chemicals/${chem.id}/reactivate`, { reason: "New label received" });
  assert.equal(on.status, 200);
  assert.equal(on.body.active, true);
  assert.equal(Number(on.body.inventory_qty), 12.5);
  assert.equal((await call("POST", `/pest/chemicals/${chem.id}/reactivate`, { reason: "Again" })).status, 409);

  const hist = await call("GET", `/pest/chemicals/${chem.id}/status-history`, undefined, VIEWER);
  assert.equal(hist.status, 200);
  assert.deepEqual(hist.body.map((e: any) => [e.action, e.reason, e.actor_name]), [
    ["reactivated", "New label received", "Pat Owner"],
    ["deactivated", "Label expired", "Sam Planner"]
  ]);
  assert.ok(hist.body.every((e: any) => typeof e.created_at === "string"));
  const { rows } = await db.query<{ actor_user_id: string }>(
    `select actor_user_id from pest_chemical_status_events where chemical_id = $1 order by seq`, [chem.id]);
  assert.deepEqual(rows.map((r) => r.actor_user_id), [PLANNER, OWNER]);
});

test("status only changes through deactivate / reactivate: not by create, edit or a direct write", async () => {
  const created = await call("POST", "/pest/chemicals", { name: "Born inactive", active: false, inventory_qty: 1, inventory_unit: "L" });
  assert.equal(created.status, 400);
  assert.match(created.body.message, /starts active/);

  const chem = await newChemical();
  const body = { name: "Renamed", active: false, inventory_qty: 20, inventory_unit: "L" };
  const edit = await call("PUT", `/pest/chemicals/${chem.id}`, body);
  assert.equal(edit.status, 400);
  assert.match(edit.body.message, /Use Deactivate or Reactivate/);
  // Older pages send the current status with every edit; that still works.
  const same = await call("PUT", `/pest/chemicals/${chem.id}`, { ...body, active: true });
  assert.equal(same.status, 200);
  assert.equal(same.body.name, "Renamed");
  assert.equal(same.body.active, true);
  const without = await call("PUT", `/pest/chemicals/${chem.id}`, { name: "Renamed again", inventory_qty: 20, inventory_unit: "L" });
  assert.equal(without.status, 200);
  assert.equal(without.body.active, true);

  await assert.rejects(asRole("service_role", `update pest_chemicals set active = false where id = $1`, [chem.id]),
    /Use Deactivate or Reactivate/);
  await assert.rejects(asRole("service_role", `insert into pest_chemicals (organization_id, name, active) values ($1, 'x', false)`, [ORG]),
    /starts active/);
  await assert.rejects(asRole("service_role", `update pest_chemicals set organization_id = $2 where id = $1`, [chem.id, OTHER_ORG]),
    /id and organization can't be changed/);
  const { rows } = await db.query<{ n: number }>(`select count(*)::int n from pest_chemical_status_events where chemical_id = $1`, [chem.id]);
  assert.equal(rows[0].n, 0);
});

test("an open job blocks deactivation and is left exactly as it was", async () => {
  const chem = await newChemical();
  const job = await newJob(chem.id);
  const before = await history(chem.id);

  const res = await call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "Switching product" });
  assert.equal(res.status, 409);
  assert.match(res.body.message, /open job/);
  assert.deepEqual(await history(chem.id), before);

  assert.equal((await call("PATCH", `/pest/todos/${job.id}/status`, { status: "in_progress" })).status, 200);
  assert.equal((await call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "Switching product" })).status, 409);

  assert.equal((await call("PATCH", `/pest/todos/${job.id}/status`, { status: "cancelled" })).status, 200);
  assert.equal((await call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "Switching product" })).status, 200);
});

test("an inactive chemical can't go on a new job, be moved onto one, or come back with a reopened job", async () => {
  const chem = await newChemical();
  const other = await newChemical();
  const cancelled = await newJob(chem.id);
  assert.equal((await call("PATCH", `/pest/todos/${cancelled.id}/status`, { status: "cancelled" })).status, 200);
  const elsewhere = await newJob(other.id);
  assert.equal((await call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "Out of use" })).status, 200);

  const created = await call("POST", "/pest/todos", plan(chem.id));
  assert.equal(created.status, 400);
  assert.match(created.body.message, /inactive/);

  const moved = await call("PUT", `/pest/todos/${elsewhere.id}`, plan(chem.id));
  assert.equal(moved.status, 400);
  assert.match(moved.body.message, /inactive/);

  const reopened = await call("PATCH", `/pest/todos/${cancelled.id}/status`, { status: "in_progress" });
  assert.equal(reopened.status, 400);
  assert.match(reopened.body.message, /inactive/);

  // The database refuses the same, whoever writes.
  await assert.rejects(asRole("service_role",
    `insert into pest_control_todos (organization_id, type, chemical_id, status) values ($1, 'drench', $2, 'pending')`, [ORG, chem.id]),
  /inactive/);
  await assert.rejects(asRole("service_role", `update pest_control_todos set chemical_id = $2 where id = $1`, [elsewhere.id, chem.id]),
    /inactive/);

  // Reactivated, it can be planned again.
  assert.equal((await call("POST", `/pest/chemicals/${chem.id}/reactivate`, { reason: "Back in use" })).status, 200);
  assert.equal((await call("POST", "/pest/todos", plan(chem.id))).status, 201);
});

test("an open job made before its chemical went inactive keeps working: edit, start and complete with deduction", async () => {
  // Possible only for jobs older than 0183, so set it up behind the guard.
  const chem = await newChemical(ORG, 10);
  const job = await newJob(chem.id);
  await db.exec(`begin; select set_config('growlink.pest_chemical_status_change', 'on', true);
                 update pest_chemicals set active = false where id = '${chem.id}'; commit;`);

  const edited = await call("PUT", `/pest/todos/${job.id}`, { ...plan(chem.id), instructions: "Close vents" });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal((await call("PATCH", `/pest/todos/${job.id}/status`, { status: "in_progress" })).status, 200);
  const done = await finish(job.id, "Done");
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const { rows } = await db.query<{ q: string; active: boolean }>(`select inventory_qty q, active from pest_chemicals where id = $1`, [chem.id]);
  assert.ok(Math.abs(Number(rows[0].q) - (10 - 0.14826)) < 1e-3, rows[0].q);
  assert.equal(rows[0].active, false);
});

test("deactivating and reactivating leave ids, stock, jobs, spray records and mixes untouched", async () => {
  const chem = await newChemical(ORG, 30);
  const job = await newJob(chem.id);
  assert.equal((await call("PATCH", `/pest/todos/${job.id}/status`, { status: "in_progress" })).status, 200);
  assert.equal((await finish(job.id, "Sprayed")).status, 200);
  const before = await history(chem.id);
  assert.equal(before.records.length, 1);
  assert.equal(before.jobs.length, 1);

  assert.equal((await call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "Season over" })).status, 200);
  assert.deepEqual(await history(chem.id), before);
  assert.equal((await call("POST", `/pest/chemicals/${chem.id}/reactivate`, { reason: "Needed again" })).status, 200);
  assert.deepEqual(await history(chem.id), before);
  const records = await call("GET", "/pest/records");
  assert.ok(records.body.some((r: any) => r.chemical_id === chem.id));
});

test("another organization's chemical can't be deactivated, reactivated or read", async () => {
  const theirs = await newChemical(OTHER_ORG);
  for (const action of ["deactivate", "reactivate"]) {
    const res = await call("POST", `/pest/chemicals/${theirs.id}/${action}`, { reason: "Not mine" });
    assert.equal(res.status, 404, action);
  }
  assert.equal((await call("POST", `/pest/chemicals/not-a-uuid/deactivate`, { reason: "Bad id" })).status, 404);
  assert.equal((await call("POST", `/pest/chemicals/${theirs.id}/deactivate`, { reason: "Theirs" }, OWNER, OTHER_ORG)).status, 200);
  assert.deepEqual((await call("GET", `/pest/chemicals/${theirs.id}/status-history`)).body, []);
  assert.equal((await call("GET", `/pest/chemicals/${theirs.id}/status-history`, undefined, OWNER, OTHER_ORG)).body.length, 1);
  // A history row must belong to the chemical's own organization.
  await assert.rejects(db.query(
    `insert into pest_chemical_status_events (organization_id, chemical_id, action, reason, actor_user_id, actor_name)
     values ($1, $2, 'deactivated', 'Wrong org', $3, 'X')`, [ORG, theirs.id, OWNER]), /foreign key/);
});

test("the status history can't be changed, deleted or truncated", async () => {
  const chem = await newChemical();
  assert.equal((await call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "Recorded" })).status, 200);
  await assert.rejects(db.query(`update pest_chemical_status_events set reason = 'Rewritten' where chemical_id = $1`, [chem.id]),
    /can't be changed or deleted/);
  await assert.rejects(db.query(`delete from pest_chemical_status_events where chemical_id = $1`, [chem.id]), /can't be changed or deleted/);
  await assert.rejects(db.query(`truncate pest_chemical_status_events`), /TRUNCATE is not allowed/);
  await assert.rejects(asRole("service_role", `delete from pest_chemical_status_events`), /permission denied/);
  await assert.rejects(asRole("service_role",
    `insert into pest_chemical_status_events (organization_id, chemical_id, action, reason, actor_user_id, actor_name)
     values ($1, $2, 'reactivated', 'Forged', $3, 'X')`, [ORG, chem.id, OWNER]), /permission denied/);
  await assert.rejects(asRole("authenticated", `select * from pest_chemical_status_events`), /permission denied/);
});

test("two deactivations at once: one succeeds, the other is told it is already inactive, one history entry", async () => {
  const chem = await newChemical();
  const results = await Promise.all([
    call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "First" }),
    call("POST", `/pest/chemicals/${chem.id}/deactivate`, { reason: "Second" })
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const { rows } = await db.query<{ n: number }>(`select count(*)::int n from pest_chemical_status_events where chemical_id = $1`, [chem.id]);
  assert.equal(rows[0].n, 1);
});
