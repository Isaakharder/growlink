// Customer catalog (A3c-1, migration 0181) through the REAL app.ts, on PGlite
// with 0169, 0170, the 0173 truncate guard, 0178, 0179, 0180 and 0181
// applied verbatim, every query as service_role (as PostgREST runs the
// server's), so grants count. Products are created and published through the
// platform library routes, as GrowLink staff would. Every product, company and
// number here is fictional and exists only in this test database.
// Run: node --require tsx/cjs --test src/routes/__tests__/ipmCatalog.http.test.ts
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
const H_OWNER = "cccccccc-0000-4000-8000-000000000001";
const USERS = [OWNER, EDITOR, PUBLISHER, ARCHIVER, DIRECTORY, V_OWNER, V_VIEW, V_EDIT, V_NONE, H_OWNER];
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
  await db.exec(migration("0178_platform_staff_delegation.sql"));
  await db.exec(migration("0179_product_libraries.sql"));
  await db.exec(migration("0180_library_csv_import.sql"));
  await db.exec(migration("0181_customer_catalog.sql"));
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

// ── access ───────────────────────────────────────────────────────────────────

function catalogRoutes(): { method: string; url: string }[] {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { ipmCatalogRouter } = require("../ipmCatalog") as { ipmCatalogRouter: Router };
  const out: { method: string; url: string }[] = [];
  for (const layer of (ipmCatalogRouter as any).stack) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) {
      out.push({ method: method.toUpperCase(), url: String(layer.route.path).replace("/ipm/catalog", "").replace(/:[A-Za-z]+/g, "dddddddd-0000-4000-8000-000000000001") });
    }
  }
  return out;
}

test("every catalog route is refused until GrowLink enables IPM, and needs a signed-in member", async () => {
  const routes = catalogRoutes();
  assert.ok(routes.length >= 11, `routes found: ${routes.length}`);
  for (const r of routes) {
    assert.equal((await cat(r.method, r.url, null, r.method === "GET" ? undefined : {})).status, 401, `${r.method} ${r.url}`);
    const res = await cat(r.method, r.url, vOwner(), r.method === "GET" ? undefined : {});
    assert.equal(res.status, 403, `${r.method} ${r.url}`);
    assert.equal(res.body.code, "FEATURE_NOT_ENABLED", `${r.method} ${r.url}`);
  }
  // Platform staff aren't members of a customer organization: no way in either.
  assert.equal((await cat("GET", "/products", token(EDITOR))).status, 403);
  assert.deepEqual(await rows(`select 1 from organization_input_products`), []);
});

test("ipm:view browses; ipm:edit changes; Pest Control permissions alone get nothing", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  assert.equal((await cat("GET", "/products", token(V_NONE))).status, 403);
  assert.equal((await cat("GET", "/products", token(V_VIEW))).status, 200);
  assert.equal((await cat("GET", `/products/${p.productId}`, token(V_VIEW))).status, 200);
  assert.equal((await cat("POST", `/products/${p.productId}/enable`, token(V_VIEW), {})).status, 403);
  assert.equal((await cat("POST", `/products/${p.productId}/enable`, token(V_EDIT), {})).status, 200);
  assert.equal((await cat("POST", `/products/${p.productId}/enable`, vOwner(), {})).status, 200);
  // Harbor hasn't got IPM.
  assert.equal((await cat("GET", "/products", hOwner())).body.code, "FEATURE_NOT_ENABLED");
});

// ── what customers see ───────────────────────────────────────────────────────

test("customers see only published products, verified documents and no platform details", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  // An unpublished draft, and an unverified product sheet on the published product's next draft.
  const draft = await staff("POST", "/products", token(EDITOR), { library: "crop_protection", data: { tradeName: "Hidden Draft Product", manufacturerId: p.manufacturerId }, reason: "New draft" });
  const draftId = draft.body.result.productId as string;
  const draftLabel = await upload(draftId, "label", "draft label");
  await verify(draftLabel);
  const unverified = await upload(p.productId, "product_sheet", "unverified sheet");

  const list = await cat("GET", "/products?library=crop_protection", vOwner());
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.items.map((i: any) => i.id), [p.productId]);
  assert.equal((await cat("GET", "/products?q=Hidden", vOwner())).body.total, 0);
  assert.equal((await cat("GET", `/products/${draftId}`, vOwner())).status, 404);
  assert.equal((await cat("GET", `/documents/${draftLabel}/file`, vOwner())).status, 404);
  assert.equal((await cat("GET", `/documents/${unverified}/file`, vOwner())).status, 404);

  const detail = await cat("GET", `/products/${p.productId}`, vOwner());
  assert.equal(detail.status, 200);
  assert.equal(detail.body.current.tradeName, "Example Fungicide");
  assert.deepEqual(detail.body.current.documents.map((d: any) => d.documentId), [p.labelId]);
  assert.equal(detail.body.current.uses.length, 1);
  const json = JSON.stringify(detail.body);
  for (const secret of ["STAFF-ONLY", "publishedBy", "publishReason", "createdBy", "verificationNote", "storagePath", "storage_path", "input-library", "duplicates", "readiness",
                        "draft", EDITOR, PUBLISHER, "Compared with the fictional source"]) {
    assert.ok(!json.includes(secret), `customer detail exposes ${secret}`);
  }
  // Search by registration number, active ingredient and manufacturer.
  assert.equal((await cat("GET", "/products?q=99001", vOwner())).body.total, 1);
  assert.equal((await cat("GET", "/products?q=examplestrobin", vOwner())).body.total, 1);
  assert.equal((await cat("GET", `/products?manufacturerId=${p.manufacturerId}`, vOwner())).body.total, 1);
  assert.equal((await cat("GET", "/products?library=biological", vOwner())).body.total, 0);
  assert.equal((await cat("GET", "/products?category=insecticide", vOwner())).body.total, 0);

  // The verified label opens through a 60-second link to the private bucket.
  const file = await cat("GET", `/documents/${p.labelId}/file`, vOwner());
  assert.equal(file.status, 200);
  assert.equal(file.body.expiresInSeconds, 60);
  assert.match(file.body.url, /^https:\/\/storage\.test\/input-library\//);
  // Filters list the manufacturer of published products only.
  const filters = await cat("GET", "/filters", vOwner());
  assert.deepEqual(filters.body.manufacturers.map((m: any) => m.id), [p.manufacturerId]);
});

// ── enabling ─────────────────────────────────────────────────────────────────

test("enabling creates only the organization's settings, once, even when sent twice at the same time", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const before = await rows<{ n: number }>(`select (select count(*) from input_products)::int + (select count(*) from input_product_versions)::int
                                                 + (select count(*) from input_library_events)::int as n`);
  const results = await Promise.all([1, 2, 3].map(() => cat("POST", `/products/${p.productId}/enable`, vOwner(), {})));
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200]);
  assert.equal(results.filter((r) => r.body.created).length, 1);
  assert.deepEqual(await rows(`select organization_id, status, display_name, acknowledged_version_id from organization_input_products`),
                   [{ organization_id: VALLEY, status: "enabled", display_name: null, acknowledged_version_id: null }]);
  // No supplier or package is required, and nothing else is created.
  assert.deepEqual(await rows(`select 1 from organization_input_product_options`), []);
  assert.deepEqual(await rows(`select action from organization_input_product_events`), [{ action: "enabled" }]);
  const after = await rows<{ n: number }>(`select (select count(*) from input_products)::int + (select count(*) from input_product_versions)::int
                                                + (select count(*) from input_library_events)::int as n`);
  assert.deepEqual(after, before);

  const mine = await cat("GET", "/products?scope=mine", vOwner());
  assert.equal(mine.body.total, 1);
  assert.equal(mine.body.items[0].mine.status, "enabled");
  assert.equal(mine.body.items[0].mine.changeSinceAcknowledged, "not_acknowledged");
  // Disable and enable again: the same row, filters by status.
  const detail = await cat("GET", `/products/${p.productId}`, vOwner());
  const off = await cat("POST", `/products/${p.productId}/disable`, vOwner(), { expectedVersion: detail.body.mine.version });
  assert.equal(off.status, 200);
  assert.equal((await cat("GET", "/products?scope=mine&status=enabled", vOwner())).body.total, 0);
  assert.equal((await cat("GET", "/products?scope=mine&status=disabled", vOwner())).body.total, 1);
  assert.equal((await cat("POST", `/products/${p.productId}/enable`, vOwner(), {})).body.status, "enabled");
  assert.equal((await rows(`select 1 from organization_input_products`)).length, 1);
  // A stale version is refused.
  assert.equal((await cat("POST", `/products/${p.productId}/disable`, vOwner(), { expectedVersion: 1 })).status, 409);
});

test("organizations never see or change each other's settings", async () => {
  await enableIpm(VALLEY);
  await enableIpm(HARBOR);
  const p = await publishedProduct();
  const supplierId = await makeSupplier("Northfield Supply");
  await cat("POST", `/products/${p.productId}/enable`, vOwner(), {});
  let v = (await cat("GET", `/products/${p.productId}`, vOwner())).body.mine.version;
  v = (await cat("PUT", `/products/${p.productId}/settings`, vOwner(), { expectedVersion: v, displayName: "Our mildew spray", notes: "VALLEY PRIVATE NOTE" })).body.version;
  const opts = await cat("PUT", `/products/${p.productId}/options`, vOwner(), {
    expectedVersion: v, options: [{ supplierId, packageKey: p.packageKeys[0], supplierProductCode: "VAL-CODE-1", preferred: true }]
  });
  assert.equal(opts.status, 200, JSON.stringify(opts.body));
  assert.equal((await cat("PUT", `/supplier-accounts/${supplierId}`, vOwner(), { accountReference: "VALLEY-ACCT-7" })).status, 200);

  // Harbor sees the product, but none of Valley's settings.
  const h = await cat("GET", `/products/${p.productId}`, hOwner());
  assert.equal(h.status, 200);
  assert.equal(h.body.mine, null);
  assert.deepEqual(h.body.history, []);
  assert.equal((await cat("GET", "/products?scope=mine", hOwner())).body.total, 0);
  const hJson = JSON.stringify([h.body, (await cat("GET", "/filters", hOwner())).body, (await cat("GET", "/products", hOwner())).body]);
  for (const secret of ["VALLEY PRIVATE NOTE", "Our mildew spray", "VAL-CODE-1", "VALLEY-ACCT-7"]) assert.ok(!hJson.includes(secret), secret);
  // Harbor's changes reach only Harbor's own (missing) row.
  assert.equal((await cat("PUT", `/products/${p.productId}/settings`, hOwner(), { expectedVersion: 1, notes: "x" })).status, 404);
  assert.equal((await cat("POST", `/products/${p.productId}/disable`, hOwner(), { expectedVersion: 1 })).status, 404);
  // Harbor enabling makes its own row; Valley's stays as it was.
  await cat("POST", `/products/${p.productId}/enable`, hOwner(), {});
  assert.deepEqual(await rows(`select organization_id, notes from organization_input_products order by organization_id`),
                   [{ organization_id: VALLEY, notes: "VALLEY PRIVATE NOTE" }, { organization_id: HARBOR, notes: null }]);
  // The organization in the body is ignored: it always comes from the session.
  await cat("PUT", `/products/${p.productId}/settings`, hOwner(), { expectedVersion: 1, notes: "Harbor note", organizationId: VALLEY, p_org: VALLEY });
  assert.deepEqual((await rows<{ notes: string }>(`select notes from organization_input_products where organization_id = $1`, [VALLEY])).map((r) => r.notes), ["VALLEY PRIVATE NOTE"]);

  // The database refuses a writer call for someone outside the organization, and cross-organization references.
  await assert.rejects(db.query(`select public.input_catalog_enable($1, $2, $3)`, [VALLEY, H_OWNER, p.productId]), /Not a member/);
  const valleyRow = (await rows<{ id: string }>(`select id from organization_input_products where organization_id = $1`, [VALLEY]))[0].id;
  await assert.rejects(db.query(`insert into organization_input_product_options (organization_id, organization_product_id, product_id, package_key, created_by, updated_by)
                                 values ($1, $2, $3, $4, $5, $5)`, [HARBOR, valleyRow, p.productId, p.packageKeys[0], H_OWNER]), /foreign key/);
});

// ── suppliers and packages ───────────────────────────────────────────────────

test("several supplier and package combinations, one preferred, each checked against the product and directory", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const other = await publishedProduct("Other Fungicide", "99002");
  const north = await makeSupplier("Northfield Supply");
  const south = await makeSupplier("Southgate Distribution");
  const gone = await makeSupplier("Westbay Wholesale");
  const arch = await staff("POST", `/suppliers/${gone}/archive`, token(OWNER, "aal2"), { reason: "Closed", expectedVersion: 1 });
  assert.equal(arch.status, 200, JSON.stringify(arch.body));
  await cat("POST", `/products/${p.productId}/enable`, vOwner(), {});
  const version = () => cat("GET", `/products/${p.productId}`, vOwner()).then((r) => r.body.mine.version as number);
  const put = async (options: unknown[]) => cat("PUT", `/products/${p.productId}/options`, vOwner(), { expectedVersion: await version(), options });

  const ok = await put([
    { supplierId: north, packageKey: p.packageKeys[0], supplierProductCode: "N-1L" },
    { supplierId: north, packageKey: p.packageKeys[1], supplierProductCode: "N-10L", preferred: true },
    { supplierId: south },
    { packageKey: p.packageKeys[0] }
  ]);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  let mine = (await cat("GET", `/products/${p.productId}`, vOwner())).body.mine;
  assert.equal(mine.options.length, 4);
  assert.equal(mine.options.filter((o: any) => o.preferred).length, 1);
  assert.equal(mine.options[0].supplierProductCode, "N-10L");

  // Refused: another product's package, an archived or unknown supplier, two preferred, duplicates, nothing chosen.
  assert.equal((await put([{ supplierId: north, packageKey: other.packageKeys[0] }])).body.message, "That package isn't one of this product's packages.");
  assert.equal((await put([{ supplierId: gone }])).body.message, "Choose a supplier from the directory.");
  assert.equal((await put([{ supplierId: crypto.randomUUID() }])).status, 400);
  assert.equal((await put([{ supplierId: north, preferred: true }, { supplierId: south, preferred: true }])).status, 400);
  assert.equal((await put([{ supplierId: north }, { supplierId: north }])).status, 400);
  assert.equal((await put([{ notes: "nothing chosen" }])).status, 400);
  assert.equal((await rows(`select 1 from organization_input_product_options where status = 'active'`)).length, 4);

  // Removing a combination keeps it (inactive), for history and later prices.
  assert.equal((await put([{ supplierId: south, preferred: true }])).status, 200);
  mine = (await cat("GET", `/products/${p.productId}`, vOwner())).body.mine;
  assert.deepEqual(mine.options.map((o: any) => [o.supplierName, o.preferred]), [["Southgate Distribution", true]]);
  assert.deepEqual(await rows(`select status, count(*)::int n from organization_input_product_options group by status order by status`),
                   [{ status: "active", n: 1 }, { status: "inactive", n: 3 }]);
  await assert.rejects(db.query(`delete from organization_input_product_options`), /can't be deleted/);
  // Supplier filter finds it through the organization's own combination.
  assert.equal((await cat("GET", `/products?scope=mine&supplierId=${south}`, vOwner())).body.total, 1);
  // A supplier archived after it was chosen stays on the list.
  assert.equal((await put([{ supplierId: south, preferred: true }, { supplierId: north }])).status, 200);
  assert.equal((await staff("POST", `/suppliers/${north}/archive`, token(OWNER, "aal2"), { reason: "Closed", expectedVersion: 1 })).status, 200);
  assert.equal((await put([{ supplierId: south, preferred: true }, { supplierId: north, notes: "still buying stock" }])).status, 200);
});

// ── versions, acknowledgement and history ────────────────────────────────────

test("new versions never change the organization's records; each is acknowledged by a person, with the kind of change shown", async () => {
  await enableIpm(VALLEY);
  let p = await publishedProduct();
  await cat("POST", `/products/${p.productId}/enable`, vOwner(), {});
  let detail = await cat("GET", `/products/${p.productId}`, vOwner());
  const v1 = detail.body.current.id as string;
  assert.equal(detail.body.mine.changeSinceAcknowledged, "not_acknowledged");
  const ack = await cat("POST", `/products/${p.productId}/acknowledge`, token(V_EDIT), { versionId: v1 });
  assert.equal(ack.status, 200, JSON.stringify(ack.body));
  assert.equal((await cat("GET", `/products/${p.productId}`, vOwner())).body.mine.changeSinceAcknowledged, null);
  assert.equal((await cat("GET", "/products?scope=mine&updates=true", vOwner())).body.total, 0);
  const rowBefore = await rows(`select id, enabled_version_id, acknowledged_version_id, acknowledged_by from organization_input_products`);

  // Information-only update (description).
  p = await republish(p, (d) => ({ ...d, description: "Fictional description, revised" }));
  detail = await cat("GET", `/products/${p.productId}`, vOwner());
  assert.equal(detail.body.mine.changeSinceAcknowledged, "information");
  assert.deepEqual(await rows(`select id, enabled_version_id, acknowledged_version_id, acknowledged_by from organization_input_products`), rowBefore);
  assert.equal((await cat("GET", "/products?scope=mine&updates=true", vOwner())).body.total, 1);

  // A new verified label: a regulatory label update.
  const newLabel = await upload(p.productId, "label", "label v3");
  await verify(newLabel);
  p = await republish(p, (d) => ({
    ...d,
    documents: [{ documentId: newLabel, role: "label" }],
    registrations: d.registrations.map((r: any) => ({ ...r, labelDocumentId: newLabel })),
    uses: d.uses.map((u: any) => ({ ...u, labelDocumentId: newLabel }))
  }));
  detail = await cat("GET", `/products/${p.productId}`, vOwner());
  assert.equal(detail.body.mine.changeSinceAcknowledged, "label");
  assert.deepEqual(detail.body.versions.map((v: any) => [v.versionNumber, v.changeFromPrevious]), [[3, "label"], [2, "information"], [1, null]]);
  assert.deepEqual(await rows(`select id, enabled_version_id, acknowledged_version_id, acknowledged_by from organization_input_products`), rowBefore);

  // Acknowledging an old version is refused; the current one is accepted.
  const stale = await cat("POST", `/products/${p.productId}/acknowledge`, vOwner(), { versionId: v1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "newer_version");
  assert.equal((await cat("POST", `/products/${p.productId}/acknowledge`, vOwner(), { versionId: detail.body.current.id })).status, 200);
  const events = await rows<{ action: string; details: any }>(`select action, details from organization_input_product_events order by created_at`);
  assert.deepEqual(events.filter((e) => e.action === "acknowledged").map((e) => e.details.change), ["first", "label"]);

  // History: the first version and its label stay readable and downloadable.
  const old = await cat("GET", `/products/${p.productId}?version=${v1}`, vOwner());
  assert.equal(old.body.viewing.versionNumber, 1);
  assert.deepEqual(old.body.viewing.documents.map((d: any) => d.documentId), [p.labelId]);
  assert.equal((await cat("GET", `/documents/${p.labelId}/file`, vOwner())).status, 200);
});

test("archived products stay readable with their settings, but can't be enabled again or given new combinations", async () => {
  await enableIpm(VALLEY);
  await enableIpm(HARBOR);
  const p = await publishedProduct();
  const north = await makeSupplier("Northfield Supply");
  const south = await makeSupplier("Southgate Distribution");
  await cat("POST", `/products/${p.productId}/enable`, vOwner(), {});
  let v = (await cat("GET", `/products/${p.productId}`, vOwner())).body.mine.version;
  v = (await cat("PUT", `/products/${p.productId}/options`, vOwner(), { expectedVersion: v, options: [{ supplierId: north, packageKey: p.packageKeys[0] }] })).body.version;
  const detail = await staff("GET", `/products/${p.productId}`, token(EDITOR));
  const archived = await staff("POST", `/products/${p.productId}/archive`, token(ARCHIVER, "aal2"), { reason: "Registration cancelled", expectedVersion: detail.body.version });
  assert.equal(archived.status, 200, JSON.stringify(archived.body));

  // Gone from the catalog and from other organizations; Valley keeps it.
  assert.equal((await cat("GET", "/products", vOwner())).body.total, 0);
  assert.equal((await cat("GET", `/products/${p.productId}`, hOwner())).status, 404);
  assert.equal((await cat("GET", `/documents/${p.labelId}/file`, hOwner())).status, 404);
  assert.equal((await cat("POST", `/products/${p.productId}/enable`, hOwner(), {})).status, 404);
  const mine = await cat("GET", "/products?scope=mine", vOwner());
  assert.equal(mine.body.items[0].status, "archived");
  const vd = await cat("GET", `/products/${p.productId}`, vOwner());
  assert.equal(vd.body.status, "archived");
  assert.equal(vd.body.mine.options.length, 1);
  assert.equal((await cat("GET", `/documents/${p.labelId}/file`, vOwner())).status, 200);

  // Existing combination kept and editable; new ones refused.
  assert.equal((await cat("PUT", `/products/${p.productId}/options`, vOwner(), { expectedVersion: v, options: [{ supplierId: north, packageKey: p.packageKeys[0], notes: "last stock" }] })).status, 200);
  v = (await cat("GET", `/products/${p.productId}`, vOwner())).body.mine.version;
  const added = await cat("PUT", `/products/${p.productId}/options`, vOwner(), { expectedVersion: v, options: [{ supplierId: north, packageKey: p.packageKeys[0] }, { supplierId: south }] });
  assert.equal(added.status, 409);
  assert.equal(added.body.code, "archived");
  // Disabled, it can't be enabled again; its settings remain.
  assert.equal((await cat("POST", `/products/${p.productId}/disable`, vOwner(), { expectedVersion: v })).status, 200);
  const again = await cat("POST", `/products/${p.productId}/enable`, vOwner(), {});
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "archived");
  assert.equal((await cat("GET", `/products/${p.productId}`, vOwner())).body.mine.options.length, 1);
});

// ── supplier accounts ────────────────────────────────────────────────────────

test("supplier account references are private to the organization and only for directory suppliers", async () => {
  await enableIpm(VALLEY);
  await enableIpm(HARBOR);
  const north = await makeSupplier("Northfield Supply");
  const first = await cat("PUT", `/supplier-accounts/${north}`, vOwner(), { accountReference: "ACCT-123", notes: "Ask for Sam" });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal((await cat("PUT", `/supplier-accounts/${north}`, vOwner(), { accountReference: "ACCT-999" })).status, 409);
  assert.equal((await cat("PUT", `/supplier-accounts/${north}`, vOwner(), { accountReference: "ACCT-999", expectedVersion: 1 })).status, 200);
  assert.equal((await cat("PUT", `/supplier-accounts/${crypto.randomUUID()}`, vOwner(), { accountReference: "X" })).status, 404);
  const valley = (await cat("GET", "/filters", vOwner())).body.suppliers.find((s: any) => s.id === north);
  assert.equal(valley.accountReference, "ACCT-999");
  const harbor = (await cat("GET", "/filters", hOwner())).body.suppliers.find((s: any) => s.id === north);
  assert.equal(harbor.accountReference, null);
  // Nothing in the global directory changed.
  assert.deepEqual(await rows(`select version, notes from input_suppliers where id = $1`, [north]), [{ version: 1, notes: null }]);
});

// ── the database itself ──────────────────────────────────────────────────────

test("the server and customers can't write the organization tables directly; history can't be rewritten", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  await cat("POST", `/products/${p.productId}/enable`, vOwner(), {});
  for (const role of ["service_role", "authenticated", "anon"]) {
    for (const sql of [
      `update organization_input_products set notes = 'x'`,
      `insert into organization_input_product_events (organization_id, action, actor_user_id) values ('${VALLEY}', 'enabled', '${V_OWNER}')`,
      `delete from organization_input_products`
    ]) {
      await assert.rejects(db.transaction(async (tx) => {
        await tx.query(`set local role ${role}`);
        await tx.query(sql);
      }), /permission denied/, `${role}: ${sql}`);
    }
    if (role !== "service_role") {
      await assert.rejects(db.transaction(async (tx) => {
        await tx.query(`set local role ${role}`);
        await tx.query(`select * from organization_input_products`);
      }), /permission denied/);
      await assert.rejects(db.transaction(async (tx) => {
        await tx.query(`set local role ${role}`);
        await tx.query(`select public.input_catalog_search('${VALLEY}', '{}')`);
      }), /permission denied/);
    }
  }
  await assert.rejects(db.query(`update organization_input_product_events set action = 'disabled'`), /can't be changed/);
  await assert.rejects(db.query(`truncate organization_input_product_events`), /truncat|history/i);
  await assert.rejects(db.query(`update organization_input_products set organization_id = '${VALLEY}', product_id = gen_random_uuid()`));
  // A draft product can't be enabled even directly.
  const draft = await staff("POST", "/products", token(EDITOR), { library: "biological", data: { tradeName: "Draft Biological" }, reason: "New draft" });
  await assert.rejects(db.query(`select public.input_catalog_enable($1, $2, $3)`, [VALLEY, V_OWNER, draft.body.result.productId]), /isn't in the catalog/);
  // No price, cost or inventory columns in any organization product table.
  assert.deepEqual(await rows(`select c.relname, a.attname from pg_attribute a join pg_class c on c.oid = a.attrelid
                               where c.relname like 'organization_input_%' and a.attnum > 0 and a.attname ~ '(price|cost|currency|inventory)'`), []);
});

// ── pre-deployment checks ────────────────────────────────────────────────────

test("an acknowledgement records who, when and exactly which version", async () => {
  await enableIpm(VALLEY);
  let p = await publishedProduct();
  await cat("POST", `/products/${p.productId}/enable`, vOwner(), {});
  p = await republish(p, (d) => ({ ...d, description: "Revised" }));
  const detail = await cat("GET", `/products/${p.productId}`, token(V_EDIT));
  const current = detail.body.current.id as string;
  const before = Date.now();
  assert.equal((await cat("POST", `/products/${p.productId}/acknowledge`, token(V_EDIT), { versionId: current })).status, 200);
  const [row] = await rows<{ acknowledged_version_id: string; acknowledged_by: string; acknowledged_at: Date }>(
    `select acknowledged_version_id, acknowledged_by, acknowledged_at from organization_input_products`);
  assert.equal(row.acknowledged_version_id, current);
  assert.equal(row.acknowledged_by, V_EDIT);
  assert.ok(Math.abs(new Date(row.acknowledged_at).getTime() - before) < 60_000);
  const [event] = await rows<{ actor_user_id: string; details: any; created_at: Date }>(
    `select actor_user_id, details, created_at from organization_input_product_events where action = 'acknowledged'`);
  assert.equal(event.actor_user_id, V_EDIT);
  assert.deepEqual(event.details, { versionNumber: 2, change: "first" });
  // The version row it points at is the published one, and it can't be re-dated or moved.
  assert.deepEqual(await rows(`select state, version_number from input_product_versions where id = $1`, [current]), [{ state: "published", version_number: 2 }]);
  await assert.rejects(db.query(`delete from organization_input_product_events`), /can't be changed/);
});

test("a new version with different packaging keeps the organization's existing package references", async () => {
  await enableIpm(VALLEY);
  let p = await publishedProduct();
  const north = await makeSupplier("Northfield Supply");
  const [oneLitre, tenLitre] = p.packageKeys;
  await cat("POST", `/products/${p.productId}/enable`, vOwner(), {});
  let v = (await cat("GET", `/products/${p.productId}`, vOwner())).body.mine.version;
  v = (await cat("PUT", `/products/${p.productId}/options`, vOwner(), { expectedVersion: v, options: [
    { supplierId: north, packageKey: oneLitre, supplierProductCode: "N-1L", preferred: true }, { packageKey: tenLitre }] })).body.version;
  // GrowLink drops the 1 L jug and adds a 5 L jug.
  p = await republish(p, (d) => ({ ...d, packages: [d.packages[1], { sizeValue: 5, sizeUnit: "L", containerType: "Jug" }] }));
  assert.equal(p.packageKeys.includes(oneLitre), false);
  const mine = (await cat("GET", `/products/${p.productId}`, vOwner())).body.mine;
  assert.equal(mine.version, v);
  assert.deepEqual(mine.options.map((o: any) => [o.packageKey, o.packageListed, o.preferred]), [[oneLitre, false, true], [tenLitre, true, false]]);
  // Still kept on the next save; the new 5 L jug can be added; the dropped jug can't be chosen again once removed.
  const fiveLitre = p.packageKeys.find((k) => k !== tenLitre)!;
  const kept = await cat("PUT", `/products/${p.productId}/options`, vOwner(), { expectedVersion: v, options: [
    { supplierId: north, packageKey: oneLitre, supplierProductCode: "N-1L", preferred: true }, { packageKey: tenLitre }, { supplierId: north, packageKey: fiveLitre }] });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  v = kept.body.version;
  v = (await cat("PUT", `/products/${p.productId}/options`, vOwner(), { expectedVersion: v, options: [{ packageKey: tenLitre }] })).body.version;
  const again = await cat("PUT", `/products/${p.productId}/options`, vOwner(), { expectedVersion: v, options: [{ supplierId: north, packageKey: oneLitre }] });
  assert.equal(again.status, 400);
  assert.equal(again.body.message, "That package isn't one of this product's packages.");
});

test("concurrent edits can't silently overwrite each other", async () => {
  await enableIpm(VALLEY);
  const p = await publishedProduct();
  const north = await makeSupplier("Northfield Supply");
  await cat("POST", `/products/${p.productId}/enable`, vOwner(), {});
  const v = (await cat("GET", `/products/${p.productId}`, vOwner())).body.mine.version;
  // Two people save different notes from the same loaded version: one wins, the other is told.
  const saves = await Promise.all([
    cat("PUT", `/products/${p.productId}/settings`, vOwner(), { expectedVersion: v, notes: "From the owner" }),
    cat("PUT", `/products/${p.productId}/settings`, token(V_EDIT), { expectedVersion: v, notes: "From the grower" })
  ]);
  assert.deepEqual(saves.map((s) => s.status).sort(), [200, 409]);
  assert.equal(saves.find((s) => s.status === 409)!.body.code, "version_conflict");
  const winner = saves.find((s) => s.status === 200)!;
  // A combinations save from the old version is refused too, and so is a disable.
  assert.equal((await cat("PUT", `/products/${p.productId}/options`, vOwner(), { expectedVersion: v, options: [{ supplierId: north }] })).status, 409);
  assert.equal((await cat("POST", `/products/${p.productId}/disable`, vOwner(), { expectedVersion: v })).status, 409);
  assert.equal((await cat("PUT", `/products/${p.productId}/settings`, vOwner(), { notes: "no version" })).status, 400);
  assert.equal((await rows<{ version: number }>(`select version from organization_input_products`))[0].version, winner.body.version);
  // Supplier accounts: the second writer from the same version is refused.
  assert.equal((await cat("PUT", `/supplier-accounts/${north}`, vOwner(), { accountReference: "A-1" })).status, 200);
  const both = await Promise.all([
    cat("PUT", `/supplier-accounts/${north}`, vOwner(), { accountReference: "A-2", expectedVersion: 1 }),
    cat("PUT", `/supplier-accounts/${north}`, token(V_EDIT), { accountReference: "A-3", expectedVersion: 1 })
  ]);
  assert.deepEqual(both.map((s) => s.status).sort(), [200, 409]);
});

test("document links follow the organization: archived products' documents only for organizations that use them", async () => {
  await enableIpm(VALLEY);
  await enableIpm(HARBOR);
  const p = await publishedProduct();
  await cat("POST", `/products/${p.productId}/enable`, vOwner(), {});
  // Both may open a published product's verified label.
  assert.equal((await cat("GET", `/documents/${p.labelId}/file`, vOwner())).status, 200);
  assert.equal((await cat("GET", `/documents/${p.labelId}/file`, hOwner())).status, 200);
  const d = await staff("GET", `/products/${p.productId}`, token(EDITOR));
  assert.equal((await staff("POST", `/products/${p.productId}/archive`, token(ARCHIVER, "aal2"), { reason: "Cancelled", expectedVersion: d.body.version })).status, 200);
  signed.length = 0;
  assert.equal((await cat("GET", `/documents/${p.labelId}/file`, hOwner())).status, 404);
  assert.deepEqual(signed, []);
  assert.equal((await cat("GET", `/documents/${p.labelId}/file`, vOwner())).status, 200);
  // Disabled, Valley still has its history and the document.
  const v = (await cat("GET", `/products/${p.productId}`, vOwner())).body.mine.version;
  assert.equal((await cat("POST", `/products/${p.productId}/disable`, vOwner(), { expectedVersion: v })).status, 200);
  assert.equal((await cat("GET", `/documents/${p.labelId}/file`, vOwner())).status, 200);
  assert.equal((await cat("GET", `/products/${p.productId}`, vOwner())).body.history.length, 2);
  // An unknown document id gives nothing.
  assert.equal((await cat("GET", `/documents/${crypto.randomUUID()}/file`, vOwner())).status, 404);
});
