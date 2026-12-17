// Invite acceptance (migration 0172 + routes/invites.ts) on PGlite.
//
// Accepting requires a signed-in account whose confirmed email matches the
// invite; the server never creates, confirms or changes an auth account; the
// invite is consumed and the membership created together, exactly once. Invite
// links come only from server configuration and never reach logs or account
// metadata.
import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import path from "path";
import crypto from "crypto";
import express from "express";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteSupabase } from "./testHelpers/pgliteSupabase";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const OWNER = "aaaaaaaa-0000-4000-8000-00000000000a";
const NEWBIE = "bbbbbbbb-0000-4000-8000-00000000000b";
const OTHER_MEMBER = "cccccccc-0000-4000-8000-00000000000c";
const STRANGER = "dddddddd-0000-4000-8000-00000000000d";

type FakeUser = { id: string; email: string; email_confirmed_at: string | null };
// Bearer token → the account Supabase Auth would return for it.
const SESSIONS: Record<string, FakeUser> = {
  "jwt-newbie": { id: NEWBIE, email: "newbie@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" },
  "jwt-newbie-shouting": { id: NEWBIE, email: "NewBie@Example.com", email_confirmed_at: "2026-01-01T00:00:00Z" },
  "jwt-unconfirmed": { id: NEWBIE, email: "newbie@example.com", email_confirmed_at: null },
  "jwt-other-member": { id: OTHER_MEMBER, email: "member@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" },
  "jwt-stranger": { id: STRANGER, email: "stranger@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" }
};

const migration = (name: string) => readFileSync(path.resolve(__dirname, "../../../../supabase/migrations", name), "utf8");
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

let db: PGlite;
let server: Server;
let baseUrl: string;

// Everything the route asks Supabase Auth's admin API to do. Acceptance must never.
const adminCalls: string[] = [];
let inviteEmailResult: { data: { user: { id: string } | null }; error: { message: string; code?: string } | null } = {
  data: { user: { id: NEWBIE } },
  error: null
};
const inviteEmailCalls: { email: string; options: { redirectTo?: string; data?: Record<string, unknown> } }[] = [];

const auth = {
  getUser: async (jwt: string) => {
    const user = SESSIONS[jwt];
    return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid JWT" } };
  },
  admin: {
    inviteUserByEmail: async (email: string, options: { redirectTo?: string; data?: Record<string, unknown> }) => {
      inviteEmailCalls.push({ email, options });
      return inviteEmailResult;
    },
    createUser: async () => {
      adminCalls.push("createUser");
      return { data: { user: null }, error: { message: "not allowed in this test" } };
    },
    updateUserById: async () => {
      adminCalls.push("updateUserById");
      return { data: { user: null }, error: { message: "not allowed in this test" } };
    },
    listUsers: async () => {
      adminCalls.push("listUsers");
      return { data: { users: [] }, error: null };
    },
    deleteUser: async () => {
      adminCalls.push("deleteUser");
      return { data: null, error: null };
    }
  }
};

async function resetDatabase() {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    insert into auth.users values
      ('${OWNER}', 'owner@example.com'), ('${NEWBIE}', 'newbie@example.com'),
      ('${OTHER_MEMBER}', 'member@example.com'), ('${STRANGER}', 'stranger@example.com');
    create table organizations (id uuid primary key, name text not null default '');
    insert into organizations values ('${ORG}', 'Northfield'), ('${OTHER_ORG}', 'Harbor Demo');
    create table memberships (
      id uuid primary key default gen_random_uuid(),
      organization_id uuid not null references organizations(id) on delete cascade,
      user_id uuid not null references auth.users(id) on delete cascade unique,
      role text not null default 'member', position text, permissions jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now()
    );
    insert into memberships (organization_id, user_id, role) values
      ('${ORG}', '${OWNER}', 'owner'), ('${OTHER_ORG}', '${OTHER_MEMBER}', 'member');
    create function public.is_org_member(org uuid) returns boolean language sql as $$ select false $$;
    grant select, insert, update, delete on organizations, memberships to service_role;
  `);
  await db.exec(migration("0042_organization_invites.sql"));
  await db.exec(migration("0172_invite_acceptance.sql"));
}

async function addInvite(email: string, token: string, opts: { expired?: boolean; org?: string } = {}) {
  await db.query(
    `insert into organization_invites (organization_id, email, token_hash, position, permissions, invited_by, expires_at)
     values ($1, $2, $3, 'Grower', '{"yield:view": true}', $4, now() + ($5 || ' days')::interval)`,
    [opts.org ?? ORG, email, sha256(token), OWNER, opts.expired ? "-1" : "7"]
  );
}

before(async () => {
  await resetDatabase();
  const client = new Proxy({}, {
    get: (_t, prop) => (prop === "auth" ? auth : (createPgliteSupabase(db, { role: "service_role" }) as unknown as Record<string | symbol, unknown>)[prop])
  });
  const id = require.resolve("../../config/supabase");
  require.cache[id] = { id, filename: id, loaded: true, exports: { supabase: client } } as unknown as NodeJS.Module;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { invitesPublicRouter, invitesRouter } = require("../invites") as typeof import("../invites");
  /* eslint-enable @typescript-eslint/no-var-requires */
  const app = express();
  app.use(express.json());
  app.use("/api", invitesPublicRouter);
  app.use((req, _res, next) => {
    req.userId = OWNER;
    req.organizationId = ORG;
    next();
  });
  app.use("/api", invitesRouter);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server?.close());

const savedEnv = { ...process.env };
beforeEach(async () => {
  await resetDatabase();
  adminCalls.length = 0;
  inviteEmailCalls.length = 0;
  inviteEmailResult = { data: { user: { id: NEWBIE } }, error: null };
});
afterEach(() => {
  for (const key of ["APP_URL", "SUPABASE_INVITE_REDIRECT_TO", "NODE_ENV", "RAILWAY_ENVIRONMENT_NAME", "CORS_ORIGINS"]) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

async function accept(token: string, jwt?: string, extra: Record<string, unknown> = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (jwt) headers.authorization = `Bearer ${jwt}`;
  const res = await fetch(`${baseUrl}/api/invites/accept`, { method: "POST", headers, body: JSON.stringify({ token, ...extra }) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

async function inviteRow(token: string) {
  const { rows } = await db.query<{ accepted_at: string | null; accepted_by: string | null }>(
    `select accepted_at, accepted_by from organization_invites where token_hash = $1`, [sha256(token)]
  );
  return rows[0];
}

async function membershipOf(userId: string) {
  const { rows } = await db.query<{ organization_id: string; role: string; position: string | null; permissions: unknown }>(
    `select organization_id, role, position, permissions from memberships where user_id = $1`, [userId]
  );
  return rows[0];
}

test("accepting without signing in is refused, and the old password-in-body request changes nothing", async () => {
  await addInvite("newbie@example.com", "tok-1");
  const r = await accept("tok-1", undefined, { password: "attacker-chosen-1", name: "X" });
  assert.equal(r.status, 401);
  assert.equal(r.body.code, "sign_in_required");
  assert.equal((await inviteRow("tok-1")).accepted_at, null);
  assert.equal(await membershipOf(NEWBIE), undefined);
  assert.deepEqual(adminCalls, []);
});

test("an invalid session is refused", async () => {
  await addInvite("newbie@example.com", "tok-1");
  const r = await accept("tok-1", "jwt-forged");
  assert.equal(r.status, 401);
  assert.equal((await inviteRow("tok-1")).accepted_at, null);
});

test("an account whose email is not confirmed cannot accept", async () => {
  await addInvite("newbie@example.com", "tok-1");
  const r = await accept("tok-1", "jwt-unconfirmed");
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "email_not_confirmed");
  assert.equal((await inviteRow("tok-1")).accepted_at, null);
});

test("a signed-in account with a different email cannot use someone else's invite", async () => {
  await addInvite("newbie@example.com", "tok-1");
  const r = await accept("tok-1", "jwt-stranger");
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "invite_email_mismatch");
  assert.equal((await inviteRow("tok-1")).accepted_at, null);
  assert.equal(await membershipOf(STRANGER), undefined);
});

test("the invited account accepts: membership and consumption happen together, no auth account is touched", async () => {
  await addInvite("newbie@example.com", "tok-1");
  const r = await accept("tok-1", "jwt-newbie", { password: "ignored-password" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const m = await membershipOf(NEWBIE);
  assert.equal(m.organization_id, ORG);
  assert.equal(m.role, "member");
  assert.equal(m.position, "Grower");
  assert.deepEqual(m.permissions, { "yield:view": true });
  const inv = await inviteRow("tok-1");
  assert.ok(inv.accepted_at);
  assert.equal(inv.accepted_by, NEWBIE);
  assert.deepEqual(adminCalls, []);
});

test("email matching ignores case", async () => {
  await addInvite("newbie@example.com", "tok-1");
  assert.equal((await accept("tok-1", "jwt-newbie-shouting")).status, 201);
});

test("an accepted invite cannot be replayed", async () => {
  await addInvite("newbie@example.com", "tok-1");
  assert.equal((await accept("tok-1", "jwt-newbie")).status, 201);
  const again = await accept("tok-1", "jwt-newbie");
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "invite_already_accepted");
});

test("concurrent acceptances of one invite: exactly one succeeds", async () => {
  await addInvite("newbie@example.com", "tok-1");
  const results = await Promise.all([accept("tok-1", "jwt-newbie"), accept("tok-1", "jwt-newbie"), accept("tok-1", "jwt-newbie")]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409]);
  const { rows } = await db.query<{ n: number }>(`select count(*)::int n from memberships where user_id = $1`, [NEWBIE]);
  assert.equal(rows[0].n, 1);
});

test("an existing member of another organization cannot accept, and nothing changes", async () => {
  await addInvite("member@example.com", "tok-2");
  const r = await accept("tok-2", "jwt-other-member");
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "already_member");
  assert.equal((await inviteRow("tok-2")).accepted_at, null, "invite is not consumed");
  assert.equal((await membershipOf(OTHER_MEMBER)).organization_id, OTHER_ORG);
  assert.deepEqual(adminCalls, []);
});

test("expired and unknown invites are refused", async () => {
  await addInvite("newbie@example.com", "tok-old", { expired: true });
  assert.equal((await accept("tok-old", "jwt-newbie")).status, 410);
  assert.equal((await accept("tok-unknown", "jwt-newbie")).status, 404);
  assert.equal(await membershipOf(NEWBIE), undefined);
});

test("only the server role may call accept_organization_invite", async () => {
  for (const role of ["anon", "authenticated"]) {
    const { rows } = await db.query<{ ok: boolean }>(
      `select has_function_privilege($1, 'public.accept_organization_invite(text, uuid, text)', 'EXECUTE') ok`, [role]
    );
    assert.equal(rows[0].ok, false, role);
  }
  const { rows } = await db.query<{ ok: boolean }>(
    `select has_function_privilege('service_role', 'public.accept_organization_invite(text, uuid, text)', 'EXECUTE') ok`
  );
  assert.equal(rows[0].ok, true);
});

async function captureLogs<T>(fn: () => Promise<T>): Promise<{ result: T; logged: string }> {
  const lines: string[] = [];
  const original = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  const grab = (...args: unknown[]) => lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  console.log = grab; console.warn = grab; console.error = grab; console.info = grab;
  try {
    return { result: await fn(), logged: lines.join("\n") };
  } finally {
    Object.assign(console, original);
  }
}

async function createInvite(email: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${baseUrl}/api/invites`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ email })
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

test("creating an invite: link uses APP_URL (never the request's Origin), and the token is not logged or put in account metadata", async () => {
  process.env.APP_URL = "https://app.example.com";
  const { result, logged } = await captureLogs(() => createInvite("newbie@example.com", { origin: "https://evil.example" }));
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const url = String(result.body.inviteUrl);
  assert.ok(url.startsWith("https://app.example.com/invite/accept?token="), url);
  const token = new URL(url).searchParams.get("token") as string;
  assert.ok(token.length >= 32);
  assert.ok(!logged.includes(token), "token must not be logged");
  assert.ok(!logged.includes("evil.example"));
  assert.equal(inviteEmailCalls.length, 1);
  assert.ok(String(inviteEmailCalls[0].options.redirectTo).startsWith("https://app.example.com/"));
  assert.ok(!JSON.stringify(inviteEmailCalls[0].options.data).includes(token), "token must not be stored in account metadata");
  assert.equal(result.body.emailSent, true);
});

test("in production, invites are refused until APP_URL is configured", async () => {
  delete process.env.APP_URL;
  delete process.env.SUPABASE_INVITE_REDIRECT_TO;
  process.env.NODE_ENV = "production";
  const r = await createInvite("newbie@example.com", { origin: "https://evil.example" });
  assert.equal(r.status, 503);
  assert.equal(inviteEmailCalls.length, 0);
  const { rows } = await db.query<{ n: number }>(`select count(*)::int n from organization_invites`);
  assert.equal(rows[0].n, 0);
});

test("an address that already has an account still gets an invite (no email); they accept by signing in", async () => {
  process.env.APP_URL = "https://app.example.com";
  inviteEmailResult = { data: { user: null }, error: { message: "A user with this email address has already been registered", code: "email_exists" } };
  const r = await createInvite("stranger@example.com");
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.emailSent, false);
  const token = new URL(String(r.body.inviteUrl)).searchParams.get("token") as string;
  const accepted = await accept(token, "jwt-stranger");
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  assert.equal((await membershipOf(STRANGER)).organization_id, ORG);
  assert.deepEqual(adminCalls, []);
});

test("inviteAppBaseUrl trusts only server configuration", async () => {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { inviteAppBaseUrl } = require("../invites") as typeof import("../invites");
  /* eslint-enable @typescript-eslint/no-var-requires */
  assert.equal(inviteAppBaseUrl({ NODE_ENV: "production" } as NodeJS.ProcessEnv), null);
  assert.equal(inviteAppBaseUrl({ RAILWAY_ENVIRONMENT_NAME: "production" } as NodeJS.ProcessEnv), null);
  assert.equal(inviteAppBaseUrl({ NODE_ENV: "production", APP_URL: "https://app.example.com/some/path" } as NodeJS.ProcessEnv), "https://app.example.com");
  assert.equal(inviteAppBaseUrl({ NODE_ENV: "production", APP_URL: "javascript:alert(1)" } as NodeJS.ProcessEnv), null);
});
