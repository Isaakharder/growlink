// Planning pest jobs over HTTP: creating a job (POST /api/pest/todos, as
// desktop and the iOS planner send it), listing active jobs, and editing a
// job's plan (PUT /api/pest/todos/:id) while nothing has been done on it.
// The real pestControl router runs on PGlite with the pest migrations
// (0032-0034, 0048), 0158 and 0159 applied verbatim. Nothing reaches a
// real database.
// Run: node --require tsx/cjs --test src/routes/__tests__/pestPlans.http.test.ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { readFileSync } from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { PGlite, types } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const OWNER = "aaaaaaaa-0000-4000-8000-00000000000a";
const OPERATOR = "aaaaaaaa-0000-4000-8000-00000000000b"; // mobile:pest only
const VIEWER = "aaaaaaaa-0000-4000-8000-00000000000c"; // pest:view only
const PLANNER = "aaaaaaaa-0000-4000-8000-00000000000d"; // pest:edit
const CHEM = "c0000000-0000-4000-8000-000000000001";
const CHEM_2 = "c0000000-0000-4000-8000-000000000002";
const FOREIGN_CHEM = "c0000000-0000-4000-8000-000000000009";

const migration = (name: string) => readFileSync(path.resolve(__dirname, "../../../../supabase/migrations", name), "utf8");

let db: PGlite;
let server: Server;
let baseUrl: string;

before(async () => {
  // Dates come back as written (YYYY-MM-DD), as PostgREST returns them.
  db = new PGlite({ parsers: { [types.DATE]: (value: string) => value } });
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table organizations (id uuid primary key, name text not null default '');
    insert into organizations (id, name) values ('${ORG}', 'Test Farm'), ('${OTHER_ORG}', 'Other');
    create table memberships (user_id uuid, organization_id uuid, role text, permissions jsonb);
    insert into memberships values
      ('${OWNER}', '${ORG}', 'owner', '{}'),
      ('${OPERATOR}', '${ORG}', 'member', '{"mobile:pest": true}'),
      ('${VIEWER}', '${ORG}', 'member', '{"pest:view": true}'),
      ('${PLANNER}', '${ORG}', 'member', '{"pest:view": true, "pest:edit": true}'),
      ('${OWNER}', '${OTHER_ORG}', 'owner', '{}');
    create function public.is_org_member(org uuid) returns boolean language sql as $$ select true $$;
    create table pest_sprayers (id uuid primary key default gen_random_uuid(), organization_id uuid);
    create table pest_chemicals (id uuid primary key, organization_id uuid not null, name text,
      inventory_qty numeric, inventory_unit text, registration_number text, updated_at timestamptz);
    insert into pest_chemicals values
      ('${CHEM}', '${ORG}', 'Kontos', 20, 'L', '12345', null),
      ('${CHEM_2}', '${ORG}', 'Dry Granule', 5, 'kg', null, null),
      ('${FOREIGN_CHEM}', '${OTHER_ORG}', 'Theirs', 5, 'L', null, null);
    create table varieties (id uuid primary key, name text, planting_date date, product_code text);
    create table greenhouse_variety_assignments (organization_id uuid, group_id uuid, variety_id uuid);
    create table food_safety_h1_logs (id uuid primary key default gen_random_uuid(), organization_id uuid,
      pest_job_id uuid, sheet_group_id uuid, application_date date, product_name text, pcp_number text,
      actual_quantity_used numeric, actual_quantity_unit text, rate_applied_per_unit text,
      label_instructions_followed boolean, area_quantity_treated_m2 numeric, method_of_application text,
      row_house_zones text, earliest_allowable_harvest_date date, phi_daa int, applicator_name text,
      operation_name text, current_crop text, previous_year_crops text, variety text,
      production_site_information text, production_site_area text, date_planted date,
      confirmation_signature text, confirmation_date date, version_label text, created_at timestamptz default now());
    alter default privileges in schema public grant truncate, trigger, references on tables to anon, authenticated, service_role;
  `);
  for (const name of [
    "0032_pest_control_todos.sql", "0033_pest_todos_progress.sql",
    "0034_pest_control_records.sql", "0048_pest_todos_application_date.sql",
    "0158_pest_job_mixes.sql", "0159_pest_job_mixes_tighten_grants.sql"
  ]) await db.exec(migration(name));

  const client = createPgliteSupabase(db);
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

/** A drench-by-valve plan as the planner builds it (lib/pestPlanner/plan.ts). */
const PLAN = {
  type: "drench",
  application_date: "2026-11-26",
  chemical_id: CHEM,
  chemical_snapshot: { id: CHEM, name: "Kontos", chemical_type: "fungicide", phi: "3", chemical_group: "7", rate_value: "1.5", rate_unit: "L_per_acre", injected: "dropped" },
  target_snapshot: { target_mode: "valve", valve_ids: ["valve-a"], valve_names: ["Valve A"], total_m2: 400, total_row_length_meters: 200 },
  sprayer_snapshot: {},
  tank_snapshot: {},
  calculation_snapshot: { total_chemical_ml: 148.26, total_chemical_l: 0.14826, rate_value: 1.5, rate_unit: "L_per_acre", area_label: "0.099 acres", type: "drench" },
  progress_snapshot: {
    type: "valve_drench",
    valves: [{ valveId: "valve-a", valveName: "Valve A", areaM2: 400, productAmount: 148.26, productUnit: "ml", completed: false, completedAt: null }]
  },
  instructions: "  Close vents first.  "
};

/** A Wanjet spray plan by phase, with no progress snapshot (Pest Log builds it from setup). */
const SPRAY_PLAN = {
  type: "spray",
  application_date: "2026-12-01",
  chemical_id: CHEM_2,
  chemical_snapshot: { id: CHEM_2, name: "Dry Granule", rate_value: "300", rate_unit: "g_per_hectare" },
  target_snapshot: { target_mode: "phase", group_ids: ["group-1"], group_names: ["Phase 1"], total_m2: 400, total_row_length_meters: 200 },
  sprayer_snapshot: { method: "wanjet", id: "sprayer-1", name: "Wanjet North", nozzles_open: 6, speed_m_per_min: 25 },
  tank_snapshot: { name: "Tote 1000", volume_liters: 1000, is_builtin: false },
  calculation_snapshot: { type: "spray", method: "wanjet", total_volume_l: 87.36, tank_count: 1 },
  progress_snapshot: null,
  instructions: null
};

async function createJob(plan: Record<string, unknown> = PLAN, user = OWNER) {
  const r = await call("POST", "/pest/todos", plan, user);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

// ── Creating (pins today's POST behaviour) ──────────────────────────────────

test("POST saves the plan as sent, keeping only known snapshot keys and trimming instructions", async () => {
  const job = await createJob();
  assert.equal(job.status, "pending");
  assert.equal(job.type, "drench");
  assert.equal(job.application_date, "2026-11-26");
  assert.equal(job.chemical_id, CHEM);
  assert.equal(job.instructions, "Close vents first.");
  assert.equal(job.created_by, OWNER);
  assert.equal(job.chemical_snapshot.injected, undefined);
  assert.equal(job.chemical_snapshot.rate_value, "1.5");
  assert.deepEqual(job.target_snapshot.valve_ids, ["valve-a"]);
  assert.equal(job.progress_snapshot.type, "valve_drench");
});

test("POST validation: type, product in this organization, progress shape; a malformed date is dropped", async () => {
  assert.equal((await call("POST", "/pest/todos", { ...PLAN, type: "fog" })).status, 400);
  const foreign = await call("POST", "/pest/todos", { ...PLAN, chemical_id: FOREIGN_CHEM });
  assert.deepEqual([foreign.status, foreign.body.message], [400, "Chemical not found"]);
  const badProgress = await call("POST", "/pest/todos", { ...PLAN, progress_snapshot: { type: "valve_drench", valves: [{ valveId: "" }] } });
  assert.equal(badProgress.status, 400);
  assert.match(badProgress.body.message, /valveId/);
  const noDate = await createJob({ ...PLAN, application_date: "26/11/2026" });
  assert.equal(noDate.application_date, null);
  const noProgress = await createJob(SPRAY_PLAN);
  assert.deepEqual(noProgress.progress_snapshot, {});
});

test("POST needs pest:edit: an operator (mobile:pest) or viewer can't plan", async () => {
  assert.equal((await call("POST", "/pest/todos", PLAN, OPERATOR)).status, 403);
  assert.equal((await call("POST", "/pest/todos", PLAN, VIEWER)).status, 403);
  assert.equal((await call("POST", "/pest/todos", PLAN, PLANNER)).status, 201);
});

test("GET ?status=active lists pending and started jobs by planned date, then creation", async () => {
  const early = await createJob({ ...PLAN, application_date: "2026-11-02" });
  const undated = await createJob({ ...PLAN, application_date: null });
  const started = await createJob({ ...PLAN, application_date: "2026-11-01" });
  await call("PATCH", `/pest/todos/${started.id}/status`, { status: "in_progress" });
  const done = await createJob({ ...PLAN, application_date: "2026-10-01" });
  await call("PATCH", `/pest/todos/${done.id}/status`, { status: "completed" });

  const list = await call("GET", "/pest/todos?status=active", undefined, VIEWER);
  assert.equal(list.status, 200);
  const ids = list.body.map((j: { id: string }) => j.id);
  assert.ok(!ids.includes(done.id));
  assert.ok(ids.indexOf(started.id) < ids.indexOf(early.id));
  assert.equal(ids.at(-1), undated.id);
  assert.ok(list.body.every((j: { organization_id: string }) => j.organization_id === ORG));
});

// ── Editing ─────────────────────────────────────────────────────────────────

test("PUT replaces a pending job's plan in place, with the same validation and snapshot rules as POST", async () => {
  const job = await createJob();
  const r = await call("PUT", `/pest/todos/${job.id}`, { ...SPRAY_PLAN, instructions: "  Start at row 1. " }, PLANNER);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.id, job.id);
  assert.equal(r.body.status, "pending");
  assert.equal(r.body.type, "spray");
  assert.equal(r.body.chemical_id, CHEM_2);
  assert.equal(r.body.application_date, "2026-12-01");
  assert.equal(r.body.instructions, "Start at row 1.");
  assert.deepEqual(r.body.target_snapshot.group_ids, ["group-1"]);
  assert.equal(r.body.sprayer_snapshot.method, "wanjet");
  assert.deepEqual(r.body.progress_snapshot, {}, "the old valve cards are replaced, not left behind");
  assert.equal(r.body.created_by, OWNER, "who planned it originally is kept");
  assert.equal(r.body.created_at, job.created_at);
  assert.ok(r.body.updated_at);

  const again = await call("PUT", `/pest/todos/${job.id}`, PLAN, PLANNER);
  assert.equal(again.body.progress_snapshot.type, "valve_drench");
  assert.equal(again.body.chemical_snapshot.injected, undefined);
});

test("PUT rejects what POST rejects, and leaves the job untouched", async () => {
  const job = await createJob();
  assert.equal((await call("PUT", `/pest/todos/${job.id}`, { ...PLAN, type: "fog" })).status, 400);
  const foreign = await call("PUT", `/pest/todos/${job.id}`, { ...PLAN, chemical_id: FOREIGN_CHEM });
  assert.deepEqual([foreign.status, foreign.body.message], [400, "Chemical not found"]);
  const bad = await call("PUT", `/pest/todos/${job.id}`, { ...PLAN, progress_snapshot: { phases: "nope" } });
  assert.equal(bad.status, 400);
  const row = await db.query<{ type: string; chemical_id: string }>("select type, chemical_id from pest_control_todos where id = $1", [job.id]);
  assert.deepEqual(row.rows[0], { type: "drench", chemical_id: CHEM });
});

test("PUT needs pest:edit, like creating a plan", async () => {
  const job = await createJob();
  assert.equal((await call("PUT", `/pest/todos/${job.id}`, PLAN, OPERATOR)).status, 403);
  assert.equal((await call("PUT", `/pest/todos/${job.id}`, PLAN, VIEWER)).status, 403);
});

test("PUT can't reach another organization's job, or one that doesn't exist", async () => {
  const theirs = await createJob({ ...PLAN, chemical_id: null }, OWNER);
  await db.query("update pest_control_todos set organization_id = $1 where id = $2", [OTHER_ORG, theirs.id]);
  assert.equal((await call("PUT", `/pest/todos/${theirs.id}`, PLAN)).status, 404);
  assert.equal((await call("PUT", `/pest/todos/${randomUUID()}`, PLAN)).status, 404);
  const row = await db.query<{ organization_id: string }>("select organization_id from pest_control_todos where id = $1", [theirs.id]);
  assert.equal(row.rows[0].organization_id, OTHER_ORG);
});

test("PUT refuses once Pest Log has started the job, recorded a mix, or checked anything off", async () => {
  const started = await createJob();
  await call("PATCH", `/pest/todos/${started.id}/status`, { status: "in_progress" }, OPERATOR);
  const r1 = await call("PUT", `/pest/todos/${started.id}`, SPRAY_PLAN);
  assert.equal(r1.status, 409);
  assert.match(r1.body.message, /Pest Log/);

  for (const status of ["completed", "cancelled"]) {
    const job = await createJob();
    await call("PATCH", `/pest/todos/${job.id}/status`, { status });
    assert.equal((await call("PUT", `/pest/todos/${job.id}`, SPRAY_PLAN)).status, 409, status);
  }

  const mixed = await createJob(SPRAY_PLAN);
  await db.query(
    `insert into pest_job_mixes (organization_id, todo_id, client_key, mix_number, water_l, chemicals, status)
     values ($1, $2, $3, 1, 500, '[]'::jsonb, 'active')`,
    [ORG, mixed.id, randomUUID()]
  );
  const r2 = await call("PUT", `/pest/todos/${mixed.id}`, PLAN);
  assert.equal(r2.status, 409);
  assert.match(r2.body.message, /mix/i);

  const checked = await createJob();
  await db.query(
    `update pest_control_todos set progress_snapshot = jsonb_set(progress_snapshot, '{valves,0,completed}', 'true') where id = $1`,
    [checked.id]
  );
  assert.equal((await call("PUT", `/pest/todos/${checked.id}`, SPRAY_PLAN)).status, 409);

  const rows = await db.query<{ type: string }>("select type from pest_control_todos where id = any($1::uuid[])", [[started.id, mixed.id, checked.id]]);
  assert.deepEqual(rows.rows.map((r) => r.type).sort(), ["drench", "drench", "spray"], "none of them changed");
});

// ── Concentration rates (mL or L / 1,000 L water, % v/v) ────────────────────

// A Bogaerts spray at 1% v/v as lib/pestPlanner/plan.ts builds it: Phase 1
// (400 m²) at 5,000 L/acre is 494.21 L of planned water in 200 L batches
// (200 + 200 + 94.21 L). Product is 1% of the final mix (water + product):
// 494.21 × 1000/99 = 4,992.03 ml, 499.20 L final. No migration is needed:
// the unit lives in the JSONB snapshots, and only the three new calculation
// keys had to be allowed.
const PCT_PLAN = {
  type: "spray",
  application_date: "2026-12-02",
  chemical_id: CHEM,
  chemical_snapshot: { id: CHEM, name: "Kontos", chemical_type: "fungicide", phi: "3", chemical_group: "7", rate_value: "1", rate_unit: "percent_v_v" },
  target_snapshot: { target_mode: "phase", group_ids: ["group-1"], group_names: ["Phase 1"], total_m2: 400, total_row_length_meters: 200 },
  sprayer_snapshot: { method: "bogaerts", nozzle_type_id: null, nozzle_type_name: null, active_nozzles: 12, pressure_psi: 110, target_volume_value: 5000, target_volume_unit: "L_per_acre", target_volume_l_per_acre: 5000, robot_ids: [], robot_names: [] },
  tank_snapshot: { mixing_method: "tote", batch_size_l: 200, robots_in_use: 0, total_onboard_capacity_l: null },
  calculation_snapshot: {
    total_chemical_ml: 4992.027908427582, total_chemical_l: 4.992027908427582, rate_value: 1, rate_unit: "percent_v_v",
    area_label: "499.2 L final spray volume (494.2 L water + product)",
    rate_basis: "final_mix", total_water_l: 494.21076293433066, total_final_mix_l: 499.20279084275825,
    type: "spray", method: "bogaerts", target_volume_value: 5000, target_volume_unit: "L_per_acre", target_volume_l_per_acre: 5000,
    total_volume_l: 494.21076293433066, tank_volume_l: 200, tank_count: 3, chem_per_liter_ml: 10.1010101010101,
    chem_per_full_tank_ml: 2020.20202020202, final_tank_volume_l: 94.21076293433066, chem_for_final_tank_ml: 951.623868023542, is_last_full: false
  },
  progress_snapshot: null,
  instructions: null
};

async function inventoryOf(id: string) {
  return Number((await db.query<{ q: string }>("select inventory_qty q from pest_chemicals where id = $1", [id])).rows[0].q);
}

test("a % v/v plan saves, lists and reopens with its unit and the volumes it was worked out from", async () => {
  const job = await createJob(PCT_PLAN);
  assert.deepEqual(job.chemical_snapshot, PCT_PLAN.chemical_snapshot);
  assert.deepEqual(job.calculation_snapshot, PCT_PLAN.calculation_snapshot, "every calculation key is kept, the three new ones included");

  const list = await call("GET", "/pest/todos?status=active", undefined, VIEWER);
  const reopened = list.body.find((j: { id: string }) => j.id === job.id);
  assert.equal(reopened.chemical_snapshot.rate_unit, "percent_v_v");
  assert.equal(reopened.chemical_snapshot.rate_value, "1");
  assert.equal(reopened.calculation_snapshot.rate_basis, "final_mix");
  assert.equal(reopened.calculation_snapshot.total_water_l, 494.21076293433066);
  assert.equal(reopened.calculation_snapshot.total_final_mix_l, 499.20279084275825);

  // Edited to the equivalent-per-water unit 10 L / 1,000 L water (the planner's PUT body).
  const edited = {
    ...PCT_PLAN,
    chemical_snapshot: { ...PCT_PLAN.chemical_snapshot, rate_value: "10", rate_unit: "L_per_1000_L_water" },
    calculation_snapshot: {
      ...PCT_PLAN.calculation_snapshot, rate_value: 10, rate_unit: "L_per_1000_L_water", rate_basis: "water",
      total_chemical_ml: 4942.107629343307, total_chemical_l: 4.942107629343307, total_final_mix_l: 499.15287056367397,
      area_label: "494.2 L water", chem_per_liter_ml: 10, chem_per_full_tank_ml: 2000, chem_for_final_tank_ml: 942.1076293433066
    }
  };
  const put = await call("PUT", `/pest/todos/${job.id}`, edited, PLANNER);
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(put.body.chemical_snapshot.rate_unit, "L_per_1000_L_water");
  assert.deepEqual(put.body.calculation_snapshot, edited.calculation_snapshot);
});

// The same % v/v plan mixed in one 200 L robot: each full batch is 200 L of
// water + 2.02 L of product, about 202.02 L of final mix, over the robot's
// configured 200 L. The planner warns in Review plan but doesn't block, ask
// for confirmation, or change the water or the rate, so the job saves exactly
// as planned (planned water per batch still 200 L).
const OVER_CAPACITY_PLAN = {
  ...PCT_PLAN,
  sprayer_snapshot: { ...PCT_PLAN.sprayer_snapshot, robot_ids: ["robot-a"], robot_names: ["Robot A"] },
  tank_snapshot: { mixing_method: "robot", batch_size_l: 200, robots_in_use: 1, total_onboard_capacity_l: 200 }
};

test("a plan whose estimated final mix is over the configured tank capacity still saves, as planned", async () => {
  const job = await createJob(OVER_CAPACITY_PLAN);
  assert.deepEqual(job.tank_snapshot, OVER_CAPACITY_PLAN.tank_snapshot);
  assert.deepEqual(job.chemical_snapshot, PCT_PLAN.chemical_snapshot, "the rate is unchanged");
  assert.deepEqual(job.calculation_snapshot, PCT_PLAN.calculation_snapshot, "water and product are unchanged");
  assert.equal(job.calculation_snapshot.tank_volume_l, 200, "planned water per batch is not resized to fit the tank");

  const list = await call("GET", "/pest/todos?status=active", undefined, VIEWER);
  const reopened = list.body.find((j: { id: string }) => j.id === job.id);
  assert.deepEqual(reopened.tank_snapshot, OVER_CAPACITY_PLAN.tank_snapshot);
  assert.deepEqual(reopened.calculation_snapshot, PCT_PLAN.calculation_snapshot);
});

test("finishing a % v/v job with no mixes recorded deducts its planned product, in the product's inventory unit", async () => {
  const before = await inventoryOf(CHEM);
  const job = await createJob(PCT_PLAN);
  const done = await call("POST", `/pest/todos/${job.id}/complete`, {});
  assert.equal(done.status, 200, JSON.stringify(done.body));
  // 4,992.03 ml of a product stocked in L: 4.99203 L, not 4,992 L and not grams.
  assert.ok(Math.abs(await inventoryOf(CHEM) - (before - 4.992027908427582)) < 1e-9);
});
