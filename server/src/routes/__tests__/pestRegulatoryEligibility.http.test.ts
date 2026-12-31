// Regulatory eligibility (migration 0185) through the REAL app.ts, on PGlite
// with the Pest Control migrations, 0169–0171, the 0173 truncate guard, the
// organization settings part of 0177 and 0178–0185 applied verbatim, every
// query as service_role (as PostgREST runs the server's), so grants count.
// Products are published and archived through the platform library routes.
// Every product, company, chemical and number here is fictional and exists
// only in this test database.
// Run: node --require tsx/cjs --test src/routes/__tests__/pestRegulatoryEligibility.http.test.ts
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
  makers = 0;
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

const MAKERS = ["Alderbrook Agro", "Birchwater Biologic", "Cedarvale Crop Care", "Dunmore Labs", "Elmstead Ag", "Fernhill Inputs",
  "Glenrock Supply", "Hollowmere Science", "Ironbark Partners", "Juniper Quay", "Kestrel Moor", "Larchfield Works"];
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

// ── regulatory fixtures ──────────────────────────────────────────────────────

/** A published product registered in each listed country with the given status (CA/PMRA unless set). */
async function registeredProduct(name: string, number: string, regs: { country?: string; status: string; number?: string }[]) {
  const product = await publishedProduct({ name, number });
  if (regs.length === 1 && (regs[0].country ?? "CA") === "CA" && (regs[0].number ?? number) === number && regs[0].status === "registered") return product;
  await republish(product, (data) => ({
    ...data,
    registrations: regs.map((r) => ({
      countryCode: r.country ?? "CA", authorityCode: (r.country ?? "CA") === "CA" ? "PMRA" : "EPA",
      registrationNumber: r.number ?? number, registrant: "Example Maker", registrationStatus: r.status,
      labelDocumentId: data.registrations[0].labelDocumentId
    })),
    uses: data.uses.map((u: Record<string, unknown>) => ({ ...u, registrationNumber: regs[0].number ?? number }))
  }));
  return product;
}

async function setStatus(productId: string, status: string) {
  await republish(productId, (data) => ({
    ...data, registrations: data.registrations.map((r: Record<string, unknown>) => ({ ...r, registrationStatus: status }))
  }));
}

async function archiveAs(productId: string, archiveKind?: "commercial" | "regulatory") {
  const detail = await staff("GET", `/products/${productId}`, token(EDITOR));
  const r = await staff("POST", `/products/${productId}/archive`, token(ARCHIVER, "aal2"), {
    reason: "No longer offered", expectedVersion: detail.body.version, ...(archiveKind ? { archiveKind } : {})
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}

async function setCountry(org: string, country: string | null) {
  await db.query(`insert into organization_settings (organization_id, regulatory_country) values ($1, $2)
                  on conflict (organization_id) do update set regulatory_country = excluded.regulatory_country`, [org, country]);
}

function plan(chemicalId: string) {
  return {
    type: "drench", application_date: "2026-11-26", chemical_id: chemicalId,
    chemical_snapshot: { id: chemicalId, name: "Test product", rate_value: "1.5", rate_unit: "L_per_acre" },
    target_snapshot: { target_mode: "valve", valve_ids: ["valve-a"], valve_names: ["Valve A"], total_m2: 400, total_row_length_meters: 200 },
    sprayer_snapshot: {}, tank_snapshot: {},
    calculation_snapshot: { total_chemical_ml: 148.26, total_chemical_l: 0.14826, rate_value: 1.5, rate_unit: "L_per_acre", type: "drench" },
    progress_snapshot: {
      type: "valve_drench",
      valves: [{ valveId: "valve-a", valveName: "Valve A", areaM2: 400, productAmount: 148.26, productUnit: "ml", completed: false, completedAt: null }]
    }
  };
}
const newJob = (chemicalId: string) => pest("POST", "/todos", vOwner(), plan(chemicalId));
const mix = (jobId: string, chemicalId: string, n: number, status: "active" | "completed", amount = 50) =>
  pest("POST", `/todos/${jobId}/mixes`, vOwner(), {
    client_key: crypto.randomUUID(), mix_number: n, water_l: 100, chemicals: [{ chemical_id: chemicalId, amount, unit: "ml" }], status
  });
async function finish(jobId: string) {
  const base = plan("x").progress_snapshot;
  const progress = { ...base, valves: base.valves.map((v) => ({ ...v, completed: true, completedAt: "2026-11-26T10:00:00Z" })) };
  const p = await pest("PATCH", `/todos/${jobId}/progress`, vOwner(), { progress_snapshot: progress });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  return pest("POST", `/todos/${jobId}/complete`, vOwner(), { notes: "Done" });
}
const eligibility = async (chemicalId: string) => (await links("GET", `/${chemicalId}`, vOwner())).body.eligibility;

// ── tests ────────────────────────────────────────────────────────────────────

test("0185's end state: customers can't run the eligibility functions; one archive function; settings stay server-only", async () => {
  const fns = (await db.query<{ proname: string; anon: boolean; auth: boolean; server: boolean }>(`
    select p.proname, has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth,
           has_function_privilege('service_role', p.oid, 'execute') server
      from pg_proc p where p.pronamespace = 'public'::regnamespace
       and p.proname in ('pest_product_eligibility', 'pest_chemical_eligibility', 'pest_chemicals_eligibility', 'pest_products_eligibility',
                         'input_product_set_status', 'pest_chemical_correct_registration', 'pest_mix_record_applied', 'pest_mix_save')`)).rows;
  assert.equal(fns.length, 8);
  for (const f of fns) assert.deepEqual([f.proname, f.anon, f.auth, f.server], [f.proname, false, false, true]);
  for (const role of ["anon", "authenticated"]) {
    const [r] = (await db.query<{ ok: boolean }>(`select has_table_privilege($1, 'public.organization_settings', 'select') ok`, [role])).rows;
    assert.equal(r.ok, false);
  }
  // Re-running the migration changes nothing and still passes its own checks.
  await db.exec(migration("0185_pest_regulatory_eligibility.sql"));
});

test("unlinked chemicals keep working with no country set; a linked one waits for the country, which only owners and admins set", async () => {
  const product = await publishedProduct({ name: "Country Check", number: "71001" });
  const legacy = await chemical(VALLEY, "Old Faithful");
  const linked = await chemical(VALLEY, "Country Check", { registration_number: "71001" });
  assert.equal((await link(linked, product)).status, 200);

  assert.equal((await newJob(legacy)).status, 201);
  const refused = await newJob(linked);
  assert.equal(refused.status, 400);
  assert.match(refused.body.message, /can't be used on a job: Your organization's country for registrations isn't set/);
  const e = await eligibility(linked);
  assert.deepEqual([e.status, e.allowed, e.country], ["unknown", false, null]);
  assert.equal((await eligibility(legacy)).status, "unlinked");

  const settings = await links("GET", "/settings", vOwner());
  assert.deepEqual(settings.body, { regulatoryCountry: null, countries: [{ code: "CA", authority: "PMRA", name: "Pest Management Regulatory Agency (Health Canada)" }] });
  assert.equal((await links("PUT", "/settings", both(), { regulatoryCountry: "CA" })).status, 403);
  assert.equal((await links("PUT", "/settings", vOwner(), { regulatoryCountry: "ZZ" })).status, 400);
  assert.equal((await links("PUT", "/settings", vOwner(), { regulatoryCountry: null })).status, 400);
  const saved = await links("PUT", "/settings", vOwner(), { regulatoryCountry: "CA" });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const [event] = await rows(`select regulatory_country, changed_by from organization_settings_events where organization_id = $1 order by created_at desc limit 1`, [VALLEY]);
  assert.deepEqual(event, { regulatory_country: "CA", changed_by: V_OWNER });
  // Another organization's setting is its own.
  assert.equal((await rows(`select 1 from organization_settings where organization_id = $1`, [HARBOR])).length, 0);

  assert.equal((await newJob(linked)).status, 201);
  assert.deepEqual([(await eligibility(linked)).status, (await eligibility(linked)).registrationNumber], ["eligible", "71001"]);
});

test("the registration for the organization's country decides: registered elsewhere isn't enough, and the chemical's own number picks between registrations", async () => {
  const product = await publishedProduct({ name: "Canada Only", number: "72001" });
  const valleyChem = await chemical(VALLEY, "Canada Only", { registration_number: "72001" });
  const harborChem = await chemical(HARBOR, "Canada Only", { registration_number: "72001" });
  await setCountry(VALLEY, "CA");
  // Harbor grows in a country the catalog has no registrations for (set directly: the API offers only countries with an authority).
  await setCountry(HARBOR, "US");
  assert.equal((await link(valleyChem, product)).status, 200);
  assert.equal((await link(harborChem, product, {}, token(H_OWNER))).status, 200);
  const v = await eligibility(valleyChem);
  assert.deepEqual([v.status, v.allowed, v.country, v.registrationNumber], ["eligible", true, "CA", "72001"]);
  const h = (await links("GET", `/${harborChem}`, token(H_OWNER))).body.eligibility;
  assert.deepEqual([h.status, h.allowed, h.country], ["unknown", false, "US"]);
  assert.match(h.reason, /no registration for this product in US/);
  assert.equal((await pest("POST", "/todos", token(H_OWNER), plan(harborChem))).status, 400);
  assert.equal((await newJob(valleyChem)).status, 201);

  // Two Canadian registrations with different statuses.
  const pair = await registeredProduct("Pair", "72010", [{ status: "registered", number: "72010" }, { status: "suspended", number: "72011" }]);
  const a = await chemical(VALLEY, "Pair A", { registration_number: "72010" });
  const b = await chemical(VALLEY, "Pair B", { registration_number: "72011" });
  const n = await chemical(VALLEY, "Pair, no number");
  for (const c of [a, b, n]) assert.equal((await link(c, pair, { reason: "Same product, other registration" })).status, 200);
  assert.equal((await eligibility(a)).status, "eligible");
  assert.deepEqual([(await eligibility(b)).status, (await eligibility(b)).registrationNumber], ["ineligible", "72011"]);
  const none = await eligibility(n);
  assert.deepEqual([none.status, none.correctable], ["unknown", true]);
  assert.match(none.reason, /several registrations in CA\. The chemical's registration number isn't recorded/);
});

test("each registration status and archive reason: legal restrictions block, commercial discontinuation doesn't", async () => {
  await setCountry(VALLEY, "CA");
  const cases: [string, string, () => Promise<void>, string, boolean, RegExp | null][] = [];
  const make = async (label: string, number: string, change: (p: string) => Promise<void>, status: string, allowed: boolean, reason: RegExp | null) => {
    const product = await publishedProduct({ name: label, number });
    const c = await chemical(VALLEY, label, { registration_number: number });
    assert.equal((await link(c, product)).status, 200);
    await change(product);
    const e = await eligibility(c);
    assert.deepEqual([label, e.status, e.allowed], [label, status, allowed], JSON.stringify(e));
    if (reason) assert.match(e.reason, reason);
    const job = await newJob(c);
    assert.equal(job.status, allowed ? 201 : 400, `${label}: ${JSON.stringify(job.body)}`);
  };
  void cases;
  await make("Amberly", "73001", async () => {}, "eligible", true, null);
  await make("Brisco", "73002", (p) => setStatus(p, "suspended"), "ineligible", false, /suspended/);
  await make("Corvane", "73003", (p) => setStatus(p, "cancelled"), "ineligible", false, /cancelled/);
  await make("Dellmoor", "73004", (p) => setStatus(p, "discontinued"), "ineligible", false, /verified use-up period/);
  await make("Eskerra", "73005", (p) => setStatus(p, "unknown"), "unknown", false, /status in CA is unknown/);
  await make("Fallowind", "73006", (p) => archiveAs(p, "commercial"), "commercially_discontinued", true, /existing stock can be used/);
  await make("Grisholt", "73007", (p) => archiveAs(p, "regulatory"), "ineligible", false, /regulatory reason/);
  await make("Hathersage", "73008", (p) => archiveAs(p), "unknown", false, /without saying whether/);
  await make("Ivelmere", "73009", async (p) => { await setStatus(p, "suspended"); await archiveAs(p, "commercial"); }, "ineligible", false, /suspended/);

  // The staff archive records the reason kind; restoring clears it.
  const [p] = await rows(`select id, archive_kind from input_products where id = (select product_id from pest_chemical_catalog_links l
                            join pest_chemicals c on c.id = l.chemical_id where c.name = 'Fallowind')`);
  assert.equal(p.archive_kind, "commercial");
  const detail = await staff("GET", `/products/${p.id}`, token(EDITOR));
  assert.equal((await staff("POST", `/products/${p.id}/restore`, token(PUBLISHER, "aal2"), { reason: "Back in stock", expectedVersion: detail.body.version })).status, 200);
  assert.deepEqual(await rows(`select status, archive_kind from input_products where id = $1`, [p.id]), [{ status: "published", archive_kind: null }]);
  const bad = await staff("POST", `/products/${p.id}/archive`, token(ARCHIVER, "aal2"), { reason: "x", expectedVersion: detail.body.version + 1, archiveKind: "maybe" });
  assert.equal(bad.status, 400);
});

test("an open job whose product becomes ineligible: no new tank, but finished work is recorded, the job completes and stock is reconciled", async () => {
  await setCountry(VALLEY, "CA");
  const product = await publishedProduct({ name: "Mid Season", number: "74001" });
  const c = await chemical(VALLEY, "Mid Season", { registration_number: "74001", inventory_qty: 10, inventory_unit: "L" });
  assert.equal((await link(c, product)).status, 200);
  const job = await newJob(c);
  assert.equal(job.status, 201);
  const first = await mix(job.body.id, c, 1, "active", 100);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const before = await rows(`select * from pest_job_mixes where todo_id = $1`, [job.body.id]);

  await setStatus(product, "cancelled");
  const second = await mix(job.body.id, c, 2, "active");
  assert.equal(second.status, 400);
  assert.match(second.body.message, /No new tank can be added to this job: Its registration in CA is cancelled\. Close the tank in use/);
  // Nothing recorded changed.
  assert.deepEqual(await rows(`select * from pest_job_mixes where todo_id = $1`, [job.body.id]), before);
  // Recording a tank as already finished isn't a way around the hold either.
  const sentFinished = await mix(job.body.id, c, 2, "completed", 80);
  assert.equal(sentFinished.status, 400);
  assert.match(sentFinished.body.message, /No new tank can be added/);
  // The tank already in progress is closed, and an owner records a tank applied before the change.
  const close = await pest("POST", `/todos/${job.body.id}/mixes`, vOwner(), {
    client_key: before[0].client_key, water_l: 100, chemicals: [{ chemical_id: c, amount: 100, unit: "ml" }], leftover_l: 0, status: "completed"
  });
  assert.equal(close.status, 200, JSON.stringify(close.body));
  const applied = await pest("POST", `/todos/${job.body.id}/mixes/applied`, vOwner(), {
    client_key: crypto.randomUUID(), mix_number: 2, water_l: 100, chemicals: [{ chemical_id: c, amount: 80, unit: "ml" }],
    applied_at: new Date(Date.now() - 3600_000).toISOString(), reason: "Sprayed this morning before the cancellation was published"
  });
  assert.equal(applied.status, 201, JSON.stringify(applied.body));
  // The open job shows the hold to the planners and mobile.
  const open = await pest("GET", "/todos?status=active", vOwner());
  const held = open.body.find((t: any) => t.id === job.body.id);
  assert.deepEqual([held.chemical_eligibility.status, held.chemical_eligibility.allowed], ["ineligible", false]);
  // Completing records what was applied and deducts it, once.
  const done = await finish(job.body.id);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const again = await pest("POST", `/todos/${job.body.id}/complete`, vOwner(), { notes: "Done" });
  assert.notEqual(again.status, 500);
  const [stock] = await rows(`select inventory_qty from pest_chemicals where id = $1`, [c]);
  assert.ok(Math.abs(Number(stock.inventory_qty) - (10 - 0.18)) < 1e-3, `stock ${stock.inventory_qty}`);
  assert.equal((await rows(`select 1 from pest_control_records where todo_id = $1`, [job.body.id])).length, 1);
  // Reopening isn't possible either way, and a new job is refused.
  assert.equal((await newJob(c)).status, 400);
});

test("a cancelled job can't be reopened while its product is ineligible; a held job loads without importing old mixes", async () => {
  await setCountry(VALLEY, "CA");
  const product = await publishedProduct({ name: "Reopen", number: "75001" });
  const c = await chemical(VALLEY, "Reopen", { registration_number: "75001" });
  assert.equal((await link(c, product)).status, 200);
  const cancelled = await newJob(c);
  const legacy = await newJob(c);
  assert.equal((await pest("PATCH", `/todos/${cancelled.body.id}/status`, vOwner(), { status: "cancelled" })).status, 200);
  await db.query(`update pest_control_todos set progress_snapshot = $2 where id = $1`, [legacy.body.id,
    JSON.stringify({ mixes: [{ mixNumber: 1, waterVolumeL: 100, chemicalAmountMl: 60, status: "completed" }] })]);
  await setStatus(product, "suspended");

  const reopen = await pest("PATCH", `/todos/${cancelled.body.id}/status`, vOwner(), { status: "in_progress" });
  assert.equal(reopen.status, 400);
  assert.match(reopen.body.message, /can't be used on a job/);
  // While on hold the job still loads, but its progress record's old mixes aren't brought in as
  // tanks (the crew can write that record); they stay there.
  const loaded = await pest("GET", `/todos/${legacy.body.id}/mixes`, vOwner());
  assert.equal(loaded.status, 200, JSON.stringify(loaded.body));
  assert.deepEqual(loaded.body.mixes, []);
  assert.equal((await rows(`select count(*)::int n from pest_job_mixes where todo_id = $1`, [legacy.body.id]))[0].n, 0);
  assert.equal((await rows(`select jsonb_array_length(progress_snapshot->'mixes') n from pest_control_todos where id = $1`, [legacy.body.id]))[0].n, 1);
  // An unlinked chemical's legacy mixes still come in as before.
  const unlinked = await chemical(VALLEY, "Unlinked Legacy");
  const old = await newJob(unlinked);
  await db.query(`update pest_control_todos set progress_snapshot = $2 where id = $1`, [old.body.id,
    JSON.stringify({ mixes: [{ mixNumber: 1, waterVolumeL: 100, chemicalAmountMl: 60, status: "completed" }] })]);
  assert.equal((await pest("GET", `/todos/${old.body.id}/mixes`, vOwner())).status, 200);
  assert.equal((await rows(`select amount_source from pest_job_mixes where todo_id = $1`, [old.body.id]))[0].amount_source, "planned_estimate");
  // Cancelling an open held job works.
  assert.equal((await pest("PATCH", `/todos/${legacy.body.id}/status`, vOwner(), { status: "cancelled" })).status, 200);
});

test("unlinking, relinking, editing the number, deactivating and reactivating can't get around a block", async () => {
  await setCountry(VALLEY, "CA");
  const blocked = await publishedProduct({ name: "Blocked", number: "76001" });
  const other = await publishedProduct({ name: "Unrelated Product", number: "76002" });
  const right = await publishedProduct({ name: "Correct Product", number: "76003" });
  // The chemical carries the correct product's number but was linked to the wrong one (with a reason, 0184).
  const c = await chemical(VALLEY, "Mislinked", { registration_number: "76003" });
  assert.equal((await link(c, blocked, { reason: "Looked like the same product" })).status, 200);
  const caught = await chemical(VALLEY, "Blocked", { registration_number: "76001" });
  assert.equal((await link(caught, blocked)).status, 200);
  // Its own number isn't one of the linked product's registrations: unknown, never judged by 76001.
  assert.deepEqual([(await eligibility(c)).status, (await eligibility(c)).correctable], ["unknown", true]);
  await setStatus(blocked, "suspended");
  assert.equal((await eligibility(c)).status, "unknown");
  assert.equal((await eligibility(caught)).status, "ineligible");

  for (const chem of [c, caught]) {
    const unlink = await links("POST", `/${chem}/unlink`, both(), { expectedVersion: 1, reason: "Get it working again" });
    assert.equal(unlink.status, 409);
    assert.equal(unlink.body.code, "ineligible");
    assert.match(unlink.body.message, /can't be unlinked: link it to the correct product instead/);
  }
  const relink = await link(caught, other, { reason: "A different product entirely" });
  assert.equal(relink.status, 409);
  assert.match(relink.body.message, /only be relinked to a product whose registration number matches/);
  // Its number can't be edited to fit another product.
  const edit = await pest("PUT", `/chemicals/${caught}`, vOwner(), { name: "Blocked", registration_number: "76002", inventory_qty: 12.5, inventory_unit: "L" });
  assert.equal(edit.status, 409, JSON.stringify(edit.body));
  assert.match(edit.body.message, /registration number can't be changed meanwhile/);
  assert.equal((await rows(`select registration_number from pest_chemicals where id = $1`, [caught]))[0].registration_number, "76001");
  // Other edits and stock changes still work.
  assert.equal((await pest("POST", `/chemicals/${caught}/restock`, vOwner(), { amount: 1 })).status, 200);

  // Deactivating then reactivating changes nothing: the check reads the link.
  assert.equal((await pest("POST", `/chemicals/${caught}/deactivate`, vOwner(), { reason: "Suspended" })).status, 200);
  assert.equal((await links("POST", `/${caught}/unlink`, both(), { expectedVersion: 1, reason: "Now inactive" })).status, 409);
  assert.equal((await pest("POST", `/chemicals/${caught}/reactivate`, vOwner(), { reason: "Try again" })).status, 200);
  assert.equal((await newJob(caught)).status, 400);

  // A wrong link is corrected to the product the chemical's own number belongs to.
  const fixed = await link(c, right, { reason: "The label says 76003: Correct Product" });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.equal((await newJob(c)).status, 201);
  const history = await rows(`select action from pest_chemical_catalog_link_events where chemical_id = $1 order by seq`, [c]);
  assert.deepEqual(history.map((h) => h.action), ["linked", "relinked"]);
  // An allowed link can still be removed as before.
  const unlinked = await links("POST", `/${c}/unlink`, both(), { expectedVersion: 2, reason: "Checking the label" });
  assert.equal(unlinked.status, 200, JSON.stringify(unlinked.body));
});

test("the planners get each chemical's eligibility; the links pages show it for the link and every candidate", async () => {
  await setCountry(VALLEY, "CA");
  const ok = await publishedProduct({ name: "Fine Product", number: "77001" });
  const bad = await publishedProduct({ name: "Brambleton", number: "77002" });
  await setStatus(bad, "cancelled");
  const legacy = await chemical(VALLEY, "Legacy");
  const good = await chemical(VALLEY, "Fine Product", { registration_number: "77001" });
  const held = await chemical(VALLEY, "Brambleton", { registration_number: "77002" });
  assert.equal((await link(good, ok)).status, 200);
  assert.equal((await link(held, bad)).status, 200);

  const list = await pest("GET", "/chemicals", vOwner());
  const by = Object.fromEntries(list.body.map((c: any) => [c.id, c]));
  assert.equal(by[legacy].eligibility, undefined);
  assert.equal(by[good].eligibility.status, "eligible");
  assert.deepEqual([by[held].eligibility.status, by[held].eligibility.allowed], ["ineligible", false]);

  const overview = await links("GET", "", vOwner());
  assert.equal(overview.body.regulatoryCountry, "CA");
  const item = overview.body.items.find((i: any) => i.chemical.id === held);
  assert.equal(item.eligibility.status, "ineligible");
  const detail = await links("GET", `/${legacy}?productId=${bad}`, vOwner());
  assert.equal(detail.body.eligibility.status, "unlinked");
  assert.equal(detail.body.productEligibility[bad].status, "ineligible");
  // Another organization's chemicals and eligibility stay out of reach.
  assert.equal((await links("GET", `/${held}`, token(H_OWNER))).status, 404);
  const harborList = await pest("GET", "/chemicals", token(H_OWNER));
  assert.equal(harborList.body.length, 0);
});

// ── review follow-ups: the applicable registration, corrections, tanks, offline times ──

const correct = async (chemicalId: string, registrationNumber: string, reason: string, tok = vOwner()) => {
  const detail = await links("GET", `/${chemicalId}`, tok);
  return links("POST", `/${chemicalId}/registration-correction`, tok, { expectedVersion: detail.body.linkVersion ?? 1, registrationNumber, reason });
};

test("a chemical is judged only by its own registration in the country, never by another registration of the same product", async () => {
  await setCountry(VALLEY, "CA");
  // One Canadian registration, but the chemical carries a different number (linked with a reason, 0184).
  const single = await publishedProduct({ name: "Single Reg", number: "78001" });
  const mismatched = await chemical(VALLEY, "Single Reg, other number", { registration_number: "78999" });
  const unnumbered = await chemical(VALLEY, "Single Reg, no number");
  assert.equal((await link(mismatched, single, { reason: "Same trade name on the jug" })).status, 200);
  assert.equal((await link(unnumbered, single)).status, 200);
  const m = await eligibility(mismatched);
  assert.deepEqual([m.status, m.allowed, m.correctable, m.registrationStatus ?? null], ["unknown", false, true, null]);
  assert.match(m.reason, /registration number \(78999\) isn't one of this product's registrations in CA/);
  assert.equal((await newJob(mismatched)).status, 400);
  const u = await eligibility(unnumbered);
  assert.deepEqual([u.status, u.registrationNumber, u.registrationBasis], ["eligible", "78001", "only_registration"]);

  // Two Canadian registrations: the suspended one the chemical carries applies, even though the other is registered.
  const pair = await registeredProduct("Split Reg", "78010", [{ status: "suspended", number: "78010" }, { status: "registered", number: "78011" }]);
  const onSuspended = await chemical(VALLEY, "Split Reg", { registration_number: "78010" });
  assert.equal((await link(onSuspended, pair)).status, 200);
  const s = await eligibility(onSuspended);
  assert.deepEqual([s.status, s.registrationNumber, s.registrationBasis, s.correctable], ["ineligible", "78010", "number", false]);

  // Commercial archiving keeps a product usable only when the chemical's own registration is registered.
  const sold = await publishedProduct({ name: "Sold Out", number: "78020" });
  const soldRight = await chemical(VALLEY, "Sold Out", { registration_number: "78020" });
  const soldWrong = await chemical(VALLEY, "Sold Out, other number", { registration_number: "78021" });
  assert.equal((await link(soldRight, sold)).status, 200);
  assert.equal((await link(soldWrong, sold, { reason: "Same trade name on the jug" })).status, 200);
  await archiveAs(sold, "commercial");
  assert.equal((await eligibility(soldRight)).status, "commercially_discontinued");
  assert.equal((await eligibility(soldWrong)).status, "unknown");
  assert.equal((await newJob(soldWrong)).status, 400);
});

test("a wrong or missing registration number is corrected by an owner or admin, audited, and never overrides a registration's status", async () => {
  await setCountry(VALLEY, "CA");
  const pair = await registeredProduct("Two Regs", "79010", [{ status: "suspended", number: "79010" }, { status: "registered", number: "79011" }]);
  const typo = await chemical(VALLEY, "Two Regs typo", { registration_number: "79101" });
  const blank = await chemical(VALLEY, "Two Regs blank");
  const genuine = await chemical(VALLEY, "Two Regs genuine", { registration_number: "79010" });
  for (const c of [typo, blank, genuine]) assert.equal((await link(c, pair, { reason: "Same product, checked the label" })).status, 200);
  assert.equal((await eligibility(typo)).status, "unknown");
  assert.equal((await eligibility(blank)).status, "unknown");

  // Only owners and admins, with a reason, to one of the product's registrations in the country.
  assert.equal((await correct(typo, "79011", "Typo when the chemical was added", both())).status, 403);
  assert.equal((await correct(typo, "79011", "typo")).status, 400);
  const notOnProduct = await correct(typo, "79999", "Typo when the chemical was added");
  assert.equal(notOnProduct.status, 400);
  assert.match(notOnProduct.body.message, /isn't a registration in CA of any product in the catalog/);
  // A number that already matches a registration: that registration's status applies, no correction.
  const refused = await correct(genuine, "79011", "Use the registered one instead");
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "ineligible");
  assert.equal((await rows(`select registration_number from pest_chemicals where id = $1`, [genuine]))[0].registration_number, "79010");

  // Correcting to the suspended registration keeps it blocked: no override.
  const toSuspended = await correct(blank, "79010", "The jug says PCP 79010, it was left blank");
  assert.equal(toSuspended.status, 200, JSON.stringify(toSuspended.body));
  assert.deepEqual([toSuspended.body.eligibility.status, toSuspended.body.eligibility.allowed], ["ineligible", false]);
  assert.equal((await newJob(blank)).status, 400);
  // Correcting to the registered one allows it, and the history keeps what changed and why.
  const before = await links("GET", `/${typo}`, vOwner());
  const fixed = await correct(typo, "79011", "Digits swapped when the chemical was added");
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.equal(fixed.body.linkVersion, before.body.linkVersion + 1);
  assert.equal((await newJob(typo)).status, 201);
  const [event] = await rows(`select action, reason, actor_user_id, details from pest_chemical_catalog_link_events where chemical_id = $1 order by seq desc limit 1`, [typo]);
  assert.deepEqual([event.action, event.reason, event.actor_user_id], ["registration_corrected", "Digits swapped when the chemical was added", V_OWNER]);
  assert.deepEqual([event.details.previousNumber, event.details.number, event.details.eligibilityBefore.status, event.details.eligibilityAfter.status],
    ["79101", "79011", "unknown", "eligible"]);
  // A stale page can't save over it, and an allowed chemical is edited the usual way.
  assert.equal((await links("POST", `/${typo}/registration-correction`, vOwner(), { expectedVersion: before.body.linkVersion, registrationNumber: "79011", reason: "Digits swapped again" })).status, 409);
  assert.equal((await correct(typo, "79011", "Nothing to correct here")).status, 400);
  // The usual edit is still refused for a blocked chemical.
  const edit = await pest("PUT", `/chemicals/${blank}`, vOwner(), { name: "Two Regs blank", registration_number: "79011", inventory_qty: 12.5, inventory_unit: "L" });
  assert.equal(edit.status, 409);
  // Unlinking stays refused.
  assert.equal((await links("POST", `/${blank}/unlink`, vOwner(), { expectedVersion: (await links("GET", `/${blank}`, vOwner())).body.linkVersion, reason: "Remove it" })).status, 409);
});

test("on hold, no tank can be added in any form; an owner or admin records a tank applied before the hold, with when and why", async () => {
  await setCountry(VALLEY, "CA");
  const product = await publishedProduct({ name: "Held Tanks", number: "79501" });
  const c = await chemical(VALLEY, "Held Tanks", { registration_number: "79501" });
  assert.equal((await link(c, product)).status, 200);
  const job = await newJob(c);
  const started = await mix(job.body.id, c, 1, "active", 100);
  assert.equal(started.status, 201);
  // While allowed, the after-the-fact route isn't used.
  const early = await pest("POST", `/todos/${job.body.id}/mixes/applied`, vOwner(), {
    client_key: crypto.randomUUID(), mix_number: 2, water_l: 100, chemicals: [], applied_at: new Date().toISOString(), reason: "Not on hold yet, should fail"
  });
  assert.equal(early.status, 409);
  await setStatus(product, "suspended");

  for (const status of ["active", "completed"] as const) {
    const r = await mix(job.body.id, c, 2, status);
    assert.equal(r.status, 400, `${status}: ${JSON.stringify(r.body)}`);
  }
  const body = (extra: Record<string, unknown> = {}) => ({
    client_key: crypto.randomUUID(), mix_number: 2, water_l: 100, chemicals: [{ chemical_id: c, amount: 60, unit: "ml" }],
    leftover_l: 5, applied_at: new Date(Date.now() - 7200_000).toISOString(), reason: "Phone was offline, tank applied at 8:00", ...extra
  });
  const applied = (payload: Record<string, unknown>, tok = vOwner()) => pest("POST", `/todos/${job.body.id}/mixes/applied`, tok, payload);
  assert.equal((await applied(body(), both())).status, 403);
  assert.equal((await applied(body())).status, 409, "the tank in use is closed first");
  const close = await pest("POST", `/todos/${job.body.id}/mixes`, vOwner(), {
    client_key: started.body.mix.client_key, water_l: 100, chemicals: [{ chemical_id: c, amount: 100, unit: "ml" }], leftover_l: 0, status: "completed"
  });
  assert.equal(close.status, 200, JSON.stringify(close.body));
  assert.equal((await applied(body({ reason: "short" }))).status, 400);
  assert.equal((await applied(body({ applied_at: new Date(Date.now() + 3600_000).toISOString() }))).status, 400);
  assert.equal((await applied(body({ applied_at: "2020-01-01T00:00:00Z" }))).status, 400);
  assert.equal((await applied(body({ applied_at: undefined }))).status, 400);
  const payload = body();
  const recorded = await applied(payload);
  assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
  const m = recorded.body.mix;
  assert.deepEqual([m.status, m.entry_kind, m.mix_number, m.eligibility_snapshot.status], ["completed", "applied_record", 2, "ineligible"]);
  assert.equal(new Date(m.device_started_at).toISOString(), payload.applied_at);
  assert.ok(new Date(m.started_at).getTime() > new Date(payload.applied_at as string).getTime(), "GrowLink's own time is when it was recorded");
  // A retry returns the same entry; nothing doubles.
  const retry = await applied(payload);
  assert.deepEqual([retry.status, retry.body.mix.id], [200, m.id]);
  const [rev] = await rows(`select action, reason, changed_by from pest_job_mix_revisions where mix_id = $1`, [m.id]);
  assert.deepEqual(rev, { action: "created", reason: "Phone was offline, tank applied at 8:00", changed_by: V_OWNER });
  // Its key can't be reused as a crew tank, and nothing else was added.
  assert.equal((await rows(`select count(*)::int n from pest_job_mixes where todo_id = $1`, [job.body.id]))[0].n, 2);
});

test("an offline tank keeps when it was done on the device, when GrowLink received it, and that it was queued offline", async () => {
  await setCountry(VALLEY, "CA");
  const c = await chemical(VALLEY, "Unlinked Offline");
  const job = await newJob(c);
  const startedOnPhone = new Date(Date.now() - 5400_000).toISOString();
  const key = crypto.randomUUID();
  const start = await pest("POST", `/todos/${job.body.id}/mixes`, vOwner(), {
    client_key: key, mix_number: 1, water_l: 100, chemicals: [{ chemical_id: c, amount: 50, unit: "ml" }],
    device_recorded_at: startedOnPhone, recorded_offline: true
  });
  assert.equal(start.status, 201, JSON.stringify(start.body));
  const closedOnPhone = new Date(Date.now() - 1800_000).toISOString();
  const close = await pest("POST", `/todos/${job.body.id}/mixes`, vOwner(), {
    client_key: key, water_l: 100, chemicals: [{ chemical_id: c, amount: 50, unit: "ml" }], leftover_l: 2, status: "completed",
    device_recorded_at: closedOnPhone, recorded_offline: true
  });
  assert.equal(close.status, 200, JSON.stringify(close.body));
  const [m] = await rows(`select * from pest_job_mixes where client_key = $1`, [key]);
  assert.equal(new Date(m.device_started_at).toISOString(), startedOnPhone);
  assert.equal(new Date(m.device_ended_at).toISOString(), closedOnPhone);
  assert.ok(new Date(m.started_at).getTime() > new Date(startedOnPhone).getTime());
  const revs = await rows(`select action, device_recorded_at, recorded_offline, changed_at, changed_by from pest_job_mix_revisions where mix_id = $1 order by revision`, [m.id]);
  assert.deepEqual(revs.map((r) => [r.action, new Date(r.device_recorded_at).toISOString(), r.recorded_offline, r.changed_by]),
    [["created", startedOnPhone, true, V_OWNER], ["leftover", closedOnPhone, true, V_OWNER]]);
  for (const r of revs) assert.ok(new Date(r.changed_at).getTime() > new Date(r.device_recorded_at).getTime(), "changed_at is when it synced");

  // An online change without device times still works and keeps them empty; a clock far ahead is refused.
  const plain = await mix(job.body.id, c, 2, "active");
  assert.equal(plain.status, 201);
  assert.equal(plain.body.mix.device_started_at, null);
  const ahead = await pest("POST", `/todos/${job.body.id}/mixes`, vOwner(), {
    client_key: crypto.randomUUID(), mix_number: 3, water_l: 100, chemicals: [], device_recorded_at: new Date(Date.now() + 3 * 86400_000).toISOString()
  });
  assert.equal(ahead.status, 400);
  assert.match(ahead.body.message, /clock is ahead/);
  assert.equal((await pest("POST", `/todos/${job.body.id}/mixes`, vOwner(), {
    client_key: crypto.randomUUID(), mix_number: 3, water_l: 100, chemicals: [], device_recorded_at: "yesterday"
  })).status, 400);
});

test("linked to the wrong product and carrying a wrong number: correct the number, then relink; each step is recorded and nothing unblocks early", async () => {
  await setCountry(VALLEY, "CA");
  const wrong = await publishedProduct({ name: "Wrong Pick", number: "79601" });
  const right = await publishedProduct({ name: "Right Pick", number: "79602" });
  const c = await chemical(VALLEY, "Right Pick (typo)", { registration_number: "79620" });
  assert.equal((await link(c, wrong, { reason: "Picked from a similar name" })).status, 200);
  assert.equal((await eligibility(c)).status, "unknown");
  // Relinking straight away is refused: the chemical's number matches neither.
  assert.equal((await link(c, right, { reason: "It is Right Pick" })).status, 409);
  // The number is corrected to Right Pick's registration: still blocked on Wrong Pick.
  const corrected = await correct(c, "79602", "Typo: the label says 79602");
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  assert.deepEqual([corrected.body.onLinkedProduct, corrected.body.eligibility.allowed], [false, false]);
  assert.equal((await newJob(c)).status, 400);
  // Then relinked through the usual link: allowed now that the numbers match.
  const relinked = await link(c, right, { reason: "Label says Right Pick 79602" });
  assert.equal(relinked.status, 200, JSON.stringify(relinked.body));
  assert.equal((await eligibility(c)).status, "eligible");
  assert.equal((await newJob(c)).status, 201);
  const history = await rows(`select action, registration_match from pest_chemical_catalog_link_events where chemical_id = $1 order by seq`, [c]);
  assert.deepEqual(history.map((h) => [h.action, h.registration_match]), [["linked", "conflict"], ["registration_corrected", "conflict"], ["relinked", "match"]]);
});
