// GrowLink Owner and platform staff delegation (A3a, migration 0178) through
// the REAL app.ts, on PGlite with 0169, 0170, the 0173 truncate guard and 0178
// applied verbatim, every query as service_role (as PostgREST runs the
// server's), so grants count. No server, Docker or network.
//
//   - Owner comes only from PLATFORM_OWNER_USER_IDS: missing or invalid closes
//     every platform route (no fallback to ADMIN_USER_IDS), while existing
//     platform-admin routes keep working;
//   - organization owners and admins, of any organization (GrowLink's own
//     included), and organization permission keys never grant anything, and
//     changing their organization role changes nothing;
//   - staff management is Owner-only and needs MFA (aal2); MFA-marked
//     permissions (publish, archive) need it too;
//   - the fixed permission list and its requirements are enforced by the API
//     and the database, which agree on the list;
//   - every change records actor, account, previous and new permissions,
//     reason and time, atomically; out-of-date versions are refused (409),
//     never merged; revocation and expiry apply to the next request;
//   - delegates reach no platform-admin route and no organization data
//     through their platform permissions; IPM stays coming soon.
// Run: node --require tsx/cjs --test src/routes/__tests__/platformDelegation.http.test.ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "net";
import type { Server } from "http";
import express from "express";
import { readFileSync } from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const GROWLINK_ORG = "11111111-1111-4111-8111-111111111111"; // GrowLink's own organization
const CUSTOMER = "22222222-2222-4222-8222-222222222222";

const OWNER = "aaaaaaaa-0000-4000-8000-000000000001"; // GrowLink Owner; also owner of GrowLink's org
const OWNER_2 = "aaaaaaaa-0000-4000-8000-000000000002"; // a second Owner (only in one test)
const GL_ADMIN = "aaaaaaaa-0000-4000-8000-000000000003"; // admin of GrowLink's organization
const CUST_OWNER = "aaaaaaaa-0000-4000-8000-000000000004"; // customer owner, with look-alike permission keys
const CUST_ADMIN = "aaaaaaaa-0000-4000-8000-000000000005";
const DELEGATE = "aaaaaaaa-0000-4000-8000-000000000006"; // customer member who becomes a delegate
const OUTSIDER = "aaaaaaaa-0000-4000-8000-000000000007"; // account with no organization
const USERS: [string, string][] = [
  [OWNER, "owner@growlink.test"],
  [OWNER_2, "owner2@growlink.test"],
  [GL_ADMIN, "admin@growlink.test"],
  [CUST_OWNER, "owner@customer.test"],
  [CUST_ADMIN, "admin@customer.test"],
  [DELEGATE, "delegate@customer.test"],
  [OUTSIDER, "outsider@example.test"]
];

const ALL = [
  "catalog:view_drafts",
  "catalog:edit_drafts",
  "catalog:publish",
  "catalog:archive",
  "catalog:review_requests",
  "catalog:manage_directory"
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
let probeServer: Server;
let probeUrl: string;

/** A stand-in access token: Supabase Auth (mocked below) accepts it for `sub`. */
function token(sub: string, aal: "aal1" | "aal2" = "aal1") {
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${enc({ alg: "HS256" })}.${enc({ sub, aal, role: "authenticated" })}.sig`;
}

async function resetDatabase() {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    insert into auth.users (id, email) values ${USERS.map(([id, email]) => `('${id}', '${email}')`).join(", ")};
    create table organizations (id uuid primary key, name text not null, created_at timestamptz not null default now(), updated_at timestamptz default now());
    insert into organizations (id, name) values ('${GROWLINK_ORG}', 'GrowLink'), ('${CUSTOMER}', 'Valley Growers');
    create table memberships (
      id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
      user_id uuid not null unique, role text not null check (role in ('owner','admin','member')),
      position text, permissions jsonb not null default '{}',
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    insert into memberships (organization_id, user_id, role, permissions) values
      ('${GROWLINK_ORG}', '${OWNER}', 'owner', '{}'),
      ('${GROWLINK_ORG}', '${GL_ADMIN}', 'admin', '{}'),
      ('${CUSTOMER}', '${CUST_OWNER}', 'owner', '{"catalog:publish": true, "catalog:edit_drafts": true, "platform:manage_staff": true}'),
      ('${CUSTOMER}', '${CUST_ADMIN}', 'admin', '{}'),
      ('${CUSTOMER}', '${DELEGATE}', 'member', '{"yield:view": true}');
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
}

/** supabase-js stand-in: PGlite as service_role, plus the auth calls the routes use. */
function fakeSupabase() {
  const authUser = async (id: string) => (await db.query<{ id: string; email: string }>(`select id, email from auth.users where id = $1`, [id])).rows[0] ?? null;
  return new Proxy(
    {},
    {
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
              getUserById: async (id: string) => ({ data: { user: await authUser(id) }, error: null }),
              listUsers: async () => ({ data: { users: (await db.query(`select id, email from auth.users`)).rows }, error: null })
            }
          };
        }
        if (prop === "rpc") {
          // Arrays go to Postgres as arrays (the shared adapter sends objects as JSON).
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
    }
  );
}

before(async () => {
  await resetDatabase();
  process.env.ADMIN_USER_IDS = OWNER; // read once, when requireAdminUser loads
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: fakeSupabase() } } as unknown as NodeJS.Module;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { app } = require("../../app") as typeof import("../../app");
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // What an A3b catalog route will look like: the shared middleware, one permission each.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mw = require("../../middleware/requirePlatformAccess") as typeof import("../../middleware/requirePlatformAccess");
  const probe = express();
  probe.use("/p", mw.requirePlatformAccess);
  for (const key of ALL) {
    probe.get(`/p/${key.replace(":", "-")}`, mw.requirePlatformPermission(key as never), (_req, res) => res.json({ ok: true, key }));
  }
  probeServer = probe.listen(0);
  probeUrl = `http://127.0.0.1:${(probeServer.address() as AddressInfo).port}`;
});

after(() => {
  server?.close();
  probeServer?.close();
});

beforeEach(async () => {
  await resetDatabase();
  process.env.PLATFORM_OWNER_USER_IDS = OWNER;
  process.env.FEATURE_ACCESS_ENFORCEMENT = "log";
});

async function call(method: string, url: string, tok: string | null, body?: unknown, root = baseUrl) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (tok) headers.authorization = `Bearer ${tok}`;
  const res = await fetch(`${root}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}
const get = (url: string, tok: string | null) => call("GET", url, tok);
const post = (url: string, tok: string | null, body: unknown) => call("POST", url, tok, body);
const put = (url: string, tok: string | null, body: unknown) => call("PUT", url, tok, body);
async function probe(key: string, tok: string) {
  const res = await call("GET", `/p/${key.replace(":", "-")}`, tok, undefined, probeUrl);
  if (res.status === 200) assert.equal(res.body.key, key, "the probe route for the key answered");
  return res;
}

const ownerMfa = () => token(OWNER, "aal2");
const grant = (email: string, permissions: string[], extra: Record<string, unknown> = {}) =>
  post("/api/platform/staff", ownerMfa(), { email, permissions, expiresAt: null, reason: "Catalog work", ...extra });

async function rows<T>(sql: string): Promise<T[]> {
  return (await db.query<T>(sql)).rows;
}

// Every staff-management route, with a real body shape.
const STAFF_ROUTES = [
  { method: "GET", url: "/api/platform/staff" },
  { method: "GET", url: "/api/platform/staff/events" },
  { method: "POST", url: "/api/platform/staff", body: { email: "delegate@customer.test", permissions: ["catalog:view_drafts"], reason: "Catalog work" } },
  { method: "PUT", url: `/api/platform/staff/${DELEGATE}`, body: { permissions: ["catalog:view_drafts"], reason: "Catalog work", expectedVersion: 1 } },
  { method: "POST", url: `/api/platform/staff/${DELEGATE}/revoke`, body: { reason: "Catalog work", expectedVersion: 1 } }
];

// ── Owner setting ────────────────────────────────────────────────────────────

test("a missing or invalid PLATFORM_OWNER_USER_IDS closes every platform route, with no fallback to ADMIN_USER_IDS", async () => {
  for (const value of [undefined, "", "   ", "not-a-user-id", `${OWNER},garbage`]) {
    if (value === undefined) delete process.env.PLATFORM_OWNER_USER_IDS;
    else process.env.PLATFORM_OWNER_USER_IDS = value;
    for (const r of [{ method: "GET", url: "/api/platform/me" }, ...STAFF_ROUTES]) {
      const res = await call(r.method, r.url, ownerMfa(), (r as { body?: unknown }).body);
      assert.equal(res.status, 503, `${JSON.stringify(value)} ${r.method} ${r.url}`);
      assert.equal(res.body.code, "platform_not_configured");
    }
    assert.equal((await probe("catalog:view_drafts", ownerMfa())).status, 503);
    // Existing platform-admin access (ADMIN_USER_IDS) is unaffected.
    assert.equal((await get("/api/admin/check", token(OWNER))).status, 200, "admin check");
  }
  assert.deepEqual(await rows(`select 1 from platform_staff_events`), []);

  process.env.PLATFORM_OWNER_USER_IDS = ` ${OWNER} `;
  const me = await get("/api/platform/me", ownerMfa());
  assert.equal(me.status, 200);
  assert.deepEqual(me.body, { isOwner: true, permissions: ALL, mfa: { aal: "aal2", verified: true } });
});

test("requests without a valid session are refused", async () => {
  for (const r of [{ method: "GET", url: "/api/platform/me" }, ...STAFF_ROUTES]) {
    assert.equal((await call(r.method, r.url, null, (r as { body?: unknown }).body)).status, 401, `${r.method} ${r.url}`);
    assert.equal((await call(r.method, r.url, "not.a.token", (r as { body?: unknown }).body)).status, 401, `${r.method} ${r.url}`);
  }
});

// ── organization roles grant nothing ─────────────────────────────────────────

test("organization owners and admins, of any organization, have no platform access whatever their role or permission keys", async () => {
  const customers = [GL_ADMIN, CUST_OWNER, CUST_ADMIN, DELEGATE, OUTSIDER];
  const check = async () => {
    for (const user of customers) {
      for (const aal of ["aal1", "aal2"] as const) {
        const me = await get("/api/platform/me", token(user, aal));
        assert.equal(me.status, 200, user);
        assert.equal(me.body.isOwner, false, user);
        assert.deepEqual(me.body.permissions, [], user);
        for (const r of STAFF_ROUTES) {
          const res = await call(r.method, r.url, token(user, aal), (r as { body?: unknown }).body);
          assert.equal(res.status, 403, `${user} ${aal} ${r.method} ${r.url}`);
          assert.equal(res.body.code, "platform_owner_required", `${user} ${r.method} ${r.url}`);
        }
        for (const key of ALL) assert.equal((await probe(key, token(user, aal))).status, 403, `${user} ${key}`);
      }
    }
  };
  await check();
  // Promote everyone to owner with every look-alike key: still nothing.
  await db.exec(`update memberships set role = 'owner',
    permissions = '{"catalog:view_drafts": true, "catalog:edit_drafts": true, "catalog:publish": true, "catalog:archive": true,
                    "catalog:review_requests": true, "catalog:manage_directory": true, "platform:manage_staff": true}'`);
  await check();
  assert.deepEqual(await rows(`select 1 from platform_staff`), []);
  assert.deepEqual(await rows(`select 1 from platform_staff_events`), []);
});

// ── MFA ──────────────────────────────────────────────────────────────────────

test("staff management needs Owner with MFA; publish and archive need MFA; other permissions don't", async () => {
  for (const r of STAFF_ROUTES) {
    const res = await call(r.method, r.url, token(OWNER, "aal1"), (r as { body?: unknown }).body);
    assert.equal(res.status, 403, `${r.method} ${r.url}`);
    assert.equal(res.body.code, "mfa_required");
  }
  assert.deepEqual((await get("/api/platform/me", token(OWNER, "aal1"))).body.mfa, { aal: "aal1", verified: false });
  assert.equal((await get("/api/platform/staff", ownerMfa())).status, 200);

  for (const key of ALL) {
    const needsMfa = key === "catalog:publish" || key === "catalog:archive";
    const res = await probe(key, token(OWNER, "aal1"));
    assert.equal(res.status, needsMfa ? 403 : 200, `owner aal1 ${key}`);
    if (needsMfa) assert.equal(res.body.code, "mfa_required");
    assert.equal((await probe(key, ownerMfa())).status, 200, `owner aal2 ${key}`);
  }

  assert.equal((await grant("delegate@customer.test", ALL)).status, 200);
  for (const key of ALL) {
    const needsMfa = key === "catalog:publish" || key === "catalog:archive";
    assert.equal((await probe(key, token(DELEGATE, "aal1"))).status, needsMfa ? 403 : 200, `delegate aal1 ${key}`);
    assert.equal((await probe(key, token(DELEGATE, "aal2"))).status, 200, `delegate aal2 ${key}`);
  }
});

test("the MFA level is read only from the verified session's own claims", async () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { sessionAal } = require("../../middleware/requirePlatformAccess") as typeof import("../../middleware/requirePlatformAccess");
  assert.equal(sessionAal(token(OWNER, "aal2"), OWNER), "aal2");
  assert.equal(sessionAal(token(OWNER, "aal1"), OWNER), "aal1");
  assert.equal(sessionAal(token(OWNER_2, "aal2"), OWNER), "aal1", "claims of another user");
  assert.equal(sessionAal("opaque-token", OWNER), "aal1");
  assert.equal(sessionAal("a.!!!.c", OWNER), "aal1");
});

// ── permission list ──────────────────────────────────────────────────────────

test("the API and the database hold the same fixed permission list and requirements", async () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { PLATFORM_PERMISSIONS } = require("../../config/platformAccess") as typeof import("../../config/platformAccess");
  const dbList = await rows<{ key: string; name: string; description: string; requires: string[]; requires_mfa: boolean }>(
    `select key, name, description, requires, requires_mfa from platform_permissions order by sort_order`
  );
  assert.deepEqual(
    dbList.map((p) => ({ key: p.key, name: p.name, description: p.description, requires: p.requires, requiresMfa: p.requires_mfa })),
    PLATFORM_PERMISSIONS
  );
  assert.deepEqual(PLATFORM_PERMISSIONS.map((p) => p.key), ALL);
  const staff = await get("/api/platform/staff", ownerMfa());
  assert.deepEqual(staff.body.permissions, PLATFORM_PERMISSIONS);
});

test("grants are validated by the API: known permissions, their requirements, a reason, a future expiry, an existing account", async () => {
  const refused: [Record<string, unknown>, number, string][] = [
    [{ permissions: ["catalog:publish"] }, 400, "missing_requirement"],
    [{ permissions: ["catalog:edit_drafts"] }, 400, "missing_requirement"],
    [{ permissions: ["catalog:view_drafts", "platform:manage_staff"] }, 400, "unknown_permission"],
    [{ permissions: ["catalog:view_drafts", "ipm:edit"] }, 400, "unknown_permission"],
    [{ permissions: ["catalog:view_drafts", "catalog:view_drafts"] }, 400, "duplicate_permission"],
    [{ permissions: [] }, 400, "permissions_required"],
    [{ permissions: "catalog:view_drafts" }, 400, "permissions_required"],
    [{ permissions: ["catalog:view_drafts"], reason: "" }, 400, "reason_required"],
    [{ permissions: ["catalog:view_drafts"], reason: "x".repeat(501) }, 400, "reason_too_long"],
    [{ permissions: ["catalog:view_drafts"], expiresAt: "2000-01-01T00:00:00Z" }, 400, "expiry_in_past"],
    [{ permissions: ["catalog:view_drafts"], expiresAt: "next week" }, 400, "invalid_expiry"],
    [{ permissions: ["catalog:view_drafts"], email: "nobody@example.test" }, 404, "user_not_found"],
    [{ permissions: ["catalog:view_drafts"], email: "owner@growlink.test" }, 400, "self_change"]
  ];
  for (const [extra, status, code] of refused) {
    const res = await grant("delegate@customer.test", (extra.permissions ?? []) as string[], extra);
    assert.equal(res.status, status, JSON.stringify(extra));
    assert.equal(res.body.code, code, JSON.stringify(extra));
  }
  // Another Owner can't be made staff.
  process.env.PLATFORM_OWNER_USER_IDS = `${OWNER},${OWNER_2}`;
  const res = await grant("owner2@growlink.test", ["catalog:view_drafts"]);
  assert.equal(res.status, 400);
  assert.equal(res.body.code, "target_is_owner");

  assert.deepEqual(await rows(`select 1 from platform_staff`), []);
  assert.deepEqual(await rows(`select 1 from platform_staff_events`), []);
});

// ── changes and their history ────────────────────────────────────────────────

test("every change records actor, account, previous and new permissions, expiry, reason and time", async () => {
  const before = Date.now();
  const g = await grant("delegate@customer.test", ["catalog:edit_drafts", "catalog:view_drafts"], { reason: "Drafting the biologicals library" });
  assert.equal(g.status, 200);
  assert.equal(g.body.result.action, "grant");
  assert.equal(g.body.result.version, 1);

  const expiresAt = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const u = await put(`/api/platform/staff/${DELEGATE}`, ownerMfa(), {
    permissions: ["catalog:view_drafts", "catalog:edit_drafts", "catalog:publish"], expiresAt, reason: "Publishing for the spring release", expectedVersion: 1
  });
  assert.equal(u.status, 200);
  assert.equal(u.body.result.action, "update");

  // An unchanged save records nothing.
  const same = await put(`/api/platform/staff/${DELEGATE}`, ownerMfa(), {
    permissions: ["catalog:publish", "catalog:edit_drafts", "catalog:view_drafts"], expiresAt, reason: "No change", expectedVersion: 2
  });
  assert.equal(same.status, 200);
  assert.equal(same.body.result.changed, false);

  const r = await post(`/api/platform/staff/${DELEGATE}/revoke`, ownerMfa(), { reason: "Project finished", expectedVersion: 2 });
  assert.equal(r.status, 200);
  assert.equal(r.body.result.action, "revoke");

  const events = await get(`/api/platform/staff/events?userId=${DELEGATE}`, ownerMfa());
  assert.equal(events.status, 200);
  const list = (events.body.events as Record<string, unknown>[]).slice().reverse();
  assert.equal(list.length, 3);
  assert.deepEqual(
    list.map((e) => [e.action, e.actorEmail, e.staffEmail, e.actorMfa, e.previousPermissions, e.newPermissions, e.previousExpiresAt === null, e.newExpiresAt === null, e.version, e.reason]),
    [
      ["grant", "owner@growlink.test", "delegate@customer.test", true, [], ["catalog:edit_drafts", "catalog:view_drafts"], true, true, 1, "Drafting the biologicals library"],
      ["update", "owner@growlink.test", "delegate@customer.test", true, ["catalog:edit_drafts", "catalog:view_drafts"], ["catalog:edit_drafts", "catalog:publish", "catalog:view_drafts"], true, false, 2, "Publishing for the spring release"],
      ["revoke", "owner@growlink.test", "delegate@customer.test", true, ["catalog:edit_drafts", "catalog:publish", "catalog:view_drafts"], [], false, true, 3, "Project finished"]
    ]
  );
  for (const e of list) assert.ok(new Date(e.createdAt as string).getTime() >= before - 1000, "timestamped");

  const staff = await get("/api/platform/staff", ownerMfa());
  assert.equal(staff.body.staff.length, 1);
  assert.equal(staff.body.staff[0].status, "revoked");
  assert.equal(staff.body.staff[0].version, 3);
  assert.equal(staff.body.staff[0].grantedByEmail, "owner@growlink.test");
});

test("a change and its event are written together or not at all", async () => {
  assert.equal((await grant("delegate@customer.test", ["catalog:view_drafts"])).status, 200);
  // Make the history refuse the next event.
  await db.exec(`
    create function fail_event() returns trigger language plpgsql as $$ begin raise exception 'history unavailable'; end $$;
    create trigger fail_event before insert on platform_staff_events for each row execute function fail_event();
  `);
  const res = await put(`/api/platform/staff/${DELEGATE}`, ownerMfa(), {
    permissions: ALL, expiresAt: null, reason: "Everything", expectedVersion: 1
  });
  assert.equal(res.status, 500);
  assert.deepEqual(await rows(`select permissions, version from platform_staff`), [{ permissions: ["catalog:view_drafts"], version: 1 }]);
  assert.equal((await rows(`select 1 from platform_staff_events`)).length, 1);
  assert.deepEqual((await get("/api/platform/me", token(DELEGATE))).body.permissions, ["catalog:view_drafts"]);
});

test("concurrent changes from the same version: one wins, the other gets 409 and nothing is merged", async () => {
  assert.equal((await grant("delegate@customer.test", ["catalog:view_drafts"])).status, 200);
  const [a, b] = await Promise.all([
    put(`/api/platform/staff/${DELEGATE}`, ownerMfa(), { permissions: ["catalog:view_drafts", "catalog:edit_drafts"], reason: "Change A", expectedVersion: 1 }),
    put(`/api/platform/staff/${DELEGATE}`, ownerMfa(), { permissions: ["catalog:view_drafts", "catalog:review_requests"], reason: "Change B", expectedVersion: 1 })
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const loser = a.status === 409 ? a : b;
  assert.equal(loser.body.code, "version_conflict");
  const winner = a.status === 200 ? ["catalog:edit_drafts", "catalog:view_drafts"] : ["catalog:review_requests", "catalog:view_drafts"];
  assert.deepEqual(await rows(`select permissions, version from platform_staff`), [{ permissions: winner, version: 2 }]);
  assert.equal((await rows(`select 1 from platform_staff_events`)).length, 2);

  // A stale version, and a missing one, are refused.
  const stale = await post(`/api/platform/staff/${DELEGATE}/revoke`, ownerMfa(), { reason: "Stale", expectedVersion: 1 });
  assert.equal(stale.status, 409);
  const missing = await put(`/api/platform/staff/${DELEGATE}`, ownerMfa(), { permissions: ["catalog:view_drafts"], reason: "No version" });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, "version_required");
  // Granting someone who is already staff (no version) conflicts instead of overwriting.
  const again = await grant("delegate@customer.test", ALL);
  assert.equal(again.status, 409);

  // Two first grants at once: one wins.
  const [c, d] = await Promise.all([grant("outsider@example.test", ["catalog:view_drafts"]), grant("outsider@example.test", ALL)]);
  assert.deepEqual([c.status, d.status].sort(), [200, 409]);
  assert.equal((await rows(`select 1 from platform_staff_events where staff_user_id = '${OUTSIDER}'`)).length, 1);
});

test("revocation and expiry apply to the very next request; a revoked delegate can be granted again", async () => {
  assert.equal((await grant("delegate@customer.test", ["catalog:view_drafts", "catalog:edit_drafts"])).status, 200);
  assert.deepEqual((await get("/api/platform/me", token(DELEGATE))).body.permissions, ["catalog:view_drafts", "catalog:edit_drafts"]);
  assert.equal((await probe("catalog:edit_drafts", token(DELEGATE))).status, 200);

  assert.equal((await post(`/api/platform/staff/${DELEGATE}/revoke`, ownerMfa(), { reason: "Done", expectedVersion: 1 })).status, 200);
  assert.deepEqual((await get("/api/platform/me", token(DELEGATE))).body.permissions, []);
  assert.equal((await probe("catalog:edit_drafts", token(DELEGATE))).status, 403);

  const regrant = await put(`/api/platform/staff/${DELEGATE}`, ownerMfa(), { permissions: ["catalog:view_drafts"], reason: "Back on the project", expectedVersion: 2 });
  assert.equal(regrant.status, 200);
  assert.equal(regrant.body.result.action, "grant");

  // A temporary grant.
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  assert.equal((await grant("outsider@example.test", ["catalog:view_drafts"], { expiresAt })).status, 200);
  assert.equal((await probe("catalog:view_drafts", token(OUTSIDER))).status, 200);
  // Time passes (moved in the database; the server keeps no copy).
  await db.exec(`update platform_staff set expires_at = now() - interval '1 second' where user_id = '${OUTSIDER}'`);
  assert.deepEqual((await get("/api/platform/me", token(OUTSIDER))).body.permissions, []);
  assert.equal((await probe("catalog:view_drafts", token(OUTSIDER))).status, 403);
  const listed = (await get("/api/platform/staff", ownerMfa())).body.staff.find((s: { userId: string }) => s.userId === OUTSIDER);
  assert.equal(listed.expired, true);
  assert.equal(listed.effective, false);
});

// ── delegates stay inside their permissions ──────────────────────────────────

test("delegates can't manage staff, reach platform-admin routes, or reach organization data through platform permissions", async () => {
  assert.equal((await grant("delegate@customer.test", ALL)).status, 200);
  assert.equal((await grant("outsider@example.test", ALL)).status, 200);

  for (const user of [DELEGATE, OUTSIDER]) {
    const tok = token(user, "aal2");
    for (const r of STAFF_ROUTES) {
      const res = await call(r.method, r.url, tok, (r as { body?: unknown }).body);
      assert.equal(res.status, 403, `${user} ${r.method} ${r.url}`);
    }
    for (const url of ["/api/admin/check", "/api/admin/customers", "/api/admin/feature-access/customers", "/api/admin/organizations"]) {
      assert.equal((await get(url, tok)).status, 403, `${user} ${url}`);
    }
  }
  // No organization: organization routes stay closed.
  assert.equal((await get("/api/me/access", token(OUTSIDER, "aal2"))).status, 403);
  // A delegate who is a customer's member keeps exactly that membership's access.
  const access = await get("/api/me/access", token(DELEGATE, "aal2"));
  assert.equal(access.status, 200);
  assert.deepEqual(await rows(`select role, permissions from memberships where user_id = '${DELEGATE}'`), [{ role: "member", permissions: { "yield:view": true } }]);
  // ...and an organization role change doesn't touch the platform grant either way.
  await db.exec(`update memberships set role = 'owner' where user_id = '${DELEGATE}'`);
  assert.deepEqual((await get("/api/platform/me", token(DELEGATE))).body.permissions, ALL);
  assert.equal((await get("/api/platform/staff", token(DELEGATE, "aal2"))).status, 403);
});

test("IPM stays coming soon and no organization has it", async () => {
  assert.deepEqual(await rows(`select status from platform_features where key = 'ipm'`), [{ status: "coming_soon" }]);
  assert.deepEqual(await rows(`select 1 from organization_features where feature_key = 'ipm' and enabled`), []);
  assert.equal((await grant("delegate@customer.test", ALL)).status, 200);
  const res = await get("/api/me/access", token(DELEGATE, "aal2"));
  assert.equal(res.status, 200);
  assert.ok(!JSON.stringify(res.body).includes('"ipm":true'), "IPM is not enabled for the delegate's organization");
});
