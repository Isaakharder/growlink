// Yield Logging (mobile website) saves through the same /api/yield-entries
// as desktop Enter Kg Manually, so the server holds it to the same keys:
// reading the form's options, the week check and recent entries needs
// yield:view or yield:edit; saving or editing a harvest needs yield:edit.
// A member with only mobile Daily Yield sampling (mobile:daily_yield) can do
// none of it, and nothing they send is written. The real routers and
// permission middleware run on PGlite. No server, network or credentials.
// Run: node --require tsx/cjs --test src/routes/__tests__/mobileYieldLogging.http.test.ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { readFileSync } from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const ORG = "11111111-1111-4111-8111-111111111111"; // Bell Peppers; Onions and Tomatoes once enabled
const PEPPER_ONLY_ORG = "22222222-2222-4222-8222-222222222222"; // never enables anything
const OWNER = "aaaaaaaa-0000-4000-8000-00000000000a";
const SETUP_VIEWER = "aaaaaaaa-0000-4000-8000-00000000000b";
const YIELD_EDITOR = "aaaaaaaa-0000-4000-8000-00000000000c";
const DAILY_ONLY = "aaaaaaaa-0000-4000-8000-00000000000d"; // Daily Yield sampling on mobile, nothing else
const YIELD_VIEWER = "aaaaaaaa-0000-4000-8000-00000000000e";

const RED = "b0000000-0000-4000-8000-000000000001"; // Cadalora, red Bell Pepper, 1000 m², 5 kg cases
const OTHER_RED = "b0000000-0000-4000-8000-000000000003"; // the pepper-only organization's
const LG = "c0000000-0000-4000-8000-000000000001"; // Bell Pepper sizes
const XL = "c0000000-0000-4000-8000-000000000002";

const migration = (name: string) => readFileSync(path.resolve(__dirname, "../../../../supabase/migrations", name), "utf8");
const THROUGH_0153 = [
  "0148_product_catalog.sql",
  "0149_cucumber_product.sql",
  "0150_varieties_product_required.sql",
  "0151_cucumber_pieces.sql",
  "0152_crop_yield_sizes.sql",
  "0153_yield_sizes_product_required.sql"
].map(migration);
const m0161 = migration("0161_pencil_pepper_product.sql");
const m0167 = migration("0167_onion_tomato_products.sql");

let db: PGlite;
let server: Server;
let baseUrl: string;

async function resetDatabase({ apply0167 = true }: { apply0167?: boolean } = {}) {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table organizations (id uuid primary key, name text not null default '');
    insert into organizations (id) values ('${ORG}'), ('${PEPPER_ONLY_ORG}');
    create table memberships (user_id uuid, organization_id uuid, role text, permissions jsonb);
    insert into memberships values
      ('${OWNER}', '${ORG}', 'owner', '{}'), ('${OWNER}', '${PEPPER_ONLY_ORG}', 'owner', '{}'),
      ('${SETUP_VIEWER}', '${ORG}', 'member', '{"greenhouse_setup:view": true}'),
      ('${YIELD_EDITOR}', '${ORG}', 'member', '{"yield:edit": true}'),
      ('${DAILY_ONLY}', '${ORG}', 'member', '{"mobile:access": true, "mobile:daily_yield": true}'),
      ('${YIELD_VIEWER}', '${ORG}', 'member', '{"mobile:access": true, "yield:view": true}');
    create table varieties (
      id uuid primary key default gen_random_uuid(), name text not null,
      area_m2 double precision not null default 0, case_kg double precision not null default 0,
      planting_date date, pull_out_date date,
      status text not null default 'active' check (status in ('active', 'inactive')),
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      color text not null default 'red' check (color in ('red', 'orange', 'yellow', 'green')),
      organization_id uuid not null references organizations(id),
      constraint varieties_org_name_key unique (organization_id, name));
    insert into varieties (id, name, area_m2, case_kg, status, color, organization_id) values
      ('${RED}', 'Cadalora', 1000, 5, 'active', 'red', '${ORG}'),
      ('${OTHER_RED}', 'Foxtrot', 999, 5, 'active', 'red', '${PEPPER_ONLY_ORG}');
    create table yield_sizes (id uuid primary key default gen_random_uuid(), organization_id uuid not null, name text not null,
      sort_order int not null default 0 check (sort_order >= 0),
      status text not null default 'active' check (status in ('active', 'inactive')),
      created_at timestamptz default now(), updated_at timestamptz default now(),
      constraint yield_sizes_org_name_key unique (organization_id, name));
    alter table yield_sizes enable row level security;
    insert into yield_sizes (id, organization_id, name, sort_order, status) values
      ('${LG}', '${ORG}', 'LG', 1, 'active'), ('${XL}', '${ORG}', 'XL', 2, 'active');
    create table yield_entries (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      variety_id uuid not null references varieties(id), year int not null, week int not null, size_kg jsonb not null default '{}',
      total_kg double precision not null default 0, average_fruit_weight_g double precision, kg_per_m2 double precision not null default 0,
      total_cases double precision not null default 0, packed_date text, last_write_source text,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      unique (organization_id, variety_id, year, week));
    create table yield_entry_daily_breakdown (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      yield_entry_id uuid not null references yield_entries(id) on delete cascade, packed_date text, size_kg jsonb not null default '{}',
      total_kg double precision not null default 0, average_fruit_weight_g double precision,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    create table daily_yield_samples (id uuid primary key default gen_random_uuid(), variety_id uuid not null references varieties(id));
    create table waste_imports (id uuid primary key default gen_random_uuid(), variety_id uuid);
    create table flowmaster_size_rules (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      raw_label text not null, action text not null, target_size_id uuid, distribute_size_ids uuid[] not null default '{}');

    -- Bell Pepper history, written before Pencil Peppers existed.
    insert into yield_entries (organization_id, variety_id, year, week, size_kg, total_kg, kg_per_m2, total_cases) values
      ('${ORG}', '${RED}', 2026, 30, '{"${LG}": 60, "${XL}": 40}', 100, 0.1, 20),
      ('${PEPPER_ONLY_ORG}', '${OTHER_RED}', 2026, 30, '{}', 999, 1, 199.8);
  `);
  for (const sql of THROUGH_0153) await db.exec(sql);
  await db.exec(m0161);
  if (apply0167) await db.exec(m0167);
}

// The shim cannot run PostgREST resource embedding; `varieties(...)` on
// yield_entries becomes the same many-to-one row through a subquery.
function withVarietyEmbeds(client: ReturnType<typeof createPgliteSupabase>) {
  return {
    ...client,
    from(table: string) {
      const builder = client.from(table);
      const select = builder.select.bind(builder);
      builder.select = (cols = "*", options?: { count?: string }) =>
        select(
          cols
            .replace(
              /varieties\(([^)]*)\)/,
              (_m, inner: string) =>
                `(select row_to_json(e) from (select ${inner} from public.varieties v where v.id = ${table}.variety_id) e) as varieties`
            )
            .replace(
              /yield_entry_daily_breakdown\(([^)]*)\)/,
              (_m, inner: string) =>
                `(select coalesce(json_agg(b), '[]') from (select ${inner} from public.yield_entry_daily_breakdown d where d.yield_entry_id = ${table}.id) b) as yield_entry_daily_breakdown`
            ),
          options
        );
      return builder;
    }
  };
}

before(async () => {
  await resetDatabase();
  const client = new Proxy({}, { get: (_t, prop) => (withVarietyEmbeds(createPgliteSupabase(db)) as Record<string | symbol, unknown>)[prop] });
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { productsRouter } = require("../products") as typeof import("../products");
  const { varietiesRouter } = require("../varieties") as typeof import("../varieties");
  const { yieldEntriesRouter } = require("../yieldEntries") as typeof import("../yieldEntries");
  const { yieldSizesRouter } = require("../yieldSizes") as typeof import("../yieldSizes");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = String(req.headers["x-test-user"] ?? OWNER);
    req.organizationId = String(req.headers["x-test-org"] ?? ORG);
    next();
  });
  app.use("/api", productsRouter);
  app.use("/api", varietiesRouter);
  app.use("/api", yieldEntriesRouter);
  app.use("/api", yieldSizesRouter);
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


async function enableOnionsInPounds() {
  assert.equal((await call("/products/onion/enable", { body: { unit_code: "lb" } })).status, 200);
  const variety = await call("/varieties", {
    body: { name: "Red Baron", area_m2: 500, case_kg: 10, planting_date: null, pull_out_date: null, status: "active", product_code: "onion" }
  });
  assert.equal(variety.status, 201, JSON.stringify(variety.body));
  return variety.body.id as string;
}
const harvest = (variety_id: string, week: number, extra: Record<string, unknown> = {}) => ({
  variety_id, year: 2026, week, packed_date: "2026-08-12", average_fruit_weight_g: null, size_kg: { [LG]: 10 }, ...extra
});
const rowCount = async () => Number((await db.query<{ n: string }>("select count(*)::text as n from yield_entries")).rows[0].n);

const READS = ["/yield-entry-options", "/yield-entries?year=2026&week=33&units=all", "/yield-entries/recent?limit=10&units=all"];

test("a Daily Yield sampler (mobile:daily_yield only) can't read the entry form or save a harvest", async () => {
  const onion = await enableOnionsInPounds();
  const before = await rowCount();
  for (const path of READS) assert.equal((await call(path, { user: DAILY_ONLY })).status, 403, path);
  assert.equal((await call("/yield-entries", { user: DAILY_ONLY, body: harvest(RED, 33) })).status, 403);
  assert.equal((await call("/yield-entries", { user: DAILY_ONLY, body: harvest(onion, 33, { size_kg: undefined, unit_code: "lb", total_lb: 10 }) })).status, 403);
  const existing = (await db.query<{ id: string }>("select id from yield_entries limit 1")).rows[0].id;
  assert.equal((await call(`/yield-entries/${existing}`, { user: DAILY_ONLY, method: "PUT", body: harvest(RED, 30) })).status, 403);
  assert.equal(await rowCount(), before);
});

test("a yield viewer (yield:view) can read the form but not save or edit", async () => {
  await enableOnionsInPounds();
  const before = await rowCount();
  for (const path of READS) assert.equal((await call(path, { user: YIELD_VIEWER })).status, 200, path);
  assert.equal((await call("/yield-entries", { user: YIELD_VIEWER, body: harvest(RED, 33) })).status, 403);
  const existing = (await db.query<{ id: string }>("select id from yield_entries limit 1")).rows[0].id;
  assert.equal((await call(`/yield-entries/${existing}`, { user: YIELD_VIEWER, method: "PUT", body: harvest(RED, 30) })).status, 403);
  assert.equal(await rowCount(), before);
});

test("a yield editor (yield:edit, no mobile keys) reads, saves in the crop's unit, and edits", async () => {
  const onion = await enableOnionsInPounds();
  for (const path of READS) assert.equal((await call(path, { user: YIELD_EDITOR })).status, 200, path);
  const created = await call("/yield-entries", {
    user: YIELD_EDITOR, body: harvest(onion, 33, { size_kg: undefined, unit_code: "lb", total_lb: 100 })
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.entry_unit_code, "lb");
  const edited = await call(`/yield-entries/${created.body.id}`, {
    user: YIELD_EDITOR, method: "PUT", body: harvest(onion, 33, { size_kg: undefined, unit_code: "lb", total_lb: 120 })
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.ok(Math.abs(edited.body.total_kg - 120 * 0.45359237) < 1e-9);
});
