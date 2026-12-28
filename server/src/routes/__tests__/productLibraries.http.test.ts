// Product Libraries (A3b-1, migration 0179) through the REAL app.ts, on PGlite
// with 0169, 0170, the 0173 truncate guard, 0178 and 0179 applied verbatim,
// every query as service_role (as PostgREST runs the server's), so grants
// count. Files go to an in-memory stand-in for the private storage bucket.
// Every product, label and number here is fictional and exists only in this
// test database.
//
//   - access: only platform staff with the right permission (and MFA for
//     publish, archive, restore and directory archiving); organization roles
//     and look-alike keys get nothing;
//   - crop protection: registration, verified label, actives with IRAC/FRAC,
//     approved uses that reference their label; unknown values stay null;
//   - publishing: readiness rules, MFA, an immutable published version, a new
//     draft revision, the pointer moving atomically, superseded versions kept;
//   - biologicals: organisms, targets, manufacturer recommendations tied to a
//     verified product sheet, organism quantities per package;
//   - duplicates: one product per registration; same-name, same-GTIN,
//     same-actives and similar-name suggestions; never merged; publishing and
//     directory saves wait for a documented review;
//   - documents: type checks, never overwritten, verification once;
//   - directory: archive needs MFA and never breaks a published reference;
//   - conflicts, search, overview, history, no prices, IPM still coming soon.
// Run: node --require tsx/cjs --test src/routes/__tests__/productLibraries.http.test.ts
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
              assert.equal(bucket, "input-library");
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
  makerCount = 0;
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

const ed = () => token(EDITOR);
const pubMfa = () => token(PUBLISHER, "aal2");
const pdf = (text: string) => Buffer.from(`%PDF-1.4\n% fictional test document: ${text}\n%%EOF\n`);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

// Distinct invented names: the similar-name check (rightly) flags names that
// share a long common part, such as a "(fictional)" suffix.
const MAKERS = ["Alderbrook Agro", "Birchwater Biologic", "Cedarvale Crop Care", "Dunmore Labs", "Elmstead Growing", "Foxhill Formulations"];
let makerCount = 0;
// The general API limiter allows 300 requests per address per 15 minutes; this
// file sends more than that, so each test gets its own address (trust proxy).
let testIp = 0;
async function makeManufacturer(name?: string): Promise<string> {
  name ??= MAKERS[makerCount++ % MAKERS.length];
  const r = await call("POST", "/manufacturers", token(DIRECTORY), { data: { name, countryCode: "CA" }, reason: "Test directory entry" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.result.id;
}

/** A crop protection draft with a verified label, ready to publish. */
async function readyCropProduct(opts: { name?: string; number?: string; manufacturerId?: string; gtin?: string; ingredient?: string } = {}) {
  const manufacturerId = opts.manufacturerId ?? (await makeManufacturer());
  const created = await call("POST", "/products", ed(), { library: "crop_protection", data: { tradeName: opts.name ?? "Example Fungicide (fictional)", manufacturerId }, reason: "New draft" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const productId = created.body.result.productId as string;
  const doc = await upload(productId, ed(), { kind: "label", title: "Label", sourceUrl: "https://example.test/label", reason: "Label added" }, pdf(productId), "application/pdf", "label.pdf");
  assert.equal(doc.status, 201, JSON.stringify(doc.body));
  const documentId = doc.body.result.documentId as string;
  const verified = await call("POST", `/documents/${documentId}/verify`, ed(), { note: "Compared with the fictional source", documentDate: "2026-01-15" });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  const data = {
    tradeName: opts.name ?? "Example Fungicide (fictional)", manufacturerId, category: "fungicide", classification: "conventional", formulation: "SC",
    actives: [{ ingredientName: opts.ingredient ?? "examplestrobin", concentrationValue: 250, concentrationUnit: "g/L", resistanceScheme: "FRAC", resistanceGroup: "11" }],
    registrations: [{ registrationNumber: opts.number ?? "99001", registrant: "Example Maker", registrationStatus: "registered", labelDocumentId: documentId }],
    documents: [{ documentId, role: "label" }],
    uses: [{
      labelDocumentId: documentId, registrationNumber: opts.number ?? "99001", crop: "Greenhouse pepper", environment: "greenhouse",
      targets: ["Powdery mildew"], applicationMethods: ["Foliar spray"], rateMin: 0.5, rateMax: 1, rateUnit: "L", rateBasis: "per_hectare",
      reiHours: 12, phiDays: 1, maxApplications: 3, maxApplicationsPeriod: "crop_cycle", minIntervalDays: 7,
      restrictions: "Fictional restriction text", labelPageReference: "p. 4"
    }],
    packages: [{ sizeValue: 1, sizeUnit: "L", containerType: "Jug", gtin: opts.gtin ?? null }]
  };
  const saved = await call("PUT", `/products/${productId}/draft`, ed(), { data, reason: "Label details", expectedVersion: created.body.result.version });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  return { productId, documentId, manufacturerId, version: saved.body.result.version as number, data };
}

// ── access ───────────────────────────────────────────────────────────────────

function libraryRoutes(): { method: string; url: string }[] {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { productLibrariesRouter } = require("../productLibraries") as { productLibrariesRouter: Router };
  const out: { method: string; url: string }[] = [];
  for (const layer of (productLibrariesRouter as any).stack) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) {
      out.push({ method: method.toUpperCase(), url: String(layer.route.path).replace("/platform/library", "").replace(/:[A-Za-z]+/g, "bbbbbbbb-0000-4000-8000-000000000001") });
    }
  }
  return out;
}

test("organization owners and admins get nothing from any library route, whatever their permission keys", async () => {
  const routes = libraryRoutes();
  assert.ok(routes.length >= 25, `routes found: ${routes.length}`);
  for (const user of [CUST_OWNER, CUST_ADMIN]) {
    for (const aal of ["aal1", "aal2"] as const) {
      for (const r of routes) {
        const res = await call(r.method, r.url, token(user, aal), r.method === "GET" ? undefined : {});
        assert.equal(res.status, 403, `${user} ${aal} ${r.method} ${r.url}`);
      }
    }
  }
  for (const r of routes) assert.equal((await call(r.method, r.url, null, r.method === "GET" ? undefined : {})).status, 401, `${r.method} ${r.url}`);
  assert.deepEqual(await rows(`select 1 from input_products`), []);
  assert.deepEqual(await rows(`select 1 from input_library_events`), []);
});

test("each action needs its own permission, and MFA where it matters", async () => {
  // None of the platform staff here belongs to a customer organization.
  assert.deepEqual(await rows(`select user_id from memberships where user_id in (${STAFF.map(([u]) => `'${u}'`).join(", ")})`), []);
  const p = await readyCropProduct();
  // Viewer reads only.
  assert.equal((await call("GET", "/overview", token(VIEWER))).status, 200);
  assert.equal((await call("GET", `/products/${p.productId}`, token(VIEWER))).status, 200);
  assert.equal((await call("POST", "/products", token(VIEWER), { library: "biological", data: {}, reason: "x".repeat(5) })).status, 403);
  // Editors can't publish, archive or manage the directory.
  assert.equal((await call("POST", `/products/${p.productId}/publish`, token(EDITOR, "aal2"), { reason: "Publish", expectedVersion: p.version })).status, 403);
  assert.equal((await call("POST", "/manufacturers", token(EDITOR, "aal2"), { data: { name: "Other Maker (fictional)" }, reason: "New" })).status, 403);
  // Publishing needs MFA.
  const noMfa = await call("POST", `/products/${p.productId}/publish`, token(PUBLISHER), { reason: "Publish", expectedVersion: p.version });
  assert.equal(noMfa.status, 403);
  assert.equal(noMfa.body.code, "mfa_required");
  const ok = await call("POST", `/products/${p.productId}/publish`, pubMfa(), { reason: "First release", expectedVersion: p.version });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  // Archive needs the archive permission and MFA; restore needs publish and MFA.
  const v = ok.body.result.version;
  assert.equal((await call("POST", `/products/${p.productId}/archive`, pubMfa(), { reason: "Withdrawn", expectedVersion: v })).status, 403);
  assert.equal((await call("POST", `/products/${p.productId}/archive`, token(ARCHIVER), { reason: "Withdrawn", expectedVersion: v })).body.code, "mfa_required");
  const archived = await call("POST", `/products/${p.productId}/archive`, token(ARCHIVER, "aal2"), { reason: "Withdrawn", expectedVersion: v });
  assert.equal(archived.status, 200);
  assert.equal((await call("POST", `/products/${p.productId}/restore`, token(ARCHIVER, "aal2"), { reason: "Back", expectedVersion: v + 1 })).status, 403);
  assert.equal((await call("POST", `/products/${p.productId}/restore`, pubMfa(), { reason: "Back", expectedVersion: v + 1 })).status, 200);
  // Directory archive needs manage_directory and MFA.
  const m = await makeManufacturer("Quarry Lane Supply");
  assert.equal((await call("POST", `/manufacturers/${m}/archive`, token(DIRECTORY), { reason: "Unused", expectedVersion: 1 })).body.code, "mfa_required");
  assert.equal((await call("POST", `/manufacturers/${m}/archive`, token(OWNER, "aal2"), { reason: "Unused", expectedVersion: 1 })).status, 200);
});

// ── crop protection, publishing and versions ─────────────────────────────────

test("a draft can't be published until it has its registration, verified label, actives, uses and package", async () => {
  const manufacturerId = await makeManufacturer();
  const created = await call("POST", "/products", ed(), { library: "crop_protection", data: { tradeName: "Example Insecticide (fictional)", manufacturerId }, reason: "New draft" });
  const productId = created.body.result.productId;
  const res = await call("POST", `/products/${productId}/publish`, pubMfa(), { reason: "Too early", expectedVersion: created.body.result.version });
  assert.equal(res.status, 409);
  assert.deepEqual(res.body.problems.map((p: { code: string }) => p.code).sort(),
    ["actives", "category", "classification", "label", "packages", "registration", "uses"]);
  // An unverified label doesn't count.
  const doc = await upload(productId, ed(), { kind: "label", reason: "Label added" }, pdf("unverified"), "application/pdf", "l.pdf");
  const documentId = doc.body.result.documentId;
  const saved = await call("PUT", `/products/${productId}/draft`, ed(), {
    reason: "Partial", expectedVersion: created.body.result.version,
    data: { tradeName: "Example Insecticide (fictional)", manufacturerId, documents: [{ documentId, role: "label" }],
            uses: [{ labelDocumentId: documentId, crop: "Greenhouse cucumber" }] }
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const detail = await call("GET", `/products/${productId}`, ed());
  const codes = detail.body.readiness.map((p: { code: string }) => p.code);
  assert.ok(codes.includes("label") && codes.includes("label_unverified") && codes.includes("use_label"), codes.join(","));
  assert.deepEqual(await rows(`select state from input_product_versions where product_id = '${productId}'`), [{ state: "draft" }]);
});

test("unknown label values stay unknown: nothing becomes zero", async () => {
  const p = await readyCropProduct();
  const data = structuredClone(p.data) as any;
  Object.assign(data.uses[0], { rateMin: "", rateMax: null, rateUnit: null, reiHours: "", phiDays: null, maxApplications: null, minIntervalDays: "" });
  data.actives[0].concentrationValue = "";
  const saved = await call("PUT", `/products/${p.productId}/draft`, ed(), { data, reason: "Unknowns", expectedVersion: p.version });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const use = (await rows<Record<string, unknown>>(`select rate_min, rate_max, rei_hours, phi_days, max_applications, min_interval_days from input_version_uses`))[0];
  assert.deepEqual(use, { rate_min: null, rate_max: null, rei_hours: null, phi_days: null, max_applications: null, min_interval_days: null });
  assert.deepEqual(await rows(`select concentration_value from input_version_actives`), [{ concentration_value: null }]);
  // A rate without its unit, or min above max, is refused rather than guessed.
  data.uses[0].rateMin = 2;
  assert.equal((await call("PUT", `/products/${p.productId}/draft`, ed(), { data, reason: "No unit", expectedVersion: saved.body.result.version })).status, 400);
  Object.assign(data.uses[0], { rateMin: 3, rateMax: 1, rateUnit: "L" });
  assert.equal((await call("PUT", `/products/${p.productId}/draft`, ed(), { data, reason: "Bad order", expectedVersion: saved.body.result.version })).status, 400);
  // Without a known concentration the product can't be published.
  const pub = await call("POST", `/products/${p.productId}/publish`, pubMfa(), { reason: "Publish", expectedVersion: saved.body.result.version });
  assert.ok(pub.body.problems.some((x: { code: string }) => x.code === "active_concentration"));
});

test("publishing freezes the version and everything in it; an edit starts a revision; the pointer moves and old versions stay", async () => {
  const p = await readyCropProduct();
  const first = await call("POST", `/products/${p.productId}/publish`, pubMfa(), { reason: "First release", expectedVersion: p.version });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const v1 = first.body.result.versionId;
  assert.equal(first.body.result.versionNumber, 1);

  // Nothing in a published version can change, even for the table owner.
  for (const sql of [
    `update input_product_versions set trade_name = 'Changed' where id = '${v1}'`,
    `update input_version_uses set rate_max = 9 where version_id = '${v1}'`,
    `delete from input_version_actives where version_id = '${v1}'`,
    `insert into input_version_names (version_id, position, name, name_type) values ('${v1}', 9, 'Sneaky', 'former_name')`,
    `update input_version_packages set size_value = 2 where version_id = '${v1}'`,
    `delete from input_product_versions where id = '${v1}'`,
    `update input_documents set source_url = 'https://changed.test' where id = '${p.documentId}'`,
    `delete from input_documents where id = '${p.documentId}'`
  ]) {
    await assert.rejects(db.exec(sql), /can't be changed|can't be deleted|can't be replaced|violates foreign key/, sql);
  }

  // Editing the published product starts a draft revision based on it.
  const data = structuredClone(p.data) as any;
  data.uses[0].phiDays = 2;
  data.names = [{ name: "Example Fungicide Pro (fictional)", nameType: "alternate_trade_name" }];
  const rev = await call("PUT", `/products/${p.productId}/draft`, ed(), { data, reason: "Label amended", expectedVersion: first.body.result.version });
  assert.equal(rev.status, 200, JSON.stringify(rev.body));
  const detail = await call("GET", `/products/${p.productId}`, ed());
  assert.equal(detail.body.published.uses[0].phiDays, 1, "published unchanged");
  assert.equal(detail.body.draft.uses[0].phiDays, 2);
  assert.equal(detail.body.draft.basedOnVersionId, v1);

  const second = await call("POST", `/products/${p.productId}/publish`, pubMfa(), { reason: "Amended label", expectedVersion: rev.body.result.version });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.result.versionNumber, 2);
  assert.deepEqual(await rows(`select version_number, state from input_product_versions where product_id = '${p.productId}' order by version_number`),
    [{ version_number: 1, state: "superseded" }, { version_number: 2, state: "published" }]);
  assert.deepEqual(await rows(`select published_version_id = '${second.body.result.versionId}' as moved, draft_version_id from input_products`), [{ moved: true, draft_version_id: null }]);
  // The superseded version still says exactly what it said.
  const old = await call("GET", `/products/${p.productId}/versions/${v1}`, ed());
  assert.equal(old.body.uses[0].phiDays, 1);
  assert.equal(old.body.uses[0].labelDocumentId, p.documentId);
  assert.equal(old.body.state, "superseded");
  // Every change is in the history.
  const history = await call("GET", `/history?productId=${p.productId}`, ed());
  assert.deepEqual(history.body.events.map((e: { action: string }) => e.action).reverse(),
    ["created", "document_added", "document_verified", "draft_saved", "published", "revision_started", "published"]);
  assert.ok(history.body.events.every((e: { actorEmail: string }) => e.actorEmail));
  assert.equal(history.body.events[0].actorMfa, true);
  await assert.rejects(db.exec(`update input_library_events set reason = 'x'`), /can't be changed/);
  await assert.rejects(db.exec(`truncate input_library_events`), /TRUNCATE is not allowed/);
});

test("an archived product keeps its published version; it must be restored before editing", async () => {
  const p = await readyCropProduct();
  const pub = await call("POST", `/products/${p.productId}/publish`, pubMfa(), { reason: "Release", expectedVersion: p.version });
  const arch = await call("POST", `/products/${p.productId}/archive`, token(OWNER, "aal2"), { reason: "Withdrawn", expectedVersion: pub.body.result.version });
  assert.equal(arch.status, 200);
  const edit = await call("PUT", `/products/${p.productId}/draft`, ed(), { data: p.data, reason: "Edit", expectedVersion: arch.body.result.version });
  assert.equal(edit.status, 400);
  assert.match(edit.body.message, /Restore this product/);
  assert.deepEqual(await rows(`select state from input_product_versions where product_id = '${p.productId}'`), [{ state: "published" }]);
});

test("discarding: a published product keeps its version; a never-published product is archived with its draft kept", async () => {
  const p = await readyCropProduct();
  const discard = await call("POST", `/products/${p.productId}/discard`, ed(), { reason: "Abandoned", expectedVersion: p.version });
  assert.equal(discard.status, 200);
  assert.equal(discard.body.result.status, "archived");
  assert.deepEqual(await rows(`select state from input_product_versions`), [{ state: "discarded" }]);
  await assert.rejects(db.exec(`update input_version_uses set crop = 'x'`), /can't be changed/);
});

// ── duplicates ───────────────────────────────────────────────────────────────

test("one product per registration; alternate trade names live on the same product", async () => {
  const a = await readyCropProduct({ number: "99001" });
  const b = await readyCropProduct({ name: "Other Product (fictional)", number: "99002", manufacturerId: a.manufacturerId, ingredient: "otheractive" });
  const data = structuredClone(b.data) as any;
  data.registrations[0].registrationNumber = "099001"; // same number, written differently
  data.uses[0].registrationNumber = "099001";
  const taken = await call("PUT", `/products/${b.productId}/draft`, ed(), { data, reason: "Wrong number", expectedVersion: b.version });
  assert.equal(taken.status, 409);
  assert.equal(taken.body.code, "registration_taken");
  // A renamed product is a new trade name on the same identity, not a new product.
  const renamed = structuredClone(a.data) as any;
  renamed.tradeName = "Example Fungicide 2 (fictional)";
  renamed.names = [{ name: "Example Fungicide (fictional)", nameType: "former_name" }];
  assert.equal((await call("PUT", `/products/${a.productId}/draft`, ed(), { data: renamed, reason: "Renamed", expectedVersion: a.version })).status, 200);
  assert.deepEqual(await rows(`select count(*)::int n from input_registrations where normalized_number = '99001'`), [{ n: 1 }]);
});

test("possible duplicates are flagged, never merged, and block publishing until a documented review", async () => {
  const a = await readyCropProduct({ name: "Example Fungicide (fictional)", number: "99001", gtin: "12345678" });
  const b = await readyCropProduct({ name: "Example Fungicde (fictional)", number: "99002", gtin: "12345678", manufacturerId: a.manufacturerId });
  const detail = await call("GET", `/products/${b.productId}`, ed());
  const dup = detail.body.duplicates.find((d: { id: string }) => d.id === a.productId);
  assert.ok(dup, "A is a possible duplicate of B");
  assert.deepEqual(dup.reasons, ["same_gtin", "same_manufacturer_and_actives"]);
  const blocked = await call("POST", `/products/${b.productId}/publish`, pubMfa(), { reason: "Release", expectedVersion: b.version });
  assert.equal(blocked.status, 409);
  assert.ok(blocked.body.problems.some((p: { code: string }) => p.code === "duplicates"));
  // A review needs a note.
  assert.equal((await call("POST", `/products/${b.productId}/duplicates`, ed(), { reviews: [{ otherId: a.productId, decision: "not_duplicate" }] })).status, 400);
  const reviewed = await call("POST", `/products/${b.productId}/duplicates`, ed(), {
    reviews: [{ otherId: a.productId, decision: "not_duplicate", note: "Different registrations; shared fictional GTIN is a test fixture" }]
  });
  assert.equal(reviewed.status, 200);
  const ok = await call("POST", `/products/${b.productId}/publish`, pubMfa(), { reason: "Release", expectedVersion: b.version });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  // Both products still exist separately.
  assert.deepEqual(await rows(`select count(*)::int n from input_products`), [{ n: 2 }]);
  assert.deepEqual(await rows(`select decision, note from input_duplicate_reviews`), [{ decision: "not_duplicate", note: "Different registrations; shared fictional GTIN is a test fixture" }]);
  await assert.rejects(db.exec(`delete from input_duplicate_reviews`), /can't be changed/);
});

test("similar names alone are suggested and must be reviewed before publishing", async () => {
  const a = await readyCropProduct({ name: "Examplecide 50 SC (fictional)", number: "99001" });
  const m2 = await makeManufacturer("Ravensworth Inputs");
  const b = await readyCropProduct({ name: "Examplecide 50SC (fictional)", number: "99002", manufacturerId: m2, ingredient: "different" });
  const detail = await call("GET", `/products/${b.productId}`, ed());
  const dup = detail.body.duplicates.find((d: { id: string }) => d.id === a.productId);
  assert.ok(dup, JSON.stringify(detail.body.duplicates));
  // Normalized, the names are equal, so the database flags them too.
  assert.ok(dup.reasons.includes("same_name"));
  const m3 = await makeManufacturer("Thornbury Chem");
  const c = await readyCropProduct({ name: "Examplecyde 50 SC (fictional)", number: "99003", manufacturerId: m3, ingredient: "third" });
  const cd = (await call("GET", `/products/${c.productId}`, ed())).body.duplicates;
  assert.ok(cd.some((d: { reasons: string[] }) => d.reasons.includes("similar_name")), JSON.stringify(cd));
  const blocked = await call("POST", `/products/${c.productId}/publish`, pubMfa(), { reason: "Release", expectedVersion: c.version });
  assert.equal(blocked.status, 409);
});

test("same-name manufacturers need a documented review; suppliers too", async () => {
  await makeManufacturer("Example Maker Inc.");
  const again = await call("POST", "/manufacturers", token(DIRECTORY), { data: { name: "Example Maker, Ltd." }, reason: "New" });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "duplicate_review_required");
  const otherId = again.body.duplicates[0].id;
  const ok = await call("POST", "/manufacturers", token(DIRECTORY), {
    data: { name: "Example Maker, Ltd." }, reason: "New",
    reviews: [{ otherId, decision: "not_duplicate", note: "Separate fictional companies" }]
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.deepEqual(await rows(`select count(*)::int n from input_manufacturers`), [{ n: 2 }]);
  const s1 = await call("POST", "/suppliers", token(DIRECTORY), { data: { name: "Example Supply (fictional)", regions: ["ON", "BC"] }, reason: "New" });
  assert.equal(s1.status, 201);
  assert.equal((await call("POST", "/suppliers", token(DIRECTORY), { data: { name: "Example Supplies (fictional)" }, reason: "New" })).status, 409);
});

// ── biologicals ──────────────────────────────────────────────────────────────

test("a biological product: organisms, targets, manufacturer recommendations from a verified sheet, quantities per package", async () => {
  const manufacturerId = await makeManufacturer("Wrenfield Insectary");
  const created = await call("POST", "/products", ed(), { library: "biological", data: { tradeName: "Example Predator Mix (fictional)", manufacturerId }, reason: "New" });
  const productId = created.body.result.productId;
  // Crop protection fields don't belong here.
  const wrong = await call("PUT", `/products/${productId}/draft`, ed(), {
    reason: "Wrong", expectedVersion: created.body.result.version,
    data: { tradeName: "x", registrations: [{ registrationNumber: "99009" }] }
  });
  assert.equal(wrong.status, 200, "registrations are dropped from biological drafts by the server");
  assert.deepEqual(await rows(`select 1 from input_registrations`), []);
  const sheet = await upload(productId, ed(), { kind: "product_sheet", sourceUrl: "https://example.test/sheet", reason: "Sheet" }, pdf("sheet"), "application/pdf", "sheet.pdf");
  const documentId = sheet.body.result.documentId;
  await call("POST", `/documents/${documentId}/verify`, ed(), { note: "Compared with the fictional manufacturer's site" });
  const data = {
    tradeName: "Example Predator Mix (fictional)", manufacturerId, carrierMaterial: "Bran", storageTempMinC: 8, storageTempMaxC: 12, shelfLifeDays: 5,
    releaseMethods: ["Sprinkle on leaves", "Hang sachets"],
    organisms: [
      { key: "a", scientificName: "Exampleseius fictus", commonName: "Fictional predatory mite", organismType: "mite", lifeStage: "Adults and nymphs" },
      { key: "b", scientificName: "Examplecoris testus", organismType: "insect", lifeStage: "Adults" }
    ],
    targets: [{ targetName: "Thrips" }, { targetName: "Spider mite" }],
    documents: [{ documentId, role: "product_sheet" }],
    recommendations: [
      { sourceDocumentId: documentId, organismKey: "a", targetName: "Thrips", situation: "preventative", rateMin: 50, rateMax: 100, rateQuantityUnit: "organisms", rateBasis: "per_m2", intervalDays: 14 },
      { sourceDocumentId: documentId, organismKey: "b", targetName: "Thrips", situation: "curative", rateMin: null, rateMax: null, frequencyNote: "Hotspots, as the sheet says" }
    ],
    packages: [{ sizeValue: 500, sizeUnit: "mL", containerType: "Bottle", contents: [{ organismKey: "a", quantity: 25000, unit: "organisms" }, { organismKey: "b", quantity: 500, unit: "organisms" }] }]
  };
  const saved = await call("PUT", `/products/${productId}/draft`, ed(), { data, reason: "Sheet details", expectedVersion: wrong.body.result.version });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const pub = await call("POST", `/products/${productId}/publish`, pubMfa(), { reason: "Release", expectedVersion: saved.body.result.version });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  const detail = (await call("GET", `/products/${productId}`, ed())).body;
  assert.equal(detail.published.organisms.length, 2);
  assert.equal(detail.published.recommendations[1].rateMin, null);
  assert.equal(detail.published.packages[0].contents.length, 2);
  assert.equal(detail.published.packages[0].canonicalQuantity, 500);
  // Organisms that aren't in the product can't be referenced.
  const bad = structuredClone(data) as any;
  bad.recommendations[0].organismKey = "zzz";
  const res = await call("PUT", `/products/${productId}/draft`, ed(), { data: bad, reason: "Bad", expectedVersion: pub.body.result.version });
  assert.equal(res.status, 400);
});

// ── documents ────────────────────────────────────────────────────────────────

test("documents: right type, never overwritten, verified once, private links only", async () => {
  const manufacturerId = await makeManufacturer();
  const created = await call("POST", "/products", ed(), { library: "crop_protection", data: { tradeName: "Example Doc Test (fictional)", manufacturerId }, reason: "New" });
  const productId = created.body.result.productId;
  assert.equal((await upload(productId, ed(), { kind: "label" }, PNG, "image/png", "label.png")).status, 400, "label must be a PDF");
  assert.equal((await upload(productId, ed(), { kind: "product_photo" }, pdf("x"), "application/pdf", "photo.pdf")).status, 400, "photo must be an image");
  assert.equal((await upload(productId, ed(), { kind: "label" }, Buffer.from("not a pdf"), "application/pdf", "fake.pdf")).status, 400, "content is checked");
  const photo = await upload(productId, ed(), { kind: "package_photo", reason: "Photo" }, PNG, "image/png", "jug.png");
  assert.equal(photo.status, 201, JSON.stringify(photo.body));
  const first = await upload(productId, ed(), { kind: "label", reason: "Label" }, pdf("same"), "application/pdf", "label.pdf");
  const second = await upload(productId, ed(), { kind: "label", reason: "Label again" }, pdf("same"), "application/pdf", "label-copy.pdf");
  assert.equal(second.status, 200);
  assert.equal(second.body.result.documentId, first.body.result.documentId);
  assert.equal(stored.size, 2);
  // Photos can't be "verified"; a label needs a note and a source; verification happens once.
  assert.equal((await call("POST", `/documents/${photo.body.result.documentId}/verify`, ed(), { note: "Looks right", sourceUrl: "https://example.test" })).status, 400);
  assert.equal((await call("POST", `/documents/${first.body.result.documentId}/verify`, ed(), { note: "ok" })).status, 400);
  assert.equal((await call("POST", `/documents/${first.body.result.documentId}/verify`, ed(), { note: "Checked against source" })).status, 400, "needs a source");
  assert.equal((await call("POST", `/documents/${first.body.result.documentId}/verify`, ed(), { note: "Checked against source", sourceUrl: "https://example.test/l" })).status, 200);
  assert.equal((await call("POST", `/documents/${first.body.result.documentId}/verify`, ed(), { note: "Again", sourceUrl: "https://example.test/l" })).status, 400);
  const link = await call("GET", `/documents/${first.body.result.documentId}/file`, token(VIEWER));
  assert.match(link.body.url, /^https:\/\/storage\.test\/input-library\/products\//);
  assert.equal(link.body.expiresInSeconds, 60);
  await assert.rejects(db.exec(`update input_documents set storage_path = 'other' where id = '${first.body.result.documentId}'`), /can't be replaced/);

  // The files themselves: no delete, overwrite (upsert), move or rename through Storage, for any caller.
  const path = (await rows<{ storage_path: string }>(`select storage_path from input_documents where id = '${first.body.result.documentId}'`))[0].storage_path;
  await assert.rejects(db.query(`delete from storage.objects where bucket_id = 'input-library' and name = $1`, [path]), /can't be deleted or replaced/);
  await assert.rejects(db.query(`update storage.objects set version = 'v2', metadata = '{"size": 1}' where name = $1`, [path]), /can't be deleted or replaced/);
  await assert.rejects(db.query(`update storage.objects set name = 'products/elsewhere.pdf' where name = $1`, [path]), /can't be deleted or replaced/);
  await db.query(`insert into storage.objects (bucket_id, name, version) values ('input-library', 'stray/file.pdf', 'v1')`);
  await assert.rejects(db.query(`update storage.objects set name = $1 where name = 'stray/file.pdf'`, [path]), /duplicate key|can't be deleted or replaced/);
  await db.query(`delete from storage.objects where name = 'stray/file.pdf'`); // an unregistered stray upload can be cleaned up
  assert.equal((await rows(`select 1 from storage.objects where bucket_id = 'input-library'`)).length, 2);
});

// ── directory ────────────────────────────────────────────────────────────────

test("a manufacturer or supplier used by a published product can't be archived; nothing in the directory is deleted", async () => {
  const p = await readyCropProduct();
  const s = await call("POST", "/suppliers", token(DIRECTORY), { data: { name: "Example Supply (fictional)" }, reason: "New" });
  const supplierId = s.body.result.id;
  const linked = await call("PUT", `/products/${p.productId}/suppliers`, ed(), { links: [{ supplierId, supplierSku: "EX-1" }], reason: "Sold by", expectedVersion: p.version });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  const pub = await call("POST", `/products/${p.productId}/publish`, pubMfa(), { reason: "Release", expectedVersion: linked.body.result.version });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  const m = await call("POST", `/manufacturers/${p.manufacturerId}/archive`, token(DIRECTORY, "aal2"), { reason: "Gone", expectedVersion: 1 });
  assert.equal(m.status, 400);
  assert.match(m.body.message, /published product names this manufacturer/);
  const sup = await call("POST", `/suppliers/${supplierId}/archive`, token(DIRECTORY, "aal2"), { reason: "Gone", expectedVersion: 1 });
  assert.equal(sup.status, 400);
  await assert.rejects(db.exec(`delete from input_manufacturers where id = '${p.manufacturerId}'`), /foreign key/);
  // Suppliers of a product carry no prices.
  const columns = await rows<{ c: string }>(`select column_name c from information_schema.columns where table_name like 'input\\_%' and column_name ~ '(price|cost|currency)'`);
  assert.deepEqual(columns, []);
});

// ── conflicts, search, overview ──────────────────────────────────────────────

test("two edits from the same version: one saves, the other gets 409 and nothing is merged", async () => {
  const p = await readyCropProduct();
  const a = structuredClone(p.data) as any;
  a.formulation = "EC";
  const b = structuredClone(p.data) as any;
  b.formulation = "WG";
  const [ra, rb] = await Promise.all([
    call("PUT", `/products/${p.productId}/draft`, ed(), { data: a, reason: "Edit A", expectedVersion: p.version }),
    call("PUT", `/products/${p.productId}/draft`, ed(), { data: b, reason: "Edit B", expectedVersion: p.version })
  ]);
  assert.deepEqual([ra.status, rb.status].sort(), [200, 409]);
  const winner = ra.status === 200 ? "EC" : "WG";
  assert.deepEqual(await rows(`select formulation from input_product_versions`), [{ formulation: winner }]);
});

test("search, filters and the overview", async () => {
  const a = await readyCropProduct({ name: "Example Fungicide (fictional)", number: "99001" });
  await call("POST", `/products/${a.productId}/publish`, pubMfa(), { reason: "Release", expectedVersion: a.version });
  const manufacturerId = await makeManufacturer("Ravensworth Inputs");
  await call("POST", "/products", ed(), { library: "crop_protection", data: { tradeName: "Draft Thing (fictional)", manufacturerId }, reason: "New" });
  const search = (qs: string) => call("GET", `/products?library=crop_protection&${qs}`, token(VIEWER));
  assert.equal((await search("q=99001")).body.total, 1, "by registration number");
  assert.equal((await search("q=examplestrobin")).body.total, 1, "by active ingredient");
  assert.equal((await search("resistanceGroup=11")).body.total, 1, "by FRAC group");
  assert.equal((await search("status=published")).body.total, 1);
  assert.equal((await search("status=draft")).body.total, 1);
  assert.equal((await search("missingDocumentation=true")).body.items[0].tradeName, "Draft Thing (fictional)");
  assert.equal((await call("GET", "/products?library=biological", token(VIEWER))).body.total, 0);
  const overview = (await call("GET", "/overview", token(VIEWER))).body;
  assert.equal(overview.draftsToReview, 1);
  assert.equal(overview.missingDocumentation, 1);
  assert.equal(overview.manufacturers.active, 2);
});

test("the libraries never touch organization data, and IPM stays coming soon", async () => {
  const source = readFileSync(path.resolve(__dirname, "../productLibraries.ts"), "utf8");
  assert.ok(!/organization|membership|pest_chemicals|price/i.test(source.replace(/\/\/.*$/gm, "")), "no organization, pricing or customer tables in the library routes");
  const before = await rows(`select * from memberships order by user_id`);
  await readyCropProduct();
  assert.deepEqual(await rows(`select * from memberships order by user_id`), before);
  assert.deepEqual(await rows(`select status from platform_features where key = 'ipm'`), [{ status: "coming_soon" }]);
});
