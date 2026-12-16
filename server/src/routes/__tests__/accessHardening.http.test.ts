// Access hardening (migration 0169) end to end over HTTP:
//   - only the owner grants or removes admin access; nobody becomes an owner
//     except through Transfer ownership, which swaps roles atomically;
//   - admins and members with Invite Users manage members only and can't
//     touch owners/admins, their own role or permissions, or Invite Users;
//   - unknown permission keys are refused on edits and invites; keys the
//     editor may not change survive a save that leaves them out;
//   - after 0169, customers (anon/authenticated) can't touch
//     food_safety_h1_logs and can only SELECT memberships/organizations.
// Real users/invites routers and permission middleware on PGlite, every query
// as service_role. No server, Docker or network.
// Run: node --require tsx/cjs --test src/routes/__tests__/accessHardening.http.test.ts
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
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const OWNER = "aaaaaaaa-0000-4000-8000-00000000000a";
const ADMIN = "aaaaaaaa-0000-4000-8000-00000000000b";
const MANAGER = "aaaaaaaa-0000-4000-8000-00000000000c"; // member + admin:invite_users
const MEMBER = "aaaaaaaa-0000-4000-8000-00000000000d";
const PLAIN = "aaaaaaaa-0000-4000-8000-00000000000e"; // member, no user-management access
const OTHER_OWNER = "aaaaaaaa-0000-4000-8000-00000000000f";

const M = {
  owner: "c0000000-0000-4000-8000-00000000000a",
  admin: "c0000000-0000-4000-8000-00000000000b",
  manager: "c0000000-0000-4000-8000-00000000000c",
  member: "c0000000-0000-4000-8000-00000000000d",
  plain: "c0000000-0000-4000-8000-00000000000e",
  otherOwner: "c0000000-0000-4000-8000-00000000000f"
};

const m0169 = readFileSync(path.resolve(__dirname, "../../../../supabase/migrations/0169_access_hardening.sql"), "utf8");

let db: PGlite;
let server: Server;
let baseUrl: string;

async function resetDatabase() {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table organizations (id uuid primary key, name text not null default '',
      created_at timestamptz default now(), updated_at timestamptz default now());
    insert into organizations (id, name) values ('${ORG}', 'Org'), ('${OTHER_ORG}', 'Other');
    create table memberships (
      id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
      user_id uuid not null unique, role text not null default 'member' check (role in ('owner','admin','member')),
      position text, permissions jsonb not null default '{}',
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    insert into memberships (id, organization_id, user_id, role, permissions) values
      ('${M.owner}', '${ORG}', '${OWNER}', 'owner', '{}'),
      ('${M.admin}', '${ORG}', '${ADMIN}', 'admin', '{}'),
      ('${M.manager}', '${ORG}', '${MANAGER}', 'member', '{"admin:invite_users": true, "yield:view": true}'),
      ('${M.member}', '${ORG}', '${MEMBER}', 'member', '{"yield:view": true, "legacy:thing": true}'),
      ('${M.plain}', '${ORG}', '${PLAIN}', 'member', '{"yield:view": true}'),
      ('${M.otherOwner}', '${OTHER_ORG}', '${OTHER_OWNER}', 'owner', '{}');
    create table food_safety_h1_logs (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
    grant all on table food_safety_h1_logs to anon, authenticated;
    grant all on table memberships to anon, authenticated, service_role;
    grant all on table organizations to anon, authenticated, service_role;
    create table organization_invites (id uuid primary key default gen_random_uuid(), organization_id uuid, email text,
      position text, permissions jsonb, token_hash text, invited_by uuid, expires_at timestamptz,
      accepted_at timestamptz, created_at timestamptz default now());
  `);
  await db.exec(m0169);
  await db.exec(`grant select, insert, update, delete on organization_invites to service_role;`);
}

before(async () => {
  await resetDatabase();
  const client = new Proxy({}, { get: (_t, prop) => (createPgliteSupabase(db, { role: "service_role" }) as unknown as Record<string | symbol, unknown>)[prop] });
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { usersRouter } = require("../users") as typeof import("../users");
  const { invitesRouter } = require("../invites") as typeof import("../invites");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = String(req.headers["x-test-user"] ?? OWNER);
    req.organizationId = String(req.headers["x-test-org"] ?? ORG);
    next();
  });
  app.use("/api", usersRouter);
  app.use("/api", invitesRouter);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server?.close());
beforeEach(resetDatabase);

async function call(method: string, url: string, user: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${url}`, {
    method,
    headers: { "content-type": "application/json", "x-test-user": user },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}
const patch = (membershipId: string, user: string, body: unknown) => call("PATCH", `/api/users/${membershipId}`, user, body);

async function row(membershipId: string) {
  const r = await db.query<{ role: string; permissions: Record<string, unknown> }>(
    `select role, permissions from memberships where id = $1`, [membershipId]);
  return r.rows[0];
}

// ── roles ────────────────────────────────────────────────────────────────────

test("owner makes a member an admin and back", async () => {
  assert.equal((await patch(M.member, OWNER, { role: "admin" })).status, 200);
  assert.equal((await row(M.member)).role, "admin");
  assert.equal((await patch(M.member, OWNER, { role: "member" })).status, 200);
  assert.equal((await row(M.member)).role, "member");
});

test("admins and Invite Users members can't grant admin access", async () => {
  for (const user of [ADMIN, MANAGER]) {
    const r = await patch(M.member, user, { role: "admin" });
    assert.equal(r.status, 403, `user ${user}`);
    assert.equal(r.body.code, "owner_required");
  }
  assert.equal((await row(M.member)).role, "member");
});

test("a member with Invite Users can't promote themselves", async () => {
  const r = await patch(M.manager, MANAGER, { role: "owner" });
  assert.equal(r.status, 400);
  assert.equal((await row(M.manager)).role, "member");
  assert.equal((await patch(M.manager, MANAGER, { role: "admin" })).status, 403);
  assert.equal((await row(M.manager)).role, "member");
});

test("nobody becomes owner through an edit, not even from the owner", async () => {
  const r = await patch(M.admin, OWNER, { role: "owner" });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, "use_ownership_transfer");
  assert.equal((await row(M.admin)).role, "admin");
});

test("the owner can't demote themselves by editing; transfer is the way", async () => {
  const r = await patch(M.owner, OWNER, { role: "admin" });
  assert.equal(r.status, 400);
  assert.equal((await row(M.owner)).role, "owner");
});

test("admins and Invite Users members can't edit or remove an owner or admin", async () => {
  for (const user of [ADMIN, MANAGER]) {
    assert.equal((await patch(M.owner, user, { position: "x" })).status, 403);
    assert.equal((await call("DELETE", `/api/users/${M.owner}`, user)).status, 403);
  }
  assert.equal((await patch(M.admin, MANAGER, { position: "x" })).status, 403);
  assert.equal((await call("DELETE", `/api/users/${M.admin}`, MANAGER)).status, 403);
  // An admin can still manage a member.
  assert.equal((await patch(M.member, ADMIN, { position: "Grower" })).status, 200);
  // ...and the owner can remove an admin.
  assert.equal((await call("DELETE", `/api/users/${M.admin}`, OWNER)).status, 200);
});

test("a member without Invite Users can't use the users API at all", async () => {
  assert.equal((await patch(M.member, PLAIN, { position: "x" })).status, 403);
});

// ── permissions ──────────────────────────────────────────────────────────────

test("unknown keys and non-boolean values are refused", async () => {
  let r = await patch(M.member, OWNER, { permissions: { "yield:view": true, "made:up": true } });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, "unknown_permission");
  r = await patch(M.member, OWNER, { permissions: { "yield:view": "yes" } });
  assert.equal(r.status, 400);
  r = await patch(M.member, OWNER, { permissions: ["yield:view"] });
  assert.equal(r.status, 400);
  assert.deepEqual((await row(M.member)).permissions, { "yield:view": true, "legacy:thing": true });
});

test("saving replaces catalog keys and keeps stored non-catalog keys", async () => {
  const r = await patch(M.member, ADMIN, { permissions: { "pest:view": true } });
  assert.equal(r.status, 200);
  assert.deepEqual((await row(M.member)).permissions, { "pest:view": true, "legacy:thing": true });
});

test("only the owner grants or removes Invite Users; others keep it untouched", async () => {
  // Admin tries to grant it: refused.
  let r = await patch(M.member, ADMIN, { permissions: { "yield:view": true, "admin:invite_users": true } });
  assert.equal(r.status, 403);
  // Admin edits the manager's other keys without sending Invite Users: kept.
  r = await patch(M.manager, ADMIN, { permissions: { "pest:view": true } });
  assert.equal(r.status, 200);
  assert.deepEqual((await row(M.manager)).permissions, { "admin:invite_users": true, "pest:view": true });
  // Admin explicitly removes it: refused.
  r = await patch(M.manager, ADMIN, { permissions: { "admin:invite_users": false } });
  assert.equal(r.status, 403);
  // Owner grants and removes it.
  assert.equal((await patch(M.member, OWNER, { permissions: { "admin:invite_users": true } })).status, 200);
  assert.equal((await row(M.member)).permissions["admin:invite_users"], true);
  assert.equal((await patch(M.member, OWNER, { permissions: {} })).status, 200);
  assert.equal((await row(M.member)).permissions["admin:invite_users"], undefined);
});

test("nobody changes their own permissions", async () => {
  const r = await patch(M.manager, MANAGER, { permissions: { "admin:invite_users": true, "yield:view": true, "pest:edit": true } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "self_change");
  // Re-saving the same set (e.g. while editing your position) is fine.
  assert.equal((await patch(M.manager, MANAGER, { permissions: { "admin:invite_users": true, "yield:view": true }, position: "Lead" })).status, 200);
});

test("another organization's membership is not found", async () => {
  assert.equal((await patch(M.otherOwner, OWNER, { position: "x" })).status, 404);
});

// ── ownership transfer ───────────────────────────────────────────────────────

test("owner transfers ownership: new owner, previous owner becomes admin, one transaction", async () => {
  const r = await call("POST", `/api/users/${M.admin}/transfer-ownership`, OWNER, { confirm: true });
  assert.equal(r.status, 200);
  assert.equal((await row(M.admin)).role, "owner");
  assert.equal((await row(M.owner)).role, "admin");
  const owners = await db.query<{ n: number }>(`select count(*)::int n from memberships where organization_id = $1 and role = 'owner'`, [ORG]);
  assert.equal(owners.rows[0].n, 1);
});

test("transfer needs explicit confirmation", async () => {
  assert.equal((await call("POST", `/api/users/${M.admin}/transfer-ownership`, OWNER, {})).status, 400);
  assert.equal((await row(M.owner)).role, "owner");
});

test("only the owner can transfer, and not to themselves or outside the organization", async () => {
  for (const user of [ADMIN, MANAGER]) {
    assert.equal((await call("POST", `/api/users/${M.member}/transfer-ownership`, user, { confirm: true })).status, 403);
  }
  assert.equal((await call("POST", `/api/users/${M.owner}/transfer-ownership`, OWNER, { confirm: true })).status, 400);
  assert.equal((await call("POST", `/api/users/${M.otherOwner}/transfer-ownership`, OWNER, { confirm: true })).status, 404);
  assert.equal((await row(M.owner)).role, "owner");
  assert.equal((await row(M.otherOwner)).role, "owner");
});

// ── invites ──────────────────────────────────────────────────────────────────

test("invites refuse unknown keys, and only the owner can invite with Invite Users", async () => {
  let r = await call("POST", "/api/invites", OWNER, { email: "new@example.com", permissions: { "made:up": true } });
  assert.equal(r.status, 400);
  r = await call("POST", "/api/invites", ADMIN, { email: "new@example.com", permissions: { "admin:invite_users": true } });
  assert.equal(r.status, 403);
  r = await call("POST", "/api/invites", MANAGER, { email: "new@example.com", permissions: { "admin:invite_users": true } });
  assert.equal(r.status, 403);
  const invites = await db.query<{ n: number }>(`select count(*)::int n from organization_invites`);
  assert.equal(invites.rows[0].n, 0);
});

// ── grants after 0169 ────────────────────────────────────────────────────────

test("0169: customers can't touch h1 logs and can only read memberships and organizations", async () => {
  const priv = async (role: string, table: string, p: string) =>
    (await db.query<{ ok: boolean }>(`select has_table_privilege($1, $2, $3) ok`, [role, `public.${table}`, p])).rows[0].ok;
  for (const role of ["anon", "authenticated"]) {
    for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
      assert.equal(await priv(role, "food_safety_h1_logs", p), false, `${role} ${p} h1_logs`);
    }
    for (const table of ["memberships", "organizations"]) {
      for (const p of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
        assert.equal(await priv(role, table, p), false, `${role} ${p} ${table}`);
      }
    }
  }
  assert.equal(await priv("authenticated", "memberships", "SELECT"), true);
  assert.equal(await priv("authenticated", "organizations", "SELECT"), true);
  assert.equal(await priv("anon", "memberships", "SELECT"), false);
  for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
    assert.equal(await priv("service_role", "food_safety_h1_logs", p), true);
    assert.equal(await priv("service_role", "memberships", p), true);
  }
  const fn = async (role: string) =>
    (await db.query<{ ok: boolean }>(
      `select has_function_privilege($1, 'public.transfer_organization_ownership(uuid, uuid, uuid)', 'EXECUTE') ok`, [role])).rows[0].ok;
  assert.equal(await fn("authenticated"), false);
  assert.equal(await fn("anon"), false);
  assert.equal(await fn("service_role"), true);
});

test("0169 is safe to re-run", async () => {
  await db.exec(m0169);
  await db.exec(m0169);
});
