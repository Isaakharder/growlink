// Map posts over HTTP (migration 0166), on PGlite as service_role with 0155
// and 0166 applied verbatim. Posts are placed between horizontal rows and
// between vertical rows, survive a reload, stay put relative to their phase
// when the phase moves, and never touch Greenhouse Setup rows, assignments,
// map rows or row numbers. Before 0166 the map still loads and saves, and a
// save with posts is refused rather than dropping them.
// Run: node --require tsx/cjs --test src/routes/__tests__/greenhouseMapPosts.http.test.ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { readFileSync } from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const OWNER = "aaaaaaaa-0000-4000-8000-00000000000a";
const HORIZONTAL = "d0000000-0000-4000-8000-000000000001"; // rows run east-west, stacked north to south
const VERTICAL = "d0000000-0000-4000-8000-000000000002"; // rows run north-south, stacked west to east
const VARIETY = "b0000000-0000-4000-8000-000000000001";

const migration = (name: string) => readFileSync(path.resolve(__dirname, "../../../../supabase/migrations", name), "utf8");

let db: PGlite;
let server: Server;
let baseUrl: string;

async function resetDatabase({ with0166 = true } = {}) {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table organizations (id uuid primary key, name text not null default '');
    insert into organizations (id) values ('${ORG}'), ('${OTHER}');
    create table memberships (user_id uuid, organization_id uuid, role text, permissions jsonb);
    insert into memberships values ('${OWNER}', '${ORG}', 'owner', '{}');
    create table varieties (id uuid primary key, name text not null, organization_id uuid not null);
    insert into varieties values ('${VARIETY}', 'Mathieu', '${ORG}');
    create table greenhouse_groups (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      type text not null, name text not null, status text not null default 'active', created_at timestamptz default now(), updated_at timestamptz default now());
    create table greenhouse_rows (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      group_id uuid not null references greenhouse_groups(id) on delete cascade, row_number int not null,
      slab_count int not null default 0, plants_per_slab int not null default 0, stems_per_plant numeric not null default 1,
      width_meters numeric, length_meters numeric, unique (group_id, row_number));
    create table greenhouse_variety_assignments (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      group_id uuid not null, variety_id uuid not null, start_row int not null, end_row int not null, assignment_pattern text);
    insert into greenhouse_groups (id, organization_id, type, name, created_at) values
      ('${HORIZONTAL}', '${ORG}', 'phase', 'Phase 1', now()), ('${VERTICAL}', '${ORG}', 'phase', 'Phase 2', now() + interval '1 second');
    insert into greenhouse_rows (organization_id, group_id, row_number, slab_count, plants_per_slab, width_meters, length_meters)
      select '${ORG}', g, n, 106, 3, 1.61, 58.52 from (values ('${HORIZONTAL}'::uuid), ('${VERTICAL}'::uuid)) v(g), generate_series(1, 4) n;
    insert into greenhouse_variety_assignments (organization_id, group_id, variety_id, start_row, end_row, assignment_pattern)
      values ('${ORG}', '${HORIZONTAL}', '${VARIETY}', 1, 4, 'all');
  `);
  await db.exec(migration("0155_greenhouse_maps.sql"));
  if (with0166) await db.exec(migration("0166_greenhouse_map_posts.sql"));
  // The server's role in Supabase: table access only as granted to service_role.
  await db.exec(`grant select, insert, update, delete on organizations, memberships, varieties, greenhouse_groups, greenhouse_rows, greenhouse_variety_assignments to service_role;`);
}

before(async () => {
  await resetDatabase();
  const client = new Proxy({}, { get: (_t, prop) => (createPgliteSupabase(db, { role: "service_role" }) as unknown as Record<string | symbol, unknown>)[prop] });
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { greenhouseMapRouter } = require("../greenhouseMap") as typeof import("../greenhouseMap");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use((req, _res, next) => {
    req.userId = OWNER;
    req.organizationId = String(req.headers["x-test-org"] ?? ORG);
    next();
  });
  app.use("/api", greenhouseMapRouter);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server?.close());
beforeEach(async () => {
  await resetDatabase();
});

async function call(method: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api/greenhouse-map`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
}

// Phase 1: 4 horizontal rows, 5 ft wide and 100 ft long, 3 ft walkways between them (rows at y 0, 8, 16, 24).
// Phase 2: 4 vertical rows, 5 ft wide and 60 ft long, 4 ft walkways between them (rows at x 0, 9, 18, 27).
const horizontalRows = [0, 1, 2, 3].map((i) => ({ row_number: i + 1, x_ft: 0, y_ft: i * 8, width_ft: 5, length_ft: 100, orientation: "horizontal" }));
const verticalRows = [0, 1, 2, 3].map((i) => ({ row_number: i + 1, x_ft: i * 9, y_ft: 0, width_ft: 5, length_ft: 60, orientation: "vertical" }));
function mapWith(posts: { h?: unknown[]; v?: unknown[] }, phase1At = { x: 10, y: 10 }) {
  return {
    name: "Greenhouse",
    east_west_feet: 300,
    north_south_feet: 200,
    phases: [
      { group_id: HORIZONTAL, x_feet_from_west: phase1At.x, y_feet_from_north: phase1At.y, east_west_feet: 100, north_south_feet: 32, sort_order: 1, rows: horizontalRows, posts: posts.h ?? [] },
      { group_id: VERTICAL, x_feet_from_west: 150, y_feet_from_north: 10, east_west_feet: 32, north_south_feet: 60, sort_order: 2, rows: verticalRows, posts: posts.v ?? [] }
    ]
  };
}
const snapshot = async () =>
  (
    await db.query<{ f: string }>(
      `select md5(coalesce(string_agg(x, '|' order by x), '')) f from (
         select concat_ws(',', group_id, row_number, slab_count, plants_per_slab, width_meters, length_meters) x from greenhouse_rows
         union all select concat_ws(',', group_id, variety_id, start_row, end_row) from greenhouse_variety_assignments) t`
    )
  ).rows[0].f;
const mapRows = async () =>
  (await db.query<{ k: string }>(`select concat_ws(',', group_id, row_number, x_ft, y_ft, width_ft, length_ft, orientation) k from greenhouse_map_rows order by 1`)).rows.map((r) => r.k);
const postsOf = (map: any, groupId: string) => map.phases.find((p: any) => p.group_id === groupId).posts.map(({ x_ft, y_ft, label }: any) => ({ x_ft, y_ft, label }));

test("posts between horizontal rows and between vertical rows are saved relative to their phase and come back on reload", async () => {
  const first = await call("PUT", { map: mapWith({}), expected_updated_at: null });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const setupBefore = await snapshot();
  const rowsBefore = await mapRows();

  // Walkway between Phase 1 rows 1 and 2 is y 5-8; between Phase 2 rows 2 and 3 is x 14-18.
  const saved = await call("PUT", {
    map: mapWith({ h: [{ x_ft: 50, y_ft: 6.5, label: "  Post A12  " }, { x_ft: 25, y_ft: 21.5, label: "" }], v: [{ x_ft: 16, y_ft: 30, label: null }] }),
    expected_updated_at: first.body.map.updated_at
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));

  const reloaded = await call("GET");
  assert.equal(reloaded.body.posts_available, true);
  assert.deepEqual(postsOf(reloaded.body.map, HORIZONTAL), [{ x_ft: 50, y_ft: 6.5, label: "Post A12" }, { x_ft: 25, y_ft: 21.5, label: null }]);
  assert.deepEqual(postsOf(reloaded.body.map, VERTICAL), [{ x_ft: 16, y_ft: 30, label: null }]);
  for (const p of reloaded.body.map.phases) for (const t of p.posts) assert.match(t.id, /^[0-9a-f-]{36}$/);

  // Posts are not rows: the map's rows, Greenhouse Setup and assignments are exactly as before.
  assert.deepEqual(await mapRows(), rowsBefore);
  assert.equal(await snapshot(), setupBefore);
  assert.equal(reloaded.body.setup.rows.length, 8);
  assert.deepEqual(reloaded.body.map.phases.map((p: any) => p.rows.map((r: any) => r.row_number)), [[1, 2, 3, 4], [1, 2, 3, 4]]);
});

test("moving a phase keeps its posts in place relative to the phase", async () => {
  const first = await call("PUT", { map: mapWith({ h: [{ x_ft: 50, y_ft: 6.5, label: "A" }] }), expected_updated_at: null });
  assert.equal(first.status, 200);
  const moved = structuredClone(first.body.map);
  const phase1 = moved.phases.find((p: any) => p.group_id === HORIZONTAL);
  phase1.x_feet_from_west = 120;
  phase1.y_feet_from_north = 150;
  const saved = await call("PUT", { map: moved, expected_updated_at: first.body.map.updated_at });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const after = saved.body.map.phases.find((p: any) => p.group_id === HORIZONTAL);
  assert.deepEqual([after.x_feet_from_west, after.y_feet_from_north], [120, 150]);
  assert.deepEqual(postsOf(saved.body.map, HORIZONTAL), [{ x_ft: 50, y_ft: 6.5, label: "A" }]);
  // On the land the post moved with the phase: 120 + 50, 150 + 6.5.
  assert.deepEqual([after.x_feet_from_west + after.posts[0].x_ft, after.y_feet_from_north + after.posts[0].y_ft], [170, 156.5]);
});

test("removing a post or the phase removes its posts; an unchanged save keeps them", async () => {
  const first = await call("PUT", { map: mapWith({ h: [{ x_ft: 1, y_ft: 6 }], v: [{ x_ft: 16, y_ft: 1 }] }), expected_updated_at: null });
  const again = await call("PUT", { map: first.body.map, expected_updated_at: first.body.map.updated_at });
  assert.equal((await db.query(`select 1 from greenhouse_map_posts`)).rows.length, 2);
  const without = structuredClone(again.body.map);
  without.phases = without.phases.filter((p: any) => p.group_id !== VERTICAL);
  without.phases[0].posts = [];
  const saved = await call("PUT", { map: without, expected_updated_at: again.body.map.updated_at });
  assert.equal(saved.status, 200);
  assert.equal((await db.query(`select 1 from greenhouse_map_posts`)).rows.length, 0);
});

test("a map with more than 2,000 posts saves and reloads every post; over 10,000 is refused", async () => {
  // A dense structural grid: 1,717 posts in Phase 1 and 527 in Phase 2 (2,244), so the reload also
  // has to page past the 1,000-row API limit.
  const grid = (w: number, h: number, dx: number, dy: number) => {
    const out: Array<{ x_ft: number; y_ft: number; label: null }> = [];
    for (let x = 0; x <= w; x += dx) for (let y = 0; y <= h; y += dy) out.push({ x_ft: x, y_ft: y, label: null });
    return out;
  };
  const h = grid(100, 32, 1, 2);
  const v = grid(32, 60, 2, 2);
  assert.equal(h.length + v.length, 2244);
  const saved = await call("PUT", { map: mapWith({ h, v }), expected_updated_at: null });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const reloaded = await call("GET");
  const key = (p: any) => `${p.x_ft},${p.y_ft}`;
  assert.deepEqual(postsOf(reloaded.body.map, HORIZONTAL).map(key).sort(), h.map(key).sort());
  assert.deepEqual(postsOf(reloaded.body.map, VERTICAL).map(key).sort(), v.map(key).sort());

  const tooMany = await call("PUT", { map: mapWith({ h: grid(100, 32, 0.5, 0.5).slice(0, 10001) }), expected_updated_at: reloaded.body.map.updated_at });
  assert.equal(tooMany.status, 400);
  assert.match(JSON.stringify(tooMany.body), /at most 10000 posts/);
  assert.equal((await db.query<{ n: number }>("select count(*)::int n from greenhouse_map_posts")).rows[0].n, 2244);
});

test("a post outside its phase, a long label or a bad position is refused and nothing is saved", async () => {
  const first = await call("PUT", { map: mapWith({ h: [{ x_ft: 2, y_ft: 6 }] }), expected_updated_at: null });
  for (const [post, problem] of [
    [{ x_ft: 101, y_ft: 6 }, /1 post in Phase 1 falls outside the phase/],
    [{ x_ft: -1, y_ft: 6 }, /needs a position of 0 ft or more/],
    [{ x_ft: 2, y_ft: 6, label: "x".repeat(41) }, /longer than 40 characters/],
    [{ x_ft: 2, y_ft: 6, label: 7 }, /must be text/]
  ] as const) {
    const res = await call("PUT", { map: mapWith({ h: [post] }), expected_updated_at: first.body.map.updated_at });
    assert.equal(res.status, 400, JSON.stringify(post));
    assert.ok(res.body.problems.some((p: string) => problem.test(p)), JSON.stringify(res.body));
  }
  const reloaded = await call("GET");
  assert.deepEqual(postsOf(reloaded.body.map, HORIZONTAL), [{ x_ft: 2, y_ft: 6, label: null }]);
});

test("the database keeps posts private to the server and to the map's organization", async () => {
  const privileges = await db.query<{ r: string; ok: boolean }>(
    `select r, has_table_privilege(r, 'public.greenhouse_map_posts', 'select') ok from unnest(array['anon', 'authenticated', 'service_role']) r`
  );
  assert.deepEqual(Object.fromEntries(privileges.rows.map((x) => [x.r, x.ok])), { anon: false, authenticated: false, service_role: true });
  const first = await call("PUT", { map: mapWith({}), expected_updated_at: null });
  const mapId = first.body.map.id;
  await assert.rejects(db.exec(`insert into greenhouse_map_posts (map_id, organization_id, group_id, x_ft, y_ft) values ('${mapId}', '${OTHER}', '${HORIZONTAL}', 1, 1)`));
});

test("before 0166: the map loads and saves as before, and a save with posts is refused with nothing saved", async () => {
  await resetDatabase({ with0166: false });
  const first = await call("PUT", { map: mapWith({}), expected_updated_at: null });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const loaded = await call("GET");
  assert.equal(loaded.body.posts_available, false);
  assert.deepEqual(loaded.body.map.phases.map((p: any) => p.posts), [[], []]);
  const refused = await call("PUT", { map: mapWith({ h: [{ x_ft: 50, y_ft: 6.5 }] }), expected_updated_at: loaded.body.map.updated_at });
  assert.equal(refused.status, 409);
  assert.match(refused.body.message, /0166/);
  assert.equal((await call("GET")).body.map.updated_at, loaded.body.map.updated_at);
});
