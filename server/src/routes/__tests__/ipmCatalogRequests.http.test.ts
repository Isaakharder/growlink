// Customer requests (A3c-2, migration 0182) through the REAL app.ts, on PGlite
// with 0169, 0170, the 0173 truncate guard and 0178–0182 applied verbatim, every query as service_role (as PostgREST runs the
// server's), so grants count. Products are created and published through the
// platform library routes, as GrowLink staff would. Every product, company and
// number here is fictional and exists only in this test database.
// Run: node --require tsx/cjs --test src/routes/__tests__/ipmCatalogRequests.http.test.ts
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
const REVIEWER = "aaaaaaaa-0000-4000-8000-000000000007";
const V_OWNER = "bbbbbbbb-0000-4000-8000-000000000001";
const V_VIEW = "bbbbbbbb-0000-4000-8000-000000000002"; // ipm:view
const V_EDIT = "bbbbbbbb-0000-4000-8000-000000000003"; // ipm:view + ipm:edit
const V_NONE = "bbbbbbbb-0000-4000-8000-000000000004"; // pest:view only
const H_OWNER = "cccccccc-0000-4000-8000-000000000001";
const USERS = [OWNER, EDITOR, PUBLISHER, ARCHIVER, DIRECTORY, REVIEWER, V_OWNER, V_VIEW, V_EDIT, V_NONE, H_OWNER];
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

let db: PGlite;
let server: Server;
let baseUrl: string;
const stored = new Map<string, Buffer>(); // keyed by path (bucket paths never collide here)
const uploads: string[] = [];
const signed: string[] = [];
const removed: string[] = [];

function token(sub: string, aal: "aal1" | "aal2" = "aal1") {
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${enc({ alg: "HS256" })}.${enc({ sub, aal, role: "authenticated" })}.sig`;
}

async function resetDatabase() {
  db = new PGlite();
  stored.clear();
  signed.length = 0;
  uploads.length = 0;
  removed.length = 0;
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
  await db.exec(migration("0182_catalog_requests.sql"));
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
              uploads.push(`${bucket}/${p}`);
              if (stored.has(p) && !o?.upsert) return { data: null, error: { message: "The resource already exists" } };
              await db.query(`insert into storage.objects (bucket_id, name, version, metadata) values ($1, $2, $3, '{}')
                              on conflict (bucket_id, name) do update set version = excluded.version`, [bucket, p, crypto.randomUUID()]);
              stored.set(p, Buffer.from(buf));
              return { data: { path: p }, error: null };
            },
            remove: async (paths: string[]) => {
              try {
                for (const p of paths) {
                  await db.query(`delete from storage.objects where bucket_id = $1 and name = $2`, [bucket, p]);
                  stored.delete(p);
                  removed.push(`${bucket}/${p}`);
                }
                return { data: paths, error: null };
              } catch (e) {
                return { data: null, error: { message: (e as Error).message } };
              }
            },
            createSignedUrl: async (p: string, seconds: number) => {
              signed.push(`${bucket}/${p}`);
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

/** A crop protection draft, ready to publish (staff). */
async function readyDraft(name = "Example Fungicide", number = "99001"): Promise<{ productId: string; version: number }> {
  const manufacturerId = await makeManufacturer();
  const created = await staff("POST", "/products", token(EDITOR), { library: "crop_protection", data: { tradeName: name, manufacturerId }, reason: "New draft" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const productId = created.body.result.productId as string;
  const labelId = await upload(productId, "label", `${name} v1`);
  await verify(labelId);
  const data = cropData(name, number, manufacturerId, labelId);
  const saved = await staff("PUT", `/products/${productId}/draft`, token(EDITOR), {
    data, reason: "Label details", expectedVersion: created.body.result.version
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  productData.set(productId, data);
  return { productId, version: saved.body.result.version };
}
const productData = new Map<string, Record<string, any>>();
/** Draft a new version of a published product (staff), keeping its package keys; returns what publish() needs. */
async function revise(productId: string, change: (data: Record<string, any>) => Record<string, any>) {
  const detail = await staff("GET", `/products/${productId}`, token(EDITOR));
  const packages = (detail.body.published.packages as any[]).map((k) => ({ packageKey: k.packageKey, sizeValue: k.sizeValue, sizeUnit: k.sizeUnit, containerType: k.containerType }));
  const data = change({ ...productData.get(productId)!, packages });
  const saved = await staff("PUT", `/products/${productId}/draft`, token(EDITOR), { data, reason: "Update", expectedVersion: detail.body.version });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  productData.set(productId, data);
  return { productId, version: saved.body.result.version as number };
}
async function publish(d: { productId: string; version: number }) {
  const pub = await staff("POST", `/products/${d.productId}/publish`, token(PUBLISHER, "aal2"), { reason: "First release", expectedVersion: d.version });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
}
async function publishedProduct(name = "Example Fungicide", number = "99001"): Promise<string> {
  const d = await readyDraft(name, number);
  await publish(d);
  return d.productId;
}

const vOwner = () => token(V_OWNER);
const hOwner = () => token(H_OWNER);
const reviewer = () => token(REVIEWER);
const queue = (method: string, url: string, tok: string, payload?: unknown) => staff(method, `/requests${url}`, tok, payload);

const PDF = (text: string) => Buffer.from(`%PDF-1.4\n% fictional request file: ${text}\n%%EOF\n`);
type FilePart = { name: string; type: string; bytes: Buffer };
async function send(method: "POST", url: string, tok: string | null, fields: Record<string, string>, files: FilePart[] = []): Promise<Res> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  for (const f of files) form.append("files", new Blob([new Uint8Array(f.bytes)], { type: f.type }), f.name);
  const headers: Record<string, string> = { "x-forwarded-for": `10.8.0.${testIp}` };
  if (tok) headers.authorization = `Bearer ${tok}`;
  const res = await fetch(`${baseUrl}/api/ipm/catalog${url}`, { method, headers, body: form });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}
async function newRequest(tok: string, fields: Record<string, string>, files: FilePart[] = []): Promise<string> {
  const r = await send("POST", "/requests", tok, fields, files);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.requestId;
}
async function staffUpdate(requestId: string, change: Record<string, unknown>, tok = reviewer()): Promise<Res> {
  const detail = await queue("GET", `/${requestId}`, tok);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  return queue("PATCH", `/${requestId}`, tok, { expectedVersion: detail.body.version, ...change });
}
const CHEMICAL = { kind: "chemical", subject: "Example Miticide 50", registrationNumber: "99123", manufacturerName: "Example Maker",
                   website: "https://example.test/miticide", details: "Used for spider mites" };

function routesOf(modulePath: string, exportName: string, strip: string) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const router = (require(modulePath) as Record<string, Router>)[exportName];
  const out: { method: string; url: string }[] = [];
  for (const layer of (router as any).stack) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) {
      out.push({ method: method.toUpperCase(), url: String(layer.route.path).replace(strip, "").replace(/:[A-Za-z]+/g, "dddddddd-0000-4000-8000-000000000001") });
    }
  }
  return out;
}

// ── access ───────────────────────────────────────────────────────────────────

test("customer request routes need IPM, a signed-in member and ipm:view / ipm:edit", async () => {
  const routes = routesOf("../ipmCatalogRequests", "ipmCatalogRequestsRouter", "/ipm/catalog");
  assert.equal(routes.length, 5);
  for (const r of routes) {
    assert.equal((await cat(r.method, r.url, null, r.method === "GET" ? undefined : {})).status, 401, `${r.method} ${r.url}`);
    const res = await cat(r.method, r.url, vOwner(), r.method === "GET" ? undefined : {});
    assert.equal(res.body.code, "FEATURE_NOT_ENABLED", `${r.method} ${r.url}`);
  }
  await enableIpm(VALLEY);
  assert.equal((await cat("GET", "/requests", token(V_NONE))).status, 403);
  assert.equal((await cat("GET", "/requests", token(V_VIEW))).status, 200);
  assert.equal((await send("POST", "/requests", token(V_VIEW), CHEMICAL)).status, 403);
  assert.equal((await send("POST", "/requests", token(V_EDIT), CHEMICAL)).status, 201);
  // GrowLink staff aren't members of an organization: no customer view for them.
  assert.equal((await cat("GET", "/requests", reviewer())).status, 403);
  assert.equal(uploads.length, 0);
});

test("the staff queue needs catalog:review_requests; customers never reach it", async () => {
  const routes = routesOf("../productLibraryRequests", "productLibraryRequestsRouter", "/platform/library");
  assert.equal(routes.length, 4);
  for (const r of routes) {
    for (const tok of [null, vOwner(), token(EDITOR), token(PUBLISHER, "aal2")]) {
      const res = await request("/platform/library", r.method, r.url, tok, r.method === "GET" ? undefined : {});
      assert.ok([401, 403].includes(res.status), `${r.method} ${r.url}: ${res.status}`);
    }
  }
  assert.equal((await queue("GET", "", reviewer())).status, 200);
  assert.equal((await queue("GET", "", token(OWNER))).status, 200);
  // Reviewing requests gives no way into the library itself, even with MFA.
  const draft = await readyDraft();
  for (const tok of [reviewer(), token(REVIEWER, "aal2")]) {
    assert.equal((await staff("POST", `/products/${draft.productId}/publish`, tok, { reason: "x", expectedVersion: draft.version })).status, 403);
    assert.equal((await staff("PUT", `/products/${draft.productId}/draft`, tok, { data: {}, reason: "x", expectedVersion: draft.version })).status, 403);
  }
  assert.equal((await rows<{ n: number }>(`select count(*)::int n from input_products where status = 'published'`))[0].n, 0);
});

// ── sending a request ────────────────────────────────────────────────────────

test("customers send each kind of request with checked fields and private, unverified files", async () => {
  await enableIpm(VALLEY);
  const productId = await publishedProduct();
  const draft = await readyDraft("Unreleased Product", "99777");
  const bad = async (fields: Record<string, string>, files: FilePart[] = []) => (await send("POST", "/requests", vOwner(), fields, files));

  assert.equal((await bad({ kind: "pesticide", subject: "X product" })).status, 400);
  assert.equal((await bad({ kind: "chemical", subject: "" })).status, 400);
  assert.equal((await bad({ ...CHEMICAL, website: "javascript:alert(1)" })).status, 400);
  assert.equal((await bad({ ...CHEMICAL, details: "x".repeat(4001) })).status, 400);
  assert.equal((await bad({ kind: "package_size", subject: "20 L drum" })).status, 400); // which product?
  assert.equal((await bad({ kind: "package_size", subject: "20 L drum", productId: draft.productId })).status, 404); // drafts don't exist for customers
  assert.equal((await bad({ ...CHEMICAL, productId })).status, 400);
  // Files are checked by content and stop the request before anything is saved.
  assert.equal((await bad(CHEMICAL, [{ name: "label.pdf", type: "application/pdf", bytes: Buffer.from("MZ not a pdf") }])).body.code, "unsupported_file");
  assert.equal((await bad(CHEMICAL, [1, 2, 3, 4].map((n) => ({ name: `f${n}.pdf`, type: "application/pdf", bytes: PDF(String(n)) })))).status, 400);
  assert.equal((await bad(CHEMICAL, [{ name: "big.pdf", type: "application/pdf", bytes: Buffer.concat([PDF("big"), Buffer.alloc(10 * 1024 * 1024)]) }])).status, 413);
  assert.deepEqual(await rows(`select 1 from organization_input_requests`), []);
  assert.deepEqual(uploads.filter((u) => u.startsWith("input-library-requests/")), []);

  const chemical = await newRequest(vOwner(), CHEMICAL, [{ name: "Miticide label.pdf", type: "application/pdf", bytes: PDF("miticide label") }]);
  await newRequest(token(V_EDIT), { kind: "biological", subject: "Example Predatory Mite" });
  await newRequest(vOwner(), { kind: "manufacturer", subject: "Example Bio Labs", website: "https://example.test" });
  await newRequest(vOwner(), { kind: "supplier", subject: "Example Distribution" });
  await newRequest(vOwner(), { kind: "package_size", subject: "20 L drum", productId });
  await newRequest(vOwner(), { kind: "correction", subject: "REI is 24 hours on the new label", productId });

  const list = await cat("GET", "/requests", vOwner());
  assert.equal(list.body.total, 6);
  assert.deepEqual(list.body.items.map((r: any) => r.status), Array(6).fill("submitted"));
  assert.equal(list.body.unread, 0);

  // The file is in the private requests bucket, never in the library, and never verified.
  assert.equal(uploads.filter((u) => u.startsWith("input-library-requests/requests/")).length, 1);
  assert.ok(uploads.filter((u) => !u.startsWith("input-library-requests/")).every((u) => !u.includes("/requests/")));
  assert.deepEqual(await rows(`select 1 from input_documents where storage_path like 'requests/%'`), []);
  const detail = await cat("GET", `/requests/${chemical}`, vOwner());
  assert.equal(detail.body.files.length, 1);
  assert.equal(detail.body.files[0].filename, "Miticide label.pdf");
  assert.ok(!JSON.stringify(detail.body).includes("storage"), "no storage paths for customers");
  const file = await cat("GET", `/request-files/${detail.body.files[0].id}/file`, token(V_VIEW));
  assert.equal(file.status, 200);
  assert.match(signed.at(-1)!, /^input-library-requests\/requests\//);
  // Nothing was added to the catalog, enabled or changed.
  assert.deepEqual(await rows(`select 1 from organization_input_products`), []);
  assert.equal((await rows<{ n: number }>(`select count(*)::int n from input_products`))[0].n, 2);
});

test("organizations see only their own requests and files; staff see every organization", async () => {
  await enableIpm(VALLEY);
  await enableIpm(HARBOR);
  const valley = await newRequest(vOwner(), CHEMICAL, [{ name: "label.pdf", type: "application/pdf", bytes: PDF("valley") }]);
  const harbor = await newRequest(hOwner(), { ...CHEMICAL, details: "Harbor private note" });
  const valleyFile = (await cat("GET", `/requests/${valley}`, vOwner())).body.files[0].id;

  assert.deepEqual((await cat("GET", "/requests", hOwner())).body.items.map((r: any) => r.id), [harbor]);
  assert.equal((await cat("GET", `/requests/${valley}`, hOwner())).status, 404);
  assert.equal((await cat("GET", `/request-files/${valleyFile}/file`, hOwner())).status, 404);
  assert.equal((await send("POST", `/requests/${valley}/reply`, hOwner(), { message: "Hello" })).status, 404);
  assert.equal((await send("POST", `/requests/${valley}/reply`, hOwner(), {}, [{ name: "x.pdf", type: "application/pdf", bytes: PDF("x") }])).status, 404);
  assert.equal(signed.length, 0);
  // The database refuses the other organization too, whatever the server passes.
  const asServer = async (sql: string, params: unknown[]) => db.transaction(async (tx) => {
    await tx.query("set local role service_role");
    return tx.query(sql, params);
  });
  await assert.rejects(asServer(`select input_request_customer_reply($1, $2, $3, 'hi')`, [HARBOR, H_OWNER, valley]), /Not found/);
  await assert.rejects(asServer(`select input_request_customer_reply($1, $2, $3, 'hi')`, [VALLEY, H_OWNER, valley]), /member/i);
  assert.equal(((await asServer(`select input_request_detail_org($1, $2) r`, [HARBOR, valley])).rows[0] as { r: unknown } | undefined)?.r ?? null, null);

  // Staff: both, with each organization's name; customers' views never name another organization.
  const all = await queue("GET", "?status=all", reviewer());
  assert.deepEqual(all.body.items.map((r: any) => r.organizationName).sort(), ["Harbor Farms", "Valley Growers"]);
  const related = await queue("GET", `/${valley}`, reviewer());
  assert.deepEqual(related.body.related.map((r: any) => r.id), [harbor]);
  // GrowLink's reply to Valley is Valley's update only.
  await staffUpdate(valley, { status: "needs_info", message: "Valley-only question", internalNote: "STAFF-ONLY about Valley" });
  const harborList = await cat("GET", "/requests", hOwner());
  assert.equal(harborList.body.unread, 0);
  assert.ok(!JSON.stringify(harborList.body).includes("Valley"));
  const valleyList = await cat("GET", "/requests", vOwner());
  assert.equal(valleyList.body.unread, 1);
  assert.ok(!JSON.stringify(valleyList.body).includes("STAFF-ONLY"), "internal notes stay with GrowLink");
  for (const view of [await cat("GET", `/requests/${valley}`, vOwner()), await cat("GET", "/requests", vOwner())]) {
    assert.ok(!JSON.stringify(view.body).includes("STAFF-ONLY"), "internal notes stay with GrowLink");
    const text = JSON.stringify(view.body);
    assert.ok(!text.includes("Harbor") && !text.includes(harbor) && !text.includes(HARBOR) && !text.includes(H_OWNER), text);
  }
});

// ── working a request ────────────────────────────────────────────────────────

test("statuses, replies and internal notes; a reply to 'more information' goes back to review", async () => {
  await enableIpm(VALLEY);
  const id = await newRequest(vOwner(), CHEMICAL);
  assert.equal((await staffUpdate(id, { status: "needs_info" })).status, 400); // needs a reply
  assert.equal((await staffUpdate(id, { status: "in_review", internalNote: "STAFF-ONLY checking PMRA" })).status, 200);
  assert.equal((await staffUpdate(id, { status: "needs_info", message: "Please send a photo of the label." })).status, 200);

  let mine = await cat("GET", "/requests", vOwner());
  assert.equal(mine.body.unread, 1);
  assert.equal(mine.body.items[0].unread, true);
  const opened = await cat("GET", `/requests/${id}`, vOwner());
  assert.equal(opened.body.status, "needs_info");
  assert.ok(!JSON.stringify(opened.body).includes("STAFF-ONLY"), "internal notes stay with GrowLink");
  assert.deepEqual(opened.body.events.map((e: any) => e.action), ["submitted", "status_changed", "status_changed"]);
  assert.equal(opened.body.events[2].message, "Please send a photo of the label.");
  assert.equal((await cat("GET", "/requests", vOwner())).body.unread, 0);

  // Viewers can read but not answer.
  assert.equal((await send("POST", `/requests/${id}/reply`, token(V_VIEW), { message: "Here" })).status, 403);
  const reply = await send("POST", `/requests/${id}/reply`, token(V_EDIT), { message: "Label photo attached." },
                           [{ name: "photo.png", type: "image/png", bytes: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]) }]);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const staffView = await queue("GET", `/${id}`, reviewer());
  assert.equal(staffView.body.status, "in_review");
  assert.equal(staffView.body.files.length, 1);
  assert.deepEqual(staffView.body.events.map((e: any) => [e.action, e.visibleToCustomer]), [
    ["submitted", true], ["status_changed", true], ["internal_note", false], ["status_changed", true],
    ["customer_reply", true], ["file_added", true]
  ]);
  assert.equal((await queue("GET", "", reviewer())).body.items[0].awaitingStaff, true);
  const fileLink = await staff("GET", `/request-files/${staffView.body.files[0].id}/file`, reviewer());
  assert.equal(fileLink.status, 200);

  assert.equal((await staffUpdate(id, { status: "declined", message: "This product isn't registered in Canada." })).status, 200);
  const closed = await send("POST", `/requests/${id}/reply`, vOwner(), { message: "Please reconsider" });
  assert.equal(closed.status, 409);
  assert.equal((await send("POST", `/requests/${id}/reply`, vOwner(), {}, [{ name: "x.pdf", type: "application/pdf", bytes: PDF("late") }])).status, 409);
  mine = await cat("GET", `/requests/${id}`, vOwner());
  assert.equal(mine.body.status, "declined");
});

test("'Approved and added' needs a published product, never enables it, and tells every requester", async () => {
  await enableIpm(VALLEY);
  await enableIpm(HARBOR);
  const valley = await newRequest(vOwner(), CHEMICAL);
  const harbor = await newRequest(hOwner(), { kind: "chemical", subject: "Example Miticide" });
  const draft = await readyDraft("Example Miticide 50", "99123");

  // Without a link, or linked to a draft, it can't be marked added.
  assert.equal((await staffUpdate(valley, { status: "added", message: "Added." })).body.code, "rejected");
  assert.equal((await staffUpdate(valley, { link: { productId: draft.productId } })).status, 200);
  assert.equal((await staffUpdate(harbor, { link: { productId: draft.productId }, status: "in_review", message: "We're adding it." })).status, 200);
  const refused = await staffUpdate(valley, { status: "added", message: "Added." });
  assert.equal(refused.status, 400);
  assert.match(refused.body.message, /published/);
  // Linking to the wrong kind of record is refused.
  const maker = await makeManufacturer();
  assert.equal((await staffUpdate(valley, { link: { manufacturerId: maker } })).status, 400);

  // Customers see nothing about a draft, even linked.
  for (const tok of [vOwner(), hOwner()]) {
    const text = JSON.stringify((await cat("GET", "/requests", tok)).body);
    assert.ok(!text.includes(draft.productId), "draft product not shown");
  }
  await cat("GET", `/requests/${valley}`, vOwner()); // clear Valley's badge
  await cat("GET", `/requests/${harbor}`, hOwner());

  // Publishing (staff, with MFA, through the normal flow) makes it available to both.
  await publish(draft);
  for (const [tok, id] of [[vOwner(), valley], [hOwner(), harbor]] as const) {
    const list = await cat("GET", "/requests", tok);
    assert.equal(list.body.unread, 1, "available-product update");
    const item = list.body.items.find((r: any) => r.id === id);
    assert.equal(item.availableProduct.id, draft.productId);
    assert.equal(item.availableProduct.enabled, false);
  }
  assert.equal((await staffUpdate(valley, { status: "added", message: "Now in the Global Catalog." })).status, 200);
  assert.equal((await staffUpdate(harbor, { status: "already_available", message: "Now in the Global Catalog." })).status, 200);
  // Nothing was enabled for anyone.
  assert.deepEqual(await rows(`select 1 from organization_input_products`), []);
  // The queue can be filtered by the product to find everyone who asked.
  const byProduct = await queue("GET", `?status=all&linkedProductId=${draft.productId}`, reviewer());
  assert.equal(byProduct.body.total, 2);
});

test("directory requests link to an active manufacturer or supplier", async () => {
  await enableIpm(VALLEY);
  const id = await newRequest(vOwner(), { kind: "supplier", subject: "Example Distribution" });
  assert.equal((await staffUpdate(id, { status: "added", message: "Added." })).status, 400);
  const supplier = await makeSupplier("Example Distribution");
  assert.equal((await staffUpdate(id, { link: { productId: supplier } })).status, 400);
  assert.equal((await staffUpdate(id, { link: { supplierId: supplier }, status: "added", message: "Added to the directory." })).status, 200);
  const mine = await cat("GET", `/requests/${id}`, vOwner());
  assert.equal(mine.body.availableDirectoryName, "Example Distribution");
});

test("staff edits from an old copy are refused, never silently overwritten", async () => {
  await enableIpm(VALLEY);
  const id = await newRequest(vOwner(), CHEMICAL);
  const loaded = await queue("GET", `/${id}`, reviewer());
  assert.equal((await queue("PATCH", `/${id}`, token(OWNER), { expectedVersion: loaded.body.version, status: "in_review" })).status, 200);
  const stale = await queue("PATCH", `/${id}`, reviewer(), { expectedVersion: loaded.body.version, status: "declined", message: "No." });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "version_conflict");
  // A customer reply also moves the version on.
  await staffUpdate(id, { status: "needs_info", message: "Which crop?" });
  const before = await queue("GET", `/${id}`, reviewer());
  await send("POST", `/requests/${id}/reply`, vOwner(), { message: "Peppers" });
  assert.equal((await queue("PATCH", `/${id}`, reviewer(), { expectedVersion: before.body.version, message: "Thanks" })).status, 409);
  assert.equal((await queue("PATCH", `/${id}`, reviewer(), { status: "in_review" })).body.code, "version_required");
});

test("request history and files can't be changed or deleted, by the server or anyone", async () => {
  await enableIpm(VALLEY);
  const id = await newRequest(vOwner(), CHEMICAL, [{ name: "label.pdf", type: "application/pdf", bytes: PDF("keep") }]);
  await staffUpdate(id, { status: "in_review", internalNote: "Note" });
  const asServer = async (sql: string) => db.transaction(async (tx) => {
    await tx.query("set local role service_role");
    return tx.query(sql);
  });
  for (const sql of [
    `update organization_input_requests set status = 'added'`,
    `delete from organization_input_requests`,
    `insert into organization_input_requests (organization_id, kind, subject, created_by) values ('${VALLEY}', 'chemical', 'Sneaky', '${V_OWNER}')`,
    `update organization_input_request_events set message = 'changed'`,
    `delete from organization_input_request_files`
  ]) await assert.rejects(asServer(sql), /permission denied/, sql);
  // Even the table owner: the triggers refuse.
  await assert.rejects(db.query(`update organization_input_requests set subject = 'Rewritten'`), /can't be changed/);
  await assert.rejects(db.query(`delete from organization_input_request_events`), /can't be changed/);
  await assert.rejects(db.query(`update organization_input_request_files set original_filename = 'x.pdf'`), /can't be changed/);
  await assert.rejects(db.query(`truncate organization_input_request_events`), /truncate|history/i);
  await assert.rejects(db.query(`delete from storage.objects where bucket_id = 'input-library-requests'`), /can't be deleted or replaced/);
  await assert.rejects(db.query(`update storage.objects set version = 'other' where bucket_id = 'input-library-requests'`), /can't be deleted or replaced/);
  // Status moves only through the writers, which record it.
  assert.equal((await rows<{ n: number }>(`select count(*)::int n from organization_input_request_events where request_id = $1`, [id]))[0].n, 4);
});

test("a customer can't flood the queue: 100 open requests at most", async () => {
  await enableIpm(VALLEY);
  await db.query(`insert into organization_input_requests (organization_id, kind, subject, created_by)
                  select '${VALLEY}', 'chemical', 'Fictional ' || g, '${V_OWNER}' from generate_series(1, 100) g`);
  const r = await send("POST", "/requests", vOwner(), CHEMICAL);
  assert.equal(r.status, 429);
  // Another organization isn't affected.
  await enableIpm(HARBOR);
  assert.equal((await send("POST", "/requests", hOwner(), CHEMICAL)).status, 201);
});

// ── review rules for package sizes and corrections ───────────────────────────

test("a package size is 'Approved and added' only once that package is in a newly published version", async () => {
  await enableIpm(VALLEY);
  const productId = await publishedProduct();
  const id = await newRequest(vOwner(), { kind: "package_size", subject: "20 L drum", productId });
  const packagesOf = async () => (await queue("GET", `/${id}`, reviewer())).body.packages as any[];
  const [oneLitre] = await packagesOf();
  assert.equal(oneLitre.newSinceRequest, false);

  // No package chosen, or one that was already there: not "added".
  assert.equal((await staffUpdate(id, { status: "added", message: "Added." })).status, 400);
  assert.equal((await staffUpdate(id, { link: { packageKey: oneLitre.packageKey } })).status, 200);
  const already = await staffUpdate(id, { status: "added", message: "Added." });
  assert.equal(already.status, 400);
  assert.match(already.body.message, /Already available/);
  // Only package size requests take a package, and only a package of the published version.
  const chemical = await newRequest(vOwner(), CHEMICAL);
  assert.equal((await staffUpdate(chemical, { link: { packageKey: oneLitre.packageKey } })).status, 400);

  // The 20 L drum in a draft isn't available yet.
  const draft = await revise(productId, (d) => ({ ...d, packages: [...d.packages, { sizeValue: 20, sizeUnit: "L", containerType: "Drum" }] }));
  const draftKey = (await staff("GET", `/products/${productId}`, token(EDITOR))).body.draft.packages
    .find((k: any) => Number(k.sizeValue) === 20).packageKey as string;
  assert.equal((await staffUpdate(id, { link: { packageKey: draftKey } })).status, 404);
  assert.equal((await staffUpdate(id, { link: { packageKey: crypto.randomUUID() } })).status, 404);

  // Published (with MFA, through the normal flow): now it can be marked added, and the customer sees which package.
  await publish(draft);
  const drum = (await packagesOf()).find((k) => Number(k.sizeValue) === 20);
  assert.equal(drum.packageKey, draftKey);
  assert.equal(drum.newSinceRequest, true);
  assert.equal((await staffUpdate(id, { link: { packageKey: drum.packageKey }, status: "added", message: "The 20 L drum is now listed." })).status, 200);
  const mine = await cat("GET", `/requests/${id}`, vOwner());
  assert.deepEqual([Number(mine.body.availablePackage.sizeValue), mine.body.availablePackage.sizeUnit], [20, "L"]);
  // Once added, the link can't be swapped for a package that isn't new.
  assert.equal((await staffUpdate(id, { link: { packageKey: oneLitre.packageKey } })).status, 400);
  assert.equal((await staffUpdate(id, { link: { packageKey: null } })).status, 400);

  // A package that was already there is "Already available".
  const second = await newRequest(vOwner(), { kind: "package_size", subject: "1 L jug", productId });
  assert.equal((await staffUpdate(second, { link: { packageKey: oneLitre.packageKey }, status: "already_available", message: "It's listed." })).status, 200);
  assert.deepEqual(await rows(`select 1 from organization_input_products`), []);
});

test("a correction is 'Approved and added' only once a corrected version is published", async () => {
  await enableIpm(VALLEY);
  const productId = await publishedProduct();
  const id = await newRequest(vOwner(), { kind: "correction", subject: "REI is 24 hours on the new label", productId });
  assert.equal((await queue("GET", `/${id}`, reviewer())).body.productUpdatedSinceRequest, false);

  const unchanged = await staffUpdate(id, { status: "added", message: "Corrected." });
  assert.equal(unchanged.status, 400);
  assert.match(unchanged.body.message, /hasn't changed/);
  assert.equal((await staffUpdate(id, { status: "already_available", message: "It's right." })).status, 400);
  // A product link doesn't count either: corrections don't take one.
  assert.equal((await staffUpdate(id, { link: { productId } })).status, 400);

  // A draft isn't enough.
  const draft = await revise(productId, (d) => ({ ...d, uses: d.uses.map((u: any) => ({ ...u, reiHours: 24 })) }));
  assert.equal((await staffUpdate(id, { status: "added", message: "Corrected." })).status, 400);
  await publish(draft);
  assert.equal((await queue("GET", `/${id}`, reviewer())).body.productUpdatedSinceRequest, true);
  assert.equal((await staffUpdate(id, { status: "added", message: "Corrected in the new version." })).status, 200);
  // Declining with an explanation is always possible.
  const other = await newRequest(vOwner(), { kind: "correction", subject: "Wrong formulation", productId });
  assert.equal((await staffUpdate(other, { status: "declined", message: "The label says SC." })).status, 200);
});

test("a product's publication notifies each organization once, not per request or per later version", async () => {
  await enableIpm(VALLEY);
  const first = await newRequest(vOwner(), CHEMICAL);
  const again = await newRequest(token(V_EDIT), { ...CHEMICAL, subject: "Example Miticide 50 again" });
  const draft = await readyDraft("Example Miticide 50", "99123");
  await staffUpdate(first, { link: { productId: draft.productId } });
  await staffUpdate(again, { link: { productId: draft.productId } });
  await publish(draft);

  let list = await cat("GET", "/requests", vOwner());
  assert.equal(list.body.unread, 1);
  assert.deepEqual(list.body.items.filter((r: any) => r.unread).map((r: any) => r.id), [first]);
  assert.ok(list.body.items.every((r: any) => r.availableProduct?.id === draft.productId), "both show the product");
  await cat("GET", `/requests/${first}`, vOwner());
  assert.equal((await cat("GET", "/requests", vOwner())).body.unread, 0);

  // A later version doesn't notify again.
  await publish(await revise(draft.productId, (d) => ({ ...d, description: "Revised fictional description" })));
  list = await cat("GET", "/requests", vOwner());
  assert.equal(list.body.unread, 0);
  // A status change or reply from GrowLink still does, on that request.
  await staffUpdate(again, { status: "already_available", message: "It's in the Global Catalog." });
  assert.equal((await cat("GET", "/requests", vOwner())).body.unread, 1);
});

// ── limits ───────────────────────────────────────────────────────────────────

const bigPdf = (label: string, mb: number) => Buffer.concat([PDF(label), Buffer.alloc(Math.floor(mb * 1024 * 1024))]);

test("files are limited per request and per organization per day, checked before anything is stored", async () => {
  await enableIpm(VALLEY);
  const requestUploads = () => uploads.filter((u) => u.startsWith("input-library-requests/"));
  // 25 MB per request: three 9 MB files are refused with the new request, before it's saved.
  const big = [1, 2, 3].map((n) => ({ name: `f${n}.pdf`, type: "application/pdf", bytes: bigPdf(String(n), 9) }));
  const tooBig = await send("POST", "/requests", vOwner(), CHEMICAL, big);
  assert.equal(tooBig.status, 429);
  assert.match(tooBig.body.message, /25 MB/);
  assert.deepEqual(await rows(`select 1 from organization_input_requests`), []);
  assert.deepEqual(requestUploads(), []);

  // 10 files per request.
  const id = await newRequest(vOwner(), CHEMICAL, [1, 2, 3].map((n) => ({ name: `a${n}.pdf`, type: "application/pdf", bytes: PDF(`a${n}`) })));
  for (const batch of [[4, 5, 6], [7, 8, 9]]) {
    const r = await send("POST", `/requests/${id}/reply`, vOwner(), {}, batch.map((n) => ({ name: `a${n}.pdf`, type: "application/pdf", bytes: PDF(`a${n}`) })));
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const before = requestUploads().length;
  const eleven = await send("POST", `/requests/${id}/reply`, vOwner(), { message: "Two more" },
                            [10, 11].map((n) => ({ name: `a${n}.pdf`, type: "application/pdf", bytes: PDF(`a${n}`) })));
  assert.equal(eleven.status, 429);
  assert.match(eleven.body.message, /10 files/);
  assert.equal(requestUploads().length, before, "nothing stored");
  assert.equal((await rows<{ n: number }>(`select count(*)::int n from organization_input_request_events where action = 'customer_reply'`))[0].n, 0, "the reply wasn't saved either");

  // 30 files or 100 MB a day for the organization.
  await db.query(`insert into organization_input_request_files (request_id, organization_id, storage_path, sha256, size_bytes, mime_type, original_filename, created_by)
                  select $1::uuid, $2::uuid, 'requests/' || $1::text || '/' || h || '.pdf', h, 1, 'application/pdf', 'old.pdf', $3::uuid
                    from (select encode(sha256(('old' || g)::bytea), 'hex') h from generate_series(1, 21) g) x`, [id, VALLEY, V_OWNER]);
  assert.equal((await rows<{ n: number }>(`select count(*)::int n from organization_input_request_files`))[0].n, 30);
  const daily = await send("POST", "/requests", vOwner(), { ...CHEMICAL, subject: "Another product" }, [{ name: "x.pdf", type: "application/pdf", bytes: PDF("x") }]);
  assert.equal(daily.status, 429);
  assert.match(daily.body.message, /30 files or 100 MB a day/);
  // Another organization isn't affected.
  await enableIpm(HARBOR);
  assert.equal((await send("POST", "/requests", hOwner(), CHEMICAL, [{ name: "x.pdf", type: "application/pdf", bytes: PDF("x") }])).status, 201);
});

test("new requests and replies are limited per organization per day, and sending is rate limited per person", async () => {
  await enableIpm(VALLEY);
  await db.query(`insert into organization_input_requests (organization_id, kind, subject, created_by, status)
                  select $1, 'chemical', 'Fictional ' || g, $2, 'declined' from generate_series(1, 20) g`, [VALLEY, V_OWNER]);
  const r = await send("POST", "/requests", vOwner(), CHEMICAL);
  assert.equal(r.status, 429);
  assert.match(r.body.message, /20 requests a day/);
  // Requests from yesterday don't count.
  await db.query(`alter table organization_input_requests disable trigger organization_input_requests_guard`);
  await db.query(`update organization_input_requests set created_at = now() - interval '25 hours'`);
  await db.query(`alter table organization_input_requests enable trigger organization_input_requests_guard`);
  const id = await newRequest(vOwner(), CHEMICAL);

  await db.query(`insert into organization_input_request_events (request_id, organization_id, action, actor_side, actor_user_id, message, visible_to_customer)
                  select $1, $2, 'customer_reply', 'customer', $3, 'Fictional', true from generate_series(1, 100)`, [id, VALLEY, V_OWNER]);
  const reply = await send("POST", `/requests/${id}/reply`, vOwner(), { message: "One more" });
  assert.equal(reply.status, 429);
  assert.match(reply.body.message, /100 replies a day/);

  // 30 sends per person per 15 minutes, whatever they are.
  let last = 0;
  for (let i = 0; i < 30 && last !== 429; i++) last = (await send("POST", `/requests/${id}/reply`, token(V_EDIT), {})).status;
  assert.notEqual(last, 429);
  assert.equal((await send("POST", `/requests/${id}/reply`, token(V_EDIT), { message: "x" })).status, 429);
});

test("a file the database refuses after storing is removed again; recorded files never are", async () => {
  await enableIpm(VALLEY);
  const id = await newRequest(vOwner(), CHEMICAL, [{ name: "keep.pdf", type: "application/pdf", bytes: PDF("keep") }]);
  // Close the request between the server's check and the record (a race): the stored object is removed.
  await db.query(`create function close_on_upload() returns trigger language plpgsql as $$
                  begin
                    if new.bucket_id = 'input-library-requests' then
                      update organization_input_requests set status = 'declined' where id = '${id}';
                    end if;
                    return new;
                  end $$`);
  await db.query(`create trigger close_on_upload after insert on storage.objects for each row execute function close_on_upload()`);
  const r = await send("POST", `/requests/${id}/reply`, vOwner(), {}, [{ name: "late.pdf", type: "application/pdf", bytes: PDF("late") }]);
  assert.equal(r.status, 409);
  assert.equal(removed.length, 1);
  assert.match(removed[0], /^input-library-requests\/requests\//);
  assert.deepEqual((await rows<{ name: string }>(`select name from storage.objects where bucket_id = 'input-library-requests'`)).length, 1, "only the recorded file");
});
