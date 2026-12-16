// Per-organization feature access (migration 0170) through the REAL app.ts —
// so mount order is tested too — on PGlite with 0169 + 0170 applied
// verbatim, every query as service_role. No server, Docker or network.
//
//   - starting access: Food Safety stays on only for organizations that
//     already use it; the read-only starting-list query agrees with the seed;
//     new organizations start with every feature off;
//   - enforce mode: every Food Safety route is refused for owners, admins and
//     members of an organization without the feature, revoke applies on the
//     next request, re-grant restores the same records and user permissions;
//   - log mode: nothing is blocked, would-be blocks are reported, and an
//     organization that has the feature reports none;
//   - customer admins can't grant keys of a feature their org doesn't have,
//     and stored keys survive while it is off;
//   - owner dashboard API: platform admins only, changes refused until
//     enforcement is on, reason always required, name confirmation when the
//     customer has saved data, coming-soon features can't be granted, every
//     change is in the history, nothing is deleted.
// Run: node --require tsx/cjs --test src/routes/__tests__/featureAccess.http.test.ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "net";
import type { Server } from "http";
import type { Express, Router } from "express";
import { readFileSync } from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const FL = "11111111-1111-4111-8111-111111111111"; // uses Food Safety (records + member keys)
const APPLE = "22222222-2222-4222-8222-222222222222"; // only a mobile Food Safety member + checklists
const VALLEY = "33333333-3333-4333-8333-333333333333"; // no Food Safety use
const EMPTY = "44444444-4444-4444-8444-444444444444"; // no members, nothing
const NEW_ORG = "55555555-5555-4555-8555-555555555555"; // created after 0170

const FL_OWNER = "aaaaaaaa-0000-4000-8000-000000000001";
const FL_ADMIN = "aaaaaaaa-0000-4000-8000-000000000002";
const FL_FS = "aaaaaaaa-0000-4000-8000-000000000003"; // food_safety:view + mobile:food_safety
const FL_PLAIN = "aaaaaaaa-0000-4000-8000-000000000004"; // yield:view only
const APPLE_MOBILE = "aaaaaaaa-0000-4000-8000-000000000005";
const VALLEY_OWNER = "aaaaaaaa-0000-4000-8000-000000000006";
const VALLEY_ADMIN = "aaaaaaaa-0000-4000-8000-000000000007";
const VALLEY_MEMBER = "aaaaaaaa-0000-4000-8000-000000000008";
const NEW_OWNER = "aaaaaaaa-0000-4000-8000-000000000009";
const PLATFORM = "ffffffff-0000-4000-8000-00000000000f"; // in ADMIN_USER_IDS, no membership

const M_VALLEY_MEMBER = "c0000000-0000-4000-8000-000000000008";
const M_FL_PLAIN = "c0000000-0000-4000-8000-000000000004";

const repo = (...p: string[]) => path.resolve(__dirname, "../../../..", ...p);
const m0169 = readFileSync(repo("supabase/migrations/0169_access_hardening.sql"), "utf8");
const m0170 = readFileSync(repo("supabase/migrations/0170_platform_features.sql"), "utf8");
const startingList = readFileSync(repo("supabase/maintenance/feature_access_starting_list.sql"), "utf8");

let db: PGlite;
let server: Server;
let baseUrl: string;
let app: Express;

async function resetDatabase() {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table organizations (id uuid primary key, name text not null, created_at timestamptz not null default now(), updated_at timestamptz default now());
    insert into organizations (id, name, created_at) values
      ('${FL}', 'Northfield', '2026-05-12'), ('${APPLE}', 'Harbor Demo', '2026-09-23'),
      ('${VALLEY}', 'Valley Growers', '2026-06-02'), ('${EMPTY}', 'Empty Co', '2026-06-06');
    create table memberships (
      id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
      user_id uuid not null unique, role text not null check (role in ('owner','admin','member')),
      position text, permissions jsonb not null default '{}',
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    insert into memberships (id, organization_id, user_id, role, permissions) values
      (gen_random_uuid(), '${FL}', '${FL_OWNER}', 'owner', '{}'),
      (gen_random_uuid(), '${FL}', '${FL_ADMIN}', 'admin', '{}'),
      (gen_random_uuid(), '${FL}', '${FL_FS}', 'member', '{"food_safety:view": true, "mobile:food_safety": true}'),
      ('${M_FL_PLAIN}', '${FL}', '${FL_PLAIN}', 'member', '{"yield:view": true}'),
      (gen_random_uuid(), '${APPLE}', '${APPLE_MOBILE}', 'member', '{"mobile:access": true, "mobile:food_safety": true}'),
      (gen_random_uuid(), '${VALLEY}', '${VALLEY_OWNER}', 'owner', '{}'),
      (gen_random_uuid(), '${VALLEY}', '${VALLEY_ADMIN}', 'admin', '{}'),
      ('${M_VALLEY_MEMBER}', '${VALLEY}', '${VALLEY_MEMBER}', 'member', '{"yield:view": true, "food_safety:view": false}');
    create table food_safety_cleaning_locations (id uuid primary key default gen_random_uuid(), organization_id uuid not null, name text, created_at timestamptz default now());
    create table food_safety_cleaning_tasks (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
    create table food_safety_cleaning_checklists (id uuid primary key default gen_random_uuid(), organization_id uuid not null, created_at timestamptz default now());
    create table food_safety_cleaning_reports (id uuid primary key default gen_random_uuid(), organization_id uuid not null, completed_at timestamptz not null);
    create table food_safety_h1_logs (id uuid primary key default gen_random_uuid(), organization_id uuid not null, created_at timestamptz default now());
    insert into food_safety_cleaning_locations (organization_id, name) values ('${FL}', 'Packline'), ('${FL}', 'Washroom');
    insert into food_safety_cleaning_tasks (organization_id) values ('${FL}');
    insert into food_safety_cleaning_reports (organization_id, completed_at) values ('${FL}', '2026-09-30T15:00:00Z');
    insert into food_safety_cleaning_checklists (organization_id, created_at) values ('${APPLE}', '2026-11-05T10:00:00Z');
    grant all on all tables in schema public to anon, authenticated, service_role;
    create table organization_invites (id uuid primary key default gen_random_uuid(), organization_id uuid, email text,
      position text, permissions jsonb, token_hash text, invited_by uuid, expires_at timestamptz, accepted_at timestamptz, created_at timestamptz default now());
    grant select, insert, update, delete on organization_invites to service_role;
  `);
  await db.exec(m0169);
  await db.exec(m0170);
  // Created after launch: no feature rows.
  await db.exec(`
    insert into organizations (id, name) values ('${NEW_ORG}', 'Brand New Greenhouse');
    insert into memberships (organization_id, user_id, role) values ('${NEW_ORG}', '${NEW_OWNER}', 'owner');
  `);
}

before(async () => {
  process.env.ADMIN_USER_IDS = PLATFORM;
  await resetDatabase();
  const client = new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === "auth") {
          return {
            getUser: async (token: string) => ({ data: { user: { id: token, email: `${token.slice(-4)}@example.com` } }, error: null }),
            admin: { getUserById: async (id: string) => ({ data: { user: { id, email: `${id.slice(-4)}@example.com` } }, error: null }) }
          };
        }
        return (createPgliteSupabase(db, { role: "service_role" }) as unknown as Record<string | symbol, unknown>)[prop];
      }
    }
  );
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  app = (require("../../app") as typeof import("../../app")).app;
  const { requirePermission } = require("../../middleware/requirePermission") as typeof import("../../middleware/requirePermission");
  /* eslint-enable @typescript-eslint/no-var-requires */
  // A probe under the Food Safety prefix: reaching it proves the gate let the request through.
  app.get("/api/food-safety/__probe", requirePermission("food_safety:view"), (_req, res) => res.json({ reached: true }));
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server?.close());

beforeEach(async () => {
  await resetDatabase();
  process.env.FEATURE_ACCESS_ENFORCEMENT = "enforce";
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  (require("../../lib/featureAccess") as typeof import("../../lib/featureAccess")).resetRolloutReport();
});

async function call(method: string, url: string, user: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${url}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${user}` },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}
const get = (url: string, user: string) => call("GET", url, user);
const setAccess = (org: string, feature: string, body: unknown, user = PLATFORM) =>
  call("PUT", `/api/admin/feature-access/customers/${org}/features/${feature}`, user, body);

async function count(sql: string, params: unknown[] = []) {
  return (await db.query<{ n: number }>(sql, params)).rows[0].n;
}
async function recordCounts(org: string) {
  const tables = ["food_safety_cleaning_locations", "food_safety_cleaning_tasks", "food_safety_cleaning_checklists", "food_safety_cleaning_reports", "food_safety_h1_logs"];
  const out: Record<string, number> = {};
  for (const t of tables) out[t] = await count(`select count(*)::int n from ${t} where organization_id = $1`, [org]);
  return out;
}

// Every route of the real Food Safety router, with :params filled in.
function foodSafetyRoutes(): { method: string; url: string }[] {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { foodSafetyRouter } = require("../foodSafety") as { foodSafetyRouter: Router };
  const out: { method: string; url: string }[] = [];
  const walk = (stack: any[]) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods)) {
          out.push({ method: method.toUpperCase(), url: `/api${String(layer.route.path).replace(/:[A-Za-z]+/g, "00000000-0000-4000-8000-000000000000")}` });
        }
      } else if (layer.handle?.stack) walk(layer.handle.stack);
    }
  };
  walk((foodSafetyRouter as any).stack);
  return out;
}

// ── starting access ─────────────────────────────────────────────────────────

test("0170 keeps Food Safety on only for organizations that already use it, with history", async () => {
  const on = await db.query<{ organization_id: string }>(
    `select organization_id from organization_features where feature_key = 'food_safety' and enabled order by organization_id`);
  assert.deepEqual(on.rows.map((r) => r.organization_id), [FL, APPLE]);
  assert.equal(await count(`select count(*)::int n from organization_features where feature_key = 'ipm'`), 0);
  const events = await db.query<{ organization_id: string; source: string; actor_user_id: string | null; reason: string }>(
    `select organization_id, source, actor_user_id, reason from organization_feature_events order by organization_id`);
  assert.deepEqual(events.rows.map((e) => [e.organization_id, e.source, e.actor_user_id]), [[FL, "rollout_seed", null], [APPLE, "rollout_seed", null]]);
  assert.match(events.rows[0].reason, /already uses Food Safety/);
});

test("the read-only starting-list query names exactly the organizations the seed turns on", async () => {
  const results = await db.exec(startingList);
  const rows = results.find((r) => r.fields.some((f) => f.name === "food_safety_at_launch"))!.rows as Record<string, unknown>[];
  const listed = rows.filter((r) => r.food_safety_at_launch === "ON").map((r) => r.name).sort();
  assert.deepEqual(listed, ["Harbor Demo", "Northfield"]);
  assert.ok(rows.every((r) => r.ipm_at_launch === "off"));
  assert.equal(rows.length, 5);
});

test("0170 is safe to re-run and doesn't duplicate the seed history", async () => {
  await db.exec(m0170);
  assert.equal(await count(`select count(*)::int n from organization_feature_events`), 2);
});

test("a new organization starts with Food Safety and IPM off", async () => {
  const r = await get("/api/me/access", NEW_OWNER);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.availableFeatures, []);
  assert.deepEqual(r.body.features.map((f: any) => [f.key, f.enabled, f.status]), [["food_safety", false, "live"], ["ipm", false, "coming_soon"]]);
  assert.equal((await get("/api/food-safety/__probe", NEW_OWNER)).body.code, "FEATURE_NOT_ENABLED");
});

// ── enforcement on customer requests ────────────────────────────────────────

test("every Food Safety route is refused for owner, admin and member of an organization without it", async () => {
  await db.query(`update memberships set permissions = '{"food_safety:view": true, "food_safety:edit": true, "food_safety:delete_reports": true, "mobile:food_safety": true}' where id = $1`, [M_VALLEY_MEMBER]);
  const routes = foodSafetyRoutes();
  assert.ok(routes.length >= 16, `expected the full router, got ${routes.length}`);
  for (const user of [VALLEY_OWNER, VALLEY_ADMIN, VALLEY_MEMBER]) {
    for (const r of routes) {
      const res = await call(r.method, r.url, user, r.method === "GET" ? undefined : {});
      assert.equal(res.status, 403, `${user} ${r.method} ${r.url}`);
      assert.equal(res.body.code, "FEATURE_NOT_ENABLED", `${user} ${r.method} ${r.url}`);
      assert.equal(res.body.message, "This feature isn't enabled for your organization. Contact GrowLink.");
    }
  }
});

test("every Food Safety route lives under the gated prefix", () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { FEATURES } = require("../../config/features") as typeof import("../../config/features");
  for (const r of foodSafetyRoutes()) {
    assert.ok(FEATURES.food_safety.apiPrefixes.some((p) => r.url.startsWith(`/api${p}/`)), r.url);
  }
});

test("an organization with the feature gets through; permissions still apply inside it", async () => {
  assert.equal((await get("/api/food-safety/__probe", FL_OWNER)).body.reached, true);
  assert.equal((await get("/api/food-safety/__probe", FL_ADMIN)).body.reached, true);
  assert.equal((await get("/api/food-safety/__probe", FL_FS)).body.reached, true);
  const plain = await get("/api/food-safety/__probe", FL_PLAIN);
  assert.equal(plain.status, 403);
  assert.equal(plain.body.code, undefined);
});

test("revoke applies on the very next request; re-grant restores the same records and permissions", async () => {
  const before = await recordCounts(FL);
  assert.equal((await get("/api/food-safety/__probe", FL_FS)).status, 200);

  let r = await setAccess(FL, "food_safety", { enabled: false, reason: "Contract paused", confirmOrganizationName: "northfield" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  for (const user of [FL_OWNER, FL_ADMIN, FL_FS]) {
    assert.equal((await get("/api/food-safety/__probe", user)).body.code, "FEATURE_NOT_ENABLED");
  }
  assert.deepEqual(await recordCounts(FL), before);
  const stored = await db.query<{ permissions: Record<string, boolean> }>(`select permissions from memberships where user_id = $1`, [FL_FS]);
  assert.deepEqual(stored.rows[0].permissions, { "food_safety:view": true, "mobile:food_safety": true });

  r = await setAccess(FL, "food_safety", { enabled: true, reason: "Contract renewed" });
  assert.equal(r.status, 200);
  assert.equal((await get("/api/food-safety/__probe", FL_FS)).body.reached, true);
  assert.deepEqual(await recordCounts(FL), before);
});

test("other modules are unaffected when Food Safety is off", async () => {
  const r = await get("/api/me/access", VALLEY_MEMBER);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.permissions, { "yield:view": true, "food_safety:view": false });
});

// ── log-only rollout ────────────────────────────────────────────────────────

test("log mode blocks nothing, reports would-be blocks, and none for organizations that have the feature", async () => {
  process.env.FEATURE_ACCESS_ENFORCEMENT = "log";
  assert.equal((await get("/api/food-safety/__probe", VALLEY_OWNER)).body.reached, true);
  for (const user of [FL_OWNER, FL_ADMIN, FL_FS, APPLE_MOBILE]) {
    const r = await get("/api/food-safety/__probe", user);
    if (user !== APPLE_MOBILE) assert.equal(r.body.reached, true);
  }
  const status = await get("/api/admin/feature-access/status", PLATFORM);
  assert.equal(status.body.enforcement, "log");
  assert.equal(status.body.changesAllowed, false);
  const orgs = status.body.rollout.wouldBlock.map((w: any) => w.organizationId);
  assert.deepEqual([...new Set(orgs)], [VALLEY]);
  assert.ok(status.body.rollout.wouldBlock[0].count >= 1);
});

test("/me/access: in log mode every live feature is available; in enforce mode only enabled ones; IPM never", async () => {
  process.env.FEATURE_ACCESS_ENFORCEMENT = "log";
  let r = await get("/api/me/access", VALLEY_OWNER);
  assert.deepEqual(r.body.availableFeatures, ["food_safety"]);
  assert.equal(r.body.enforcement, "log");
  process.env.FEATURE_ACCESS_ENFORCEMENT = "enforce";
  r = await get("/api/me/access", VALLEY_OWNER);
  assert.deepEqual(r.body.availableFeatures, []);
  r = await get("/api/me/access", FL_FS);
  assert.deepEqual(r.body.availableFeatures, ["food_safety"]);
  assert.equal(r.body.organizationName, "Northfield");
  assert.deepEqual(r.body.permissions, { "food_safety:view": true, "mobile:food_safety": true });
});

// ── customer admins inside enabled features only ───────────────────────────

test("a customer admin can't grant Food Safety keys when the organization doesn't have it", async () => {
  let r = await call("PATCH", `/api/users/${M_VALLEY_MEMBER}`, VALLEY_ADMIN, { permissions: { "yield:view": true, "food_safety:view": true } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "feature_not_enabled");
  r = await call("POST", "/api/invites", VALLEY_OWNER, { email: "x@example.com", permissions: { "mobile:food_safety": true } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "feature_not_enabled");
  // Inside an enabled feature it works.
  r = await call("PATCH", `/api/users/${M_FL_PLAIN}`, FL_ADMIN, { permissions: { "yield:view": true, "food_safety:view": true } });
  assert.equal(r.status, 200);
});

test("stored keys of a disabled feature survive a save and work again after re-grant", async () => {
  // FL member holds Food Safety keys; GrowLink turns Food Safety off.
  await setAccess(FL, "food_safety", { enabled: false, reason: "Paused", confirmOrganizationName: "Northfield" });
  const fsMembership = (await db.query<{ id: string }>(`select id from memberships where user_id = $1`, [FL_FS])).rows[0].id;
  // The admin's screen no longer shows Food Safety; saving sends other keys only.
  const r = await call("PATCH", `/api/users/${fsMembership}`, FL_ADMIN, { permissions: { "yield:view": true } });
  assert.equal(r.status, 200);
  const stored = (await db.query<{ permissions: Record<string, boolean> }>(`select permissions from memberships where id = $1`, [fsMembership])).rows[0].permissions;
  assert.deepEqual(stored, { "yield:view": true, "food_safety:view": true, "mobile:food_safety": true });
  await setAccess(FL, "food_safety", { enabled: true, reason: "Back on" });
  assert.equal((await get("/api/food-safety/__probe", FL_FS)).body.reached, true);
});

// ── owner dashboard API ─────────────────────────────────────────────────────

test("customer owners and admins can't use the owner dashboard API", async () => {
  for (const user of [FL_OWNER, FL_ADMIN, VALLEY_OWNER]) {
    for (const url of ["/api/admin/feature-access/status", "/api/admin/feature-access/customers", `/api/admin/feature-access/customers/${FL}`,
      "/api/admin/feature-access/features/food_safety", "/api/admin/feature-access/events"]) {
      assert.equal((await get(url, user)).status, 403, `${user} ${url}`);
    }
    assert.equal((await setAccess(VALLEY, "food_safety", { enabled: true, reason: "self-serve" }, user)).status, 403);
  }
  assert.equal(await count(`select count(*)::int n from organization_features where organization_id = $1`, [VALLEY]), 0);
});

test("changes are refused until server enforcement is active", async () => {
  process.env.FEATURE_ACCESS_ENFORCEMENT = "log";
  const r = await setAccess(VALLEY, "food_safety", { enabled: true, reason: "Trial" });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "enforcement_not_active");
  assert.equal(await count(`select count(*)::int n from organization_feature_events`), 2);
});

test("every change needs a reason; IPM can't be granted before launch", async () => {
  assert.equal((await setAccess(VALLEY, "food_safety", { enabled: true })).body.code, "reason_required");
  assert.equal((await setAccess(VALLEY, "food_safety", { enabled: true, reason: "  " })).body.code, "reason_required");
  const ipm = await setAccess(VALLEY, "ipm", { enabled: true, reason: "Beta" });
  assert.equal(ipm.status, 409);
  assert.equal(ipm.body.code, "feature_coming_soon");
  assert.equal((await setAccess(VALLEY, "nope", { enabled: true, reason: "x x x" })).status, 404);
  assert.equal(await count(`select count(*)::int n from organization_feature_events`), 2);
});

test("revoking a feature with saved data needs the customer's name; without data it doesn't", async () => {
  let r = await setAccess(FL, "food_safety", { enabled: false, reason: "Paused" });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, "confirmation_required");
  r = await setAccess(FL, "food_safety", { enabled: false, reason: "Paused", confirmOrganizationName: "First Lite" });
  assert.equal(r.body.code, "confirmation_required");
  assert.equal(await count(`select count(*)::int n from organization_features where organization_id = $1 and enabled`, [FL]), 1);

  // Valley Growers has no Food Safety data: grant then revoke with a reason only.
  assert.equal((await setAccess(VALLEY, "food_safety", { enabled: true, reason: "Trial" })).status, 200);
  assert.equal((await setAccess(VALLEY, "food_safety", { enabled: false, reason: "Trial over" })).status, 200);
});

test("each change is recorded with who, when, from/to and why; a no-op records nothing", async () => {
  await setAccess(VALLEY, "food_safety", { enabled: true, reason: "Trial for packhouse" });
  const again = await setAccess(VALLEY, "food_safety", { enabled: true, reason: "Again" });
  assert.equal(again.body.result.changed, false);
  const events = await get(`/api/admin/feature-access/events?organizationId=${VALLEY}`, PLATFORM);
  assert.equal(events.body.events.length, 1);
  const e = events.body.events[0];
  assert.equal(e.feature, "food_safety");
  assert.equal(e.previousEnabled, false);
  assert.equal(e.enabled, true);
  assert.equal(e.reason, "Trial for packhouse");
  assert.equal(e.actorUserId, PLATFORM);
  assert.equal(e.actorEmail, "000f@example.com");
  assert.equal(e.source, "owner_dashboard");
  assert.equal(e.organizationName, "Valley Growers");
  assert.ok(e.createdAt);
});

test("history can't be edited or deleted, and customers can't read any feature table", async () => {
  await assert.rejects(db.exec(`update organization_feature_events set reason = 'changed'`));
  await assert.rejects(db.exec(`delete from organization_feature_events`));
  const priv = async (role: string, table: string, p: string) =>
    (await db.query<{ ok: boolean }>(`select has_table_privilege($1, $2, $3) ok`, [role, `public.${table}`, p])).rows[0].ok;
  for (const table of ["platform_features", "organization_features", "organization_feature_events"]) {
    for (const role of ["anon", "authenticated"]) {
      for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) assert.equal(await priv(role, table, p), false, `${role} ${p} ${table}`);
    }
  }
  assert.equal(await priv("service_role", "organization_feature_events", "UPDATE"), false);
  assert.equal(await priv("service_role", "organization_feature_events", "DELETE"), false);
  assert.equal(await priv("service_role", "organization_features", "DELETE"), false);
  const fn = (await db.query<{ ok: boolean }>(
    `select has_function_privilege('authenticated', 'public.platform_set_organization_feature(uuid, text, boolean, text, uuid, text)', 'EXECUTE') ok`)).rows[0].ok;
  assert.equal(fn, false);
});

test("dashboard views: customers list, customer detail, who has Food Safety", async () => {
  const list = await get("/api/admin/feature-access/customers", PLATFORM);
  assert.equal(list.status, 200);
  const byName = Object.fromEntries(list.body.customers.map((c: any) => [c.name, c]));
  assert.equal(byName["Northfield"].features.food_safety.enabled, true);
  assert.equal(byName["Northfield"].features.ipm.enabled, false);
  assert.equal(byName["Valley Growers"].features.food_safety.enabled, false);
  assert.equal(byName["Northfield"].memberCount, 4);
  assert.deepEqual(list.body.features.map((f: any) => [f.key, f.status]), [["food_safety", "live"], ["ipm", "coming_soon"]]);

  const detail = await get(`/api/admin/feature-access/customers/${FL}`, PLATFORM);
  const fs = detail.body.features.find((f: any) => f.key === "food_safety");
  assert.equal(fs.enabled, true);
  assert.equal(fs.usersWithAccess, 3); // owner, admin, FS member
  assert.equal(fs.usage.hasSavedData, true);
  assert.equal(fs.usage.totalRecords, 4);
  assert.equal(fs.usage.lastActivityAt, "2026-09-30T15:00:00.000Z");
  assert.equal(detail.body.history.length, 1);
  assert.equal(detail.body.history[0].source, "rollout_seed");

  const who = await get("/api/admin/feature-access/features/food_safety", PLATFORM);
  assert.deepEqual(who.body.organizations.map((o: any) => o.name), ["Harbor Demo", "Northfield"]);
  assert.equal(who.body.totalOrganizations, 5);
  const ipm = await get("/api/admin/feature-access/features/ipm", PLATFORM);
  assert.equal(ipm.body.feature.status, "coming_soon");
  assert.deepEqual(ipm.body.organizations, []);
  assert.equal((await get(`/api/admin/feature-access/customers/${"9".repeat(8)}-9999-4999-8999-999999999999`, PLATFORM)).status, 404);
});
