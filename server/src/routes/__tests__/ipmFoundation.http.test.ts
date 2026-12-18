// IPM foundation (A1, migration 0177) through the REAL app.ts — so mount
// order and the feature gate are tested too — on PGlite with 0169, 0170,
// 0162 and 0177 applied verbatim, every query as service_role (as PostgREST
// runs the server's), so grants count. No server, Docker or network.
//
//   - feature access: every /api/ipm route is refused for every role of an
//     organization without IPM, in log mode as well as enforce mode, and IPM
//     stays "coming soon";
//   - permissions: ipm:view reads, ipm:edit sets entrances, owners/admins
//     change organization settings and sites, others are refused;
//   - settings: CAD and metric by default, organization currency and units
//     with history, per-user display units that fall back to the organization;
//   - sites and entrances: sites group existing phases; entrances per phase
//     with row overrides; names, ids and rows of other organizations are
//     never reachable;
//   - locations: site, phase, row, entrance and the dated planting's variety
//     on a date, only for the caller's organization;
//   - compatibility: existing phases and rows are unchanged, and deleting a
//     phase still works (its entrances go with it).
// Run: node --require tsx/cjs --test src/routes/__tests__/ipmFoundation.http.test.ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "net";
import type { Server } from "http";
import type { Router } from "express";
import { readFileSync } from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const FL = "11111111-1111-4111-8111-111111111111"; // IPM enabled
const HARBOR = "22222222-2222-4222-8222-222222222222"; // IPM enabled, another customer
const VALLEY = "33333333-3333-4333-8333-333333333333"; // IPM not enabled

const FL_OWNER = "aaaaaaaa-0000-4000-8000-000000000001";
const FL_ADMIN = "aaaaaaaa-0000-4000-8000-000000000002";
const FL_VIEW = "aaaaaaaa-0000-4000-8000-000000000003"; // ipm:view
const FL_EDIT = "aaaaaaaa-0000-4000-8000-000000000004"; // ipm:view + ipm:edit
const FL_PLAIN = "aaaaaaaa-0000-4000-8000-000000000005"; // yield:view only
const HARBOR_OWNER = "aaaaaaaa-0000-4000-8000-000000000006";
const VALLEY_OWNER = "aaaaaaaa-0000-4000-8000-000000000007";
const VALLEY_ADMIN = "aaaaaaaa-0000-4000-8000-000000000008";

const P1 = "d0000000-0000-4000-8000-000000000001";
const P2 = "d0000000-0000-4000-8000-000000000002";
const ZONE = "d0000000-0000-4000-8000-000000000003";
const HARBOR_P1 = "d0000000-0000-4000-8000-000000000009";
const CAD = "b0000000-0000-4000-8000-000000000001"; // Cadalora
const HARBOR_VARIETY = "b0000000-0000-4000-8000-000000000009";

const repo = (...p: string[]) => path.resolve(__dirname, "../../../..", ...p);
const migration = (name: string) => readFileSync(repo("supabase/migrations", name), "utf8");
const m0169 = migration("0169_access_hardening.sql");
const m0170 = migration("0170_platform_features.sql");
const m0162 = migration("0162_dated_plantings.sql");
const m0177 = migration("0177_ipm_foundation.sql");
// From 0173: the truncate guard function (the rest of 0173 needs the full schema).
const m0173 = migration("0173_database_access_lockdown.sql");
const truncateGuard = m0173.slice(
  m0173.indexOf("create or replace function public.prevent_history_truncate()"),
  m0173.indexOf("$$;", m0173.indexOf("create or replace function public.prevent_history_truncate()")) + 3
);
// From 0164: service_role may run the helpers plantings_on calls (the rest checks 0163's functions).
const helperGrants = migration("0164_planting_helpers_service_role.sql")
  .split("\n")
  .filter((l) => l.startsWith("grant execute on function public.planting"))
  .join("\n");

let db: PGlite;
let server: Server;
let baseUrl: string;

async function resetDatabase() {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table organizations (id uuid primary key, name text not null, created_at timestamptz not null default now(), updated_at timestamptz default now());
    insert into organizations (id, name) values ('${FL}', 'Northfield'), ('${HARBOR}', 'Harbor Demo'), ('${VALLEY}', 'Valley Growers');
    create table memberships (
      id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
      user_id uuid not null unique, role text not null check (role in ('owner','admin','member')),
      position text, permissions jsonb not null default '{}',
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    insert into memberships (organization_id, user_id, role, permissions) values
      ('${FL}', '${FL_OWNER}', 'owner', '{}'),
      ('${FL}', '${FL_ADMIN}', 'admin', '{}'),
      ('${FL}', '${FL_VIEW}', 'member', '{"ipm:view": true}'),
      ('${FL}', '${FL_EDIT}', 'member', '{"ipm:view": true, "ipm:edit": true}'),
      ('${FL}', '${FL_PLAIN}', 'member', '{"yield:view": true}'),
      ('${HARBOR}', '${HARBOR_OWNER}', 'owner', '{}'),
      ('${VALLEY}', '${VALLEY_OWNER}', 'owner', '{}'),
      ('${VALLEY}', '${VALLEY_ADMIN}', 'admin', '{}');
    create table food_safety_cleaning_locations (id uuid primary key default gen_random_uuid(), organization_id uuid not null, name text, created_at timestamptz default now());
    create table food_safety_cleaning_tasks (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
    create table food_safety_cleaning_checklists (id uuid primary key default gen_random_uuid(), organization_id uuid not null, created_at timestamptz default now());
    create table food_safety_cleaning_reports (id uuid primary key default gen_random_uuid(), organization_id uuid not null, completed_at timestamptz not null);
    create table food_safety_h1_logs (id uuid primary key default gen_random_uuid(), organization_id uuid not null, created_at timestamptz default now());
    create table organization_invites (id uuid primary key default gen_random_uuid(), organization_id uuid, email text,
      position text, permissions jsonb, token_hash text, invited_by uuid, expires_at timestamptz, accepted_at timestamptz, created_at timestamptz default now());
    create table varieties (id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id), name text not null);
    insert into varieties (id, organization_id, name) values ('${CAD}', '${FL}', 'Cadalora'), ('${HARBOR_VARIETY}', '${HARBOR}', 'Harbor Red');
    create table greenhouse_groups (id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
      type text not null check (type in ('phase', 'zone', 'color')), name text not null, status text not null default 'active',
      created_at timestamptz default now(), updated_at timestamptz default now());
    insert into greenhouse_groups (id, organization_id, type, name) values
      ('${P1}', '${FL}', 'phase', 'Phase 1'), ('${P2}', '${FL}', 'phase', 'Phase 2'),
      ('${ZONE}', '${FL}', 'zone', 'Zone A'), ('${HARBOR_P1}', '${HARBOR}', 'phase', 'Phase 1');
    create table greenhouse_rows (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      group_id uuid not null references greenhouse_groups(id) on delete cascade, row_number integer not null,
      slab_count integer not null default 0, non_growing boolean not null default false, unique (group_id, row_number));
    insert into greenhouse_rows (organization_id, group_id, row_number, slab_count, non_growing) values
      ('${FL}', '${P1}', 1, 20, false), ('${FL}', '${P1}', 2, 20, false), ('${FL}', '${P1}', 3, 0, true),
      ('${FL}', '${P2}', 1, 18, false), ('${HARBOR}', '${HARBOR_P1}', 1, 10, false);
    grant all on all tables in schema public to anon, authenticated, service_role;
  `);
  await db.exec(m0169);
  await db.exec(m0170);
  await db.exec(truncateGuard);
  await db.exec(m0162);
  await db.exec(helperGrants);
  await db.exec(m0177);
  await db.exec(`
    insert into organization_features (organization_id, feature_key, enabled) values ('${FL}', 'ipm', true), ('${HARBOR}', 'ipm', true);
    insert into plantings (id, organization_id, variety_id, planting_date, pull_out_date) values
      ('e0000000-0000-4000-8000-000000000001', '${FL}', '${CAD}', '2030-03-01', '2030-10-31'),
      ('e0000000-0000-4000-8000-000000000009', '${HARBOR}', '${HARBOR_VARIETY}', '2030-03-01', null);
    insert into planting_rows (planting_id, organization_id, group_id, row_number) values
      ('e0000000-0000-4000-8000-000000000001', '${FL}', '${P1}', 1),
      ('e0000000-0000-4000-8000-000000000001', '${FL}', '${P1}', 2),
      ('e0000000-0000-4000-8000-000000000009', '${HARBOR}', '${HARBOR_P1}', 1);
  `);
}

before(async () => {
  await resetDatabase();
  const client = new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === "auth") {
          return { getUser: async (token: string) => ({ data: { user: { id: token, email: `${token.slice(-4)}@example.com` } }, error: null }) };
        }
        return (createPgliteSupabase(db, { role: "service_role" }) as unknown as Record<string | symbol, unknown>)[prop];
      }
    }
  );
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { app } = require("../../app") as typeof import("../../app");
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server?.close());

beforeEach(async () => {
  await resetDatabase();
  process.env.FEATURE_ACCESS_ENFORCEMENT = "log";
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
const put = (url: string, user: string, body: unknown) => call("PUT", url, user, body);
const post = (url: string, user: string, body: unknown) => call("POST", url, user, body);
const patch = (url: string, user: string, body: unknown) => call("PATCH", url, user, body);

async function rows<T>(sql: string): Promise<T[]> {
  return (await db.query<T>(sql)).rows;
}

// Every route of the real IPM router, with :params filled in.
function ipmRoutes(): { method: string; url: string }[] {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { ipmRouter } = require("../ipm") as { ipmRouter: Router };
  const out: { method: string; url: string }[] = [];
  for (const layer of (ipmRouter as any).stack) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) {
      out.push({
        method: method.toUpperCase(),
        url: `/api${String(layer.route.path).replace(/:rowNumber/g, "1").replace(/:[A-Za-z]+/g, P1)}`
      });
    }
  }
  return out;
}

// ── feature access ───────────────────────────────────────────────────────────

test("every IPM route is refused for an organization without IPM, in log and enforce mode", async () => {
  const routes = ipmRoutes();
  assert.ok(routes.length >= 9, "the router's routes were found");
  for (const mode of ["log", "enforce"]) {
    process.env.FEATURE_ACCESS_ENFORCEMENT = mode;
    for (const user of [VALLEY_OWNER, VALLEY_ADMIN]) {
      for (const r of routes) {
        const res = await call(r.method, r.url, user, r.method === "GET" ? undefined : {});
        assert.equal(res.status, 403, `${mode} ${r.method} ${r.url}`);
        assert.equal(res.body.code, "FEATURE_NOT_ENABLED", `${mode} ${r.method} ${r.url}`);
      }
    }
  }
  // Nothing was written for the organization without IPM.
  for (const t of ["organization_sites", "organization_settings", "user_display_preferences", "greenhouse_phase_entrances", "greenhouse_row_entrances"]) {
    assert.deepEqual(await rows(`select 1 from ${t} where organization_id = '${VALLEY}'`), [], t);
  }
  // IPM stays coming soon.
  assert.deepEqual(await rows(`select status from platform_features where key = 'ipm'`), [{ status: "coming_soon" }]);
});

test("unauthenticated requests are refused", async () => {
  const res = await fetch(`${baseUrl}/api/ipm/settings`);
  assert.equal(res.status, 401);
});

// ── permissions ──────────────────────────────────────────────────────────────

test("ipm:view reads, ipm:edit sets entrances, owners and admins change settings and sites", async () => {
  // No IPM key: nothing.
  for (const url of ["/api/ipm/settings", "/api/ipm/layout", "/api/ipm/locations"]) {
    assert.equal((await get(url, FL_PLAIN)).status, 403, url);
  }
  assert.equal((await put("/api/ipm/settings/me", FL_PLAIN, { length_unit: "ft" })).status, 403);

  // ipm:view: reads and own preferences only.
  for (const url of ["/api/ipm/settings", "/api/ipm/layout", "/api/ipm/locations"]) {
    assert.equal((await get(url, FL_VIEW)).status, 200, url);
  }
  assert.equal((await put("/api/ipm/settings/me", FL_VIEW, { length_unit: "ft" })).status, 200);
  assert.equal((await put(`/api/ipm/phases/${P1}/entrance`, FL_VIEW, { entrance_end: "north" })).status, 403);
  assert.equal((await put("/api/ipm/settings/organization", FL_VIEW, { currency: "USD" })).status, 403);

  // ipm:edit: entrances, but not organization settings or sites.
  assert.equal((await put(`/api/ipm/phases/${P1}/entrance`, FL_EDIT, { entrance_end: "north" })).status, 200);
  assert.equal((await put(`/api/ipm/phases/${P1}/rows/2/entrance`, FL_EDIT, { entrance_end: "south" })).status, 200);
  assert.equal((await put("/api/ipm/settings/organization", FL_EDIT, { currency: "USD" })).status, 403);
  assert.equal((await post("/api/ipm/sites", FL_EDIT, { name: "North site" })).status, 403);
  assert.equal((await put(`/api/ipm/phases/${P1}/site`, FL_EDIT, { site_id: null })).status, 403);

  // Admin and owner.
  assert.equal((await put("/api/ipm/settings/organization", FL_ADMIN, { currency: "USD" })).status, 200);
  assert.equal((await post("/api/ipm/sites", FL_OWNER, { name: "North site" })).status, 201);
  assert.deepEqual(await rows(`select currency from organization_settings where organization_id = '${FL}'`), [{ currency: "USD" }]);
});

// ── settings ─────────────────────────────────────────────────────────────────

test("CAD and metric by default; organization currency and units with history; per-user display units", async () => {
  const first = await get("/api/ipm/settings", FL_VIEW);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.organization, {
    currency: "CAD", length_unit: "m", area_unit: "m2", volume_unit: "L", mass_unit: "kg", temperature_unit: "C", is_default: true
  });
  assert.deepEqual(first.body.options.currency, ["CAD", "USD", "EUR"]);
  assert.deepEqual(first.body.storage_units, { length: "m", area: "m2", volume: "L", mass: "kg", temperature: "C" });

  // Invalid values change nothing.
  for (const body of [{ currency: "GBP" }, { area_unit: "sq_mi" }, {}, { currency: null }]) {
    assert.equal((await put("/api/ipm/settings/organization", FL_OWNER, body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await rows(`select 1 from organization_settings`), []);

  const saved = await put("/api/ipm/settings/organization", FL_OWNER, { currency: "EUR", area_unit: "acre" });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.organization.currency, "EUR");
  assert.equal(saved.body.organization.area_unit, "acre");
  assert.equal(saved.body.organization.length_unit, "m");
  assert.equal(saved.body.organization.is_default, false);
  await put("/api/ipm/settings/organization", FL_OWNER, { length_unit: "ft" });
  await put("/api/ipm/settings/organization", FL_OWNER, { length_unit: "ft" }); // unchanged: no new history
  const history = await rows<{ currency: string; length_unit: string; changed_by: string }>(
    `select currency, length_unit, changed_by::text from organization_settings_events where organization_id = '${FL}' order by created_at, length_unit desc`
  );
  assert.equal(history.length, 2);
  assert.deepEqual(new Set(history.map((h) => h.length_unit)), new Set(["m", "ft"]));
  assert.ok(history.every((h) => h.currency === "EUR" && h.changed_by === FL_OWNER));

  // Another organization keeps its own defaults.
  assert.equal((await get("/api/ipm/settings", HARBOR_OWNER)).body.organization.currency, "CAD");

  // A user's preference changes only their display; null follows the organization again.
  const pref = await put("/api/ipm/settings/me", FL_VIEW, { length_unit: "m", temperature_unit: "F" });
  assert.equal(pref.status, 200);
  assert.equal(pref.body.display.length_unit, "m");
  assert.equal(pref.body.display.temperature_unit, "F");
  assert.equal(pref.body.display.currency, "EUR");
  const owner = await get("/api/ipm/settings", FL_OWNER);
  assert.equal(owner.body.display.length_unit, "ft");
  assert.equal(owner.body.display.temperature_unit, "C");
  const cleared = await put("/api/ipm/settings/me", FL_VIEW, { length_unit: null });
  assert.equal(cleared.body.display.length_unit, "ft");
  assert.equal(cleared.body.display.temperature_unit, "F");
  assert.equal((await put("/api/ipm/settings/me", FL_VIEW, { currency: "USD" })).status, 400);
  assert.equal((await put("/api/ipm/settings/me", FL_VIEW, { mass_unit: "stone" })).status, 400);
  assert.deepEqual(
    await rows(`select user_id::text, length_unit, temperature_unit from user_display_preferences`),
    [{ user_id: FL_VIEW, length_unit: null, temperature_unit: "F" }]
  );
});

// ── sites and entrances ──────────────────────────────────────────────────────

test("sites group existing phases and stay inside their organization", async () => {
  const site = await post("/api/ipm/sites", FL_OWNER, { name: "  North   site " });
  assert.equal(site.status, 201);
  assert.equal(site.body.site.name, "North site");
  const siteId = site.body.site.id as string;
  assert.equal((await post("/api/ipm/sites", FL_OWNER, { name: "north SITE" })).status, 409);
  assert.equal((await post("/api/ipm/sites", FL_OWNER, { name: "" })).status, 400);
  // Names are per organization.
  const harborSite = await post("/api/ipm/sites", HARBOR_OWNER, { name: "North site" });
  assert.equal(harborSite.status, 201);

  assert.equal((await put(`/api/ipm/phases/${P1}/site`, FL_OWNER, { site_id: siteId })).status, 200);
  // Another organization's site or phase is not found; a zone isn't a phase.
  assert.equal((await put(`/api/ipm/phases/${P2}/site`, FL_OWNER, { site_id: harborSite.body.site.id })).status, 404);
  assert.equal((await put(`/api/ipm/phases/${HARBOR_P1}/site`, FL_OWNER, { site_id: siteId })).status, 404);
  assert.equal((await put(`/api/ipm/phases/${ZONE}/site`, FL_OWNER, { site_id: siteId })).status, 404);
  assert.equal((await patch(`/api/ipm/sites/${siteId}`, HARBOR_OWNER, { name: "Taken over" })).status, 404);

  const layout = await get("/api/ipm/layout", FL_VIEW);
  assert.deepEqual(layout.body.sites.map((s: any) => s.name), ["North site"]);
  assert.deepEqual(
    layout.body.phases.map((p: any) => [p.name, p.site_id]),
    [["Phase 1", siteId], ["Phase 2", null]]
  );
  assert.deepEqual((await get("/api/ipm/layout", HARBOR_OWNER)).body.phases.map((p: any) => p.id), [HARBOR_P1]);

  // Archived sites take no new phases; archiving keeps the existing ones.
  assert.equal((await patch(`/api/ipm/sites/${siteId}`, FL_OWNER, { status: "archived" })).status, 200);
  assert.equal((await put(`/api/ipm/phases/${P2}/site`, FL_OWNER, { site_id: siteId })).status, 400);
  assert.deepEqual(await rows(`select site_id::text from greenhouse_groups where id = '${P1}'`), [{ site_id: siteId }]);
  assert.equal((await put(`/api/ipm/phases/${P1}/site`, FL_OWNER, { site_id: null })).status, 200);
  assert.deepEqual(await rows(`select site_id from greenhouse_groups where id = '${P1}'`), [{ site_id: null }]);
});

test("entrances are set per phase with row overrides, only for rows of the organization's phases", async () => {
  assert.equal((await put(`/api/ipm/phases/${P1}/entrance`, FL_EDIT, { entrance_end: "north" })).status, 200);
  assert.equal((await put(`/api/ipm/phases/${P1}/entrance`, FL_EDIT, { entrance_end: "up" })).status, 400);
  assert.equal((await put(`/api/ipm/phases/${P1}/rows/2/entrance`, FL_EDIT, { entrance_end: "south" })).status, 200);
  assert.equal((await put(`/api/ipm/phases/${P1}/rows/99/entrance`, FL_EDIT, { entrance_end: "south" })).status, 404);
  assert.equal((await put(`/api/ipm/phases/${HARBOR_P1}/entrance`, FL_EDIT, { entrance_end: "east" })).status, 404);
  assert.equal((await put(`/api/ipm/phases/${HARBOR_P1}/rows/1/entrance`, FL_EDIT, { entrance_end: "east" })).status, 404);
  assert.equal((await put(`/api/ipm/phases/${ZONE}/entrance`, FL_EDIT, { entrance_end: "east" })).status, 404);

  const layout = await get("/api/ipm/layout", FL_VIEW);
  const p1 = layout.body.phases.find((p: any) => p.id === P1);
  assert.equal(p1.entrance_end, "north");
  assert.deepEqual(p1.row_entrances, [{ row_number: 2, entrance_end: "south" }]);
  assert.deepEqual(await rows(`select 1 from greenhouse_phase_entrances where organization_id = '${HARBOR}'`), []);

  // null removes the override, then the phase's entrance.
  assert.equal((await put(`/api/ipm/phases/${P1}/rows/2/entrance`, FL_EDIT, { entrance_end: null })).status, 200);
  assert.equal((await put(`/api/ipm/phases/${P1}/entrance`, FL_EDIT, { entrance_end: null })).status, 200);
  assert.deepEqual(await rows(`select 1 from greenhouse_phase_entrances union all select 1 from greenhouse_row_entrances`), []);
});

// ── locations ────────────────────────────────────────────────────────────────

test("locations give the site, phase, row, entrance and the variety on the date, for the caller's organization only", async () => {
  const site = (await post("/api/ipm/sites", FL_OWNER, { name: "North site" })).body.site;
  await put(`/api/ipm/phases/${P1}/site`, FL_OWNER, { site_id: site.id });
  await put(`/api/ipm/phases/${P1}/entrance`, FL_EDIT, { entrance_end: "north" });
  await put(`/api/ipm/phases/${P1}/rows/2/entrance`, FL_EDIT, { entrance_end: "south" });

  const summer = await get(`/api/ipm/locations?date=2030-05-01`, FL_VIEW);
  assert.equal(summer.status, 200);
  assert.deepEqual(
    summer.body.locations.map((l: any) => [l.phase.name, l.row_number, l.site?.name ?? null, l.entrance_end, l.entrance_source, l.non_growing, l.planting?.variety_name ?? null]),
    [
      ["Phase 1", 1, "North site", "north", "phase", false, "Cadalora"],
      ["Phase 1", 2, "North site", "south", "row", false, "Cadalora"],
      ["Phase 1", 3, "North site", "north", "phase", true, null],
      ["Phase 2", 1, null, null, null, false, null]
    ]
  );

  // Before planting and after pull-out, nothing is on the row.
  for (const date of ["2030-02-28", "2030-11-01"]) {
    const one = await get(`/api/ipm/locations?date=${date}&group_id=${P1}&row_number=1`, FL_VIEW);
    assert.equal(one.status, 200, date);
    assert.equal(one.body.locations.length, 1);
    assert.equal(one.body.locations[0].planting, null, date);
  }
  const one = await get(`/api/ipm/locations?date=2030-10-31&group_id=${P1}&row_number=1`, FL_VIEW);
  assert.equal(one.body.locations[0].planting.variety_id, CAD);

  // Another organization's phase is not found; its own locations are only its own.
  assert.equal((await get(`/api/ipm/locations?group_id=${P1}`, HARBOR_OWNER)).status, 404);
  const harbor = await get(`/api/ipm/locations?date=2030-05-01`, HARBOR_OWNER);
  assert.deepEqual(harbor.body.locations.map((l: any) => [l.phase.id, l.planting?.variety_name]), [[HARBOR_P1, "Harbor Red"]]);

  // Validation.
  assert.equal((await get(`/api/ipm/locations?date=2030-02-30`, FL_VIEW)).status, 400);
  assert.equal((await get(`/api/ipm/locations?row_number=1`, FL_VIEW)).status, 400);
  assert.equal((await get(`/api/ipm/locations?group_id=${P1}&row_number=0`, FL_VIEW)).status, 400);
  assert.equal((await get(`/api/ipm/locations?group_id=${P1}&row_number=42`, FL_VIEW)).status, 404);
  assert.equal((await get(`/api/ipm/locations?group_id=${ZONE}`, FL_VIEW)).status, 404);
  // Without a date: the organization's today.
  assert.match((await get(`/api/ipm/locations`, FL_VIEW)).body.date, /^\d{4}-\d{2}-\d{2}$/);
});

// ── compatibility ────────────────────────────────────────────────────────────

test("existing phases, rows and plantings are unchanged, and a phase can still be deleted", async () => {
  const snapshot = `select (select string_agg(id || type || name || status, ',' order by id) from greenhouse_groups) g,
                           (select string_agg(group_id || ':' || row_number || ':' || slab_count || non_growing, ',' order by group_id, row_number) from greenhouse_rows) r,
                           (select string_agg(planting_id || ':' || row_number, ',' order by planting_id, row_number) from planting_rows) p`;
  const before = await rows(snapshot);
  const site = (await post("/api/ipm/sites", FL_OWNER, { name: "North site" })).body.site;
  await put(`/api/ipm/phases/${P2}/site`, FL_OWNER, { site_id: site.id });
  await put(`/api/ipm/phases/${P2}/entrance`, FL_EDIT, { entrance_end: "west" });
  await put(`/api/ipm/phases/${P2}/rows/1/entrance`, FL_EDIT, { entrance_end: "east" });
  await put("/api/ipm/settings/organization", FL_OWNER, { currency: "USD" });
  await get("/api/ipm/locations?date=2030-05-01", FL_VIEW);
  assert.deepEqual(await rows(snapshot), before);

  // Greenhouse Setup can still delete a phase that has a site and entrances.
  await db.exec(`delete from greenhouse_groups where id = '${P2}'`);
  assert.deepEqual(await rows(`select 1 from greenhouse_phase_entrances union all select 1 from greenhouse_row_entrances`), []);
  assert.equal((await get("/api/ipm/layout", FL_VIEW)).body.sites.length, 1);
});

test("a row's variety is the one planted on the requested date, not the current one", async () => {
  // Row 1 of Phase 2: Cadalora in 2030, then a second variety from 2031.
  await db.exec(`
    insert into varieties (id, organization_id, name) values ('b0000000-0000-4000-8000-000000000002', '${FL}', 'Later Red');
    insert into plantings (id, organization_id, variety_id, planting_date, pull_out_date) values
      ('e0000000-0000-4000-8000-000000000002', '${FL}', '${CAD}', '2030-01-10', '2030-11-30'),
      ('e0000000-0000-4000-8000-000000000003', '${FL}', 'b0000000-0000-4000-8000-000000000002', '2031-01-05', null);
    insert into planting_rows (planting_id, organization_id, group_id, row_number) values
      ('e0000000-0000-4000-8000-000000000002', '${FL}', '${P2}', 1),
      ('e0000000-0000-4000-8000-000000000003', '${FL}', '${P2}', 1);
  `);
  const on = async (date: string) =>
    (await get(`/api/ipm/locations?date=${date}&group_id=${P2}&row_number=1`, FL_VIEW)).body.locations[0].planting?.variety_name ?? null;
  assert.equal(await on("2030-06-15"), "Cadalora");
  assert.equal(await on("2030-12-15"), null); // between crops
  assert.equal(await on("2031-06-15"), "Later Red");
  assert.equal(await on("2030-01-09"), null);
});

test("deleting or reassigning a site never removes phases or rows; unassigned phases get no invented site or entrance", async () => {
  const north = (await post("/api/ipm/sites", FL_OWNER, { name: "North" })).body.site.id as string;
  const south = (await post("/api/ipm/sites", FL_OWNER, { name: "South" })).body.site.id as string;
  await put(`/api/ipm/phases/${P1}/site`, FL_OWNER, { site_id: north });
  const counts = `select (select count(*)::int from greenhouse_groups) g, (select count(*)::int from greenhouse_rows) r, (select count(*)::int from planting_rows) p`;
  const before = await rows(counts);

  // A site with phases can't be deleted, even directly in the database; nothing cascades.
  await assert.rejects(db.exec(`delete from organization_sites where id = '${north}'`), /foreign key/);
  assert.deepEqual(await rows(counts), before);
  // Reassigning moves only the phase's site.
  assert.equal((await put(`/api/ipm/phases/${P1}/site`, FL_OWNER, { site_id: south })).status, 200);
  assert.equal((await put(`/api/ipm/phases/${P1}/site`, FL_OWNER, { site_id: null })).status, 200);
  // An empty site can be deleted without touching anything else.
  await db.exec(`delete from organization_sites where id in ('${north}', '${south}')`);
  assert.deepEqual(await rows(counts), before);

  // Nothing configured: no site and no entrance, never a guessed default.
  const all = (await get(`/api/ipm/locations?date=2030-05-01`, FL_VIEW)).body.locations;
  assert.ok(all.length > 0);
  assert.ok(all.every((l: any) => l.site === null && l.entrance_end === null && l.entrance_source === null));
  const layout = (await get("/api/ipm/layout", FL_VIEW)).body;
  assert.deepEqual(layout.sites, []);
  assert.ok(layout.phases.every((p: any) => p.site_id === null && p.entrance_end === null && p.row_entrances.length === 0));
});
