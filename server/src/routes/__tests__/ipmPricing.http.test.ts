// Negotiated prices (A4a, migration 0186) through the REAL app.ts, on PGlite
// with 0169, 0170, the 0173 truncate guard, the settings part of 0177, 0178,
// 0179, 0180, 0181 and 0186 applied verbatim, every query as service_role (as
// PostgREST runs the server's), so grants count. Products are published
// through the platform library routes, as GrowLink staff would. Every
// product, company, number and price here is fictional and exists only in
// this test database.
// Run: node --require tsx/cjs --test src/routes/__tests__/ipmPricing.http.test.ts
import { test, before, after, beforeEach, mock } from "node:test";
import crypto from "crypto";
import assert from "node:assert/strict";
import type { AddressInfo } from "net";
import type { Server } from "http";
import type { Router } from "express";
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
const V_OWNER = "bbbbbbbb-0000-4000-8000-000000000001";
const V_VIEW = "bbbbbbbb-0000-4000-8000-000000000002"; // ipm:view
const V_EDIT = "bbbbbbbb-0000-4000-8000-000000000003"; // ipm:view + ipm:edit
const V_NONE = "bbbbbbbb-0000-4000-8000-000000000004"; // pest:view only
const V_PRICE_VIEW = "bbbbbbbb-0000-4000-8000-000000000005"; // ipm:view + pricing:view
const V_PRICE_EDIT = "bbbbbbbb-0000-4000-8000-000000000006"; // ipm:view + pricing:view + pricing:edit
const V_EDIT_BLIND = "bbbbbbbb-0000-4000-8000-000000000007"; // ipm:view + ipm:edit + pricing:edit, no pricing:view
const H_OWNER = "cccccccc-0000-4000-8000-000000000001";
const USERS = [OWNER, EDITOR, PUBLISHER, ARCHIVER, DIRECTORY, V_OWNER, V_VIEW, V_EDIT, V_NONE, V_PRICE_VIEW, V_PRICE_EDIT, V_EDIT_BLIND, H_OWNER];
const STAFF: [string, string[]][] = [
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
const signed: string[] = [];

function token(sub: string, aal: "aal1" | "aal2" = "aal1") {
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${enc({ alg: "HS256" })}.${enc({ sub, aal, role: "authenticated" })}.sig`;
}

async function resetDatabase() {
  db = new PGlite();
  stored.clear();
  signed.length = 0;
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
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
      ('${VALLEY}', '${V_VIEW}', 'member', '{"ipm:view": true}'),
      ('${VALLEY}', '${V_EDIT}', 'member', '{"ipm:view": true, "ipm:edit": true}'),
      ('${VALLEY}', '${V_NONE}', 'member', '{"pest:view": true, "pest:edit": true}'),
      ('${VALLEY}', '${V_PRICE_VIEW}', 'member', '{"ipm:view": true, "pricing:view": true}'),
      ('${VALLEY}', '${V_PRICE_EDIT}', 'member', '{"ipm:view": true, "pricing:view": true, "pricing:edit": true}'),
      ('${VALLEY}', '${V_EDIT_BLIND}', 'member', '{"ipm:view": true, "ipm:edit": true, "pricing:edit": true}'),
      ('${HARBOR}', '${H_OWNER}', 'owner', '{}');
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
  await db.exec(settingsPart);
  await db.exec(migration("0178_platform_staff_delegation.sql"));
  await db.exec(migration("0179_product_libraries.sql"));
  await db.exec(migration("0180_library_csv_import.sql"));
  await db.exec(migration("0181_customer_catalog.sql"));
  await db.exec(migration("0186_input_prices.sql"));
  for (const [user, perms] of STAFF) {
    await db.query(`insert into platform_staff (user_id, status, permissions, granted_by, updated_by) values ($1, 'active', $2, $3, $3)`, [user, perms, OWNER]);
  }
}

async function enableIpm(org: string) {
  await db.query(`insert into organization_features (organization_id, feature_key, enabled) values ($1, 'ipm', true)
                  on conflict (organization_id, feature_key) do update set enabled = true`, [org]);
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
              if (stored.has(p) && !o?.upsert) return { data: null, error: { message: "The resource already exists" } };
              await db.query(`insert into storage.objects (bucket_id, name, version, metadata) values ($1, $2, $3, '{}')
                              on conflict (bucket_id, name) do update set version = excluded.version`, [bucket, p, crypto.randomUUID()]);
              stored.set(p, Buffer.from(buf));
              return { data: { path: p }, error: null };
            },
            createSignedUrl: async (p: string, seconds: number) => {
              assert.equal(bucket, "input-library");
              signed.push(p);
              return stored.has(p) ? { data: { signedUrl: `https://storage.test/${bucket}/${p}?expires=${seconds}` }, error: null } : { data: null, error: { message: "missing" } };
            }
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
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.8.0.${testIp}` };
  if (tok) headers.authorization = `Bearer ${tok}`;
  const res = await fetch(`${baseUrl}/api${prefix}${url}`, { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}
const staff = (method: string, url: string, tok: string, payload?: unknown) => request("/platform/library", method, url, tok, payload);
const cat = (method: string, url: string, tok: string | null, payload?: unknown) => request("/ipm/catalog", method, url, tok, payload);
async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}
async function upload(productId: string, kind: string, text: string): Promise<string> {
  const form = new FormData();
  for (const [k, v] of Object.entries({ kind, title: `${kind} ${text}`, sourceUrl: "https://example.test/source", reason: "Document added" })) form.append(k, v);
  form.append("file", new Blob([new Uint8Array(Buffer.from(`%PDF-1.4\n% fictional ${kind}: ${text}\n%%EOF\n`))], { type: "application/pdf" }), `${kind}.pdf`);
  const res = await fetch(`${baseUrl}/api/platform/library/products/${productId}/documents`, {
    method: "POST", headers: { authorization: `Bearer ${token(EDITOR)}`, "x-forwarded-for": `10.8.0.${testIp}` }, body: form
  });
  const b = (await res.json()) as Record<string, any>;
  assert.equal(res.status, 201, JSON.stringify(b));
  return b.result.documentId as string;
}
async function verify(documentId: string) {
  const r = await staff("POST", `/documents/${documentId}/verify`, token(EDITOR), { note: "Compared with the fictional source", documentDate: "2026-01-15" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}

const MAKERS = ["Alderbrook Agro", "Birchwater Biologic", "Cedarvale Crop Care", "Dunmore Labs"];
let makers = 0;
async function makeManufacturer(): Promise<string> {
  const r = await staff("POST", "/manufacturers", token(DIRECTORY), { data: { name: MAKERS[makers++ % MAKERS.length], countryCode: "CA" }, reason: "Test directory entry" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.result.id;
}
async function makeSupplier(name: string): Promise<string> {
  const r = await staff("POST", "/suppliers", token(DIRECTORY), { data: { name, countryCode: "CA" }, reason: "Test directory entry" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.result.id;
}

type Published = { productId: string; labelId: string; manufacturerId: string; version: number; data: Record<string, any>; packageKeys: string[] };

function cropData(name: string, number: string, manufacturerId: string, labelId: string, extra: Record<string, unknown> = {}) {
  return {
    tradeName: name, manufacturerId, category: "fungicide", classification: "conventional", formulation: "SC",
    description: "Fictional description", notes: "STAFF-ONLY internal note",
    actives: [{ ingredientName: "examplestrobin", concentrationValue: 250, concentrationUnit: "g/L", resistanceScheme: "FRAC", resistanceGroup: "11" }],
    registrations: [{ registrationNumber: number, registrant: "Example Maker", registrationStatus: "registered", labelDocumentId: labelId }],
    documents: [{ documentId: labelId, role: "label" }],
    uses: [{
      labelDocumentId: labelId, registrationNumber: number, crop: "Greenhouse pepper", environment: "greenhouse",
      targets: ["Powdery mildew"], applicationMethods: ["Foliar spray"], rateMin: 0.5, rateMax: 1, rateUnit: "L", rateBasis: "per_hectare",
      reiHours: 12, phiDays: 1
    }],
    packages: [{ sizeValue: 1, sizeUnit: "L", containerType: "Jug" }, { sizeValue: 10, sizeUnit: "L", containerType: "Drum" }],
    ...extra
  };
}

/** A crop protection product, published by GrowLink staff. */
async function publishedProduct(name = "Example Fungicide", number = "99001"): Promise<Published> {
  const manufacturerId = await makeManufacturer();
  const created = await staff("POST", "/products", token(EDITOR), { library: "crop_protection", data: { tradeName: name, manufacturerId }, reason: "New draft" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const productId = created.body.result.productId as string;
  const labelId = await upload(productId, "label", `${name} v1`);
  await verify(labelId);
  const data = cropData(name, number, manufacturerId, labelId);
  const saved = await staff("PUT", `/products/${productId}/draft`, token(EDITOR), { data, reason: "Label details", expectedVersion: created.body.result.version });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const pub = await staff("POST", `/products/${productId}/publish`, token(PUBLISHER, "aal2"), { reason: "First release", expectedVersion: saved.body.result.version });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  const detail = await staff("GET", `/products/${productId}`, token(EDITOR));
  return {
    productId, labelId, manufacturerId, version: detail.body.version, data,
    packageKeys: (detail.body.published.packages as { packageKey: string }[]).map((p) => p.packageKey)
  };
}

/** Publish a new version with changes (staff). */
async function republish(p: Published, change: (data: Record<string, any>) => Record<string, any>): Promise<Published> {
  const detail = await staff("GET", `/products/${p.productId}`, token(EDITOR));
  const packages = (detail.body.published.packages as any[]).map((k) => ({ packageKey: k.packageKey, sizeValue: k.sizeValue, sizeUnit: k.sizeUnit, containerType: k.containerType }));
  const data = change({ ...p.data, packages });
  const saved = await staff("PUT", `/products/${p.productId}/draft`, token(EDITOR), { data, reason: "Update", expectedVersion: detail.body.version });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const pub = await staff("POST", `/products/${p.productId}/publish`, token(PUBLISHER, "aal2"), { reason: "New version", expectedVersion: saved.body.result.version });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  const after = await staff("GET", `/products/${p.productId}`, token(EDITOR));
  return { ...p, data, version: after.body.version, packageKeys: (after.body.published.packages as any[]).map((k) => k.packageKey) };
}

const vOwner = () => token(V_OWNER);
const hOwner = () => token(H_OWNER);

const price = (method: string, url: string, tok: string | null, payload?: unknown) => request("/ipm/pricing", method, url, tok, payload);

/** Enable a product for Valley with the given supplier/package combinations; returns option ids in order. */
async function combinations(p: Published, combos: { supplierId?: string | null; packageKey?: string | null; preferred?: boolean }[], org = VALLEY, tok = vOwner()): Promise<string[]> {
  assert.equal((await cat("POST", `/products/${p.productId}/enable`, tok, {})).status, 200);
  const v = (await cat("GET", `/products/${p.productId}`, tok)).body.mine.version;
  const put = await cat("PUT", `/products/${p.productId}/options`, tok, { expectedVersion: v, options: combos });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const ids: string[] = [];
  for (const c of combos) {
    const r = await rows<{ id: string }>(`select id from organization_input_product_options where organization_id = $1 and product_id = $2
                                          and supplier_id is not distinct from $3 and package_key is not distinct from $4`,
      [org, p.productId, c.supplierId ?? null, c.packageKey ?? null]);
    ids.push(r[0].id);
  }
  return ids;
}

async function setPrice(optionId: string, effectiveFrom: string, amount: string, currency = "CAD", tok = vOwner(), extra: Record<string, unknown> = {}) {
  return price("POST", `/options/${optionId}/prices`, tok, { effectiveFrom, amount, currency, ...extra });
}
async function at(optionId: string, date: string, tok = vOwner()) {
  const r = await price("GET", `/options/${optionId}/at?date=${date}`, tok);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

/** A biological whose packages list organisms (fictional). */
async function biological(name: string): Promise<Published> {
  const manufacturerId = await makeManufacturer();
  const created = await staff("POST", "/products", token(EDITOR), { library: "biological", data: { tradeName: name, manufacturerId }, reason: "New draft" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const productId = created.body.result.productId as string;
  const sheetId = await upload(productId, "product_sheet", `${name} sheet`);
  await verify(sheetId);
  const data = {
    tradeName: name, manufacturerId, releaseMethods: ["Hang sachets"],
    organisms: [
      { key: "a", scientificName: "Exampleseius fictus", organismType: "mite", lifeStage: "Adults" },
      { key: "b", scientificName: "Examplecoris testus", organismType: "insect", lifeStage: "Adults" }
    ],
    targets: [{ targetName: "Thrips" }],
    documents: [{ documentId: sheetId, role: "product_sheet" }],
    packages: [
      { sizeValue: 100, sizeUnit: "count", containerType: "Sachet box", contents: [{ organismKey: "a", quantity: 25000000, unit: "organisms" }] },
      { sizeValue: 500, sizeUnit: "mL", containerType: "Bottle", contents: [{ organismKey: "a", quantity: 25000, unit: "organisms" }, { organismKey: "b", quantity: 500, unit: "organisms" }] },
      { sizeValue: 1, sizeUnit: "L", containerType: "Tub", contents: [{ organismKey: "a", quantity: 250, unit: "g" }] }
    ]
  };
  const saved = await staff("PUT", `/products/${productId}/draft`, token(EDITOR), { data, reason: "Sheet details", expectedVersion: created.body.result.version });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const pub = await staff("POST", `/products/${productId}/publish`, token(PUBLISHER, "aal2"), { reason: "Release", expectedVersion: saved.body.result.version });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  const detail = await staff("GET", `/products/${productId}`, token(EDITOR));
  return { productId, labelId: sheetId, manufacturerId, version: detail.body.version, data,
           packageKeys: (detail.body.published.packages as { packageKey: string }[]).map((k) => k.packageKey) };
}

function pricingRoutes(): { method: string; url: string }[] {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { ipmPricingRouter } = require("../ipmPricing") as { ipmPricingRouter: Router };
  const out: { method: string; url: string }[] = [];
  for (const layer of (ipmPricingRouter as any).stack) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) {
      out.push({ method: method.toUpperCase(), url: String(layer.route.path).replace("/ipm/pricing", "").replace(/:[A-Za-z]+/g, "dddddddd-0000-4000-8000-000000000001") });
    }
  }
  return out;
}

// ── access ───────────────────────────────────────────────────────────────────

test("every pricing route is refused until GrowLink enables IPM, and needs a signed-in member", async () => {
  const routes = pricingRoutes();
  assert.equal(routes.length, 6);
  for (const r of routes) {
    assert.equal((await price(r.method, r.url, null, r.method === "GET" ? undefined : {})).status, 401, `${r.method} ${r.url}`);
    const res = await price(r.method, r.url, vOwner(), r.method === "GET" ? undefined : {});
    assert.equal(res.status, 403, `${r.method} ${r.url}`);
    assert.equal(res.body.code, "FEATURE_NOT_ENABLED", `${r.method} ${r.url}`);
  }
});

test("only pricing:view sees prices, and changing them needs pricing:edit as well; IPM and Pest Control access alone get nothing", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const north = await makeSupplier("Northfield Supply");
  const [jug] = await combinations(p, [{ supplierId: north, packageKey: p.packageKeys[0] }]);
  for (const user of [V_NONE, V_VIEW, V_EDIT]) {
    assert.equal((await price("GET", "/", token(user))).status, 403, user);
    assert.equal((await price("GET", `/options/${jug}/at?date=2027-03-01`, token(user))).status, 403, user);
    assert.equal((await price("GET", `/options/${jug}/history`, token(user))).status, 403, user);
  }
  // pricing:edit without pricing:view can't change prices either.
  assert.equal((await setPrice(jug, "2027-01-01", "19.50", "CAD", token(V_EDIT_BLIND))).status, 403);
  assert.equal((await setPrice(jug, "2027-01-01", "19.50", "CAD", token(V_PRICE_VIEW))).status, 403);
  assert.equal((await price("GET", "/?year=2027", token(V_PRICE_VIEW))).status, 200);
  const made = await setPrice(jug, "2027-01-01", "19.50", "CAD", token(V_PRICE_EDIT));
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.entry.createdByName.length > 0, true);
  assert.equal((await price("POST", "/confirm", token(V_PRICE_VIEW), { entryIds: [made.body.entry.id] })).status, 403);
  assert.equal((await price("POST", `/entries/${made.body.entry.id}/withdraw`, token(V_PRICE_VIEW), { reason: "Wrong" })).status, 403);

  // No other response carries a price: the catalog shows the organization's
  // combinations without one.
  const mine = await cat("GET", `/products/${p.productId}`, token(V_VIEW));
  assert.equal(mine.status, 200);
  assert.doesNotMatch(JSON.stringify(mine.body), /19\.5|"amount"|"price/i);
  const search = await cat("GET", "/products?scope=mine", token(V_VIEW));
  assert.doesNotMatch(JSON.stringify(search.body), /19\.5|"amount"/);
});

test("organizations never see or change each other's prices", async () => {
  await enableIpm(VALLEY);
  await enableIpm(HARBOR);
  const p = await publishedProduct();
  const north = await makeSupplier("Northfield Supply");
  const [valleyJug] = await combinations(p, [{ supplierId: north, packageKey: p.packageKeys[0] }]);
  const [harborJug] = await combinations(p, [{ supplierId: north, packageKey: p.packageKeys[0] }], HARBOR, hOwner());
  const valley = await setPrice(valleyJug, "2027-01-01", "19.50");
  assert.equal(valley.status, 201);
  assert.equal((await setPrice(harborJug, "2027-01-01", "21.00")).status, 404, "Valley can't price Harbor's combination");
  assert.equal((await setPrice(valleyJug, "2027-02-01", "1.00", "CAD", hOwner())).status, 404);
  assert.equal((await price("GET", `/options/${valleyJug}/at?date=2027-03-01`, hOwner())).status, 404);
  assert.equal((await price("GET", `/options/${valleyJug}/history`, hOwner())).status, 404);
  assert.equal((await price("POST", `/entries/${valley.body.entry.id}/withdraw`, hOwner(), { reason: "Not mine" })).status, 404);
  assert.equal((await price("POST", "/confirm", hOwner(), { entryIds: [valley.body.entry.id] })).status, 404);
  const harbor = await price("GET", "/?year=2027", hOwner());
  assert.equal(harbor.body.items.length, 1);
  assert.equal(harbor.body.items[0].optionId, harborJug);
  assert.deepEqual(harbor.body.items[0].entries, []);
});

// ── amounts, currencies and dates ────────────────────────────────────────────

test("prices are exact decimals per package, in their own currency, and give a cost per litre from the package size", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const north = await makeSupplier("Northfield Supply");
  const [jug, drum, supplierOnly] = await combinations(p, [
    { supplierId: north, packageKey: p.packageKeys[0] }, { supplierId: north, packageKey: p.packageKeys[1], preferred: true }, { supplierId: (await makeSupplier("Southgate Distribution")) }
  ]);
  const d = await setPrice(drum, "2027-01-01", "412.5");
  assert.equal(d.status, 201, JSON.stringify(d.body));
  assert.equal(d.body.entry.amount, "412.5");
  assert.deepEqual(d.body.entry.perUnit, { unit: "L", amount: "41.25" });
  assert.equal(d.body.entry.package.sizeValue, "10");
  assert.equal(d.body.entry.package.sizeUnit, "L");
  assert.equal(d.body.entry.confirmed, true);
  // 4 decimals kept exactly; a price that a float would round stays as typed.
  const j = await setPrice(jug, "2027-01-01", "19.9999", "USD");
  assert.equal(j.body.entry.amount, "19.9999");
  assert.equal(j.body.entry.currency, "USD");
  assert.deepEqual(j.body.entry.perUnit, { unit: "L", amount: "19.9999" });
  const big = await setPrice(jug, "2027-02-01", "9999999999.9999", "USD");
  assert.equal(big.body.entry.amount, "9999999999.9999");
  assert.equal((await rows<{ a: string }>(`select amount::text a from organization_input_price_entries where id = $1`, [big.body.entry.id]))[0].a, "9999999999.9999");

  for (const [amount, why] of [[412.5, "number"], ["0", "zero"], ["0.0000", "zero"], ["-1", "negative"], ["1e3", "exponent"], ["1,000.00", "grouping"],
                               ["$10", "symbol"], ["1.23456", "5 decimals"], ["10000000000", "too large"], ["", "blank"], [null, "missing"]] as [unknown, string][]) {
    const r = await price("POST", `/options/${jug}/prices`, vOwner(), { effectiveFrom: "2027-03-01", amount, currency: "CAD" });
    assert.equal(r.status, 400, `${why}: ${JSON.stringify(r.body)}`);
  }
  assert.equal((await setPrice(jug, "2027-03-01", "10", "GBP")).status, 400, "no other currency");
  assert.equal((await setPrice(jug, "2027-02-30", "10")).status, 400, "not a real date");
  const noPackage = await setPrice(supplierOnly, "2027-01-01", "10");
  assert.equal(noPackage.status, 400);
  assert.match(noPackage.body.message, /Choose a package/);
  assert.equal((await rows(`select 1 from organization_input_price_entries where option_id = $1`, [supplierOnly])).length, 0);

  // The year view lists every combination, the package-less one included, with
  // the organization's default currency.
  const year = await price("GET", "/?year=2027", vOwner());
  assert.equal(year.body.defaultCurrency, "CAD");
  assert.deepEqual(year.body.currencies, ["CAD", "USD", "EUR"]);
  assert.equal(year.body.items.length, 3);
  const byId = Object.fromEntries(year.body.items.map((i: any) => [i.optionId, i]));
  assert.equal(byId[drum].preferred, true);
  assert.equal(byId[drum].package.sizeValue, "10");
  assert.equal(byId[jug].entries.length, 2);
  assert.equal(byId[supplierOnly].package, null);
  assert.deepEqual(byId[supplierOnly].entries, []);
});

test("a price runs from its date to the next one or the year's end: never earlier, never into another year, never zero", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const [drum] = await combinations(p, [{ supplierId: await makeSupplier("Northfield Supply"), packageKey: p.packageKeys[1] }]);
  assert.equal((await setPrice(drum, "2027-03-01", "400")).status, 201);
  assert.equal((await setPrice(drum, "2027-07-15", "420")).status, 201);
  const second = await setPrice(drum, "2027-07-15", "425");
  assert.equal(second.status, 409, "two prices can't start the same day");
  assert.equal(second.body.code, "price_exists");

  assert.equal((await at(drum, "2027-02-28")).status, "missing_price", "before the year's first price");
  assert.equal((await at(drum, "2027-03-01")).entry.amount, "400");
  assert.equal((await at(drum, "2027-07-14")).entry.amount, "400");
  assert.equal((await at(drum, "2027-07-15")).entry.amount, "420");
  assert.equal((await at(drum, "2027-12-31")).entry.amount, "420");
  const next = await at(drum, "2028-01-01");
  assert.equal(next.status, "missing_price", "no fallback to the previous year");
  assert.equal(next.entry, null);
  assert.equal((await at(drum, "2026-12-31")).status, "missing_price");
  const missing = await price("GET", "/?year=2028", vOwner());
  assert.deepEqual(missing.body.items[0].entries, []);
  assert.equal(missing.body.items[0].firstPriceFrom, null);
  assert.equal((await price("GET", "/?year=2027", vOwner())).body.items[0].firstPriceFrom, "2027-03-01");
  assert.equal((await price("GET", "/?year=1999", vOwner())).status, 400);
});

test("concurrent prices for one combination and date: exactly one is recorded", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const [drum] = await combinations(p, [{ supplierId: await makeSupplier("Northfield Supply"), packageKey: p.packageKeys[1] }]);
  const results = await Promise.all([setPrice(drum, "2027-01-01", "400"), setPrice(drum, "2027-01-01", "401", "CAD", token(V_PRICE_EDIT))]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await rows(`select 1 from organization_input_price_slots where option_id = $1`, [drum])).length, 1);
  assert.equal((await rows(`select 1 from organization_input_price_entries where option_id = $1`, [drum])).length, 1);
});

// ── corrections, withdrawals and history ─────────────────────────────────────

test("corrections and withdrawals are new entries with a reason; the original stays exactly as recorded", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const [drum] = await combinations(p, [{ supplierId: await makeSupplier("Northfield Supply"), packageKey: p.packageKeys[1] }]);
  const jan = (await setPrice(drum, "2027-01-01", "400")).body.entry;
  const jun = (await setPrice(drum, "2027-06-01", "450", "CAD", vOwner(), { note: "Spring order" })).body.entry;
  const original = await rows(`select * from organization_input_price_entries where id = $1`, [jun.id]);

  assert.equal((await setPrice(drum, "2027-06-01", "445", "CAD", vOwner(), { replacesEntryId: jun.id })).status, 400, "a reason is required");
  const fixed = await setPrice(drum, "2027-06-01", "445", "CAD", vOwner(), { replacesEntryId: jun.id, reason: "Typo on the quote" });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.equal(fixed.body.entry.kind, "correction");
  assert.equal(fixed.body.entry.replacesEntryId, jun.id);
  // A second correction based on the old entry is refused: someone changed it first.
  const stale = await setPrice(drum, "2027-06-01", "446", "CAD", token(V_PRICE_EDIT), { replacesEntryId: jun.id, reason: "Other fix" });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "version_conflict");
  assert.deepEqual(await rows(`select * from organization_input_price_entries where id = $1`, [jun.id]), original);
  assert.equal((await at(drum, "2027-08-01")).entry.amount, "445");

  // Withdrawing leaves the period without a price; January's price doesn't run on.
  assert.equal((await price("POST", `/entries/${fixed.body.entry.id}/withdraw`, vOwner(), {})).status, 400, "a reason is required");
  const gone = await price("POST", `/entries/${fixed.body.entry.id}/withdraw`, vOwner(), { reason: "Supplier withdrew the quote" });
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
  assert.equal(gone.body.entry.amount, null);
  const june = await at(drum, "2027-08-01");
  assert.equal(june.status, "missing_price");
  assert.equal(june.entry.kind, "withdrawal");
  assert.equal((await at(drum, "2027-05-31")).entry.amount, "400");
  assert.equal((await price("POST", `/entries/${fixed.body.entry.id}/withdraw`, vOwner(), { reason: "Again" })).status, 409);
  // A new price for the withdrawn period corrects the withdrawal.
  assert.equal((await setPrice(drum, "2027-06-01", "430")).status, 409);
  assert.equal((await setPrice(drum, "2027-06-01", "430", "CAD", vOwner(), { replacesEntryId: gone.body.entry.id, reason: "New quote" })).status, 200);
  assert.equal((await at(drum, "2027-08-01")).entry.amount, "430");

  const history = await price("GET", `/options/${drum}/history`, vOwner());
  assert.deepEqual(history.body.entries.map((e: any) => [e.kind, e.amount, e.inForce]),
    [["correction", "430", true], ["withdrawal", null, false], ["correction", "445", false], ["price", "450", false], ["price", "400", true]]);
  assert.equal(history.body.entries[3].note, "Spring order");
  assert.equal(history.body.entries[2].reason, "Typo on the quote");
  assert.equal(jan.kind, "price");
});

test("price history can't be changed, deleted or truncated, even by the server", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const [drum] = await combinations(p, [{ supplierId: await makeSupplier("Northfield Supply"), packageKey: p.packageKeys[1] }]);
  const e = (await setPrice(drum, "2027-01-01", "400")).body.entry;
  const asService = (sql: string) => db.transaction(async (tx) => { await tx.query("set local role service_role"); await tx.query(sql); });
  for (const sql of [
    `update organization_input_price_entries set amount = 1`, `delete from organization_input_price_entries`,
    `update organization_input_price_slots set effective_from = '2027-02-01'`, `delete from organization_input_price_slots`,
    `insert into organization_input_price_confirmations (entry_id, organization_id, confirmed_by, confirmed_by_name) values ('${e.id}', '${VALLEY}', '${V_OWNER}', 'x')`,
    `truncate organization_input_price_entries cascade`
  ]) await assert.rejects(asService(sql), /permission denied/, sql);
  // Not even the table owner.
  await assert.rejects(db.query(`update organization_input_price_entries set amount = 1`), /can't be changed or deleted/);
  await assert.rejects(db.query(`delete from organization_input_price_entries`), /can't be changed or deleted/);
  await assert.rejects(db.query(`delete from organization_input_price_slots`), /can't be deleted/);
  await assert.rejects(db.query(`update organization_input_price_slots set effective_from = '2027-02-01'`), /can't be moved/);
  await assert.rejects(db.query(`truncate organization_input_price_entries cascade`), /TRUNCATE is not allowed/);
  assert.equal((await rows<{ a: string }>(`select amount::text a from organization_input_price_entries`))[0].a, "400.0000");
});

// ── confirmation of copied prices ────────────────────────────────────────────

test("a copied price stays unconfirmed until confirmed, one by one or in bulk; confirming twice changes nothing", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const north = await makeSupplier("Northfield Supply");
  const [jug, drum] = await combinations(p, [{ supplierId: north, packageKey: p.packageKeys[0] }, { supplierId: north, packageKey: p.packageKeys[1] }]);
  const src = [(await setPrice(jug, "2027-01-01", "20")).body.entry, (await setPrice(drum, "2027-01-01", "400")).body.entry];
  // Copies into 2028 as A4b will make them (directly here: the copy tool isn't built yet).
  const copies: string[] = [];
  for (const s of src) {
    const r = await rows<{ id: string }>(`
      insert into organization_input_price_entries (organization_id, option_id, organization_product_id, product_id, supplier_id, package_key,
        effective_from, kind, amount, currency, product_version_id, package_size_value, package_size_unit, package_canonical_quantity,
        package_canonical_unit, package_container_type, source, copied_from_entry_id, needs_confirmation, created_by, created_by_name)
      select organization_id, option_id, organization_product_id, product_id, supplier_id, package_key, date '2028-01-01', 'price', amount, currency,
        product_version_id, package_size_value, package_size_unit, package_canonical_quantity, package_canonical_unit, package_container_type,
        'copied', id, true, created_by, created_by_name
        from organization_input_price_entries where id = $1 returning id`, [s.id]);
    await db.query(`insert into organization_input_price_slots (option_id, organization_id, effective_from, entry_id)
                    select option_id, organization_id, effective_from, id from organization_input_price_entries where id = $1`, [r[0].id]);
    copies.push(r[0].id);
  }
  // A copy must stay unconfirmed when it's made.
  await assert.rejects(db.query(`insert into organization_input_price_entries (organization_id, option_id, organization_product_id, product_id, package_key,
      effective_from, kind, amount, currency, product_version_id, source, copied_from_entry_id, needs_confirmation, created_by, created_by_name)
    select organization_id, option_id, organization_product_id, product_id, package_key, date '2029-01-01', 'price', amount, currency,
      product_version_id, 'copied', id, false, created_by, created_by_name from organization_input_price_entries where id = $1`, [src[0].id]),
    /organization_input_price_entries_copied/);

  const year = await price("GET", "/?year=2028", vOwner());
  assert.deepEqual(year.body.items.map((i: any) => [i.unconfirmed, i.entries[0].confirmed, i.entries[0].source, i.entries[0].copiedFromEntryId]),
    [[1, false, "copied", src[0].id], [1, false, "copied", src[1].id]]);
  assert.equal((await at(jug, "2028-03-01")).status, "unconfirmed_price");
  assert.deepEqual(year.body.items[1].entries[0].copiedFrom, { year: 2027, effectiveFrom: "2027-01-01", amount: "400", currency: "CAD" });

  const one = await price("POST", "/confirm", token(V_PRICE_EDIT), { entryIds: [copies[0]] });
  assert.deepEqual(one.body, { confirmed: 1 });
  assert.equal((await at(jug, "2028-03-01")).status, "priced");
  const bulk = await price("POST", "/confirm", vOwner(), { entryIds: copies });
  assert.deepEqual(bulk.body, { confirmed: 1 }, "the first was already confirmed");
  assert.deepEqual((await price("POST", "/confirm", vOwner(), { entryIds: copies })).body, { confirmed: 0 });
  const history = await price("GET", `/options/${jug}/history`, vOwner());
  assert.ok(history.body.entries[0].confirmation.byName);
  // Only prices in force can be confirmed.
  const fixed = await setPrice(drum, "2028-01-01", "410", "CAD", vOwner(), { replacesEntryId: copies[1], reason: "New quote" });
  assert.equal(fixed.status, 200);
  assert.equal((await price("POST", "/confirm", vOwner(), { entryIds: [copies[1]] })).status, 409);
  assert.equal((await price("POST", "/confirm", vOwner(), { entryIds: [] })).status, 400);
  assert.equal((await price("POST", "/confirm", vOwner(), { entryIds: ["not-an-id"] })).status, 400);
});

// ── packages and biologicals ─────────────────────────────────────────────────

test("biologicals: cost per item from the package, per organism only with exactly one verified organism count", async () => {
  await enableIpm(VALLEY);
  const b = await biological("Example Predator Sachets (fictional)");
  const north = await makeSupplier("Northfield Supply");
  const [sachets, bottle, tub] = await combinations(b, b.packageKeys.map((k) => ({ supplierId: north, packageKey: k })));
  const s = (await setPrice(sachets, "2027-01-01", "80")).body.entry;
  assert.deepEqual(s.perUnit, { unit: "item", amount: "0.8" });
  assert.equal(s.package.organisms, "25000000");
  assert.equal(s.perMillionOrganisms, "3.2");
  const two = (await setPrice(bottle, "2027-01-01", "45")).body.entry;
  assert.deepEqual(two.perUnit, { unit: "L", amount: "90" });
  assert.equal(two.perMillionOrganisms, null, "two organisms: no single count to divide by");
  const unknown = (await setPrice(tub, "2027-01-01", "30")).body.entry;
  assert.equal(unknown.package.organisms, null, "a quantity in grams isn't an organism count: none is invented");
  assert.equal(unknown.perMillionOrganisms, null);
});

test("each price keeps its package snapshot when the catalog changes; a removed combination can be corrected but not newly priced", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const north = await makeSupplier("Northfield Supply");
  const [drum] = await combinations(p, [{ supplierId: north, packageKey: p.packageKeys[1] }]);
  const first = (await setPrice(drum, "2027-01-01", "400")).body.entry;
  // GrowLink publishes a new version where that package holds 20 L.
  const p2 = await republish(p, (d) => ({ ...d, packages: d.packages.map((k: any, i: number) => (i === 1 ? { ...k, sizeValue: 20 } : k)) }));
  assert.equal(p2.packageKeys[1], p.packageKeys[1]);
  const later = (await setPrice(drum, "2027-06-01", "800")).body.entry;
  assert.equal(later.package.sizeValue, "20");
  assert.deepEqual(later.perUnit, { unit: "L", amount: "40" });
  const kept = (await price("GET", `/options/${drum}/history`, vOwner())).body.entries.find((e: any) => e.id === first.id);
  assert.equal(kept.package.sizeValue, "10");
  assert.deepEqual(kept.perUnit, { unit: "L", amount: "40" });
  assert.notEqual(kept.package.versionId, later.package.versionId);
  // A correction keeps the snapshot of the price it corrects.
  const fixed = await setPrice(drum, "2027-01-01", "390", "CAD", vOwner(), { replacesEntryId: first.id, reason: "Rebate" });
  assert.equal(fixed.body.entry.package.sizeValue, "10");

  // The combination is removed from the product's list: kept, inactive.
  const v = (await cat("GET", `/products/${p.productId}`, vOwner())).body.mine.version;
  assert.equal((await cat("PUT", `/products/${p.productId}/options`, vOwner(), { expectedVersion: v, options: [{ supplierId: north }] })).status, 200);
  const refused = await setPrice(drum, "2027-09-01", "800");
  assert.equal(refused.status, 400);
  assert.match(refused.body.message, /no longer listed/);
  assert.equal((await setPrice(drum, "2027-06-01", "780", "CAD", vOwner(), { replacesEntryId: later.id, reason: "Credit note" })).status, 200);
  // Still listed in 2027 because it has prices; not in 2028.
  assert.ok((await price("GET", "/?year=2027", vOwner())).body.items.some((i: any) => i.optionId === drum && i.optionStatus === "inactive"));
  assert.ok(!(await price("GET", "/?year=2028", vOwner())).body.items.some((i: any) => i.optionId === drum));
});

// ── pre-deployment review ────────────────────────────────────────────────────

/** Copy `sourceId` into `date` as an unconfirmed price, as A4b's copy will (directly: the copy tool isn't built yet). */
async function copyAsUnconfirmed(sourceId: string, date: string): Promise<string> {
  const [r] = await rows<{ id: string }>(`
    insert into organization_input_price_entries (organization_id, option_id, organization_product_id, product_id, supplier_id, package_key,
      effective_from, kind, amount, currency, product_version_id, package_size_value, package_size_unit, package_canonical_quantity,
      package_canonical_unit, package_container_type, source, copied_from_entry_id, needs_confirmation, created_by, created_by_name)
    select organization_id, option_id, organization_product_id, product_id, supplier_id, package_key, $2::date, 'price', amount + 1, currency,
      product_version_id, package_size_value, package_size_unit, package_canonical_quantity, package_canonical_unit, package_container_type,
      'copied', id, true, created_by, created_by_name
      from organization_input_price_entries where id = $1 returning id`, [sourceId, date]);
  await db.query(`insert into organization_input_price_slots (option_id, organization_id, effective_from, entry_id)
                  select option_id, organization_id, effective_from, id from organization_input_price_entries where id = $1`, [r.id]);
  return r.id;
}

test("'today' and the default year are the organization's calendar date, and a future-dated price isn't in force before its date", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const [drum] = await combinations(p, [{ supplierId: await makeSupplier("Northfield Supply"), packageKey: p.packageKeys[1] }]);
  assert.equal((await setPrice(drum, "2026-06-01", "380")).status, 201);
  assert.equal((await setPrice(drum, "2027-01-01", "400")).status, 201, "a price can be entered ahead of its date");
  try {
    // 03:30 UTC on 1 January 2027 is still 31 December 2026 in Ontario.
    mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-01T03:30:00Z") });
    const year = await price("GET", "/", vOwner());
    assert.deepEqual([year.body.today, year.body.currentYear, year.body.year], ["2026-12-31", 2026, 2026]);
    const now = await price("GET", `/options/${drum}/at`, vOwner());
    assert.deepEqual([now.body.status, now.body.date, now.body.entry.amount], ["priced", "2026-12-31", "380"]);
    mock.timers.setTime(new Date("2027-01-01T05:30:00Z").getTime()); // 00:30 in Ontario
    const next = await price("GET", `/options/${drum}/at`, vOwner());
    assert.deepEqual([next.body.status, next.body.date, next.body.entry.amount], ["priced", "2027-01-01", "400"]);
    assert.equal((await price("GET", "/", vOwner())).body.currentYear, 2027);
  } finally {
    mock.timers.reset();
  }
  // A later price never applies to an earlier date.
  await setPrice(drum, "2027-09-01", "430");
  assert.equal((await at(drum, "2027-08-31")).entry.amount, "400");
});

test("an unconfirmed copied price is never 'priced', and never falls back to an older confirmed price", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const [drum] = await combinations(p, [{ supplierId: await makeSupplier("Northfield Supply"), packageKey: p.packageKeys[1] }]);
  const jan = (await setPrice(drum, "2027-01-01", "400")).body.entry;
  assert.equal((await at(drum, "2027-03-01")).status, "priced");
  const copy = await copyAsUnconfirmed(jan.id, "2027-06-01");
  const july = await at(drum, "2027-07-01");
  assert.deepEqual([july.status, july.entry.id, july.entry.amount, july.entry.confirmed], ["unconfirmed_price", copy, "401", false]);
  assert.equal((await at(drum, "2027-05-31")).entry.amount, "400", "before the copy's date the confirmed price applies");
  const year = await price("GET", "/?year=2027", vOwner());
  assert.equal(year.body.items[0].unconfirmed, 1);
  // Withdrawing the unconfirmed copy leaves its period without a price; January's doesn't run on.
  assert.equal((await price("POST", `/entries/${copy}/withdraw`, vOwner(), { reason: "Not this year's price" })).status, 200);
  assert.equal((await at(drum, "2027-07-01")).status, "missing_price");
});

test("volume, mass and count stay apart: per litre from mL, L and US gallons; per kg from g, kg and lb; per item from counts", async () => {
  await enableIpm(VALLEY);
  const p0 = await publishedProduct();
  const p = await republish(p0, (d) => ({
    ...d,
    packages: [
      { sizeValue: 250, sizeUnit: "mL", containerType: "Bottle" }, { sizeValue: 2.5, sizeUnit: "US_gal", containerType: "Jug" },
      { sizeValue: 2, sizeUnit: "kg", containerType: "Bag" }, { sizeValue: 5, sizeUnit: "lb", containerType: "Pail" },
      { sizeValue: 100, sizeUnit: "count", containerType: "Box" }
    ]
  }));
  const north = await makeSupplier("Northfield Supply");
  const ids = await combinations(p, p.packageKeys.map((k) => ({ supplierId: north, packageKey: k })));
  const amounts = ["12.3456", "100", "50", "45", "30"];
  const per: [string, string][] = [];
  for (let i = 0; i < ids.length; i++) {
    const r = await setPrice(ids[i], "2027-01-01", amounts[i]);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    per.push([r.body.entry.perUnit.unit, r.body.entry.perUnit.amount]);
    assert.equal(r.body.entry.amount, amounts[i], "the price itself is exact");
  }
  // Exact decimal arithmetic in the database, rounded to 6 places for display only.
  assert.deepEqual(per, [["L", "49.3824"], ["L", "10.566882"], ["kg", "25"], ["kg", "19.841604"], ["item", "0.3"]]);
  // A cost per unit only ever comes from the package's own size: none without one.
  const [noSize] = await combinations(p, [{ supplierId: north, packageKey: null }]);
  const none = await setPrice(noSize, "2027-01-01", "10");
  assert.equal(none.status, 400, "a price needs a package");
});

test("pricing never creates or changes stock, catalog choices or products: only price tables are written", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const [jug, drum] = await combinations(p, [{ supplierId: await makeSupplier("Northfield Supply"), packageKey: p.packageKeys[0] },
                                             { supplierId: null, packageKey: p.packageKeys[1] }]);
  const snapshot = async () => ({
    products: await rows(`select * from input_products order by id`),
    mine: await rows(`select * from organization_input_products order by id`),
    options: await rows(`select * from organization_input_product_options order by id`),
    events: await rows(`select * from organization_input_product_events order by id`)
  });
  const before = await snapshot();
  const a = (await setPrice(jug, "2027-01-01", "20")).body.entry;
  await setPrice(drum, "2027-01-01", "400");
  const fixed = (await setPrice(jug, "2027-01-01", "21", "CAD", vOwner(), { replacesEntryId: a.id, reason: "Quote revised" })).body.entry;
  await price("POST", `/entries/${fixed.id}/withdraw`, vOwner(), { reason: "Quote withdrawn" });
  await price("POST", "/confirm", vOwner(), { entryIds: [await copyAsUnconfirmed((await at(drum, "2027-01-02")).entry.id, "2027-05-01")] });
  assert.deepEqual(await snapshot(), before);
  // The price functions don't mention stock or Pest Control at all.
  const touching = await rows<{ proname: string }>(`select proname from pg_proc where pronamespace = 'public'::regnamespace
     and (proname like 'input_price%' or proname like 'organization_input_price%') and prosrc ~* '(inventory|pest_|stock)'`);
  assert.deepEqual(touching, []);
});

test("a failed pricing query is logged without amounts: the row a database error quotes is never written to the log", async () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { redactedPricingError } = require("../ipmPricing") as typeof import("../ipmPricing");
  const logged = redactedPricingError({
    code: "23514", message: "new row for relation \"organization_input_price_entries\" violates check constraint \"x\" (amount 12345.6789)",
    details: "Failing row contains (..., 12345.6789, CAD, ...)", hint: null
  });
  assert.deepEqual(Object.keys(logged).sort(), ["code", "message"]);
  assert.doesNotMatch(JSON.stringify(logged), /12345|6789/);
  assert.equal(logged.code, "23514");
});
