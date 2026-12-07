// Pencil Peppers (migration 0161) end to end over HTTP: the catalog row is
// off for every organization → enable it in Setup → Products → add a variety
// (no colour) and the crop's own sizes (none copied from Bell Peppers) →
// save a sized harvest and a total-only one in kg → read them back for Yield
// Analytics, kept apart from Bell Peppers and Cucumbers. Imports keep
// targeting Bell Peppers only. The real products, varieties, yield-sizes and
// yield-entries routers and permission middleware run on PGlite with
// migrations 0148-0153 and 0161 applied verbatim. No server, Docker, network
// or credentials.
// Run: node --require tsx/cjs --test src/routes/__tests__/pencilPeppers.http.test.ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { readFileSync } from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const ORG = "11111111-1111-4111-8111-111111111111"; // Bell Peppers; Cucumbers and Pencil Peppers once enabled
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

let db: PGlite;
let server: Server;
let baseUrl: string;

async function resetDatabase({ apply0161 = true }: { apply0161?: boolean } = {}) {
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
  if (apply0161) await db.exec(m0161);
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

const pencilVariety = (name: string, extra: Record<string, unknown> = {}) => ({
  name, area_m2: 500, case_kg: 4, planting_date: "2026-02-01", pull_out_date: null, status: "active",
  product_code: "pencil_pepper", ...extra
});

async function enable(code: "pencil_pepper" | "cucumber", org = ORG) {
  const res = await call(`/products/${code}/enable`, { org, body: {} });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

async function createVariety(body: Record<string, unknown>) {
  const res = await call("/varieties", { body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body as { id: string; color: string | null; product_code: string };
}

async function addSize(name: string, sort_order: number, product_code: string) {
  return call("/yield-sizes", { body: { name, sort_order, status: "active", product_code } });
}

const week = (w: number) => ({ year: 2026, week: w, packed_date: "2026-07-22", average_fruit_weight_g: null });

const catalogRows = async () =>
  (await db.query("select code, name, tracks_colour, tracks_sizes, pack_crop_type, default_unit_code, enabled_for_new_organizations from catalog_products order by code")).rows;
const unitRows = async () => (await db.query("select product_code, unit_code from catalog_product_units order by product_code, unit_code")).rows;
const orgProducts = async () =>
  (await db.query("select organization_id, product_code, default_unit_code, status from organization_products order by organization_id, product_code")).rows;
const history = async () =>
  (await db.query("select organization_id, variety_id, week, size_kg, total_kg, kg_per_m2, total_cases from yield_entries order by organization_id, week")).rows;

test("0161 adds Pencil Peppers to the catalog in kg, enabled for no organization, and changes nothing else; it re-runs cleanly", async () => {
  await resetDatabase({ apply0161: false });
  const [catalogBefore, unitsBefore, orgBefore, historyBefore, sizesBefore] = [
    await catalogRows(), await unitRows(), await orgProducts(), await history(),
    (await db.query("select * from yield_sizes order by id")).rows
  ];

  await db.exec(m0161);
  const pencil = {
    code: "pencil_pepper", name: "Pencil Peppers", tracks_colour: false, tracks_sizes: false,
    pack_crop_type: null, default_unit_code: "kg", enabled_for_new_organizations: false
  };
  assert.deepEqual(await catalogRows(), [...catalogBefore, pencil].sort((a: any, b: any) => a.code.localeCompare(b.code)));
  assert.deepEqual(await unitRows(), [...unitsBefore, { product_code: "pencil_pepper", unit_code: "kg" }].sort((a: any, b: any) =>
    (a.product_code + a.unit_code).localeCompare(b.product_code + b.unit_code)));
  // Off by default for every organization; no production row is touched.
  assert.deepEqual(await orgProducts(), orgBefore);
  assert.deepEqual(await history(), historyBefore);
  assert.deepEqual((await db.query("select * from yield_sizes order by id")).rows, sizesBefore);

  // A second run changes nothing.
  await db.exec(m0161);
  assert.equal((await catalogRows()).filter((r: any) => r.code === "pencil_pepper").length, 1);
  assert.deepEqual(await orgProducts(), orgBefore);
});

test("0161 refuses to run before the per-crop sizes (0152)", async () => {
  db = new PGlite();
  await db.exec(`create table catalog_products (code text primary key); insert into catalog_products values ('bell_pepper'), ('cucumber');
    create table yield_sizes (id uuid primary key, name text);`);
  await assert.rejects(db.exec(m0161), /0161 aborted: migration 0152/);
  await resetDatabase();
});

test("Setup → Products: Pencil Peppers is offered, off, in kg only; enabling it is per organization and needs Setup edit", async () => {
  const products = (await call("/products")).body;
  assert.deepEqual(products.products.map((p: any) => p.code), ["bell_pepper"]);
  assert.deepEqual(
    products.available.map((p: any) => [p.code, p.name, p.defaultUnit.code, p.supportedUnits.map((u: any) => u.code)]),
    [["cucumber", "Cucumbers", "kg", ["kg", "pcs"]], ["pencil_pepper", "Pencil Peppers", "kg", ["kg"]]]
  );
  // Nothing Pencil Pepper can be created while it's off.
  assert.deepEqual(await call("/varieties", { body: pencilVariety("Snackers") }), {
    status: 400, body: { message: "product_code must be an active product enabled for your organization" }
  });
  assert.deepEqual(await addSize("Long", 1, "pencil_pepper"), { status: 400, body: { message: "Pencil Peppers is not enabled for your organization." } });
  assert.deepEqual((await call("/yield-entry-options")).body.products.map((p: any) => p.code), ["bell_pepper"]);

  assert.equal((await call("/products/pencil_pepper/enable", { user: SETUP_VIEWER, body: {} })).status, 403);
  assert.equal((await call("/products/pencil_pepper/enable", { user: YIELD_EDITOR, body: {} })).status, 403);
  // kg is the only unit for the first release.
  assert.equal((await call("/products/pencil_pepper/enable", { body: { unit_code: "pcs" } })).status, 400);

  const enabled = await enable("pencil_pepper");
  assert.deepEqual(enabled.products.map((p: any) => [p.code, p.status, p.defaultUnit.code, p.tracksColour, p.tracksSizes]), [
    ["bell_pepper", "active", "kg", true, true],
    ["pencil_pepper", "active", "kg", false, false]
  ]);
  assert.deepEqual(enabled.available.map((p: any) => p.code), ["cucumber"]);
  // The other organization is untouched.
  assert.deepEqual((await call("/products", { org: PEPPER_ONLY_ORG })).body.products.map((p: any) => p.code), ["bell_pepper"]);
});

test("Varieties: a Pencil Pepper variety has no colour and its crop starts with no sizes (Bell Pepper sizes aren't copied)", async () => {
  await enable("pencil_pepper");

  const snackers = await createVariety(pencilVariety("Snackers"));
  assert.deepEqual([snackers.product_code, snackers.color], ["pencil_pepper", null]);
  assert.deepEqual(await call("/varieties", { body: pencilVariety("Painted", { color: "red" }) }), {
    status: 400, body: { message: "Pencil Peppers varieties have no colour" }
  });
  await assert.rejects(db.query(`update varieties set color = 'red' where id = '${snackers.id}'`), /Pencil Peppers variety has no colour/);

  // Its size list is empty until the organization adds its own.
  assert.deepEqual((await call("/yield-sizes?product_code=pencil_pepper")).body, []);
  const long = await addSize("Long", 1, "pencil_pepper");
  assert.equal(long.status, 201, JSON.stringify(long.body));
  // A name a Bell Pepper size already uses is fine: each crop has its own list.
  const lg = await addSize("LG", 2, "pencil_pepper");
  assert.equal(lg.status, 201, JSON.stringify(lg.body));
  assert.deepEqual(await addSize("Long", 3, "pencil_pepper"), { status: 409, body: { message: "Pencil Peppers already has a size named Long." } });

  assert.deepEqual((await call("/yield-sizes?product_code=pencil_pepper")).body.map((s: any) => [s.name, s.product_code]), [
    ["Long", "pencil_pepper"], ["LG", "pencil_pepper"]
  ]);
  assert.deepEqual((await call("/yield-sizes?product_code=bell_pepper")).body.map((s: any) => s.id), [LG, XL]);
});

test("Manual Entry: a Pencil Pepper harvest uses its own sizes, or a single total kg when it has none", async () => {
  await enable("pencil_pepper");
  const snackers = await createVariety(pencilVariety("Snackers"));

  // No sizes configured yet: a single Total harvested kg.
  const options = (await call("/yield-entry-options")).body;
  assert.deepEqual(options.products.map((p: any) => [p.code, p.tracksSizes]), [["bell_pepper", true], ["pencil_pepper", false]]);
  assert.deepEqual(options.sizes.filter((s: any) => s.product_code === "pencil_pepper"), []);
  const totalOnly = await call("/yield-entries", { user: YIELD_EDITOR, body: { ...week(30), variety_id: snackers.id, size_kg: {}, total_kg: 400 } });
  assert.equal(totalOnly.status, 201, JSON.stringify(totalOnly.body));
  assert.deepEqual([totalOnly.body.total_kg, totalOnly.body.size_kg, totalOnly.body.kg_per_m2, totalOnly.body.total_cases], [400, {}, 0.8, 100]);
  assert.deepEqual(await call("/yield-entries", { body: { ...week(31), variety_id: snackers.id } }), { status: 400, body: { message: "total_kg is required" } });

  // With its own sizes: kg per size, totalled from them.
  const long = (await addSize("Long", 1, "pencil_pepper")).body.id as string;
  const short = (await addSize("Short", 2, "pencil_pepper")).body.id as string;
  assert.deepEqual(
    (await call("/yield-entry-options")).body.sizes.filter((s: any) => s.product_code === "pencil_pepper").map((s: any) => [s.id, s.name]),
    [[long, "Long"], [short, "Short"]]
  );
  const sized = await call("/yield-entries", { body: { ...week(31), variety_id: snackers.id, size_kg: { [long]: 150, [short]: 50 } } });
  assert.equal(sized.status, 201, JSON.stringify(sized.body));
  assert.deepEqual([sized.body.total_kg, sized.body.size_kg, sized.body.kg_per_m2], [200, { [long]: 150, [short]: 50 }, 0.4]);

  // Bell Pepper sizes are refused on a Pencil Pepper harvest, by the route and the database.
  assert.deepEqual(await call("/yield-entries", { body: { ...week(32), variety_id: snackers.id, size_kg: { [LG]: 10 } } }), {
    status: 400, body: { message: "One or more sizes are not Pencil Peppers sizes." }
  });
  await assert.rejects(
    db.query(`insert into yield_entries (organization_id, variety_id, year, week, size_kg, total_kg) values ('${ORG}', '${snackers.id}', 2026, 33, '{"${LG}": 5}', 5)`),
    /is not one of the Pencil Peppers sizes/
  );
  // …and a Pencil Pepper size on a Bell Pepper harvest.
  assert.deepEqual(await call("/yield-entries", { body: { ...week(32), variety_id: RED, size_kg: { [long]: 10 } } }), {
    status: 400, body: { message: "One or more sizes are not Bell Peppers sizes." }
  });

  // Listed with its crop, so pages keep it apart.
  const listed = (await call("/yield-entries?year=2026")).body;
  assert.deepEqual(listed.map((e: any) => [e.variety_name, e.product_code, e.week, e.total_kg]).sort(), [
    ["Cadalora", "bell_pepper", 30, 100], ["Snackers", "pencil_pepper", 30, 400], ["Snackers", "pencil_pepper", 31, 200]
  ]);
});

test("Yield Analytics: Pencil Peppers is its own crop; Bell Pepper and Cucumber totals, sizes and colours are unchanged", async () => {
  const historyBefore = await history();
  await enable("cucumber");
  await enable("pencil_pepper");
  const bonbon = await createVariety({ name: "Bonbon", area_m2: 400, case_kg: 12, planting_date: null, pull_out_date: null, status: "active", product_code: "cucumber" });
  const snackers = await createVariety(pencilVariety("Snackers"));
  const long = (await addSize("Long", 1, "pencil_pepper")).body.id as string;
  assert.equal((await call("/yield-entries", { body: { ...week(30), variety_id: bonbon.id, total_kg: 700 } })).status, 201);
  assert.equal((await call("/yield-entries", { body: { ...week(30), variety_id: snackers.id, size_kg: { [long]: 300 } } })).status, 201);

  // The Bell Pepper history is untouched.
  assert.deepEqual((await history()).filter((r: any) => r.variety_id === RED || r.variety_id === OTHER_RED), historyBefore);

  const summary = (await call("/yield-analytics/summary")).body;
  assert.deepEqual(summary.products.map((p: any) => [p.code, p.name, p.tracksColour, p.tracksSizes]), [
    ["bell_pepper", "Bell Peppers", true, true], ["cucumber", "Cucumbers", false, false], ["pencil_pepper", "Pencil Peppers", false, false]
  ]);
  const byProduct = (code: string) => summary.rows.filter((r: any) => r.product_code === code).map((r: any) => [r.variety_name, r.total_kg]);
  assert.deepEqual(byProduct("bell_pepper"), [["Cadalora", 100]]);
  assert.deepEqual(byProduct("cucumber"), [["Bonbon", 700]]);
  assert.deepEqual(byProduct("pencil_pepper"), [["Snackers", 300]]);
  // Each crop's size mix uses its own sizes.
  const rows = new Map(summary.rows.map((r: any) => [r.variety_id, r]));
  assert.deepEqual((rows.get(snackers.id) as any).size_pct, { [long]: 100 });
  assert.deepEqual(Object.keys((rows.get(RED) as any).size_pct).sort(), [LG, XL].sort());
  assert.deepEqual(summary.sizes.map((s: any) => [s.name, s.product_code]).sort(), [["LG", "bell_pepper"], ["Long", "pencil_pepper"], ["XL", "bell_pepper"]]);

  // Bell Pepper colour reports: Pencil Peppers has no colour, so colour case totals stay Bell Pepper only.
  assert.deepEqual((await call("/case-entry-options")).body, { colors: ["red"] });
});

test("imports keep targeting Bell Peppers only: a Pencil Pepper variety or size is never matched", async () => {
  await enable("pencil_pepper");
  const snackers = await createVariety(pencilVariety("Snackers"));
  const pLg = (await addSize("LG", 1, "pencil_pepper")).body.id as string;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { loadActiveVarietyByName, loadSizeNameById } = require("../csvMappingTemplates") as typeof import("../csvMappingTemplates");
  const { loadOrgSizeContext } = require("../pdfImport") as typeof import("../pdfImport");
  const { sizedProductVarietiesOnly, unsizedProductName } = require("../../utils/organizationProducts") as typeof import("../../utils/organizationProducts");
  /* eslint-enable @typescript-eslint/no-var-requires */

  // CSV templates match varieties by name: Bell Pepper varieties only.
  const varieties = await loadActiveVarietyByName(ORG);
  assert.deepEqual(Array.from(varieties.keys()), ["cadalora"]);
  assert.deepEqual(
    (await sizedProductVarietiesOnly([{ id: RED, product_code: "bell_pepper" }, { id: snackers.id, product_code: "pencil_pepper" }])).map((v) => v.id),
    [RED]
  );
  // A Pencil Pepper variety picked as a target is refused with a message, not written as Bell Pepper data.
  assert.equal(await unsizedProductName("pencil_pepper"), "Pencil Peppers");
  assert.equal(await unsizedProductName("bell_pepper"), null);

  // Size labels resolve to Bell Pepper sizes; the Pencil Pepper "LG" is never an import target.
  const names = await loadSizeNameById(ORG);
  assert.deepEqual(Array.from(names.keys()).sort(), [LG, XL].sort());
  assert.ok(!names.has(pLg));
  const ctx = await loadOrgSizeContext(ORG);
  assert.ok(ctx.ok);
  assert.deepEqual(Array.from(ctx.ctx.activeSizeNameById.keys()).sort(), [LG, XL].sort());
});

test("Pencil Peppers can be turned off once its varieties are inactive; its harvests are kept", async () => {
  await enable("pencil_pepper");
  const snackers = await createVariety(pencilVariety("Snackers"));
  assert.equal((await call("/yield-entries", { body: { ...week(30), variety_id: snackers.id, total_kg: 50 } })).status, 201);

  assert.deepEqual(await call("/products/pencil_pepper/disable", { body: {} }), {
    status: 409, body: { message: "A product with active varieties cannot be deactivated" }
  });
  assert.equal((await call(`/varieties/${snackers.id}`, { method: "PUT", body: pencilVariety("Snackers", { status: "inactive" }) })).status, 200);
  const off = await call("/products/pencil_pepper/disable", { body: {} });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.deepEqual(off.body.products.map((p: any) => [p.code, p.status]), [["bell_pepper", "active"], ["pencil_pepper", "inactive"]]);
  assert.equal((await db.query("select total_kg from yield_entries where variety_id = $1", [snackers.id])).rows.length, 1);
});
