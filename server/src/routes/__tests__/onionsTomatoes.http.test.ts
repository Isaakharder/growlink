// Onions and Tomatoes, and pounds (migration 0167), end to end over HTTP:
// both crops are in the catalog, off for every organization, kg by default,
// and can be recorded in kg, lb or pcs. Each is enabled on its own in
// Setup → Products, where its default unit is chosen. Manual Entry uses that
// unit: kg as before; pounds converted to kg when saved (the row remembers it
// was entered in lb, so it is edited in lb); pieces as whole counts in
// yield_piece_entries, kept out of weight totals. Changing the default unit
// never changes a recorded harvest. The real products, varieties,
// yield-sizes and yield-entries routers and permission middleware run on
// PGlite with migrations 0148-0153, 0161 and 0167 applied verbatim. No
// server, Docker, network or credentials.
// Run: node --require tsx/cjs --test src/routes/__tests__/onionsTomatoes.http.test.ts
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
      ('${YIELD_EDITOR}', '${ORG}', 'member', '{"yield:edit": true}');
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

type Crop = "onion" | "tomato";
const NAMES: Record<Crop, string> = { onion: "Onions", tomato: "Tomatoes" };
const KG_PER_LB = 0.45359237;

const cropVariety = (name: string, product_code: Crop, extra: Record<string, unknown> = {}) => ({
  name, area_m2: 500, case_kg: 10, planting_date: "2026-02-01", pull_out_date: null, status: "active", product_code, ...extra
});

async function createVariety(body: Record<string, unknown>) {
  const res = await call("/varieties", { body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body as { id: string; color: string | null; product_code: string };
}

const setDefaultUnit = (code: string, unit: string, org = ORG) =>
  call(`/products/${code}`, { method: "PATCH", org, body: { default_unit_code: unit } });

async function enableCrop(code: Crop, unit?: string, org = ORG) {
  const res = await call(`/products/${code}/enable`, { org, body: unit ? { unit_code: unit } : {} });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

const week = (w: number) => ({ year: 2026, week: w, packed_date: "2026-07-22", average_fruit_weight_g: null });

const catalogRows = async () =>
  (await db.query("select code, name, tracks_colour, tracks_sizes, pack_crop_type, default_unit_code, enabled_for_new_organizations from catalog_products order by code")).rows;
const unitRows = async () => (await db.query("select product_code, unit_code from catalog_product_units order by product_code, unit_code")).rows;
const orgProducts = async () =>
  (await db.query("select organization_id, product_code, default_unit_code, status from organization_products order by organization_id, product_code")).rows;
// Every recorded harvest, weight and pieces, exactly as stored.
const harvests = async (): Promise<{ weight: any[]; breakdowns: any[]; pieces: any[] }> => ({
  weight: (await db.query("select * from yield_entries order by organization_id, variety_id, year, week")).rows,
  breakdowns: (await db.query("select yield_entry_id, packed_date, size_kg, total_kg from yield_entry_daily_breakdown order by yield_entry_id, created_at")).rows,
  pieces: (await db.query("select * from yield_piece_entries order by organization_id, variety_id, year, week")).rows
});
const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} should be ${expected}`);

test("0167 adds Onions and Tomatoes (kg default; kg, lb, pcs; enabled for no organization) and Pounds, and changes nothing else; it re-runs cleanly", async () => {
  await resetDatabase({ apply0167: false });
  const [catalogBefore, unitsBefore, orgBefore, historyBefore] = [await catalogRows(), await unitRows(), await orgProducts(), await harvests()];

  await db.exec(m0167);
  const crop = (code: Crop) => ({
    code, name: NAMES[code], tracks_colour: false, tracks_sizes: false,
    pack_crop_type: null, default_unit_code: "kg", enabled_for_new_organizations: false
  });
  assert.deepEqual(await catalogRows(), [...catalogBefore, crop("onion"), crop("tomato")].sort((a: any, b: any) => a.code.localeCompare(b.code)));
  assert.deepEqual(
    (await unitRows()).filter((r: any) => r.product_code === "onion" || r.product_code === "tomato"),
    ["onion", "tomato"].flatMap((p) => ["kg", "lb", "pcs"].map((u) => ({ product_code: p, unit_code: u })))
  );
  // Bell Peppers, Cucumbers and Pencil Peppers keep their units: no lb.
  assert.deepEqual((await unitRows()).filter((r: any) => r.product_code !== "onion" && r.product_code !== "tomato"), unitsBefore);
  assert.deepEqual(
    (await db.query("select code, name, dimension, kg_per_unit::text from measurement_units where code = 'lb'")).rows,
    [{ code: "lb", name: "Pounds", dimension: "weight", kg_per_unit: "0.45359237" }]
  );
  // Off for every organization; recorded harvests read as kg, unchanged.
  assert.deepEqual(await orgProducts(), orgBefore);
  const after = await harvests();
  assert.deepEqual(after.weight.map((r: any) => r.entry_unit_code), historyBefore.weight.map(() => "kg"));
  assert.deepEqual(after.weight.map(({ entry_unit_code, ...rest }: any) => rest), historyBefore.weight);
  assert.deepEqual([after.breakdowns, after.pieces], [historyBefore.breakdowns, historyBefore.pieces]);

  // A second run changes nothing.
  await db.exec(m0167);
  assert.equal((await catalogRows()).filter((r: any) => r.code === "onion" || r.code === "tomato").length, 2);
  assert.deepEqual(await orgProducts(), orgBefore);

  // A new organization still gets Bell Peppers only.
  await db.exec(`insert into organizations (id) values ('33333333-3333-4333-8333-333333333333')`);
  assert.deepEqual(
    (await db.query("select product_code from organization_products where organization_id = '33333333-3333-4333-8333-333333333333'")).rows,
    [{ product_code: "bell_pepper" }]
  );
});

test("0167 refuses to run before piece counts (0151)", async () => {
  db = new PGlite();
  await db.exec(`create table catalog_products (code text primary key); insert into catalog_products values ('bell_pepper'), ('cucumber');`);
  await assert.rejects(db.exec(m0167), /0167 aborted: migration 0151/);
  await resetDatabase();
});

test("Setup → Products: Onions and Tomatoes are offered off, in kg, with kg/lb/pcs; each is enabled on its own, per organization", async () => {
  const products = (await call("/products")).body;
  assert.deepEqual(products.products.map((p: any) => p.code), ["bell_pepper"]);
  const offered = (code: string) => products.available.find((p: any) => p.code === code);
  for (const code of ["onion", "tomato"] as Crop[]) {
    assert.deepEqual(
      [offered(code).name, offered(code).defaultUnit, offered(code).supportedUnits],
      [NAMES[code], { code: "kg", name: "Kilograms", dimension: "weight" }, [
        { code: "kg", name: "Kilograms", dimension: "weight" },
        { code: "lb", name: "Pounds", dimension: "weight" },
        { code: "pcs", name: "Pieces", dimension: "count" }
      ]]
    );
  }
  // Nothing can be created for a crop that is off.
  assert.deepEqual(await call("/varieties", { body: cropVariety("Red Baron", "onion") }), {
    status: 400, body: { message: "product_code must be an active product enabled for your organization" }
  });
  assert.equal((await call("/products/onion/enable", { user: SETUP_VIEWER, body: {} })).status, 403);
  assert.equal((await call("/products/onion/enable", { user: YIELD_EDITOR, body: {} })).status, 403);
  assert.deepEqual(await call("/products/onion/enable", { body: { unit_code: "oz" } }), {
    status: 400, body: { message: "Onions can't be recorded in oz." }
  });

  // Onions alone, with the catalog default (kg).
  const onionOn = await enableCrop("onion");
  assert.deepEqual(onionOn.products.map((p: any) => [p.code, p.status, p.defaultUnit.code, p.tracksColour, p.tracksSizes]), [
    ["bell_pepper", "active", "kg", true, true],
    ["onion", "active", "kg", false, false]
  ]);
  assert.ok(onionOn.available.some((p: any) => p.code === "tomato"));

  // Tomatoes on its own, choosing pounds when enabling.
  const tomatoOn = await enableCrop("tomato", "lb");
  assert.deepEqual(tomatoOn.products.map((p: any) => [p.code, p.defaultUnit.code]), [["bell_pepper", "kg"], ["onion", "kg"], ["tomato", "lb"]]);
  assert.deepEqual((await call("/yield-entry-options")).body.products.map((p: any) => [p.code, p.defaultUnitCode]), [
    ["bell_pepper", "kg"], ["onion", "kg"], ["tomato", "lb"]
  ]);
  // Bell Peppers can't take pounds; the other organization is untouched.
  assert.deepEqual(await setDefaultUnit("bell_pepper", "lb"), { status: 400, body: { message: "Bell Peppers can't be recorded in Pounds (lb)." } });
  assert.deepEqual((await call("/products", { org: PEPPER_ONLY_ORG })).body.products.map((p: any) => p.code), ["bell_pepper"]);

  // A variety of each has no colour.
  const onion = await createVariety(cropVariety("Red Baron", "onion"));
  const tomato = await createVariety(cropVariety("Merlice", "tomato"));
  assert.deepEqual([onion.color, tomato.color], [null, null]);
});

for (const code of ["onion", "tomato"] as Crop[]) {
  test(`Manual Entry for ${NAMES[code]}: a harvest in kg, in lb (saved as kg) and in pcs (kept out of weight)`, async () => {
    await enableCrop(code);
    const variety = await createVariety(cropVariety("Grower's Pick", code));

    // kg (the default): as Cucumbers and Pencil Peppers do.
    const kg = await call("/yield-entries", { user: YIELD_EDITOR, body: { ...week(30), variety_id: variety.id, total_kg: 100 } });
    assert.equal(kg.status, 201, JSON.stringify(kg.body));
    assert.deepEqual([kg.body.total_kg, kg.body.kg_per_m2, kg.body.total_cases, kg.body.entry_unit_code], [100, 0.2, 10, "kg"]);

    // Pounds, once the default is lb: converted to kg when saved.
    assert.equal((await setDefaultUnit(code, "lb")).status, 200);
    // The old unit is refused for a new harvest…
    assert.deepEqual(await call("/yield-entries", { body: { ...week(31), variety_id: variety.id, total_kg: 5 } }), {
      status: 400, body: { message: `New ${NAMES[code]} harvests are recorded in Pounds (lb). Reload the page and enter it again.` }
    });
    // …and pounds are never sent in the kg fields.
    assert.deepEqual(await call("/yield-entries", { body: { ...week(31), variety_id: variety.id, unit_code: "lb", total_kg: 5 } }), {
      status: 400, body: { message: "A harvest entered in pounds is sent as total_lb, size_lb and unsized_lb, not kg" }
    });
    const lb = await call("/yield-entries", { body: { ...week(31), variety_id: variety.id, unit_code: "lb", total_lb: 220 } });
    assert.equal(lb.status, 201, JSON.stringify(lb.body));
    close(lb.body.total_kg, 220 * KG_PER_LB); // 99.7903214 kg
    close(lb.body.kg_per_m2, (220 * KG_PER_LB) / 500);
    close(lb.body.total_cases, (220 * KG_PER_LB) / 10);
    assert.equal(lb.body.entry_unit_code, "lb");
    const lbBreakdown = (await db.query<{ total_kg: number }>("select total_kg from yield_entry_daily_breakdown where yield_entry_id = $1", [lb.body.id])).rows;
    close(lbBreakdown[0].total_kg, 220 * KG_PER_LB);
    // A second pound harvest in the same week adds its kg to the week.
    const lbMore = await call("/yield-entries", { body: { ...week(31), variety_id: variety.id, unit_code: "lb", total_lb: 10.5 } });
    assert.equal(lbMore.status, 200, JSON.stringify(lbMore.body));
    close(lbMore.body.total_kg, 230.5 * KG_PER_LB);
    // Pounds by size, from the crop's own sizes: each size converted, total their sum.
    const small = (await call("/yield-sizes", { body: { name: "Small", sort_order: 1, status: "active", product_code: code } })).body.id as string;
    const large = (await call("/yield-sizes", { body: { name: "Large", sort_order: 2, status: "active", product_code: code } })).body.id as string;
    const sized = await call("/yield-entries", { body: { ...week(32), variety_id: variety.id, unit_code: "lb", size_lb: { [small]: 30, [large]: 70 } } });
    assert.equal(sized.status, 201, JSON.stringify(sized.body));
    close(sized.body.size_kg[small], 30 * KG_PER_LB);
    close(sized.body.size_kg[large], 70 * KG_PER_LB);
    close(sized.body.total_kg, 100 * KG_PER_LB);
    assert.deepEqual(await call("/yield-entries", { body: { ...week(33), variety_id: variety.id, unit_code: "lb", total_lb: -1 } }), {
      status: 400, body: { message: "total_lb must be 0 or greater" }
    });

    // Pieces, once the default is pcs: whole counts, stored apart from weight.
    assert.equal((await setDefaultUnit(code, "pcs")).status, 200);
    for (const bad of [12.5, -1, "lots"]) {
      assert.deepEqual(await call("/yield-entries", { body: { ...week(33), variety_id: variety.id, unit_code: "pcs", total_pieces: bad } }), {
        status: 400, body: { message: "total_pieces must be a whole number of 0 or more" }
      });
    }
    assert.deepEqual(await call("/yield-entries", { body: { ...week(33), variety_id: variety.id, unit_code: "pcs", total_lb: 5 } }), {
      status: 400, body: { message: "total_lb, size_lb and unsized_lb are sent only with unit_code lb" }
    });
    const pcs = await call("/yield-entries", { body: { ...week(33), variety_id: variety.id, unit_code: "pcs", total_pieces: 1200 } });
    assert.equal(pcs.status, 201, JSON.stringify(pcs.body));
    assert.deepEqual([pcs.body.unit_code, pcs.body.total_pieces, Number(pcs.body.pieces_per_m2)], ["pcs", 1200, 2.4]);

    // Weight reports read kg only: the pound harvests as kg, the count left out.
    const weightOnly = (await call("/yield-entries?year=2026")).body.filter((e: any) => e.variety_id === variety.id);
    assert.deepEqual(weightOnly.map((e: any) => [e.week, e.unit_code, e.entry_unit_code]).sort(), [
      [30, "kg", "kg"], [31, "kg", "lb"], [32, "kg", "lb"]
    ]);
    close(weightOnly.reduce((sum: number, e: any) => sum + e.total_kg, 0), 100 + 330.5 * KG_PER_LB);
    const weekly = (await call("/yield-entries/weekly-by-variety?year=2026")).body;
    assert.equal("pieceEntries" in weekly, false);
    close(
      weekly.entries.filter((e: any) => e.variety_id === variety.id).reduce((sum: number, e: any) => sum + e.total_kg, 0),
      100 + 330.5 * KG_PER_LB
    );
    const withPieces = (await call("/yield-entries/weekly-by-variety?units=all&year=2026")).body;
    assert.deepEqual(withPieces.pieceEntries, [{ variety_id: variety.id, week: 33, total_pieces: 1200 }]);
    const summary = (await call("/yield-analytics/summary")).body;
    close(summary.rows.filter((r: any) => r.variety_id === variety.id).reduce((sum: number, r: any) => sum + r.total_kg, 0), 100 + 330.5 * KG_PER_LB);
  });
}

test("switching the default unit never changes a recorded harvest; each is edited in the unit it was recorded in", async () => {
  await enableCrop("onion");
  await enableCrop("tomato", "lb");
  const onion = await createVariety(cropVariety("Red Baron", "onion"));
  const tomato = await createVariety(cropVariety("Merlice", "tomato"));

  assert.equal((await call("/yield-entries", { body: { ...week(30), variety_id: onion.id, total_kg: 80 } })).status, 201);
  const tomatoLb = await call("/yield-entries", { body: { ...week(30), variety_id: tomato.id, unit_code: "lb", total_lb: 100 } });
  assert.equal(tomatoLb.status, 201, JSON.stringify(tomatoLb.body));
  await setDefaultUnit("onion", "pcs");
  const onionPcs = await call("/yield-entries", { body: { ...week(31), variety_id: onion.id, unit_code: "pcs", total_pieces: 640 } });
  assert.equal(onionPcs.status, 201, JSON.stringify(onionPcs.body));
  const recorded = await harvests();

  // Every default, in every order, for both crops: nothing recorded moves.
  for (const [code, unit] of [
    ["onion", "lb"], ["tomato", "kg"], ["onion", "kg"], ["tomato", "pcs"], ["onion", "pcs"], ["tomato", "lb"], ["onion", "kg"], ["tomato", "kg"]
  ] as const) {
    const res = await setDefaultUnit(code, unit);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.products.find((p: any) => p.code === code).defaultUnit.code, unit);
    assert.deepEqual(await harvests(), recorded, `after ${code} → ${unit}`);
  }
  // Disabling and re-enabling a crop keeps them too.
  await call(`/varieties/${tomato.id}`, { method: "PUT", body: cropVariety("Merlice", "tomato", { status: "inactive" }) });
  assert.equal((await call("/products/tomato/disable", { body: {} })).status, 200);
  await enableCrop("tomato", "pcs");
  assert.deepEqual(await harvests(), recorded);

  // Both defaults are kg now. The pound harvest is still listed as entered in lb…
  const recent = (await call("/yield-entries/recent?units=all&limit=10")).body.entries;
  const listed = (id: string) => recent.find((e: any) => e.id === id);
  assert.equal(listed(tomatoLb.body.id).entry_unit_code, "lb");
  close(listed(tomatoLb.body.id).total_kg, 100 * KG_PER_LB);
  assert.equal(listed(onionPcs.body.id).unit_code, "pcs");

  // …and edited in lb, whatever the default is now.
  assert.deepEqual(await call(`/yield-entries/${tomatoLb.body.id}`, { method: "PUT", body: { ...week(30), variety_id: tomato.id, unit_code: "kg", total_kg: 50 } }), {
    status: 400, body: { message: "This harvest was recorded in Pounds (lb) and is edited in Pounds (lb)." }
  });
  const editedLb = await call(`/yield-entries/${tomatoLb.body.id}`, { method: "PUT", body: { ...week(30), variety_id: tomato.id, unit_code: "lb", total_lb: 120 } });
  assert.equal(editedLb.status, 200, JSON.stringify(editedLb.body));
  close(editedLb.body.total_kg, 120 * KG_PER_LB);
  assert.equal(editedLb.body.entry_unit_code, "lb");
  // A piece count stays pieces; a kg harvest stays kg.
  assert.deepEqual(await call(`/yield-entries/${onionPcs.body.id}`, { method: "PUT", body: { ...week(31), variety_id: onion.id, unit_code: "lb", total_lb: 5 } }), {
    status: 400, body: { message: "This harvest was recorded in Pieces (pcs) and is edited in Pieces (pcs)." }
  });
  const onionKg = recorded.weight.find((r: any) => r.variety_id === onion.id);
  assert.deepEqual(await call(`/yield-entries/${onionKg.id}`, { method: "PUT", body: { ...week(30), variety_id: onion.id, unit_code: "lb", total_lb: 5 } }), {
    status: 400, body: { message: "This harvest was recorded in Kilograms (kg) and is edited in Kilograms (kg)." }
  });
});

test("a pound harvest added to a week already recorded in kg adds its kg; the week keeps its unit", async () => {
  await enableCrop("onion");
  const onion = await createVariety(cropVariety("Red Baron", "onion"));
  const first = await call("/yield-entries", { body: { ...week(30), variety_id: onion.id, total_kg: 100 } });
  await setDefaultUnit("onion", "lb");
  const added = await call("/yield-entries", { body: { ...week(30), variety_id: onion.id, unit_code: "lb", total_lb: 100 } });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.equal(added.body.id, first.body.id);
  close(added.body.total_kg, 100 + 100 * KG_PER_LB);
  assert.equal(added.body.entry_unit_code, "kg");
});

test("the database refuses a harvest marked as pounds for a crop without pounds, or a unit that isn't a weight", async () => {
  await enableCrop("onion");
  const onion = await createVariety(cropVariety("Red Baron", "onion"));
  await assert.rejects(
    db.query(`insert into yield_entries (organization_id, variety_id, year, week, total_kg, entry_unit_code) values ('${ORG}', '${RED}', 2026, 40, 5, 'lb')`),
    /Bell Peppers can't be recorded in Pounds/
  );
  await assert.rejects(
    db.query(`insert into yield_entries (organization_id, variety_id, year, week, total_kg, entry_unit_code) values ('${ORG}', '${onion.id}', 2026, 40, 5, 'pcs')`),
    /yield_entries_entry_unit_code_check/
  );
  // Bell Peppers can't take pounds through the API either.
  assert.deepEqual(await call("/yield-entries", { body: { ...week(40), variety_id: RED, unit_code: "lb", size_lb: { [LG]: 5 } } }), {
    status: 400, body: { message: "New Bell Peppers harvests are recorded in Kilograms (kg). Reload the page and enter it again." }
  });
});
