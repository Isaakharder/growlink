// TV display keys and the quality summary endpoint (migration 0174) on PGlite.
//
// A display key reads only its own organization's per-employee quality totals
// (names + sums, nothing else), grants no other API access, can be revoked,
// and is stored only as a hash. Only platform admins issue and revoke keys.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import path from "path";
import express from "express";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const ADMIN = "aaaaaaaa-0000-4000-8000-00000000000a";
const CUSTOMER = "bbbbbbbb-0000-4000-8000-00000000000b";
const ANNA = "e1000000-0000-4000-8000-000000000001";
const BEN = "e1000000-0000-4000-8000-000000000002";
const IDLE = "e1000000-0000-4000-8000-000000000003";
const THEIRS = "e2000000-0000-4000-8000-000000000001";

const migration = (name: string) => readFileSync(path.resolve(__dirname, "../../../../supabase/migrations", name), "utf8");

let db: PGlite;
let server: Server;
let baseUrl: string;

before(async () => {
  process.env.ADMIN_USER_IDS = ADMIN;
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    insert into auth.users values ('${ADMIN}'), ('${CUSTOMER}');
    create table organizations (id uuid primary key, name text not null default '');
    insert into organizations values ('${ORG}', 'Northfield'), ('${OTHER_ORG}', 'Harbor Demo');
    create table quality_employees (id uuid primary key, organization_id uuid not null, name text, active boolean default true);
    create table quality_checks (id uuid primary key default gen_random_uuid(), organization_id uuid not null, employee_id uuid,
      stems_checked int not null default 0, total_issues int not null default 0, notes text, checked_at timestamptz not null);
    insert into quality_employees values
      ('${ANNA}', '${ORG}', 'Anna', true), ('${BEN}', '${ORG}', 'Ben', false), ('${IDLE}', '${ORG}', 'Idle', true),
      ('${THEIRS}', '${OTHER_ORG}', 'Other farm worker', true);
    insert into quality_checks (organization_id, employee_id, stems_checked, total_issues, notes, checked_at) values
      ('${ORG}', '${ANNA}', 100, 4, 'private note', '2026-12-14 08:00Z'),
      ('${ORG}', '${ANNA}', 50, 1, null, '2026-12-15 23:59Z'),
      ('${ORG}', '${BEN}', 80, 8, null, '2026-12-14 12:00Z'),
      ('${ORG}', '${IDLE}', 0, 0, null, '2026-12-14 12:00Z'),
      ('${ORG}', '${ANNA}', 999, 999, null, '2026-12-16 00:00Z'),
      ('${ORG}', '${ANNA}', 999, 999, null, '2026-12-13 23:59:59Z'),
      ('${OTHER_ORG}', '${THEIRS}', 70, 7, null, '2026-12-14 09:00Z');
    grant select on quality_checks, quality_employees, organizations to service_role;
  `);
  await db.exec(migration("0174_display_keys.sql"));

  const tokens: Record<string, string> = { "jwt-admin": ADMIN, "jwt-customer": CUSTOMER };
  const auth = {
    getUser: async (jwt: string) =>
      tokens[jwt] ? { data: { user: { id: tokens[jwt], email: "x@example.com" } }, error: null } : { data: { user: null }, error: { message: "bad" } }
  };
  const client = new Proxy({}, {
    get: (_t, prop) => (prop === "auth" ? auth : (createPgliteSupabase(db, { role: "service_role" }) as unknown as Record<string | symbol, unknown>)[prop])
  });
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { displayRouter } = require("../displayQuality") as typeof import("../displayQuality");
  const { adminDisplayKeysRouter } = require("../adminDisplayKeys") as typeof import("../adminDisplayKeys");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json());
  app.use("/api", adminDisplayKeysRouter);
  app.use("/api", displayRouter);
  // Stand-in for every customer route behind requireOrganizationContext: a display key is not a session.
  app.use("/api", (req, res) => res.status(req.headers.authorization ? 200 : 401).json({ reached: "customer api" }));
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server?.close());

async function call(method: string, url: string, headers: Record<string, string> = {}, body?: unknown) {
  const res = await fetch(`${baseUrl}/api${url}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}

const admin = { authorization: "Bearer jwt-admin" };
const summary = (key: string, from = "2026-12-14", to = "2026-12-16") =>
  call("GET", `/display/quality-summary?from=${from}&to=${to}`, { "x-display-key": key });

let rawKey = "";
let keyId = "";

test("only platform admins can issue display keys", async () => {
  assert.equal((await call("POST", "/admin/display-keys", {}, { organizationId: ORG, label: "Packhouse TV" })).status, 401);
  assert.equal((await call("POST", "/admin/display-keys", { authorization: "Bearer jwt-customer" }, { organizationId: ORG, label: "Packhouse TV" })).status, 403);
  assert.equal((await call("POST", "/admin/display-keys", admin, { organizationId: ORG, label: "TV", scopes: ["yield:read"] })).status, 400);

  const r = await call("POST", "/admin/display-keys", admin, { organizationId: ORG, label: "Packhouse TV" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  rawKey = r.body.rawKey;
  keyId = r.body.key.id;
  assert.match(rawKey, /^gdk_[0-9a-f]{64}$/);
  assert.deepEqual(r.body.key.scopes, ["quality-summary:read"]);
  assert.equal(r.body.key.keyPrefix, rawKey.slice(0, 10));

  const { rows } = await db.query<{ key_hash: string }>(`select key_hash from organization_display_keys where id = $1`, [keyId]);
  assert.notEqual(rows[0].key_hash, rawKey, "only the hash is stored");
  const list = await call("GET", `/admin/display-keys?organizationId=${ORG}`, admin);
  assert.ok(!JSON.stringify(list.body).includes(rawKey), "the raw key is never listed");
});

test("the display key returns only its organization's per-employee totals for the UTC date range", async () => {
  const r = await summary(rawKey);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, {
    from: "2026-12-14",
    to: "2026-12-16",
    employees: [
      { name: "Anna", stemsChecked: 150, totalIssues: 5 },
      { name: "Ben", stemsChecked: 80, totalIssues: 8 }
    ]
  });
  const text = JSON.stringify(r.body);
  for (const hidden of [ANNA, BEN, "private note", "Other farm worker", ORG, "Idle"]) assert.ok(!text.includes(hidden), hidden);
});

test("bad or missing keys and bad ranges are refused", async () => {
  assert.equal((await call("GET", "/display/quality-summary?from=2026-12-14&to=2026-12-16")).status, 401);
  assert.equal((await summary("gdk_" + "0".repeat(64))).status, 401);
  assert.equal((await summary("not-a-display-key")).status, 401);
  assert.equal((await summary(rawKey, "2026-12-16", "2026-12-14")).status, 400);
  assert.equal((await summary(rawKey, "2026-02-30", "2026-03-02")).status, 400);
  assert.equal((await summary(rawKey, "2024-01-01", "2026-01-01")).status, 400);
  assert.equal((await summary(rawKey, "2026-12-14';--", "2026-12-16")).status, 400);
});

test("a display key grants no other API access", async () => {
  const r = await call("GET", "/yield-entries", { "x-display-key": rawKey });
  assert.equal(r.status, 401);
  assert.equal((await call("GET", "/admin/display-keys", { "x-display-key": rawKey })).status, 401);
});

test("customers' database roles cannot read keys or call the summary function", async () => {
  for (const role of ["anon", "authenticated"]) {
    const { rows } = await db.query<{ t: boolean; f: boolean }>(
      `select has_table_privilege($1, 'public.organization_display_keys', 'SELECT') t,
              has_function_privilege($1, 'public.quality_display_summary(uuid, date, date)', 'EXECUTE') f`, [role]
    );
    assert.deepEqual(rows[0], { t: false, f: false }, role);
  }
});

test("rotation: a new key works at once; a revoked key stops working", async () => {
  const second = await call("POST", "/admin/display-keys", admin, { organizationId: ORG, label: "Packhouse TV (new)" });
  assert.equal((await summary(second.body.rawKey)).status, 200);
  const revoked = await call("POST", `/admin/display-keys/${keyId}/revoke`, admin);
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.key.status, "revoked");
  assert.equal((await summary(rawKey)).status, 401);
  assert.equal((await call("POST", `/admin/display-keys/${keyId}/revoke`, admin)).status, 404);
  assert.equal((await summary(second.body.rawKey)).status, 200);
  assert.equal((await call("POST", `/admin/display-keys/${keyId}/revoke`, { authorization: "Bearer jwt-customer" })).status, 403);
});

test("a key for another organization only ever sees that organization", async () => {
  const other = await call("POST", "/admin/display-keys", admin, { organizationId: OTHER_ORG, label: "Their TV" });
  const r = await summary(other.body.rawKey);
  assert.deepEqual(r.body.employees, [{ name: "Other farm worker", stemsChecked: 70, totalIssues: 7 }]);
});
