// Automated tests refuse to reach production. No network is used: global
// fetch is replaced by a spy that records and throws, so even a leak would
// be caught here rather than sent.
// Run: node --require tsx/cjs --test src/config/__tests__/testDatabaseGuard.test.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  createGuardedFetch,
  isAutomatedTestRun,
  refusalReason,
  TestDatabaseRefusedError
} from "../testDatabaseGuard";

const PROD = "https://revkaepkvgfeumtykibq.supabase.co";
const ISOLATED = "https://isolatedtestref.supabase.co";

const realFetch = globalThis.fetch;
const leaked: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  leaked.push(String(input instanceof Request ? input.url : input));
  throw new Error("network disabled in this test");
}) as typeof fetch;
after(() => {
  globalThis.fetch = realFetch;
});

test("this file itself runs as an automated test", () => {
  assert.equal(isAutomatedTestRun(), true);
  assert.equal(isAutomatedTestRun({}, ["node", "src/index.ts"]), false);
  assert.equal(isAutomatedTestRun({}, ["node", "C:\\repo\\server\\src\\routes\\__tests__\\x.ts"]), true);
  assert.equal(isAutomatedTestRun({}, ["node", "foo.test.ts"]), true);
  assert.equal(isAutomatedTestRun({ VITEST: "true" }, ["node", "x"]), true);
});

test("production is refused even when declared as the test project; only local or the declared isolated project pass", () => {
  assert.match(refusalReason(`${PROD}/rest/v1/organizations`, {})!, /production/);
  assert.match(refusalReason(`${PROD}/rest/v1/x`, { GROWLINK_TEST_SUPABASE_URL: PROD })!, /production/);
  assert.match(refusalReason(`${ISOLATED}/rest/v1/x`, {})!, /not a local database/);
  assert.equal(refusalReason(`${ISOLATED}/rest/v1/x`, { GROWLINK_TEST_SUPABASE_URL: ISOLATED }), null);
  assert.equal(refusalReason("http://127.0.0.1:54321/rest/v1/x", {}), null);
  assert.equal(refusalReason("http://localhost:54321/auth/v1/user", {}), null);
  assert.match(refusalReason("https://docklink-other.supabase.co/rest/v1/x", {})!, /not a local database/);
});

test("guarded fetch never calls through for a refused host, and passes through outside tests", async () => {
  const calls: string[] = [];
  const base = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response("{}");
  }) as typeof fetch;

  const inTest = createGuardedFetch("db", base, { NODE_TEST_CONTEXT: "child-v8" }, ["node", "x.test.ts"]);
  await assert.rejects(inTest(`${PROD}/rest/v1/organizations`), TestDatabaseRefusedError);
  await assert.rejects(inTest(new URL(`${PROD}/auth/v1/admin/users`)), TestDatabaseRefusedError);
  await assert.rejects(inTest(new Request(`${PROD}/rest/v1/x`, { method: "DELETE" })), TestDatabaseRefusedError);
  assert.deepEqual(calls, []);
  await inTest("http://127.0.0.1:54321/rest/v1/x");
  assert.deepEqual(calls, ["http://127.0.0.1:54321/rest/v1/x"]);

  const server = createGuardedFetch("db", base, {}, ["node", "dist/index.js"]);
  await server(`${PROD}/rest/v1/organizations`);
  assert.equal(calls.length, 2);
});

test("the real server clients, pointed at production with server/.env-style settings, send nothing", async () => {
  process.env.SUPABASE_URL = PROD;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-not-a-real-key";
  process.env.DOCKLINK_SUPABASE_URL = "https://docklinkref.supabase.co";
  process.env.DOCKLINK_SUPABASE_SERVICE_ROLE_KEY = "test-not-a-real-key";
  delete process.env.GROWLINK_TEST_SUPABASE_URL;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { supabase } = require("../supabase") as typeof import("../supabase");
  const { docklinkSupabase } = require("../docklink") as typeof import("../docklink");
  /* eslint-enable @typescript-eslint/no-var-requires */

  const read = await supabase.from("organizations").select("id").limit(1);
  assert.match(read.error?.message ?? "", /Refusing to connect to the GrowLink database/);
  const write = await supabase.from("organizations").insert({ id: "00000000-0000-0000-0000-000000000000" });
  assert.match(write.error?.message ?? "", /Refusing/);
  const rpc = await supabase.rpc("anything", {});
  assert.match(rpc.error?.message ?? "", /Refusing/);
  const admin = await supabase.auth.admin.createUser({ email: "x@growlink.test" });
  assert.ok(admin.error, "auth admin call must fail");
  const dock = await docklinkSupabase!.from("anything").select("*");
  assert.match(dock.error?.message ?? "", /Refusing to connect to the DockLink database/);

  assert.deepEqual(leaked, [], "no request may reach the network layer");
});

test("read-only mode (dry runs): reads are sent, every write and RPC is refused before sending", async () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createClient } = require("@supabase/supabase-js") as typeof import("@supabase/supabase-js");
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { ReadOnlyDatabaseError } = require("../testDatabaseGuard") as typeof import("../testDatabaseGuard");
  const sent: string[] = [];
  const spy = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(`${(init?.method ?? "GET").toUpperCase()} ${String(input instanceof Request ? input.url : input).replace("http://127.0.0.1:54321", "")}`);
    return new Response("[]", { status: 200, headers: { "content-type": "application/json", "content-range": "0-0/0" } });
  }) as typeof fetch;
  const env = { GROWLINK_DB_READ_ONLY: "1" };
  const guarded = createGuardedFetch("db", spy, env, ["node", "dist/scripts/dailyYieldRetention.js"]);

  await assert.rejects(guarded("http://127.0.0.1:54321/rest/v1/x", { method: "POST" }), ReadOnlyDatabaseError);
  await assert.rejects(guarded(new Request("http://127.0.0.1:54321/rest/v1/x", { method: "DELETE" })), ReadOnlyDatabaseError);
  assert.deepEqual(sent, []);

  const db = createClient("http://127.0.0.1:54321", "test-not-a-real-key", { global: { fetch: guarded } });
  assert.equal((await db.from("daily_yield_samples").select("id").eq("organization_id", "o")).error, null);
  assert.equal((await db.from("daily_yield_samples").select("id", { count: "exact", head: true })).error, null);
  for (const write of [
    db.from("daily_yield_samples").insert({ id: "x" }),
    db.from("daily_yield_samples").update({ percent_full: 1 }).eq("id", "x"),
    db.from("daily_yield_samples").delete().eq("id", "x"),
    db.from("daily_yield_projection_snapshots").upsert({ id: "x" }),
    db.rpc("daily_yield_finalize_week", { p_organization_id: "o", p_week_start: "2026-11-23", p_payload: {} })
  ]) {
    assert.match((await write).error?.message ?? "", /read-only/);
  }
  assert.deepEqual((sent as string[]).map((line) => line.split("?")[0]), ["GET /rest/v1/daily_yield_samples", "HEAD /rest/v1/daily_yield_samples"]);

  // Without the flag, writes go through as before.
  const normal = createGuardedFetch("db", spy, {}, ["node", "dist/index.js"]);
  await normal("http://127.0.0.1:54321/rest/v1/x", { method: "POST" });
  assert.equal((sent as string[]).at(-1), "POST /rest/v1/x");
  assert.deepEqual(leaked, []);
});
