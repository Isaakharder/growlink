// CSV import into the Product Libraries (A3b-2, migration 0180) through the
// REAL app.ts, on PGlite with 0169, 0170, the 0173 truncate guard, 0178, 0179
// and 0180 applied verbatim, every query as service_role (as PostgREST runs
// the server's), so grants count. Every product, company and number here is
// fictional and exists only in this test database.
// Run: node --require tsx/cjs --test src/routes/__tests__/productLibraryImports.http.test.ts
import { test, before, after, beforeEach } from "node:test";
import crypto from "crypto";
import assert from "node:assert/strict";
import type { AddressInfo } from "net";
import type { Server } from "http";
import type { Router } from "express";
import { readFileSync } from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const CUSTOMER = "22222222-2222-4222-8222-222222222222";
const OWNER = "aaaaaaaa-0000-4000-8000-000000000001";
const VIEWER = "aaaaaaaa-0000-4000-8000-000000000002";
const EDITOR = "aaaaaaaa-0000-4000-8000-000000000003";
const PUBLISHER = "aaaaaaaa-0000-4000-8000-000000000004";
const ARCHIVER = "aaaaaaaa-0000-4000-8000-000000000005";
const DIRECTORY = "aaaaaaaa-0000-4000-8000-000000000006";
const CUST_OWNER = "aaaaaaaa-0000-4000-8000-000000000007";
const CUST_ADMIN = "aaaaaaaa-0000-4000-8000-000000000008";
const USERS: [string, string][] = [
  [OWNER, "owner@growlink.test"], [VIEWER, "viewer@growlink.test"], [EDITOR, "editor@growlink.test"],
  [PUBLISHER, "publisher@growlink.test"], [ARCHIVER, "archiver@growlink.test"], [DIRECTORY, "directory@growlink.test"],
  [CUST_OWNER, "owner@customer.test"], [CUST_ADMIN, "admin@customer.test"]
];
const STAFF: [string, string[]][] = [
  [VIEWER, ["catalog:view_drafts"]],
  [EDITOR, ["catalog:view_drafts", "catalog:edit_drafts"]],
  [PUBLISHER, ["catalog:view_drafts", "catalog:edit_drafts", "catalog:publish"]],
  [ARCHIVER, ["catalog:view_drafts", "catalog:archive"]],
  [DIRECTORY, ["catalog:view_drafts", "catalog:manage_directory"]]
];

const repo = (...p: string[]) => path.resolve(__dirname, "../../../..", ...p);
const migration = (name: string) => readFileSync(repo("supabase/migrations", name), "utf8");
const m0173 = migration("0173_database_access_lockdown.sql");
const truncateGuard = m0173.slice(
  m0173.indexOf("create or replace function public.prevent_history_truncate()"),
  m0173.indexOf("$$;", m0173.indexOf("create or replace function public.prevent_history_truncate()")) + 3
);

let db: PGlite;
let server: Server;
let baseUrl: string;
const stored = new Map<string, Buffer>();

function token(sub: string, aal: "aal1" | "aal2" = "aal1") {
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${enc({ alg: "HS256" })}.${enc({ sub, aal, role: "authenticated" })}.sig`;
}

async function resetDatabase() {
  db = new PGlite();
  stored.clear();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    insert into auth.users (id, email) values ${USERS.map(([i, e]) => `('${i}', '${e}')`).join(", ")};
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb, version text,
      unique (bucket_id, name));
    create table organizations (id uuid primary key, name text not null, created_at timestamptz not null default now(), updated_at timestamptz default now());
    insert into organizations (id, name) values ('${CUSTOMER}', 'Valley Growers');
    create table memberships (
      id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
      user_id uuid not null unique, role text not null check (role in ('owner','admin','member')),
      position text, permissions jsonb not null default '{}',
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    insert into memberships (organization_id, user_id, role, permissions) values
      ('${CUSTOMER}', '${CUST_OWNER}', 'owner', '{"catalog:view_drafts": true, "catalog:edit_drafts": true, "catalog:publish": true, "catalog:manage_directory": true}'),
      ('${CUSTOMER}', '${CUST_ADMIN}', 'admin', '{}');
    create table food_safety_cleaning_locations (id uuid primary key default gen_random_uuid(), organization_id uuid not null, name text, created_at timestamptz default now());
    create table food_safety_cleaning_tasks (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
    create table food_safety_cleaning_checklists (id uuid primary key default gen_random_uuid(), organization_id uuid not null, created_at timestamptz default now());
    create table food_safety_cleaning_reports (id uuid primary key default gen_random_uuid(), organization_id uuid not null, completed_at timestamptz not null);
    create table food_safety_h1_logs (id uuid primary key default gen_random_uuid(), organization_id uuid not null, created_at timestamptz default now());
    create table organization_invites (id uuid primary key default gen_random_uuid(), organization_id uuid, email text,
      position text, permissions jsonb, token_hash text, invited_by uuid, expires_at timestamptz, accepted_at timestamptz, created_at timestamptz default now());
    grant all on all tables in schema public to anon, authenticated, service_role;
  `);
  await db.exec(migration("0169_access_hardening.sql"));
  await db.exec(migration("0170_platform_features.sql"));
  await db.exec(truncateGuard);
  await db.exec(migration("0178_platform_staff_delegation.sql"));
  await db.exec(migration("0179_product_libraries.sql"));
  await db.exec(migration("0180_library_csv_import.sql"));
  for (const [user, perms] of STAFF) {
    await db.query(`insert into platform_staff (user_id, status, permissions, granted_by, updated_by) values ($1, 'active', $2, $3, $3)`, [user, perms, OWNER]);
  }
}

function fakeSupabase() {
  const authUser = async (uid: string) => (await db.query<{ id: string; email: string }>(`select id, email from auth.users where id = $1`, [uid])).rows[0] ?? null;
  return new Proxy({}, {
    get: (_t, prop) => {
      if (prop === "auth") {
        return {
          getUser: async (tok: string) => {
            try {
              const sub = JSON.parse(Buffer.from(tok.split(".")[1], "base64url").toString()).sub as string;
              const user = await authUser(sub);
              return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
            } catch {
              return { data: { user: null }, error: { message: "invalid" } };
            }
          },
          admin: {
            getUserById: async (uid: string) => ({ data: { user: await authUser(uid) }, error: null }),
            listUsers: async () => ({ data: { users: (await db.query(`select id, email from auth.users`)).rows }, error: null })
          }
        };
      }
      if (prop === "storage") {
        return {
          from: (bucket: string) => ({
            upload: async (p: string, buf: Buffer, o: { upsert?: boolean }) => {
              assert.ok(["input-library", "input-library-imports"].includes(bucket), bucket);
              if (stored.has(p) && !o?.upsert) return { data: null, error: { message: "The resource already exists" } };
              try {
                await db.query(`insert into storage.objects (bucket_id, name, version, metadata) values ($1, $2, $3, '{}')
                                on conflict (bucket_id, name) do update set version = excluded.version`, [bucket, p, crypto.randomUUID()]);
              } catch (e) {
                return { data: null, error: { message: (e as Error).message } };
              }
              stored.set(p, Buffer.from(buf));
              return { data: { path: p }, error: null };
            },
            createSignedUrl: async (p: string, seconds: number) =>
              stored.has(p) ? { data: { signedUrl: `https://storage.test/${bucket}/${p}?expires=${seconds}` }, error: null } : { data: null, error: { message: "missing" } }
          })
        };
      }
      if (prop === "rpc") {
        return async (fn: string, args: Record<string, unknown>) => {
          const keys = Object.keys(args);
          try {
            const res = await db.transaction(async (tx) => {
              await tx.query("set local role service_role");
              return tx.query<{ r: unknown }>(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) r`, keys.map((k) => args[k]));
            });
            return { data: res.rows[0]?.r ?? null, error: null };
          } catch (e) {
            const err = e as { message: string; code?: string };
            return { data: null, error: { message: err.message, code: err.code } };
          }
        };
      }
      return (createPgliteSupabase(db, { role: "service_role" }) as unknown as Record<string | symbol, unknown>)[prop];
    }
  });
}

before(async () => {
  await resetDatabase();
  process.env.ADMIN_USER_IDS = OWNER;
  const modId = require.resolve("../../config/supabase");
  require.cache[modId] = { id: modId, filename: modId, loaded: true, exports: { supabase: fakeSupabase() } } as unknown as NodeJS.Module;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { app } = require("../../app") as typeof import("../../app");
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server?.close());
beforeEach(async () => {
  await resetDatabase();
  testIp++;
  process.env.PLATFORM_OWNER_USER_IDS = OWNER;
  process.env.FEATURE_ACCESS_ENFORCEMENT = "log";
});

type Res = { status: number; body: Record<string, any> };
async function call(method: string, url: string, tok: string | null, payload?: unknown): Promise<Res> {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.9.0.${testIp}` };
  if (tok) headers.authorization = `Bearer ${tok}`;
  const res = await fetch(`${baseUrl}/api/platform/library${url}`, { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}
async function upload(productId: string, tok: string, fields: Record<string, string>, bytes: Buffer, type: string, name: string): Promise<Res> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append("file", new Blob([new Uint8Array(bytes)], { type }), name);
  const res = await fetch(`${baseUrl}/api/platform/library/products/${productId}/documents`, { method: "POST", headers: { authorization: `Bearer ${tok}`, "x-forwarded-for": `10.9.0.${testIp}` }, body: form });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}
async function rows<T>(sql: string): Promise<T[]> {
  return (await db.query<T>(sql)).rows;
}

let testIp = 100;
const ed = () => token(EDITOR);

async function preview(kind: string, csv: string | Buffer, tok: string = ed(), name = `${kind}.csv`): Promise<Res> {
  const form = new FormData();
  form.append("kind", kind);
  const bytes = Buffer.isBuffer(csv) ? csv : Buffer.from(csv, "utf8");
  form.append("file", new Blob([new Uint8Array(bytes)], { type: "text/csv" }), name);
  const res = await fetch(`${baseUrl}/api/platform/library/imports`, { method: "POST", headers: { authorization: `Bearer ${tok}`, "x-forwarded-for": `10.9.0.${testIp}` }, body: form });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}
const group = (r: Res, key: string) => (r.body.groups as any[]).find((g) => g.key === key);
const csv = (...lines: string[]) => lines.join("\r\n") + "\r\n";

async function directoryEntry(kind: "manufacturers" | "suppliers", name: string) {
  const r = await call("POST", `/${kind}`, token(DIRECTORY), { data: { name, countryCode: "CA" }, reason: "Test directory entry" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.result.id as string;
}
async function setupDirectory() {
  return {
    alder: await directoryEntry("manufacturers", "Alderbrook Agro"),
    birch: await directoryEntry("manufacturers", "Birchwater Biologic"),
    harbour: await directoryEntry("suppliers", "Harbour Supply"),
    lakeside: await directoryEntry("suppliers", "Lakeside Inputs")
  };
}
const counts = async () => (await rows<Record<string, number>>(`select
  (select count(*)::int from input_products) products, (select count(*)::int from input_product_versions) versions,
  (select count(*)::int from input_manufacturers) manufacturers, (select count(*)::int from input_suppliers) suppliers,
  (select count(*)::int from input_product_suppliers) links`))[0];

const CHEM_HEADER = "product_ref,trade_name,manufacturer,category,classification,registration_number,registrant,active_ingredient,active_concentration,active_concentration_unit,resistance_scheme,resistance_group,package_size,package_unit,package_container,package_gtin,supplier,supplier_sku,alternate_name";

test("only platform staff with the right permission can preview, import or cancel", async () => {
  const file = csv("name,country_code", "Copperfield Chemicals,CA");
  for (const tok of [null, token(CUST_OWNER), token(CUST_ADMIN)]) {
    const form = new FormData();
    form.append("kind", "manufacturers");
    form.append("file", new Blob([file], { type: "text/csv" }), "m.csv");
    const headers: Record<string, string> = { "x-forwarded-for": `10.9.0.${testIp}` };
    if (tok) headers.authorization = `Bearer ${tok}`;
    const res = await fetch(`${baseUrl}/api/platform/library/imports`, { method: "POST", headers, body: form });
    assert.ok([401, 403].includes(res.status), `${res.status}`);
    for (const path of ["/imports", "/imports/guide"]) assert.ok([401, 403].includes((await call("GET", path, tok)).status));
  }
  // Viewer: reads only. Product editors can't create directory records; directory staff can't create products.
  assert.equal((await call("GET", "/imports/guide", token(VIEWER))).status, 200);
  assert.equal((await preview("manufacturers", file, token(VIEWER))).status, 403);
  assert.equal((await preview("manufacturers", file, ed())).status, 403);
  assert.equal((await preview("chemicals", csv("product_ref,trade_name", "P1,Anything"), token(DIRECTORY))).status, 403);
  const staged = await preview("manufacturers", file, token(DIRECTORY));
  assert.equal(staged.status, 201, JSON.stringify(staged.body));
  assert.equal((await call("POST", `/imports/${staged.body.id}/commit`, ed(), { keys: ["row 2"] })).status, 403);
  assert.equal((await call("POST", `/imports/${staged.body.id}/cancel`, token(VIEWER), {})).status, 403);
  assert.equal((await counts()).manufacturers, 0);
  // Staff have no customer memberships at all.
  assert.equal((await rows(`select 1 from memberships where user_id in ('${EDITOR}', '${DIRECTORY}', '${VIEWER}')`)).length, 0);
});

test("whole-file problems are refused before anything is staged", async () => {
  const cases: [string, string | Buffer, string, number][] = [
    ["chemicals", csv("product_ref,trade_name,price_cad", "P1,Something,12.50"), "chemicals.csv", 400],
    ["suppliers", csv("name,Unit Cost", "Harbour Supply,1"), "s.csv", 400],
    ["chemicals", csv("product_ref,trade_name,colour", "P1,Something,red"), "c.csv", 400],
    ["manufacturers", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]), "book.csv", 400],
    ["manufacturers", Buffer.from([0x6e, 0x61, 0x6d, 0x65, 0x0a, 0xe9, 0x0a]), "latin1.csv", 400],
    ["manufacturers", csv("name;country_code", "A;CA"), "semi.csv", 400],
    ["manufacturers", csv("name", "Copperfield"), "list.xlsx", 400],
    ["manufacturers", Buffer.alloc(2 * 1024 * 1024 + 10, 0x61), "big.csv", 413],
    ["unknown", csv("name", "Copperfield"), "x.csv", 400],
    ["manufacturers", csv("name,notes", "Copperfield,\"=HYPERLINK(\"\"https://evil.example\"\")\""), "formula.csv", 400],
    ["suppliers", csv("name,contact_phone", "Copperfield,@SUM(A1)"), "formula2.csv", 400]
  ];
  for (const [kind, body, name, status] of cases) {
    const tok = kind === "chemicals" ? ed() : token(OWNER);
    const r = await preview(kind, body, tok, name);
    assert.equal(r.status, status, `${name}: ${JSON.stringify(r.body)}`);
  }
  const priced = await preview("chemicals", csv("product_ref,trade_name,price_cad", "P1,Something,12.50"));
  assert.match(priced.body.message, /Prices aren't imported/);
  const formula = await preview("manufacturers", csv("name,notes", "Copperfield,ok", "Dunmore,\"=1+1\""), token(OWNER));
  assert.match(formula.body.message, /run as formulas: row 3 \(notes\)/);
  assert.equal((await rows(`select 1 from input_imports`)).length, 0);
  // Nothing refused is kept.
  assert.equal([...stored.keys()].filter((k) => k.startsWith("imports/")).length, 0);
});

test("manufacturers: row errors, exact and possible duplicates with a documented reason; valid rows chosen; history recorded", async () => {
  await directoryEntry("manufacturers", "Alderbrook Agro");
  const file = csv(
    "name,country_code,website,notes",
    "Copperfield Chemicals,CA,https://copperfield.example,",
    "Alderbrook Agro Inc.,CA,,",            // exact: same name once legal suffixes are ignored
    "Alderbrook Agronomy,CA,,",             // possible: similar name
    "Dunmore Labs,Canada,ftp://x,",
    "Copperfield Chemicals,,,"              // same name earlier in the file
  );
  const r = await preview("manufacturers", file, token(DIRECTORY), "makers.csv");
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.summary, { rows: 5, records: 5, valid: 1, errors: 2, exactDuplicates: 1, possibleDuplicates: 1 });
  assert.equal(group(r, "row 2").status, "valid");
  assert.equal(group(r, "row 3").status, "exact_duplicate");
  assert.equal(group(r, "row 3").payload, null);
  assert.equal(group(r, "row 4").status, "possible_duplicate");
  assert.deepEqual(group(r, "row 5").messages.map((m: any) => m.column).sort(), ["country_code", "website"]);
  assert.match(group(r, "row 6").messages[0].message, /same name is on row 2/);
  assert.equal(r.body.status, "previewed");
  assert.equal(r.body.createdBy, "directory@growlink.test");
  assert.equal(r.body.fileName, "makers.csv");
  assert.match(r.body.fileSha256, /^[0-9a-f]{64}$/);

  // Errors and exact duplicates can't be chosen; a possible duplicate needs confirmation.
  for (const key of ["row 3", "row 5"]) {
    const bad = await call("POST", `/imports/${r.body.id}/commit`, token(DIRECTORY), { keys: ["row 2", key] });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
  }
  // A possible duplicate needs a documented reason of at least 10 characters.
  for (const duplicateNotes of [undefined, { "row 4": "  " }, { "row 4": "different" }]) {
    const unexplained = await call("POST", `/imports/${r.body.id}/commit`, token(DIRECTORY), { keys: ["row 2", "row 4"], duplicateNotes });
    assert.equal(unexplained.status, 400, JSON.stringify(unexplained.body));
    assert.equal(unexplained.body.code, "duplicate_reason_required");
  }
  assert.equal((await counts()).manufacturers, 1);

  const done = await call("POST", `/imports/${r.body.id}/commit`, token(DIRECTORY), {
    keys: ["row 2", "row 4"], duplicateNotes: { "row 4": "Agronomy consultancy, unrelated to Alderbrook Agro" }
  });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.status, "committed");
  assert.equal(done.body.committedBy, "directory@growlink.test");
  assert.deepEqual(done.body.result, { imported: 2, notSelected: 3 });
  assert.deepEqual((done.body.groups as any[]).map((g) => g.outcome), ["imported", "not_selected", "imported", "not_selected", "not_selected"]);
  assert.equal(group(done, "row 4").duplicateNote, "Agronomy consultancy, unrelated to Alderbrook Agro");
  const made = await rows<{ name: string; status: string }>(`select name, status from input_manufacturers order by name`);
  assert.deepEqual(made.map((m) => m.name), ["Alderbrook Agro", "Alderbrook Agronomy", "Copperfield Chemicals"]);
  // The importer's "not a duplicate" decision is documented, and the history names the file.
  const reviews = await rows<{ note: string; decision: string }>(`select note, decision from input_duplicate_reviews`);
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].note, "Agronomy consultancy, unrelated to Alderbrook Agro (CSV import of makers.csv)");
  const events = await rows<{ entity_type: string; action: string; reason: string }>(`select entity_type, action, reason from input_library_events where entity_type in ('import', 'manufacturer') order by created_at, action`);
  assert.ok(events.some((e) => e.entity_type === "import" && e.action === "imported" && e.reason === "CSV import: makers.csv"));
  assert.equal(events.filter((e) => e.entity_type === "manufacturer" && e.reason === "CSV import: makers.csv").length, 2);

  // Committing again, or cancelling now, changes nothing.
  const again = await call("POST", `/imports/${r.body.id}/commit`, token(DIRECTORY), { keys: ["row 2"] });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "already_imported");
  assert.equal((await call("POST", `/imports/${r.body.id}/cancel`, token(DIRECTORY), {})).body.status, "committed");
  assert.equal((await counts()).manufacturers, 3);

  // History lists it for viewers.
  const history = await call("GET", "/imports", token(VIEWER));
  assert.equal(history.status, 200);
  assert.equal(history.body.imports[0].fileName, "makers.csv");
  assert.equal(history.body.imports[0].committedBy, "directory@growlink.test");
});

test("chemicals: multi-row products become drafts only, with every ingredient, package, registration and supplier", async () => {
  const d = await setupDirectory();
  const file = csv(
    CHEM_HEADER,
    "P1,Northwind 50 SC,Alderbrook Agro,Fungicide,Conventional,99001,Alderbrook Agro,examplestrobin,250,g/L,FRAC,11,1,L,Jug,012345678905,Harbour Supply,HS-1,Northwind Fifty",
    "P1,,,,,,,secondazole,100,g/L,,,10,L,Drum,,Lakeside Inputs,,",
    "P2,Southwind WP,Unknown Maker Ltd,Insecticide,,,,,,,,,,,,,,,",
    "P3,Eastwind,Alderbrook Agro,,,,,,,,,,,,,,Nowhere Supplies,,",
    "P4,Westwind EC,Alderbrook Agro,Not a category,,,,,,,,,,,,,,,"
  );
  const r = await preview("chemicals", file, ed(), "chemicals-batch.csv");
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(group(r, "P1").status, "valid", JSON.stringify(group(r, "P1")));
  assert.deepEqual(group(r, "P1").rows, [2, 3]);
  assert.match(group(r, "P2").messages[0].message, /isn't in the Manufacturers directory.*never create/);
  assert.equal(group(r, "P2").messages[0].row, 4);
  assert.match(group(r, "P3").messages[0].message, /isn't in the Suppliers directory/);
  assert.equal(group(r, "P4").messages[0].column, "category");
  const before = await counts();

  const done = await call("POST", `/imports/${r.body.id}/commit`, ed(), { keys: ["P1"] });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const p1 = group(done, "P1");
  assert.equal(p1.outcome, "imported");
  assert.equal(p1.entityType, "product");
  assert.equal(p1.entityStatus, "draft");
  const after = await counts();
  assert.equal(after.products, before.products + 1);
  assert.equal(after.manufacturers, before.manufacturers);
  assert.equal(after.suppliers, before.suppliers);

  const product = await call("GET", `/products/${p1.entityId}`, ed());
  assert.equal(product.status, 200);
  assert.equal(product.body.status, "draft");
  assert.equal(product.body.publishedVersionId ?? null, null);
  const draft = product.body.draft;
  assert.equal(draft.tradeName, "Northwind 50 SC");
  assert.equal(draft.manufacturerId, d.alder);
  assert.deepEqual(draft.actives.map((a: any) => [a.ingredientName, a.concentrationValue, a.resistanceGroup]), [["examplestrobin", 250, "11"], ["secondazole", 100, null]]);
  assert.deepEqual(draft.packages.map((p: any) => [p.sizeValue, p.sizeUnit, p.gtin]), [[1, "L", "012345678905"], [10, "L", null]]);
  assert.deepEqual(draft.registrations.map((x: any) => [x.registrationNumber, x.labelDocumentId]), [["99001", null]]);
  assert.deepEqual(draft.names.map((x: any) => x.name), ["Northwind Fifty"]);
  const links = await rows<{ supplier_id: string; supplier_sku: string | null; status: string }>(`select supplier_id, supplier_sku, status from input_product_suppliers order by supplier_sku nulls last`);
  assert.deepEqual(links.map((l) => [l.supplier_id, l.supplier_sku, l.status]), [[d.harbour, "HS-1", "active"], [d.lakeside, null, "active"]]);
  // Never published: there is no published version, and publishing still needs a verified label.
  assert.equal((await rows(`select 1 from input_product_versions where state <> 'draft'`)).length, 0);
  const events = await rows<{ action: string; reason: string; actor_user_id: string }>(`select action, reason, actor_user_id from input_library_events where product_id = '${p1.entityId}' order by created_at`);
  assert.deepEqual(events.map((e) => e.action), ["created", "suppliers_changed"]);
  assert.ok(events.every((e) => e.reason === "CSV import: chemicals-batch.csv" && e.actor_user_id === EDITOR));
});

test("existing products are never overwritten: same registration or same name and maker is an exact duplicate; same name elsewhere is possible", async () => {
  const d = await setupDirectory();
  const existing = await call("POST", "/products", ed(), {
    library: "crop_protection",
    data: { tradeName: "Harvest Guard 20", manufacturerId: d.alder, registrations: [{ registrationNumber: "55501" }] },
    reason: "Existing draft"
  });
  assert.equal(existing.status, 201, JSON.stringify(existing.body));
  const productId = existing.body.result.productId;
  const snapshot = async () => rows(`select v.*, p.version as pv from input_products p join input_product_versions v on v.product_id = p.id where p.id = '${productId}'`);
  const beforeRows = JSON.stringify(await snapshot());

  const file = csv(
    CHEM_HEADER,
    "A,Harvest Guard 20,Alderbrook Agro,,,,,,,,,,,,,,,,",
    "B,Completely Different,Birchwater Biologic,,,055501,,,,,,,,,,,,,",
    "C,Harvest Guard 20,Birchwater Biologic,,,,,,,,,,,,,,,,",
    "D,Harvest Guard 200,Birchwater Biologic,,,,,,,,,,,,,,,,",
    "E,Brand New Name,Birchwater Biologic,,,77701,,,,,,,,,,,,,",
    "F,Brand New Name,Birchwater Biologic,,,,,,,,,,,,,,,,"
  );
  const r = await preview("chemicals", file);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(group(r, "A").status, "exact_duplicate");
  assert.equal(group(r, "A").duplicates[0].reason, "same_name_and_manufacturer");
  assert.equal(group(r, "B").status, "exact_duplicate");
  assert.equal(group(r, "B").duplicates[0].reason, "same_registration");
  assert.equal(group(r, "B").duplicates[0].id, productId);
  assert.equal(group(r, "C").status, "possible_duplicate");
  assert.equal(group(r, "C").duplicates[0].reason, "same_name");
  assert.equal(group(r, "D").status, "possible_duplicate");
  assert.equal(group(r, "D").duplicates[0].reason, "similar_name");
  assert.equal(group(r, "E").status, "valid");
  assert.match(group(r, "F").messages[0].message, /same product as product_ref E/);

  const res = await call("POST", `/imports/${r.body.id}/commit`, ed(), { keys: ["A"] });
  assert.equal(res.status, 400);
  const ok = await call("POST", `/imports/${r.body.id}/commit`, ed(), { keys: ["C", "E"], duplicateNotes: { C: "Birchwater's product of the same name, a different formulation" } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(JSON.stringify(await snapshot()), beforeRows);
  // Possible duplicates still need a documented review before publishing.
  assert.equal((await rows(`select 1 from input_duplicate_reviews`)).length, 0);
});

test("a repeated file is recognised, and its products are exact duplicates the second time", async () => {
  await setupDirectory();
  const file = csv(CHEM_HEADER, "P1,Meadowlark 10,Alderbrook Agro,,,,,,,,,,,,,,,,");
  const first = await preview("chemicals", file, ed(), "weekly.csv");
  assert.equal((await call("POST", `/imports/${first.body.id}/commit`, ed(), { keys: ["P1"] })).status, 200);

  const second = await preview("chemicals", file, ed(), "weekly-copy.csv");
  assert.equal(second.status, 201);
  assert.equal(second.body.previousImports.length, 1);
  assert.equal(second.body.previousImports[0].committedBy, "editor@growlink.test");
  assert.equal(group(second, "P1").status, "exact_duplicate");

  // A file whose rows are new but which was imported before must be confirmed.
  const file2 = csv("name,country_code", "Kestrel Distributors,CA");
  const a = await preview("suppliers", file2, token(DIRECTORY));
  assert.equal((await call("POST", `/imports/${a.body.id}/commit`, token(DIRECTORY), { keys: ["row 2"] })).status, 200);
  await db.query(`set session_replication_role = replica`);
  await db.query(`delete from input_suppliers`);
  await db.query(`set session_replication_role = origin`);
  const b = await preview("suppliers", file2, token(DIRECTORY));
  assert.equal(group(b, "row 2").status, "valid");
  const refused = await call("POST", `/imports/${b.body.id}/commit`, token(DIRECTORY), { keys: ["row 2"] });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "repeat_import");
  assert.equal((await call("POST", `/imports/${b.body.id}/commit`, token(DIRECTORY), { keys: ["row 2"], confirmRepeat: true })).status, 200);
});

test("biologicals: organisms, targets and organism quantities per package", async () => {
  await setupDirectory();
  const file = csv(
    "product_ref,trade_name,manufacturer,storage_temp_min_c,storage_temp_max_c,shelf_life_days,release_methods,organism,organism_type,target,package_size,package_unit,package_container,package_organism,package_organism_quantity,package_organism_unit,supplier",
    "B1,Mitewatch,Birchwater Biologic,-2,8,21,Sachet; Loose,Examplus predatorius,mite,Spider mites,500,mL,Bottle,,2000,organisms,Harbour Supply",
    "B1,,,,,,,,,Thrips,,,,,,,",
    "B2,Twinguard,Birchwater Biologic,,,,,Alpha examplus,insect,,1,count,Card,,50,organisms,",
    "B2,,,,,,,Beta examplus,insect,,,,,,,,",
    "B3,Lonely Pack,Birchwater Biologic,,,,,,,,,,,,10,organisms,"
  );
  const r = await preview("biologicals", file);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(group(r, "B1").status, "valid", JSON.stringify(group(r, "B1").messages));
  assert.match(group(r, "B2").messages[0].message, /Name the organism/);
  assert.match(group(r, "B3").messages[0].message, /belong to a package/);
  const done = await call("POST", `/imports/${r.body.id}/commit`, ed(), { keys: ["B1"] });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const draft = (await call("GET", `/products/${group(done, "B1").entityId}`, ed())).body.draft;
  assert.equal(draft.storageTempMinC, -2);
  assert.deepEqual(draft.releaseMethods, ["Sachet", "Loose"]);
  assert.deepEqual(draft.organisms.map((o: any) => o.scientificName), ["Examplus predatorius"]);
  assert.deepEqual(draft.targets.map((t: any) => t.targetName), ["Spider mites", "Thrips"]);
  assert.equal(draft.packages[0].contents[0].quantity, 2000);
});

test("commit is all or nothing, refuses a stale preview, and expires after 24 hours", async () => {
  const d = await setupDirectory();
  const file = csv(CHEM_HEADER, "P1,Kingfisher 5,Alderbrook Agro,,,,,,,,,,,,,,Harbour Supply,,", "P2,Heron 7,Alderbrook Agro,,,,,,,,,,,,,,Lakeside Inputs,,");
  const r = await preview("chemicals", file);
  // A supplier is archived after the preview: the second product fails, so the first isn't kept either.
  const archived = await call("POST", `/suppliers/${d.lakeside}/archive`, token(OWNER, "aal2"), { expectedVersion: 1, reason: "Test archive" });
  assert.equal(archived.status, 200, JSON.stringify(archived.body));
  const failed = await call("POST", `/imports/${r.body.id}/commit`, ed(), { keys: ["P1", "P2"] });
  assert.equal(failed.status, 400, JSON.stringify(failed.body));
  assert.match(failed.body.message, /^Row 3: Choose active suppliers/);
  assert.equal((await counts()).products, 0);
  assert.equal((await call("GET", `/imports/${r.body.id}`, ed())).body.status, "previewed");

  // Someone adds the same product by hand after the preview.
  const manual = await call("POST", "/products", ed(), { library: "crop_protection", data: { tradeName: "Kingfisher 5", manufacturerId: d.alder }, reason: "Manual" });
  assert.equal(manual.status, 201);
  const stale = await call("POST", `/imports/${r.body.id}/commit`, ed(), { keys: ["P1"] });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "preview_out_of_date");
  assert.equal((await counts()).products, 1);

  const fresh = await preview("chemicals", csv(CHEM_HEADER, "P9,Sandpiper 3,Alderbrook Agro,,,,,,,,,,,,,,,,"));
  await db.query(`set session_replication_role = replica`);
  await db.query(`update input_imports set created_at = now() - interval '25 hours' where id = $1`, [fresh.body.id]);
  await db.query(`set session_replication_role = origin`);
  const expired = await call("POST", `/imports/${fresh.body.id}/commit`, ed(), { keys: ["P9"] });
  assert.equal(expired.status, 409);
  assert.equal(expired.body.code, "expired");

  const cancelMe = await preview("chemicals", csv(CHEM_HEADER, "P8,Plover 2,Alderbrook Agro,,,,,,,,,,,,,,,,"));
  const cancelled = await call("POST", `/imports/${cancelMe.body.id}/cancel`, ed(), {});
  assert.equal(cancelled.body.status, "cancelled");
  assert.equal(cancelled.body.cancelledBy, "editor@growlink.test");
  assert.equal((await call("POST", `/imports/${cancelMe.body.id}/commit`, ed(), { keys: ["P8"] })).body.code, "cancelled");
});

test("import history can't be rewritten, and the server can only read it", async () => {
  await setupDirectory();
  const r = await preview("chemicals", csv(CHEM_HEADER, "P1,Osprey 1,Alderbrook Agro,,,,,,,,,,,,,,,,"));
  await call("POST", `/imports/${r.body.id}/commit`, ed(), { keys: ["P1"] });
  for (const sql of [
    `update input_imports set file_name = 'other.csv'`,
    `update input_imports set status = 'previewed', committed_at = null, committed_by = null, result = null`,
    `delete from input_imports`,
    `update input_import_groups set outcome = 'not_selected', entity_id = null, entity_type = null`,
    `update input_import_groups set payload = '{}'`,
    `delete from input_import_groups`,
    `truncate input_import_groups`
  ]) {
    await assert.rejects(db.query(sql), /history can't be changed|truncat|cannot truncate|can't be/i, sql);
  }
  for (const sql of [
    `insert into input_imports (kind, file_name, file_sha256, file_size_bytes, row_count, created_by, created_aal) values ('chemicals', 'x.csv', '${"a".repeat(64)}', 1, 0, '${EDITOR}', 'aal1')`,
    `update input_import_groups set name = 'x'`,
    `select public.input_import_commit('${EDITOR}', 'aal1', '${r.body.id}', array['P1'], '{}', '{}')`
  ]) {
    await assert.rejects(db.transaction(async (tx) => { await tx.query("set local role authenticated"); await tx.query(sql); }), /permission denied/, sql);
    await assert.rejects(db.transaction(async (tx) => { await tx.query("set local role service_role"); await tx.query(sql.startsWith("select") ? `select 1 from input_import_groups for update` : sql); }), /permission denied/, sql);
  }
  const cols = await rows<{ column_name: string }>(`select column_name from information_schema.columns where table_name in ('input_imports', 'input_import_groups')`);
  assert.ok(!cols.some((c) => /price|cost|currency|organization/.test(c.column_name)));
});

test("the guide lists every template's columns, and no column takes prices", async () => {
  const r = await call("GET", "/imports/guide", token(VIEWER));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.kinds.map((k: any) => k.kind), ["chemicals", "biologicals", "manufacturers", "suppliers"]);
  for (const k of r.body.kinds) {
    assert.ok(k.columns.length > 0);
    assert.ok(!k.columns.some((c: any) => /price|cost|currency/i.test(c.name)));
  }
  const chem = r.body.kinds[0];
  assert.equal(chem.columns[0].name, "product_ref");
  assert.ok(chem.columns.find((c: any) => c.name === "category").options.includes("Fungicide"));
});

test("the original file is kept privately: never replaced, and only its kind's importers get a short-lived link", async () => {
  const file = csv("name,country_code", "Copperfield Chemicals,CA");
  const r = await preview("manufacturers", file, token(DIRECTORY), "makers.csv");
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const path = `imports/${r.body.fileSha256}.csv`;
  assert.equal(crypto.createHash("sha256").update(file).digest("hex"), r.body.fileSha256);
  assert.equal(stored.get(path)?.toString("utf8"), file);
  assert.deepEqual(await rows(`select bucket_id from storage.objects where name = '${path}'`), [{ bucket_id: "input-library-imports" }]);

  const link = await call("GET", `/imports/${r.body.id}/file`, token(DIRECTORY));
  assert.equal(link.status, 200, JSON.stringify(link.body));
  assert.match(link.body.url, /input-library-imports\/imports\/[0-9a-f]{64}\.csv\?expires=60/);
  for (const [tok, status] of [[null, 401], [token(VIEWER), 403], [ed(), 403], [token(CUST_OWNER), 403], [token(CUST_ADMIN), 403]] as const) {
    assert.equal((await call("GET", `/imports/${r.body.id}/file`, tok)).status, status);
  }
  // The same file uploaded again is the same stored object, never overwritten.
  const again = await preview("manufacturers", file, token(DIRECTORY), "copy.csv");
  assert.equal(again.status, 201);
  assert.equal((await rows(`select 1 from storage.objects where bucket_id = 'input-library-imports'`)).length, 1);
  // Storage can't delete, overwrite or move it, even for the server.
  for (const sql of [
    `delete from storage.objects where bucket_id = 'input-library-imports'`,
    `update storage.objects set version = 'other' where bucket_id = 'input-library-imports'`,
    `update storage.objects set name = 'imports/other.csv' where bucket_id = 'input-library-imports'`
  ]) {
    await assert.rejects(db.query(sql), /Imported files can't be deleted or replaced/, sql);
  }
});

test("a product is imported with all of its rows: rows can't be chosen one by one", async () => {
  await setupDirectory();
  const file = csv(CHEM_HEADER,
    "P1,Tern 40,Alderbrook Agro,,,,,firstazole,1,g/L,,,1,L,,,,,",
    "P1,,,,,,,secondazole,2,g/L,,,5,L,,,,,",
    "P1,,,,,,,thirdazole,3,g/L,,,,,,,,,");
  const r = await preview("chemicals", file);
  assert.deepEqual(group(r, "P1").rows, [2, 3, 4]);
  assert.equal((await call("POST", `/imports/${r.body.id}/commit`, ed(), { keys: ["row 3"] })).status, 400);
  const done = await call("POST", `/imports/${r.body.id}/commit`, ed(), { keys: ["P1"] });
  assert.equal(done.status, 200);
  const draft = (await call("GET", `/products/${group(done, "P1").entityId}`, ed())).body.draft;
  assert.deepEqual(draft.actives.map((a: any) => a.ingredientName), ["firstazole", "secondazole", "thirdazole"]);
  assert.equal(draft.packages.length, 2);
});

test("repeated and concurrent commit requests create each record once", async () => {
  await setupDirectory();
  const r = await preview("chemicals", csv(CHEM_HEADER, "P1,Curlew 9,Alderbrook Agro,,,66001,,,,,,,,,,,,,"));
  const results = await Promise.all([1, 2, 3].map(() => call("POST", `/imports/${r.body.id}/commit`, ed(), { keys: ["P1"] })));
  assert.deepEqual(results.map((x) => x.status).sort(), [200, 409, 409]);
  assert.equal((await counts()).products, 1);
  assert.equal((await rows(`select 1 from input_registrations`)).length, 1);
});

test("concurrent imports can't create the same registration, or the same product, twice", async () => {
  await setupDirectory();
  const a = await preview("chemicals", csv(CHEM_HEADER, "A,Dunlin 4,Alderbrook Agro,,,88001,,,,,,,,,,,,,"), ed(), "a.csv");
  const b = await preview("chemicals", csv(CHEM_HEADER, "B,Godwit 6,Birchwater Biologic,,,088001,,,,,,,,,,,,,"), ed(), "b.csv");
  const c = await preview("chemicals", csv(CHEM_HEADER, "C,Dunlin 4,Alderbrook Agro,,,,,,,,,,,,,,,,"), ed(), "c.csv");
  for (const x of [a, b, c]) assert.equal((x.body.groups as any[])[0].status, "valid");
  const results = await Promise.all([
    call("POST", `/imports/${a.body.id}/commit`, ed(), { keys: ["A"] }),
    call("POST", `/imports/${b.body.id}/commit`, ed(), { keys: ["B"] })
  ]);
  assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
  assert.equal((await rows(`select 1 from input_registrations where normalized_number = '88001'`)).length, 1);
  // Even past the server's re-check, the database refuses both (and keeps nothing of the attempt).
  const loser = results[0].status === 200 ? b : a;
  for (const [imp, key, pattern] of [[loser, loser === a ? "A" : "B", /already recorded for another product/], [c, "C", /already in the library/]] as const) {
    await assert.rejects(db.transaction(async (tx) => {
      await tx.query("set local role service_role");
      await tx.query(`select public.input_import_commit($1, 'aal1', $2, array[$3], '{}', '{}')`, [EDITOR, imp.body.id, key]);
    }), pattern);
  }
  assert.equal((await counts()).products, 1);
  assert.equal((await rows(`select 1 from input_imports where status = 'committed'`)).length, 1);
});

test("imported drafts follow the normal publishing rules, and an import reason isn't a duplicate review", async () => {
  const d = await setupDirectory();
  assert.equal((await call("POST", "/products", ed(), { library: "crop_protection", data: { tradeName: "Harvest Guard 20", manufacturerId: d.alder }, reason: "Existing" })).status, 201);
  const r = await preview("chemicals", csv(CHEM_HEADER, "P1,Harvest Guard 20,Birchwater Biologic,Fungicide,,77002,,examplestrobin,250,g/L,,,1,L,,,,,"));
  assert.equal(group(r, "P1").status, "possible_duplicate");
  const done = await call("POST", `/imports/${r.body.id}/commit`, ed(), { keys: ["P1"], duplicateNotes: { P1: "Different manufacturer and registration" } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const productId = group(done, "P1").entityId;
  const product = (await call("GET", `/products/${productId}`, ed())).body;
  const publish = await call("POST", `/products/${productId}/publish`, token(PUBLISHER, "aal2"), { reason: "Try to publish", expectedVersion: product.version });
  assert.equal(publish.status, 409, JSON.stringify(publish.body));
  assert.equal(publish.body.code, "not_ready");
  const codes = (publish.body.problems as any[]).map((p) => p.code);
  assert.ok(codes.includes("duplicates"), codes.join(","));
  assert.ok(codes.length > 1, codes.join(","));
  assert.equal((await rows(`select 1 from input_product_versions where state <> 'draft'`)).length, 0);
  assert.equal((await rows(`select 1 from input_duplicate_reviews`)).length, 0);
});

test("phone numbers starting with + are kept; a list entry that looks like a formula is a row error", async () => {
  const r = await preview("suppliers", csv("name,contact_phone,regions", "Copperfield Supply,+1 (555) 010-0100,ON", "Dunmore Supply,,ON; @SUM(1)"), token(DIRECTORY));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(group(r, "row 2").status, "valid");
  assert.equal(group(r, "row 2").payload.contactPhone, "+1 (555) 010-0100");
  assert.match(group(r, "row 3").messages[0].message, /formula/);
});
