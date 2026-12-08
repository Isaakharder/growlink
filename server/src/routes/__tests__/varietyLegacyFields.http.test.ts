// Varieties keeps only reusable details in its form (crop, name, case weight,
// colour, status). Area and the variety-level dates are legacy: reports still
// read area_m2, so an edit that leaves them out must keep what is stored, and
// a new variety without them gets area 0 and no dates. The real varieties
// router runs on PGlite with 0148-0150 applied, every query as service_role.
// Run: node --require tsx/cjs --test src/routes/__tests__/varietyLegacyFields.http.test.ts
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
const LEGACY = "b0000000-0000-4000-8000-000000000001"; // Cadalora: 1,234.5 m², planted 2026-01-10, out 2026-11-30
const migration = (name: string) => readFileSync(path.resolve(__dirname, "../../../../supabase/migrations", name), "utf8");

let db: PGlite;
let server: Server;
let baseUrl: string;

async function resetDatabase() {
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
    insert into varieties (id, name, area_m2, case_kg, planting_date, pull_out_date, color, organization_id)
      values ('${LEGACY}', 'Cadalora', 1234.5, 5, '2026-01-10', '2026-11-30', 'red', '${ORG}');
    create table yield_entries (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      variety_id uuid not null references varieties(id), size_kg jsonb not null default '{}');
    create table daily_yield_samples (id uuid primary key default gen_random_uuid(), variety_id uuid not null references varieties(id));
    create table waste_imports (id uuid primary key default gen_random_uuid(), variety_id uuid);
  `);
  for (const name of ["0148_product_catalog.sql", "0149_cucumber_product.sql", "0150_varieties_product_required.sql"]) await db.exec(migration(name));
  await db.exec(`grant select, insert, update, delete on all tables in schema public to service_role;`);
}

before(async () => {
  await resetDatabase();
  const client = new Proxy({}, { get: (_t, prop) => (createPgliteSupabase(db, { role: "service_role" }) as unknown as Record<string | symbol, unknown>)[prop] });
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { varietiesRouter } = require("../varieties") as typeof import("../varieties");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = OWNER;
    req.organizationId = ORG;
    next();
  });
  app.use("/api", varietiesRouter);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server?.close());
beforeEach(async () => {
  await resetDatabase();
});

async function call(pathname: string, method: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api${pathname}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const stored = async (id: string) =>
  (await db.query<Record<string, unknown>>(`select name, area_m2, case_kg, planting_date::text, pull_out_date::text, color, status from varieties where id = '${id}'`)).rows[0];

// What the Varieties form sends now: no area, no dates.
const formEdit = { name: "Cadalora XL", case_kg: 5.5, status: "active", color: "orange", product_code: "bell_pepper" };

test("editing a variety from the form keeps its stored area and dates", async () => {
  const res = await call(`/varieties/${LEGACY}`, "PUT", formEdit);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(await stored(LEGACY), {
    name: "Cadalora XL", area_m2: 1234.5, case_kg: 5.5, planting_date: "2026-01-10", pull_out_date: "2026-11-30", color: "orange", status: "active"
  });
});

test("editing only the status keeps area and dates too", async () => {
  const res = await call(`/varieties/${LEGACY}`, "PUT", { name: "Cadalora", case_kg: 5, status: "inactive", color: "red" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const row = await stored(LEGACY);
  assert.equal(row.area_m2, 1234.5);
  assert.equal(row.planting_date, "2026-01-10");
  assert.equal(row.pull_out_date, "2026-11-30");
  assert.equal(row.status, "inactive");
});

test("an older client that still sends the legacy fields can still set them; bad values are refused and nothing changes", async () => {
  const set = await call(`/varieties/${LEGACY}`, "PUT", { ...formEdit, area_m2: 900, planting_date: null });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal((await stored(LEGACY)).area_m2, 900);
  assert.equal((await stored(LEGACY)).planting_date, null);
  assert.equal((await stored(LEGACY)).pull_out_date, "2026-11-30", "a field left out is kept");

  const before = await stored(LEGACY);
  assert.equal((await call(`/varieties/${LEGACY}`, "PUT", { ...formEdit, area_m2: -1 })).status, 400);
  assert.equal((await call(`/varieties/${LEGACY}`, "PUT", { ...formEdit, pull_out_date: "Dec 18" })).status, 400);
  assert.deepEqual(await stored(LEGACY), before);
});

test("a new variety from the form gets area 0 and no dates", async () => {
  const res = await call("/varieties", "POST", { name: "Pietro", case_kg: 4.5, status: "active", color: "red", product_code: "bell_pepper" });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const row = await stored(res.body.id);
  assert.equal(row.area_m2, 0);
  assert.equal(row.planting_date, null);
  assert.equal(row.pull_out_date, null);
  assert.equal(row.case_kg, 4.5);
});
