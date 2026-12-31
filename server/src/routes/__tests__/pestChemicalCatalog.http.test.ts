// Linking Pest Control chemicals to the published catalog (A3d, migration
// 0184) through the REAL app.ts, on PGlite with the Pest Control migrations,
// 0169–0171, the 0173 truncate guard, 0177's settings and 0178–0185 applied verbatim, every
// query as service_role (as PostgREST runs the server's), so grants count.
// Products are created and published through the platform library routes, as
// GrowLink staff would. Every product, company, chemical and number here is
// fictional and exists only in this test database.
// Run: node --require tsx/cjs --test src/routes/__tests__/pestChemicalCatalog.http.test.ts
import { test, before, after, beforeEach } from "node:test";
import crypto from "crypto";
import assert from "node:assert/strict";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { readFileSync } from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const VALLEY = "22222222-2222-4222-8222-222222222222";
const HARBOR = "33333333-3333-4333-8333-333333333333";
const OWNER = "aaaaaaaa-0000-4000-8000-000000000001"; // platform owner
const EDITOR = "aaaaaaaa-0000-4000-8000-000000000003";
const PUBLISHER = "aaaaaaaa-0000-4000-8000-000000000004";
const ARCHIVER = "aaaaaaaa-0000-4000-8000-000000000005";
const DIRECTORY = "aaaaaaaa-0000-4000-8000-000000000006";
const REVIEWER = "aaaaaaaa-0000-4000-8000-000000000007";
const V_OWNER = "bbbbbbbb-0000-4000-8000-000000000001";
const V_BOTH = "bbbbbbbb-0000-4000-8000-000000000002"; // pest:edit + ipm:edit (+ views)
const V_PEST = "bbbbbbbb-0000-4000-8000-000000000003"; // pest:view + pest:edit only
const V_IPM = "bbbbbbbb-0000-4000-8000-000000000004"; // ipm:view + ipm:edit only
const V_VIEW = "bbbbbbbb-0000-4000-8000-000000000005"; // pest:view + ipm:view
const H_OWNER = "cccccccc-0000-4000-8000-000000000001";
const USERS = [OWNER, EDITOR, PUBLISHER, ARCHIVER, DIRECTORY, REVIEWER, V_OWNER, V_BOTH, V_PEST, V_IPM, V_VIEW, H_OWNER];
const STAFF: [string, string[]][] = [
  [EDITOR, ["catalog:view_drafts", "catalog:edit_drafts"]],
  [PUBLISHER, ["catalog:view_drafts", "catalog:edit_drafts", "catalog:publish"]],
  [ARCHIVER, ["catalog:view_drafts", "catalog:archive"]],
  [DIRECTORY, ["catalog:view_drafts", "catalog:manage_directory"]],
  [REVIEWER, ["catalog:view_drafts", "catalog:review_requests"]]
];

const repo = (...p: string[]) => path.resolve(__dirname, "../../../..", ...p);
const migration = (name: string) => readFileSync(repo("supabase/migrations", name), "utf8");
const m0173 = migration("0173_database_access_lockdown.sql");
const truncateGuard = m0173.slice(
  m0173.indexOf("create or replace function public.prevent_history_truncate()"),
  m0173.indexOf("$$;", m0173.indexOf("create or replace function public.prevent_history_truncate()")) + 3
);
// Organization settings from 0177 (its other parts need the greenhouse tables),
// with 0177's grants for them: the server reads and writes settings and may
// only add to their history.
const m0177 = migration("0177_ipm_foundation.sql");
const settingsPart = m0177.slice(m0177.indexOf("-- ── settings ──"), m0177.indexOf("create table if not exists public.user_display_preferences")) + `
  alter table public.organization_settings enable row level security;
  alter table public.organization_settings_events enable row level security;
  revoke all on table public.organization_settings, public.organization_settings_events from anon, authenticated, public, service_role;
  grant select, insert, update, delete on table public.organization_settings to service_role;
  grant select, insert on table public.organization_settings_events to service_role;
`;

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
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    insert into auth.users (id, email) values ${USERS.map((u, i) => `('${u}', 'user${i}@example.test')`).join(", ")};
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb, version text,
      unique (bucket_id, name));
    create table organizations (id uuid primary key, name text not null, created_at timestamptz not null default now(), updated_at timestamptz default now());
    insert into organizations (id, name) values ('${VALLEY}', 'Valley Growers'), ('${HARBOR}', 'Harbor Farms');
    create table memberships (
      id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
      user_id uuid not null unique, role text not null check (role in ('owner','admin','member')),
      position text, permissions jsonb not null default '{}',
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    insert into memberships (organization_id, user_id, role, permissions) values
      ('${VALLEY}', '${V_OWNER}', 'owner', '{}'),
      ('${VALLEY}', '${V_BOTH}', 'member', '{"pest:view": true, "pest:edit": true, "ipm:view": true, "ipm:edit": true}'),
      ('${VALLEY}', '${V_PEST}', 'member', '{"pest:view": true, "pest:edit": true}'),
      ('${VALLEY}', '${V_IPM}', 'member', '{"ipm:view": true, "ipm:edit": true}'),
      ('${VALLEY}', '${V_VIEW}', 'member', '{"pest:view": true, "ipm:view": true}'),
      ('${HARBOR}', '${H_OWNER}', 'owner', '{}');
    create function public.is_org_member(org uuid) returns boolean language sql as $$ select true $$;
    create table food_safety_cleaning_locations (id uuid primary key default gen_random_uuid(), organization_id uuid not null, name text, created_at timestamptz default now());
    create table food_safety_cleaning_tasks (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
    create table food_safety_cleaning_checklists (id uuid primary key default gen_random_uuid(), organization_id uuid not null, created_at timestamptz default now());
    create table food_safety_cleaning_reports (id uuid primary key default gen_random_uuid(), organization_id uuid not null, completed_at timestamptz not null);
    create table food_safety_h1_logs (id uuid primary key default gen_random_uuid(), organization_id uuid not null, pest_job_id uuid, created_at timestamptz default now());
    create table organization_invites (id uuid primary key default gen_random_uuid(), organization_id uuid, email text,
      position text, permissions jsonb, token_hash text, invited_by uuid, expires_at timestamptz, accepted_at timestamptz, created_at timestamptz default now());
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    grant all on all tables in schema public to anon, authenticated, service_role;
  `);
  for (const name of [
    "0028_pest_sprayers.sql", "0029_pest_chemicals.sql", "0030_pest_chemicals_update.sql",
    "0031_pest_sprayers_speed_range.sql", "0032_pest_control_todos.sql", "0033_pest_todos_progress.sql",
    "0034_pest_control_records.sql", "0039_pest_sprayer_calibrations.sql", "0048_pest_todos_application_date.sql",
    "0126_pest_bogaerts_schema.sql", "0158_pest_job_mixes.sql", "0159_pest_job_mixes_tighten_grants.sql",
    "0169_access_hardening.sql", "0170_platform_features.sql", "0171_pest_data_hardening.sql"
  ]) await db.exec(migration(name));
  await db.exec(`grant all on table pest_chemicals to service_role`);
  await db.exec(truncateGuard);
  await db.exec(settingsPart);
  for (const name of [
    "0178_platform_staff_delegation.sql", "0179_product_libraries.sql", "0180_library_csv_import.sql",
    "0181_customer_catalog.sql", "0182_catalog_requests.sql", "0183_pest_chemical_deactivation.sql",
    "0184_pest_chemical_catalog_links.sql", "0185_pest_regulatory_eligibility.sql"
  ]) await db.exec(migration(name));
  for (const [user, perms] of STAFF) {
    await db.query(`insert into platform_staff (user_id, status, permissions, granted_by, updated_by) values ($1, 'active', $2, $3, $3)`, [user, perms, OWNER]);
  }
  for (const org of [VALLEY, HARBOR]) {
    await db.query(`insert into organization_features (organization_id, feature_key, enabled) values ($1, 'ipm', true)`, [org]);
  }
  // Registrations are checked for Canada (0185), where these fictional products are registered.
  await db.query(`insert into organization_settings (organization_id, regulatory_country) values ($1, 'CA'), ($2, 'CA')`, [VALLEY, HARBOR]);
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
            upload: async (p: string, buf: Buffer) => {
              await db.query(`insert into storage.objects (bucket_id, name, version, metadata) values ($1, $2, $3, '{}')
                              on conflict (bucket_id, name) do update set version = excluded.version`, [bucket, p, crypto.randomUUID()]);
              stored.set(p, Buffer.from(buf));
              return { data: { path: p }, error: null };
            },
            remove: async (paths: string[]) => ({ data: paths, error: null }),
            createSignedUrl: async (p: string) => ({ data: { signedUrl: `https://storage.test/${bucket}/${p}` }, error: null })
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

let testIp = 0;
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
async function request(prefix: string, method: string, url: string, tok: string | null, payload?: unknown): Promise<Res> {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.9.0.${testIp}` };
  if (tok) headers.authorization = `Bearer ${tok}`;
  const res = await fetch(`${baseUrl}/api${prefix}${url}`, { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}
const staff = (method: string, url: string, tok: string, payload?: unknown) => request("/platform/library", method, url, tok, payload);
const cat = (method: string, url: string, tok: string, payload?: unknown) => request("/ipm/catalog", method, url, tok, payload);
const links = (method: string, url: string, tok: string, payload?: unknown) => request("/pest/catalog-links", method, url, tok, payload);
const pest = (method: string, url: string, tok: string, payload?: unknown) => request("/pest", method, url, tok, payload);
async function rows<T = Record<string, any>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}

// ── catalog fixtures (staff, fictional) ──────────────────────────────────────

async function upload(productId: string, text: string): Promise<string> {
  const form = new FormData();
  for (const [k, v] of Object.entries({ kind: "label", title: `label ${text}`, sourceUrl: "https://example.test/source", reason: "Document added" })) form.append(k, v);
  form.append("file", new Blob([new Uint8Array(Buffer.from(`%PDF-1.4\n% fictional label: ${text}\n%%EOF\n`))], { type: "application/pdf" }), "label.pdf");
  const res = await fetch(`${baseUrl}/api/platform/library/products/${productId}/documents`, {
    method: "POST", headers: { authorization: `Bearer ${token(EDITOR)}`, "x-forwarded-for": `10.9.0.${testIp}` }, body: form
  });
  const b = (await res.json()) as Record<string, any>;
  assert.equal(res.status, 201, JSON.stringify(b));
  const verified = await staff("POST", `/documents/${b.result.documentId}/verify`, token(EDITOR), { note: "Compared with the fictional source", documentDate: "2026-01-15" });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  return b.result.documentId as string;
}

const MAKERS = ["Alderbrook Agro", "Birchwater Biologic", "Cedarvale Crop Care", "Dunmore Labs", "Elmstead Ag", "Fernhill Inputs"];
let makers = 0;
const productData = new Map<string, Record<string, any>>();

type ProductSpec = { name: string; number: string; active?: string; status?: string; names?: string[]; packages?: Record<string, unknown>[] };
function cropData(spec: ProductSpec, manufacturerId: string, labelId: string) {
  return {
    tradeName: spec.name, manufacturerId, category: "fungicide", classification: "conventional", formulation: "SC",
    names: (spec.names ?? []).map((name) => ({ name, nameType: "alternate_trade_name" })),
    actives: [{ ingredientName: spec.active ?? "examplestrobin", concentrationValue: 250, concentrationUnit: "g/L", resistanceScheme: "FRAC", resistanceGroup: "11" }],
    registrations: [{ registrationNumber: spec.number, registrant: "Example Maker", registrationStatus: spec.status ?? "registered", labelDocumentId: labelId }],
    documents: [{ documentId: labelId, role: "label" }],
    uses: [{
      labelDocumentId: labelId, registrationNumber: spec.number, crop: "Greenhouse pepper", environment: "greenhouse",
      targets: ["Powdery mildew"], applicationMethods: ["Foliar spray"], rateMin: 0.5, rateMax: 1, rateUnit: "L", rateBasis: "per_hectare",
      reiHours: 12, phiDays: 1
    }],
    packages: spec.packages ?? [{ sizeValue: 1, sizeUnit: "L", containerType: "Jug" }, { sizeValue: 10, sizeUnit: "L", containerType: "Drum" }]
  };
}

async function publishedProduct(spec: ProductSpec): Promise<string> {
  const dir = await staff("POST", "/manufacturers", token(DIRECTORY), { data: { name: MAKERS[makers++ % MAKERS.length] + ` ${makers}`, countryCode: "CA" }, reason: "Test directory entry" });
  assert.equal(dir.status, 201, JSON.stringify(dir.body));
  const created = await staff("POST", "/products", token(EDITOR), { library: "crop_protection", data: { tradeName: spec.name, manufacturerId: dir.body.result.id }, reason: "New draft" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const productId = created.body.result.productId as string;
  const labelId = await upload(productId, `${spec.name} v1`);
  const data = cropData(spec, dir.body.result.id, labelId);
  const saved = await staff("PUT", `/products/${productId}/draft`, token(EDITOR), { data, reason: "Label details", expectedVersion: created.body.result.version });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  productData.set(productId, data);
  const pub = await staff("POST", `/products/${productId}/publish`, token(PUBLISHER, "aal2"), { reason: "First release", expectedVersion: saved.body.result.version });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  return productId;
}

/** Publish a new version of a product; change() gets its data with the current package keys. */
async function republish(productId: string, change: (data: Record<string, any>) => Record<string, any>) {
  const detail = await staff("GET", `/products/${productId}`, token(EDITOR));
  const packages = (detail.body.published.packages as any[]).map((k) => ({ packageKey: k.packageKey, sizeValue: k.sizeValue, sizeUnit: k.sizeUnit, containerType: k.containerType }));
  const data = change({ ...productData.get(productId)!, packages });
  const saved = await staff("PUT", `/products/${productId}/draft`, token(EDITOR), { data, reason: "Update", expectedVersion: detail.body.version });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  productData.set(productId, data);
  const pub = await staff("POST", `/products/${productId}/publish`, token(PUBLISHER, "aal2"), { reason: "Revision", expectedVersion: saved.body.result.version });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
}

async function archive(productId: string) {
  const detail = await staff("GET", `/products/${productId}`, token(EDITOR));
  const r = await staff("POST", `/products/${productId}/archive`, token(ARCHIVER, "aal2"), { reason: "Registration cancelled", expectedVersion: detail.body.version });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}

async function current(productId: string) {
  const [p] = await rows<{ vid: string }>(`select published_version_id vid from input_products where id = $1`, [productId]);
  const packages = await rows<{ package_key: string; size_value: string }>(
    `select package_key, size_value from input_version_packages where version_id = $1 order by position`, [p.vid]);
  return { versionId: p.vid, packageKeys: packages.map((k) => k.package_key) };
}

// ── Pest Control fixtures (fictional) ────────────────────────────────────────

async function chemical(org: string, name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const values = { inventory_qty: 12.5, inventory_unit: "L", registration_number: null, active_ingredients: null, chemical_type: "fungicide", chemical_group: "11", ...extra };
  const [c] = await rows<{ id: string }>(
    `insert into pest_chemicals (organization_id, name, inventory_qty, inventory_unit, registration_number, active_ingredients, chemical_type, chemical_group)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [org, name, values.inventory_qty, values.inventory_unit, values.registration_number, values.active_ingredients, values.chemical_type, values.chemical_group]);
  return c.id;
}

/** Everything linking must leave alone, for an organization. */
async function pestState(org = VALLEY) {
  return {
    chemicals: await rows(`select * from pest_chemicals where organization_id = $1 order by id`, [org]),
    jobs: await rows(`select * from pest_control_todos where organization_id = $1 order by id`, [org]),
    records: await rows(`select * from pest_control_records where organization_id = $1 order by id`, [org]),
    mixes: await rows(`select * from pest_job_mixes where organization_id = $1 order by id`, [org])
  };
}

const vOwner = () => token(V_OWNER);
const both = () => token(V_BOTH);

async function link(chemicalId: string, productId: string, extra: Record<string, unknown> = {}, tok = both()) {
  const detail = await links("GET", `/${chemicalId}`, tok);
  const { versionId } = await current(productId);
  return links("POST", `/${chemicalId}/link`, tok, {
    productId, versionId, expectedVersion: detail.body.linkVersion ?? null, enable: true, acknowledge: false, ...extra
  });
}

// ── tests ────────────────────────────────────────────────────────────────────

test("with an empty catalog every chemical keeps working, shows Not in catalog, and can be requested once", async () => {
  const kontos = await chemical(VALLEY, "Kontra 50", { registration_number: "98001", active_ingredients: "Exampleamide" });
  const other = await chemical(VALLEY, "Unlisted Oil");
  const before = await pestState();

  const overview = await links("GET", "", vOwner());
  assert.equal(overview.status, 200, JSON.stringify(overview.body));
  assert.deepEqual(overview.body.progress, { total: 2, linked: 0, suggested: 0, requested: 0, notInCatalog: 2 });
  assert.deepEqual(overview.body.items.map((i: any) => [i.chemical.name, i.status, i.link, i.linkVersion]),
    [["Kontra 50", "not_in_catalog", null, null], ["Unlisted Oil", "not_in_catalog", null, null]]);
  const detail = await links("GET", `/${kontos}`, vOwner());
  assert.deepEqual(detail.body.suggestions, []);
  assert.equal(detail.body.chemical.registrationNumber, "98001");

  const requested = await links("POST", `/${kontos}/request`, both(), {
    subject: "Kontra 50", registrationNumber: "98001", manufacturerName: "Example Maker", details: "From our Pest Control inventory"
  });
  assert.equal(requested.status, 201, JSON.stringify(requested.body));
  const [req] = await rows(`select kind, subject, registration_number, manufacturer_name, status from organization_input_requests where id = $1`, [requested.body.requestId]);
  assert.deepEqual(req, { kind: "chemical", subject: "Kontra 50", registration_number: "98001", manufacturer_name: "Example Maker", status: "submitted" });
  // It is an ordinary request in the organization's list.
  const list = await cat("GET", "/requests", vOwner());
  assert.equal(list.body.items.length, 1);

  const again = await links("POST", `/${kontos}/request`, both(), { subject: "Kontra 50" });
  assert.equal(again.status, 409);
  assert.match(again.body.message, /already open/);

  // Another, unrelated open request (no registration number) doesn't count for Unlisted Oil.
  await db.query(`select public.input_request_create($1, $2, 'chemical', 'Oil product', null, null, null, null, null, null)`, [VALLEY, V_OWNER]);

  const after = await links("GET", "", vOwner());
  assert.deepEqual(after.body.progress, { total: 2, linked: 0, suggested: 0, requested: 1, notInCatalog: 1 });
  const k = after.body.items.find((i: any) => i.chemical.id === kontos);
  assert.equal(k.status, "requested");
  assert.equal(k.openRequest.id, requested.body.requestId);
  assert.equal(k.openRequest.madeForChemical, true);
  const hist = await links("GET", `/${kontos}`, vOwner());
  assert.deepEqual(hist.body.history.map((e: any) => [e.action, e.details.requestId]), [["requested", requested.body.requestId]]);
  assert.deepEqual(await pestState(), before);
  assert.ok(other);
});

test("an open request with the chemical's registration number, made elsewhere, also blocks a second request", async () => {
  const kontos = await chemical(VALLEY, "Kontra 50", { registration_number: "98-001" });
  await db.query(`select public.input_request_create($1, $2, 'chemical', 'Kontra', '98001', null, null, null, null, null)`, [VALLEY, V_OWNER]);
  const r = await links("POST", `/${kontos}/request`, both(), { subject: "Kontra 50" });
  assert.equal(r.status, 409);
  const overview = await links("GET", "", vOwner());
  assert.equal(overview.body.items[0].status, "requested");
  assert.equal(overview.body.items[0].openRequest.madeForChemical, false);
});

test("suggestions rank by registration, name and active ingredient; nothing is linked until a person confirms", async () => {
  const byReg = await publishedProduct({ name: "Registered Match", number: "97001" });
  const byName = await publishedProduct({ name: "Kontra", number: "97002", names: ["Kontra 50 SC"] });
  const byActive = await publishedProduct({ name: "Other Brand", number: "97003", active: "exampleamide" });
  await publishedProduct({ name: "Unrelated", number: "97004", active: "otherazole" });
  const kontos = await chemical(VALLEY, "Kontra 50 SC", { registration_number: "97001", active_ingredients: "Exampleamide 20%" });

  const detail = await links("GET", `/${kontos}`, vOwner());
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.deepEqual(detail.body.suggestions.map((s: any) => [s.productId, s.signals, s.registrationMatch]), [
    [byReg, ["registration"], "match"],
    [byName, ["name"], "conflict"],
    [byActive, ["active"], "conflict"]
  ]);
  const top = detail.body.suggestions[0];
  assert.equal(top.version.tradeName, "Registered Match");
  assert.equal(top.version.actives[0].concentrationValue, 250);
  assert.equal(top.version.registrations[0].authorityCode, "PMRA");
  assert.equal(top.registered, true);
  assert.equal(top.mine, null);

  const overview = await links("GET", "", vOwner());
  assert.equal(overview.body.items[0].status, "suggested");
  assert.equal(overview.body.items[0].topSuggestion.productId, byReg);
  assert.deepEqual(overview.body.progress, { total: 1, linked: 0, suggested: 1, requested: 0, notInCatalog: 0 });
  assert.equal((await rows(`select * from pest_chemical_catalog_links`)).length, 0);
  assert.equal((await rows(`select * from organization_input_products`)).length, 0);
});

test("linking, enabling and acknowledging are separate choices; a conflicting registration needs a documented reason", async () => {
  const product = await publishedProduct({ name: "Example Fungicide", number: "96001" });
  const kontos = await chemical(VALLEY, "Our fungicide", { registration_number: "96999" });
  const missing = await chemical(VALLEY, "No number on file");
  const before = await pestState();

  const notEnabled = await link(kontos, product, { enable: false, reason: "Same product, our number was mistyped" });
  assert.equal(notEnabled.status, 400);
  assert.match(notEnabled.body.message, /Enable this product/);

  const noReason = await link(kontos, product, { reason: "Typo" });
  assert.equal(noReason.status, 400);
  assert.match(noReason.body.message, /registration numbers differ/);

  const ok = await link(kontos, product, { reason: "Same product, our number was mistyped" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.action, ok.body.registrationMatch, ok.body.enabled, ok.body.acknowledged], ["linked", "conflict", "created", false]);
  const [mine] = await rows(`select status, acknowledged_version_id from organization_input_products where organization_id = $1 and product_id = $2`, [VALLEY, product]);
  assert.deepEqual(mine, { status: "enabled", acknowledged_version_id: null });

  // Legacy number missing: nothing inferred, no reason needed; acknowledging only when asked.
  const second = await link(missing, product, { acknowledge: true });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.deepEqual([second.body.registrationMatch, second.body.enabled, second.body.acknowledged], ["legacy_missing", "already", true]);
  const [acked] = await rows(`select acknowledged_version_id from organization_input_products where product_id = $1`, [product]);
  assert.equal(acked.acknowledged_version_id, (await current(product)).versionId);
  assert.equal((await rows(`select * from pest_chemicals where registration_number is null and id = $1`, [missing])).length, 1);

  const detail = await links("GET", `/${kontos}`, vOwner());
  assert.deepEqual(detail.body.history.map((e: any) => [e.action, e.registrationMatch, e.reason, e.actorName, e.versionNumber]),
    [["linked", "conflict", "Same product, our number was mistyped", "user7@example.test".split("@")[0], 1]]);
  assert.equal(detail.body.link.tradeName, "Example Fungicide");
  assert.deepEqual(await pestState(), before);
});

test("several chemicals link to one product: one organization product row, separate stock", async () => {
  const product = await publishedProduct({ name: "Shared Product", number: "95001" });
  const a = await chemical(VALLEY, "Shared Product (old jug)", { registration_number: "95001", inventory_qty: 3.79, inventory_unit: "L" });
  const b = await chemical(VALLEY, "Shared Product (bulk)", { registration_number: "95001", inventory_qty: 500, inventory_unit: "ml" });
  const before = await pestState();
  assert.equal((await link(a, product)).status, 200);
  assert.equal((await link(b, product, { enable: false })).status, 200);
  assert.equal((await rows(`select * from organization_input_products where product_id = $1`, [product])).length, 1);
  const linked = await rows<{ chemical_id: string; organization_product_id: string }>(`select chemical_id, organization_product_id from pest_chemical_catalog_links order by chemical_id`);
  assert.equal(linked.length, 2);
  assert.equal(new Set(linked.map((l) => l.organization_product_id)).size, 1);
  const after = await pestState();
  assert.deepEqual(after, before);
  assert.deepEqual(after.chemicals.map((c: any) => [c.name, Number(c.inventory_qty), c.inventory_unit]).sort(),
    [["Shared Product (bulk)", 500, "ml"], ["Shared Product (old jug)", 3.79, "L"]]);
  const detail = await links("GET", `/${a}`, vOwner());
  assert.equal(detail.body.linked.linkedChemicals, 1);
});

test("an organization product that is already enabled is reused with its settings; a disabled one is enabled only when asked", async () => {
  const product = await publishedProduct({ name: "Configured Product", number: "94001" });
  const kontos = await chemical(VALLEY, "Configured", { registration_number: "94001" });
  assert.equal((await cat("POST", `/products/${product}/enable`, vOwner(), {})).status, 200);
  const enabled = await cat("GET", `/products/${product}`, vOwner());
  const settings = await cat("PUT", `/products/${product}/settings`, vOwner(), { expectedVersion: enabled.body.mine.version, displayName: "Our name", notes: "Keep cool" });
  assert.equal(settings.status, 200, JSON.stringify(settings.body));
  const [beforeRow] = await rows(`select * from organization_input_products where product_id = $1`, [product]);

  const ok = await link(kontos, product, { enable: false });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.enabled, "already");
  const [afterRow] = await rows(`select * from organization_input_products where product_id = $1`, [product]);
  assert.deepEqual(afterRow, beforeRow);

  // Disabled: linking another chemical needs an explicit enable, and keeps the settings.
  const other = await chemical(VALLEY, "Configured 2", { registration_number: "94001" });
  const mine = await cat("GET", `/products/${product}`, vOwner());
  assert.equal((await cat("POST", `/products/${product}/disable`, vOwner(), { expectedVersion: mine.body.mine.version })).status, 200);
  const refused = await link(other, product, { enable: false });
  assert.equal(refused.status, 400);
  assert.match(refused.body.message, /disabled for your organization/);
  const reenabled = await link(other, product, { enable: true });
  assert.equal(reenabled.status, 200, JSON.stringify(reenabled.body));
  assert.equal(reenabled.body.enabled, "re_enabled");
  const [row] = await rows(`select status, display_name, notes from organization_input_products where product_id = $1`, [product]);
  assert.deepEqual(row, { status: "enabled", display_name: "Our name", notes: "Keep cool" });
});

test("supplier and package combinations, supplier accounts, private notes and label acknowledgements survive link, relink, unlink and re-enable", async () => {
  const product = await publishedProduct({ name: "Combo Product", number: "94101" });
  const otherProduct = await publishedProduct({ name: "Combo Other", number: "94102" });
  const sup = await staff("POST", "/suppliers", token(DIRECTORY), { data: { name: "Fictional Supply Co 94101", countryCode: "CA" }, reason: "Test directory entry" });
  assert.equal(sup.status, 201, JSON.stringify(sup.body));
  const supplierId = sup.body.result.id as string;
  const { versionId, packageKeys } = await current(product);

  assert.equal((await cat("POST", `/products/${product}/enable`, vOwner(), {})).status, 200);
  let mine = (await cat("GET", `/products/${product}`, vOwner())).body.mine;
  const settings = await cat("PUT", `/products/${product}/settings`, vOwner(), { expectedVersion: mine.version, displayName: "Our combo", notes: "Private note" });
  assert.equal(settings.status, 200, JSON.stringify(settings.body));
  mine = (await cat("GET", `/products/${product}`, vOwner())).body.mine;
  const options = await cat("PUT", `/products/${product}/options`, vOwner(), { expectedVersion: mine.version, options: [
    { supplierId, packageKey: packageKeys[0], supplierProductCode: "FS-1L", notes: "Small orders", preferred: true },
    { supplierId, packageKey: packageKeys[1], supplierProductCode: "FS-10L", notes: "Bulk" }
  ] });
  assert.equal(options.status, 200, JSON.stringify(options.body));
  const account = await cat("PUT", `/supplier-accounts/${supplierId}`, vOwner(), { expectedVersion: null, accountReference: "ACCT-1", notes: "Net 30" });
  assert.equal(account.status, 200, JSON.stringify(account.body));
  assert.equal((await cat("POST", `/products/${product}/acknowledge`, vOwner(), { versionId })).status, 200);

  const snapshot = async () => ({
    product: await rows(`select * from organization_input_products where organization_id = $1 order by product_id`, [VALLEY]),
    options: await rows(`select o.* from organization_input_product_options o join organization_input_products p on p.id = o.organization_product_id
                          where p.organization_id = $1 order by o.id`, [VALLEY]),
    accounts: await rows(`select * from organization_input_supplier_accounts where organization_id = $1 order by id`, [VALLEY])
  });
  const before = await snapshot();
  assert.equal(before.options.length, 2);

  const c1 = await chemical(VALLEY, "Combo jug", { registration_number: "94101" });
  const c2 = await chemical(VALLEY, "Combo drum", { registration_number: "94101", inventory_qty: 40 });
  // A different package from the preferred one, and acknowledging again: nothing changes.
  assert.equal((await link(c1, product, { enable: false, packageKey: packageKeys[1], acknowledge: true })).status, 200);
  assert.equal((await link(c2, product, { enable: false })).status, 200);
  assert.deepEqual(await snapshot(), before);

  // Relinking to another product and unlinking leave the first product's settings alone.
  const relinked = await link(c1, otherProduct, { reason: "Wrong product picked" });
  assert.equal(relinked.status, 200, JSON.stringify(relinked.body));
  const unlink = await links("POST", `/${c2}/unlink`, both(), { expectedVersion: 1, reason: "Checking the label again" });
  assert.equal(unlink.status, 200, JSON.stringify(unlink.body));
  const after = await snapshot();
  assert.deepEqual(after.options, before.options);
  assert.deepEqual(after.accounts, before.accounts);
  assert.deepEqual(after.product.find((r) => r.product_id === product), before.product.find((r) => r.product_id === product));

  // Disabled, then re-enabled by linking: only the status (and row version) changes.
  mine = (await cat("GET", `/products/${product}`, vOwner())).body.mine;
  assert.equal((await cat("POST", `/products/${product}/disable`, vOwner(), { expectedVersion: mine.version })).status, 200);
  assert.equal((await link(c2, product, { enable: true })).body.enabled, "re_enabled");
  const reenabled = await snapshot();
  const strip = (r: Record<string, any> | undefined) => { const { status, version, updated_at, updated_by, ...rest } = r ?? {}; return rest; };
  assert.deepEqual(strip(reenabled.product.find((r) => r.product_id === product)), strip(before.product.find((r) => r.product_id === product)));
  assert.equal(reenabled.product.find((r) => r.product_id === product)!.status, "enabled");
  assert.equal(reenabled.product.find((r) => r.product_id === product)!.acknowledged_version_id, versionId);
  assert.deepEqual(reenabled.options, before.options);
  assert.deepEqual(reenabled.accounts, before.accounts);

  // History keeps the exact version and package of every link.
  const history = await rows(`select action, product_id, version_id, package_key, previous_product_id, previous_version_id, previous_package_key
                                from pest_chemical_catalog_link_events where chemical_id = $1 order by seq`, [c1]);
  assert.deepEqual(history.map((h) => [h.action, h.product_id, h.version_id, h.package_key, h.previous_product_id, h.previous_version_id, h.previous_package_key]), [
    ["linked", product, versionId, packageKeys[1], null, null, null],
    ["relinked", otherProduct, (await current(otherProduct)).versionId, null, product, versionId, packageKeys[1]]
  ]);
});

test("packages are optional, must be in the compared version, and new versions are reviewed before relinking", async () => {
  const product = await publishedProduct({ name: "Packaged", number: "93001" });
  const kontos = await chemical(VALLEY, "Packaged", { registration_number: "93001", inventory_qty: 20, inventory_unit: "L" });
  const v1 = await current(product);
  const foreign = await publishedProduct({ name: "Elsewhere", number: "93002" });
  const otherKey = (await current(foreign)).packageKeys[0];

  const bad = await link(kontos, product, { packageKey: otherKey });
  assert.equal(bad.status, 404);
  const ok = await link(kontos, product, { packageKey: v1.packageKeys[1] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  let overview = await links("GET", "", vOwner());
  assert.deepEqual(overview.body.items[0].link.package, { sizeValue: 10, sizeUnit: "L", containerType: "Drum" });
  assert.equal(overview.body.items[0].link.newerVersion, false);

  // A new version drops the 10 L drum and adds a 5 L jug.
  await republish(product, (d) => ({ ...d, packages: [d.packages[0], { sizeValue: 5, sizeUnit: "L", containerType: "Jug" }] }));
  overview = await links("GET", "", vOwner());
  const item = overview.body.items[0];
  assert.deepEqual([item.link.newerVersion, item.link.linkedVersionNumber, item.link.currentVersionNumber, item.link.packageInCurrentVersion],
    [true, 1, 2, false]);

  // A stale version (the one compared before the update) is refused.
  const stale = await links("POST", `/${kontos}/link`, both(), {
    productId: product, versionId: v1.versionId, packageKey: null, expectedVersion: item.linkVersion, enable: true, acknowledge: false
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "newer_version");

  const v2 = await current(product);
  const updated = await links("POST", `/${kontos}/link`, both(), {
    productId: product, versionId: v2.versionId, packageKey: null, expectedVersion: item.linkVersion, enable: true, acknowledge: true
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.action, "updated");
  const detail = await links("GET", `/${kontos}`, vOwner());
  assert.deepEqual(detail.body.history.map((e: any) => [e.action, e.versionNumber, e.previousVersionNumber, e.packageKey, e.previousPackageKey]),
    [["updated", 2, 1, null, v1.packageKeys[1]], ["linked", 1, null, v1.packageKeys[1], null]]);
  // The chemical's stock and unit were never touched or read as a package size.
  const [c] = await rows(`select inventory_qty, inventory_unit from pest_chemicals where id = $1`, [kontos]);
  assert.deepEqual([Number(c.inventory_qty), c.inventory_unit], [20, "L"]);
});

test("archived products can't be linked or suggested; existing links stay and show the status; ineligible products don't become plannable", async () => {
  const archived = await publishedProduct({ name: "Gone Product", number: "92001" });
  const kept = await publishedProduct({ name: "Kept Product", number: "92002" });
  const suspended = await publishedProduct({ name: "Suspended Product", number: "92003", status: "suspended" });
  const a = await chemical(VALLEY, "Gone Product", { registration_number: "92001" });
  const b = await chemical(VALLEY, "Kept Product", { registration_number: "92002" });
  const s = await chemical(VALLEY, "Suspended Product", { registration_number: "92003" });
  // Deactivated in Pest Control before linking (0183).
  assert.equal((await pest("POST", `/chemicals/${s}/deactivate`, vOwner(), { reason: "Registration suspended" })).status, 200);

  assert.equal((await link(b, kept)).status, 200);
  const { versionId } = await current(archived);
  await archive(archived);
  const refused = await links("POST", `/${a}/link`, both(), { productId: archived, versionId, expectedVersion: null, enable: true, acknowledge: false });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "archived");
  assert.deepEqual((await links("GET", `/${a}`, vOwner())).body.suggestions, []);

  await archive(kept);
  const overview = await links("GET", "", vOwner());
  const keptItem = overview.body.items.find((i: any) => i.chemical.id === b);
  assert.equal(keptItem.status, "linked");
  assert.equal(keptItem.link.productStatus, "archived");

  const detail = await links("GET", `/${s}`, vOwner());
  assert.equal(detail.body.suggestions[0].registered, false);
  const linked = await link(s, suspended);
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  const [chem] = await rows(`select active from pest_chemicals where id = $1`, [s]);
  assert.equal(chem.active, false);
  const job = await pest("POST", "/todos", vOwner(), {
    type: "drench", chemical_id: s, chemical_snapshot: {}, target_snapshot: {}, sprayer_snapshot: {}, tank_snapshot: {}, calculation_snapshot: {}
  });
  assert.equal(job.status, 400);
  assert.match(job.body.message, /inactive/);
});

test("relinking and unlinking need a reason and keep the full history; the chemical and its open job never change", async () => {
  const first = await publishedProduct({ name: "First Choice", number: "91001" });
  const second = await publishedProduct({ name: "Second Choice", number: "91002" });
  const kontos = await chemical(VALLEY, "Ambiguous", { registration_number: "91001" });
  // An open job (as First Light's open job) before any link.
  const job = await pest("POST", "/todos", vOwner(), {
    type: "drench", chemical_id: kontos, chemical_snapshot: { id: kontos, name: "Ambiguous" }, target_snapshot: {},
    sprayer_snapshot: {}, tank_snapshot: {}, calculation_snapshot: { total_chemical_ml: 120 }, application_date: "2027-01-05"
  });
  assert.equal(job.status, 201, JSON.stringify(job.body));
  const before = await pestState();

  assert.equal((await link(kontos, first)).status, 200);
  const toSecond = await link(kontos, second, { reason: "Label on the jug says so" });
  assert.equal(toSecond.status, 200, JSON.stringify(toSecond.body));
  const back = await link(kontos, first, {});
  assert.equal(back.status, 400);
  assert.match(back.body.message, /different product/);
  assert.equal((await link(kontos, first, { reason: "Checked the jug label" })).status, 200);

  const d = await links("GET", `/${kontos}`, vOwner());
  const unlinkNoReason = await links("POST", `/${kontos}/unlink`, both(), { expectedVersion: d.body.linkVersion });
  assert.equal(unlinkNoReason.status, 400);
  const unlinked = await links("POST", `/${kontos}/unlink`, both(), { expectedVersion: d.body.linkVersion, reason: "Not sure yet" });
  assert.equal(unlinked.status, 200, JSON.stringify(unlinked.body));
  const again = await links("POST", `/${kontos}/unlink`, both(), { expectedVersion: unlinked.body.linkVersion, reason: "Twice" });
  assert.equal(again.status, 400);

  const detail = await links("GET", `/${kontos}`, vOwner());
  assert.equal(detail.body.link, null);
  assert.deepEqual(detail.body.history.map((e: any) => [e.action, e.tradeName, e.previousTradeName]), [
    ["unlinked", null, "First Choice"],
    ["relinked", "First Choice", "Second Choice"],
    ["relinked", "Second Choice", "First Choice"],
    ["linked", "First Choice", null]
  ]);
  assert.deepEqual(await pestState(), before);
  // The open job carries on as planned.
  assert.equal((await pest("PATCH", `/todos/${job.body.id}/status`, vOwner(), { status: "in_progress" })).status, 200);
});

test("stale and concurrent edits are refused: one link wins, the other is told to reload", async () => {
  const product = await publishedProduct({ name: "Raced", number: "90001" });
  const other = await publishedProduct({ name: "Other Raced", number: "90002" });
  const kontos = await chemical(VALLEY, "Raced", { registration_number: "90001" });
  const { versionId } = await current(product);
  const body = { productId: product, versionId, expectedVersion: null, enable: true, acknowledge: false };
  const results = await Promise.all([links("POST", `/${kontos}/link`, both(), body), links("POST", `/${kontos}/link`, vOwner(), body)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(results.find((r) => r.status === 409)!.body.code, "version_conflict");
  assert.equal((await rows(`select * from pest_chemical_catalog_link_events`)).length, 1);

  // A change based on an old link version is refused.
  const stale = await links("POST", `/${kontos}/link`, both(), {
    productId: other, versionId: (await current(other)).versionId, expectedVersion: null, enable: true, acknowledge: false, reason: "Changing it"
  });
  assert.equal(stale.status, 409);
  const missingVersion = await links("POST", `/${kontos}/link`, both(), { productId: other, versionId, enable: true, acknowledge: false });
  assert.equal(missingVersion.status, 400);
});

test("organizations are isolated: no reading, linking or requesting another's chemicals; suggestions never reveal them", async () => {
  const product = await publishedProduct({ name: "Common Product", number: "89001" });
  const valleys = await chemical(VALLEY, "Common Product", { registration_number: "89001" });
  const harbors = await chemical(HARBOR, "Harbor Secret Blend", { registration_number: "89001" });
  assert.equal((await link(valleys, product)).status, 200);

  const h = token(H_OWNER);
  assert.equal((await links("GET", `/${valleys}`, h)).status, 404);
  assert.equal((await link(valleys, product, {}, h)).status, 404);
  assert.equal((await links("POST", `/${valleys}/unlink`, h, { expectedVersion: 1, reason: "Not mine" })).status, 404);
  assert.equal((await links("POST", `/${valleys}/request`, h, { subject: "Not mine" })).status, 404);
  assert.equal((await links("GET", `/${harbors}`, vOwner())).status, 404);
  const harborOverview = await links("GET", "", h);
  assert.deepEqual(harborOverview.body.items.map((i: any) => i.chemical.name), ["Harbor Secret Blend"]);
  const sugg = (await links("GET", `/${harbors}`, h)).body.suggestions[0];
  assert.equal(sugg.linkedChemicals, 0);
  assert.equal(sugg.mine, null);
  assert.ok(!JSON.stringify(harborOverview.body).includes("Valley"));
  assert.ok(!JSON.stringify((await links("GET", `/${valleys}`, vOwner())).body).includes("Harbor"));
  // The database refuses a link or history row across organizations.
  await assert.rejects(db.query(`insert into pest_chemical_catalog_requests (organization_id, chemical_id, request_id, created_by)
                                 values ($1, $2, gen_random_uuid(), $3)`, [VALLEY, harbors, V_OWNER]), /foreign key/);
});

test("permissions: reading needs Pest Control and IPM access; changing needs pest:edit and ipm:edit; IPM must be on", async () => {
  const product = await publishedProduct({ name: "Guarded", number: "88001" });
  const kontos = await chemical(VALLEY, "Guarded", { registration_number: "88001" });
  assert.equal((await links("GET", "", token(V_VIEW))).status, 200);
  assert.equal((await links("GET", "", token(V_PEST))).status, 403);
  assert.equal((await links("GET", "", token(V_IPM))).status, 403);
  assert.equal((await link(kontos, product, {}, token(V_VIEW))).status, 403);
  for (const user of [V_PEST, V_IPM]) {
    const { versionId } = await current(product);
    const r = await links("POST", `/${kontos}/link`, token(user), { productId: product, versionId, expectedVersion: null, enable: true, acknowledge: false });
    assert.equal(r.status, 403, user);
    assert.equal((await links("POST", `/${kontos}/request`, token(user), { subject: "Guarded" })).status, 403, user);
  }
  assert.equal((await link(kontos, product, {}, token(V_BOTH))).status, 200);
  await db.query(`update organization_features set enabled = false where organization_id = $1 and feature_key = 'ipm'`, [VALLEY]);
  assert.equal((await links("GET", "", vOwner())).status, 403);
  assert.equal((await links("GET", `/${kontos}`, vOwner())).status, 403);
});

test("link history and links can't be changed, deleted or truncated; the server can't write them directly", async () => {
  const product = await publishedProduct({ name: "Recorded", number: "87001" });
  const kontos = await chemical(VALLEY, "Recorded", { registration_number: "87001" });
  assert.equal((await link(kontos, product)).status, 200);
  await assert.rejects(db.query(`update pest_chemical_catalog_link_events set reason = 'Rewritten'`), /can't be changed or deleted/);
  await assert.rejects(db.query(`delete from pest_chemical_catalog_link_events`), /can't be changed or deleted/);
  await assert.rejects(db.query(`delete from pest_chemical_catalog_links`), /unlink instead/);
  await assert.rejects(db.query(`update pest_chemical_catalog_links set chemical_id = gen_random_uuid()`), /can't move/);
  for (const t of ["pest_chemical_catalog_links", "pest_chemical_catalog_link_events", "pest_chemical_catalog_requests"]) {
    await assert.rejects(db.query(`truncate ${t}`), /TRUNCATE is not allowed/, t);
  }
  const asServer = async (sql: string) => db.transaction(async (tx) => { await tx.query("set local role service_role"); await tx.query(sql); });
  await assert.rejects(asServer(`update pest_chemical_catalog_links set package_key = null`), /permission denied/);
  await assert.rejects(asServer(`insert into pest_chemical_catalog_link_events (organization_id, chemical_id, action, chemical_snapshot, actor_user_id, actor_name)
                                  values ('${VALLEY}', '${kontos}', 'linked', '{}', '${V_OWNER}', 'X')`), /permission denied/);
  const asCustomer = async (sql: string) => db.transaction(async (tx) => { await tx.query("set local role authenticated"); await tx.query(sql); });
  await assert.rejects(asCustomer(`select * from pest_chemical_catalog_links`), /permission denied/);
  await assert.rejects(asCustomer(`select public.pest_chemical_links_overview('${VALLEY}')`), /permission denied/);
  // The chemical itself still can't be deleted (0183), linked or not.
  await assert.rejects(db.query(`delete from pest_chemicals where id = $1`, [kontos]), /can't be deleted/);
});

test("when a requested product is added, it is suggested (with the request as a signal) but still needs confirming", async () => {
  const kontos = await chemical(VALLEY, "Requested Thing", { registration_number: "86001" });
  const asked = await links("POST", `/${kontos}/request`, both(), { subject: "Requested Thing", registrationNumber: "86001" });
  assert.equal(asked.status, 201, JSON.stringify(asked.body));
  const product = await publishedProduct({ name: "Requested Thing Pro", number: "86002" });
  const detail = await staff("GET", `/requests/${asked.body.requestId}`, token(REVIEWER));
  const resolved = await staff("PATCH", `/requests/${asked.body.requestId}`, token(REVIEWER), {
    expectedVersion: detail.body.version, status: "added", link: { productId: product }, message: "Added to the catalog"
  });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
  const after = await links("GET", `/${kontos}`, vOwner());
  assert.deepEqual(after.body.suggestions.map((s: any) => [s.productId, s.signals]), [[product, ["requested", "name_partial"]]]);
  assert.equal(after.body.requests[0].linkedProductId, product);
  assert.equal((await rows(`select * from pest_chemical_catalog_links`)).length, 0);
  // It can be requested again only once the first request is closed.
  const overview = await links("GET", "", vOwner());
  assert.equal(overview.body.items[0].status, "suggested");
});

test("Pest Control keeps working for linked chemicals: list, edit, restock, plan and deactivate", async () => {
  const product = await publishedProduct({ name: "Everyday", number: "85001" });
  const kontos = await chemical(VALLEY, "Everyday", { registration_number: "85001", inventory_qty: 2 });
  assert.equal((await link(kontos, product)).status, 200);
  const list = await pest("GET", "/chemicals", vOwner());
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 1);
  const edited = await pest("PUT", `/chemicals/${kontos}`, vOwner(), { name: "Everyday (renamed)", inventory_qty: 2, inventory_unit: "L" });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal((await pest("POST", `/chemicals/${kontos}/restock`, vOwner(), { amount: 1.5 })).status, 200);
  const job = await pest("POST", "/todos", vOwner(), {
    type: "drench", chemical_id: kontos, chemical_snapshot: {}, target_snapshot: {}, sprayer_snapshot: {}, tank_snapshot: {}, calculation_snapshot: {}
  });
  assert.equal(job.status, 201, JSON.stringify(job.body));
  assert.equal((await pest("PATCH", `/todos/${job.body.id}/status`, vOwner(), { status: "cancelled" })).status, 200);
  assert.equal((await pest("POST", `/chemicals/${kontos}/deactivate`, vOwner(), { reason: "End of season" })).status, 200);
  const detail = await links("GET", `/${kontos}`, vOwner());
  assert.equal(detail.body.chemical.name, "Everyday (renamed)");
  assert.equal(detail.body.chemical.active, false);
  assert.equal(Number(detail.body.chemical.inventoryQty), 3.5);
  assert.equal(detail.body.link.productId, product);
});
