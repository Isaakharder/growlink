// Migration 0171 and the Pest Inventory fixes, on PGlite with the real Pest
// Control migrations (0028–0126) and production's default privileges:
//   - before 0171 a signed-in member could write their organization's Pest
//     Control tables directly (bypassing pest:* checks); after it they can
//     only read them, anon can do nothing, and the server keeps full access;
//   - the app's own chemical flows still work through the server;
//   - the re-entry interval (REI) is saved instead of silently discarded;
//   - inventory units match whatever case or spelling was typed.
// No server, Docker or network.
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

// Jobs, chemicals and equipment: customers keep SELECT only.
const TABLES = [
  "pest_sprayers",
  "pest_sprayer_calibrations",
  "pest_tanks",
  "pest_chemicals",
  "pest_control_todos",
  "pest_control_records",
  "pest_bogaerts_robots",
  "pest_bogaerts_nozzle_types"
];
// Mix tables (0158/0159): customers keep SELECT only.
const MIX_TABLES = ["pest_job_mixes", "pest_job_mix_revisions"];
// Pest Calibration: server only.
const CALIBRATION_TABLES = [
  "pest_calibration_devices",
  "pest_calibration_tasks",
  "pest_calibration_templates",
  "pest_calibration_template_fields",
  "pest_calibration_records",
  "pest_calibration_record_answers",
  "pest_calibration_record_repeating_rows",
  "pest_calibration_record_repeating_answers"
];
const migration = (name: string) => readFileSync(path.resolve(__dirname, "../../../../supabase/migrations", name), "utf8");

let db: PGlite;
let server: Server;
let baseUrl: string;

// Every table privilege the database knows (MAINTAIN exists from Postgres 17).
let PRIVS = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];

async function privileges(role: string, tables = TABLES) {
  const out: Record<string, string> = {};
  for (const t of tables) {
    const { rows } = await db.query<{ p: string | null }>(
      `select string_agg(p, ',' order by p) p from unnest($3::text[]) p
        where has_table_privilege($1, ('public.' || $2)::regclass, p)`,
      [role, t, PRIVS]
    );
    out[t] = rows[0].p ?? "";
  }
  return out;
}

const every = (value: string, tables = TABLES) => Object.fromEntries(tables.map((t) => [t, value]));
const ALL_BEFORE = () => [...PRIVS].sort().join(",");

async function asAuthenticated<T>(sql: string): Promise<T[]> {
  await db.exec("set role authenticated");
  try {
    return (await db.query<T>(sql)).rows;
  } finally {
    await db.exec("reset role");
  }
}

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table organizations (id uuid primary key, name text not null default '');
    insert into organizations (id, name) values ('${ORG}', 'Test Farm'), ('${OTHER_ORG}', 'Other');
    create table memberships (user_id uuid, organization_id uuid, role text, permissions jsonb);
    insert into memberships values ('${OWNER}', '${ORG}', 'owner', '{}');
    -- Membership is all the old policies checked; every test user is a member.
    create function public.is_org_member(org uuid) returns boolean language sql as $$ select true $$;
    grant select on table organizations, memberships to service_role;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    -- Production's default privileges for new tables in public.
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  `);
  for (const name of [
    "0028_pest_sprayers.sql", "0029_pest_chemicals.sql", "0030_pest_chemicals_update.sql",
    "0031_pest_sprayers_speed_range.sql", "0032_pest_control_todos.sql", "0033_pest_todos_progress.sql",
    "0034_pest_control_records.sql", "0039_pest_sprayer_calibrations.sql", "0048_pest_todos_application_date.sql",
    "0126_pest_bogaerts_schema.sql"
  ]) await db.exec(migration(name));
  // Stand-ins for the calibration and mix tables, with production's broad
  // default privileges (the real ones only differ by having fewer grants).
  for (const t of [...MIX_TABLES, ...CALIBRATION_TABLES]) {
    await db.exec(`create table ${t} (id uuid primary key default gen_random_uuid(), organization_id uuid)`);
  }
  try {
    await db.query(`select has_table_privilege('anon', 'public.pest_tanks', 'MAINTAIN')`);
    PRIVS = [...PRIVS, "MAINTAIN"];
  } catch {
    // older Postgres: no MAINTAIN privilege
  }

  const client = createPgliteSupabase(db, { role: "service_role" });
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { pestControlRouter } = require("../pestControl") as typeof import("../pestControl");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = OWNER;
    req.organizationId = String(req.headers["x-test-org"] ?? ORG);
    next();
  });
  app.use("/api", pestControlRouter);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server?.close());

async function call(method: string, url: string, body?: unknown, org = ORG) {
  const res = await fetch(`${baseUrl}/api${url}`, {
    method,
    headers: { "content-type": "application/json", "x-test-org": org },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

test("before 0171 any signed-in member could write Pest Control tables directly", async () => {
  assert.deepEqual(await privileges("authenticated"), every(ALL_BEFORE()));
  assert.deepEqual(await privileges("anon", CALIBRATION_TABLES), every(ALL_BEFORE(), CALIBRATION_TABLES));
  const rows = await asAuthenticated<{ id: string }>(
    `insert into pest_chemicals (organization_id, name) values ('${ORG}', 'Written directly') returning id`
  );
  assert.equal(rows.length, 1);
  await db.query(`delete from pest_chemicals where id = $1`, [rows[0].id]);
});

test("after 0171: signed-in members can only read, anon has nothing (no TRUNCATE either), the server keeps its access", async () => {
  const serverBefore = await privileges("service_role", [...MIX_TABLES, ...CALIBRATION_TABLES]);
  await db.exec(migration("0171_pest_data_hardening.sql"));
  assert.deepEqual(await privileges("authenticated"), every("SELECT"));
  assert.deepEqual(await privileges("anon"), every(""));
  assert.deepEqual(await privileges("authenticated", MIX_TABLES), every("SELECT", MIX_TABLES));
  assert.deepEqual(await privileges("anon", MIX_TABLES), every("", MIX_TABLES));
  assert.deepEqual(await privileges("authenticated", CALIBRATION_TABLES), every("", CALIBRATION_TABLES));
  assert.deepEqual(await privileges("anon", CALIBRATION_TABLES), every("", CALIBRATION_TABLES));
  // The server's own privileges on calibration and mix tables are left as they were.
  assert.deepEqual(await privileges("service_role", [...MIX_TABLES, ...CALIBRATION_TABLES]), serverBefore);
  await assert.rejects(asAuthenticated(`truncate pest_calibration_records`), /permission denied/);
  await assert.rejects(asAuthenticated(`truncate pest_control_records`), /permission denied/);
  for (const [t, p] of Object.entries(await privileges("service_role"))) {
    for (const needed of ["SELECT", "INSERT", "UPDATE", "DELETE"]) assert.ok(p.split(",").includes(needed), `${t}: ${p}`);
  }

  await db.query(`insert into pest_chemicals (organization_id, name, inventory_unit) values ($1, 'Seeded', 'L')`, [ORG]);
  for (const sql of [
    `insert into pest_chemicals (organization_id, name) values ('${ORG}', 'Written directly')`,
    `update pest_chemicals set name = 'Renamed'`,
    `delete from pest_chemicals`,
    `insert into pest_control_records (organization_id, completed_at) values ('${ORG}', now())`,
    `update pest_control_todos set status = 'completed'`,
    `delete from pest_sprayers`
  ]) {
    await assert.rejects(asAuthenticated(sql), /permission denied/, sql);
  }
  const visible = await asAuthenticated<{ name: string }>(`select name from pest_chemicals`);
  assert.deepEqual(visible.map((r) => r.name), ["Seeded"]);
  await db.query(`delete from pest_chemicals`);
});

test("0171 is safe to re-run", async () => {
  await db.exec(migration("0171_pest_data_hardening.sql"));
  assert.deepEqual(await privileges("authenticated"), every("SELECT"));
  assert.deepEqual(await privileges("authenticated", CALIBRATION_TABLES), every("", CALIBRATION_TABLES));
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int n from information_schema.columns where table_name = 'pest_chemicals' and column_name = 'rei'`
  );
  assert.equal(rows[0].n, 1);
});

test("the app's chemical flows still work through the server, and REI is saved instead of discarded", async () => {
  const base = { name: "Kontos", active: true, inventory_qty: 2, inventory_unit: "L", pest_target: "Aphids", phi: "3 days" };
  const created = await call("POST", "/pest/chemicals", { ...base, rei: " 12 hours " });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.rei, "12 hours");
  const id = created.body.id as string;

  const listed = await call("GET", "/pest/chemicals");
  assert.equal(listed.status, 200);
  assert.equal(listed.body.find((c: { id: string }) => c.id === id)?.rei, "12 hours");

  const changed = await call("PUT", `/pest/chemicals/${id}`, { ...base, rei: "24 hours" });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.rei, "24 hours");

  const cleared = await call("PUT", `/pest/chemicals/${id}`, { ...base, rei: "" });
  assert.equal(cleared.body.rei, null);

  const restocked = await call("POST", `/pest/chemicals/${id}/restock`, { amount: 1.5 });
  assert.equal(restocked.status, 200, JSON.stringify(restocked.body));
  assert.equal(Number((await db.query<{ q: string }>(`select inventory_qty q from pest_chemicals where id = $1`, [id])).rows[0].q), 3.5);

  // Still organization-scoped through the server.
  const fromOther = await call("PUT", `/pest/chemicals/${id}`, { ...base, rei: "1 hour" }, OTHER_ORG);
  assert.notEqual(fromOther.status, 200);
  assert.equal((await db.query<{ rei: string | null }>(`select rei from pest_chemicals where id = $1`, [id])).rows[0].rei, null);

  // Chemicals are deactivated, never deleted (0183); the route says so.
  const removed = await call("DELETE", `/pest/chemicals/${id}`);
  assert.equal(removed.status, 409, JSON.stringify(removed.body));
  assert.equal((await db.query(`select id from pest_chemicals where id = $1`, [id])).rows.length, 1);
});

test("inventory units match whatever case or spelling was typed", async () => {
  const { normalizeInventoryUnit, toInventoryUnits } = require("../pestControl") as typeof import("../pestControl");
  for (const [typed, unit] of [
    ["ml", "ml"], ["mL", "ml"], [" ML ", "ml"], ["Millilitres", "ml"],
    ["L", "L"], ["l", "L"], ["Litres", "L"], ["liters", "L"],
    ["g", "g"], ["Grams", "g"], ["kg", "kg"], ["KG", "kg"], ["kg.", "kg"]
  ] as const) {
    assert.equal(normalizeInventoryUnit(typed), unit, typed);
  }
  assert.equal(normalizeInventoryUnit("bags"), null);
  assert.equal(toInventoryUnits(264, false, "mL"), 264);
  assert.equal(toInventoryUnits(1500, false, "Litres"), 1.5);
  assert.equal(toInventoryUnits(2500, true, "KG"), 2.5);
  // Liquid into a dry unit (or the reverse) is still a mismatch, as before.
  assert.equal(toInventoryUnits(264, false, "kg"), null);
  assert.equal(toInventoryUnits(264, true, "mL"), null);
});
