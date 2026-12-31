// Regulatory eligibility (0185) under real concurrency: two PostgreSQL
// sessions at once, on a throwaway local cluster (testHelpers/localPostgres).
// In each case one session holds a change open, the other's write is shown to
// wait for it (pg_stat_activity), and the result is checked once the first
// commits. Both sessions run as service_role, as the server's queries do.
// Skipped unless GROWLINK_TEST_PG_BIN is set, for example:
//   GROWLINK_TEST_PG_BIN="C:/Program Files/PostgreSQL/18/bin" node --require tsx/cjs --test src/routes/__tests__/pestRegulatoryEligibility.concurrency.pg.test.ts
// Every product, company, chemical and number here is fictional.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { readFileSync } from "fs";
import path from "path";
import { LocalPostgres, type PsqlSession } from "./testHelpers/localPostgres";

const pg = LocalPostgres.fromEnv();
const skip = pg ? false : "GROWLINK_TEST_PG_BIN isn't set";

const ORG = "22222222-2222-4222-8222-222222222222";
const OWNER = "bbbbbbbb-0000-4000-8000-000000000001";
const STAFF = "aaaaaaaa-0000-4000-8000-000000000004";

const repo = (...p: string[]) => path.resolve(__dirname, "../../../..", ...p);
const migration = (name: string) => readFileSync(repo("supabase/migrations", name), "utf8");

/** The same schema the PGlite regulatory test builds, on real PostgreSQL. */
export function regulatorySchema(): [string, string][] {
  const m0173 = migration("0173_database_access_lockdown.sql");
  const a = m0173.indexOf("create or replace function public.prevent_history_truncate()");
  const m0177 = migration("0177_ipm_foundation.sql");
  const parts: [string, string][] = [["preamble", `
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test'), ('${STAFF}', 'staff@example.test');
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb, version text, unique (bucket_id, name));
    create table organizations (id uuid primary key, name text not null, created_at timestamptz not null default now(), updated_at timestamptz default now());
    insert into organizations (id, name) values ('${ORG}', 'Valley Growers');
    create table memberships (id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
      user_id uuid not null unique, role text not null check (role in ('owner','admin','member')), position text, permissions jsonb not null default '{}',
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    insert into memberships (organization_id, user_id, role) values ('${ORG}', '${OWNER}', 'owner');
    create function public.is_org_member(org uuid) returns boolean language sql as $$ select true $$;
    create table food_safety_cleaning_locations (id uuid primary key default gen_random_uuid(), organization_id uuid not null, name text, created_at timestamptz default now());
    create table food_safety_cleaning_tasks (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
    create table food_safety_cleaning_checklists (id uuid primary key default gen_random_uuid(), organization_id uuid not null, created_at timestamptz default now());
    create table food_safety_cleaning_reports (id uuid primary key default gen_random_uuid(), organization_id uuid not null, completed_at timestamptz not null);
    create table food_safety_h1_logs (id uuid primary key default gen_random_uuid(), organization_id uuid not null, pest_job_id uuid, created_at timestamptz default now());
    create table organization_invites (id uuid primary key default gen_random_uuid(), organization_id uuid, email text, position text, permissions jsonb,
      token_hash text, invited_by uuid, expires_at timestamptz, accepted_at timestamptz, created_at timestamptz default now());
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    grant all on all tables in schema public to anon, authenticated, service_role;`]];
  for (const n of ["0028_pest_sprayers.sql", "0029_pest_chemicals.sql", "0030_pest_chemicals_update.sql", "0031_pest_sprayers_speed_range.sql",
    "0032_pest_control_todos.sql", "0033_pest_todos_progress.sql", "0034_pest_control_records.sql", "0039_pest_sprayer_calibrations.sql",
    "0048_pest_todos_application_date.sql", "0126_pest_bogaerts_schema.sql", "0158_pest_job_mixes.sql", "0159_pest_job_mixes_tighten_grants.sql",
    "0169_access_hardening.sql", "0170_platform_features.sql", "0171_pest_data_hardening.sql"]) parts.push([n, migration(n)]);
  parts.push(["grants", "grant all on table pest_chemicals to service_role;"]);
  parts.push(["truncate guard", m0173.slice(a, m0173.indexOf("$$;", a) + 3)]);
  parts.push(["settings", m0177.slice(m0177.indexOf("-- ── settings ──"), m0177.indexOf("create table if not exists public.user_display_preferences")) + `
    alter table public.organization_settings enable row level security;
    alter table public.organization_settings_events enable row level security;
    revoke all on table public.organization_settings, public.organization_settings_events from anon, authenticated, public, service_role;
    grant select, insert, update, delete on table public.organization_settings to service_role;
    grant select, insert on table public.organization_settings_events to service_role;`]);
  for (const n of ["0178_platform_staff_delegation.sql", "0179_product_libraries.sql", "0180_library_csv_import.sql", "0181_customer_catalog.sql",
    "0182_catalog_requests.sql", "0183_pest_chemical_deactivation.sql", "0184_pest_chemical_catalog_links.sql", "0185_pest_regulatory_eligibility.sql"]) {
    parts.push([n, migration(n)]);
  }
  parts.push(["country", `insert into organization_settings (organization_id, regulatory_country) values ('${ORG}', 'CA');`]);
  return parts;
}

let n = 0;
/** A published crop protection product registered in CA as `status`, plus an unpublished later version whose registration is `laterStatus`. */
function product(status: string, laterStatus = "suspended") {
  const id = crypto.randomUUID(), v1 = crypto.randomUUID(), v2 = crypto.randomUUID(), reg = crypto.randomUUID();
  const number = String(90000 + ++n);
  pg!.exec(`
    set session_replication_role = replica;
    insert into input_products (id, library, status, published_version_id, created_by, updated_by) values ('${id}', 'crop_protection', 'published', '${v1}', '${STAFF}', '${STAFF}');
    insert into input_product_versions (id, product_id, state, version_number, trade_name, created_by, published_at)
      values ('${v1}', '${id}', 'published', 1, 'Product ${number}', '${STAFF}', now()), ('${v2}', '${id}', 'superseded', 2, 'Product ${number}', '${STAFF}', now());
    insert into input_registrations (id, product_id, country_code, authority_code, registration_number, normalized_number, created_by)
      values ('${reg}', '${id}', 'CA', 'PMRA', '${number}', public.input_normalize_registration('${number}'), '${STAFF}');
    insert into input_version_registrations (version_id, product_id, registration_id, position, registration_status)
      values ('${v1}', '${id}', '${reg}', 1, '${status}'), ('${v2}', '${id}', '${reg}', 1, '${laterStatus}');
    insert into organization_input_products (organization_id, product_id, enabled_version_id, created_by, updated_by) values ('${ORG}', '${id}', '${v1}', '${OWNER}', '${OWNER}');
    set session_replication_role = origin;`, `product-${number}`);
  return { id, v1, v2, number };
}

/** A chemical carrying `number`, linked to `p` when given. */
function chemical(number: string, p?: { id: string; v1: string }) {
  const id = crypto.randomUUID();
  pg!.exec(`insert into pest_chemicals (id, organization_id, name, registration_number, inventory_qty, inventory_unit)
            values ('${id}', '${ORG}', 'Chemical ${number}', '${number}', 10, 'L');`, `chemical-${number}`);
  if (p) {
    pg!.exec(`insert into pest_chemical_catalog_links (organization_id, chemical_id, product_id, organization_product_id, linked_version_id, created_by, updated_by)
              select '${ORG}', '${id}', '${p.id}', o.id, '${p.v1}', '${OWNER}', '${OWNER}' from organization_input_products o
               where o.organization_id = '${ORG}' and o.product_id = '${p.id}';`, `link-${number}`);
  }
  return id;
}

const jobSql = (chemicalId: string, id = crypto.randomUUID()) =>
  `insert into pest_control_todos (id, organization_id, type, chemical_id, chemical_snapshot, calculation_snapshot)
   values ('${id}', '${ORG}', 'spray', '${chemicalId}', '{"name":"Chemical"}', '{"tank_count":4,"tank_volume_l":600}');`;
const tankSql = (jobId: string, mixNumber: number) =>
  `select public.pest_mix_save('${ORG}', '${jobId}', '${OWNER}', '{"client_key":"${crypto.randomUUID()}","mix_number":${mixNumber},"water_l":600,"chemicals":[]}'::jsonb);`;
const regulatoryArchive = (productId: string) =>
  `select public.input_product_set_status('${STAFF}', 'aal2', '${productId}', 'archived', 1, 'Registration withdrawn', 'regulatory');`;
/** What publishing a new version does to the product row: point it at the new version. */
const publish = (p: { id: string; v2: string }) =>
  `update input_products set published_version_id = '${p.v2}', version = version + 1, updated_at = now() where id = '${p.id}';`;

let a: PsqlSession;
let b: PsqlSession;
/** The tables' owner, as the catalog's SECURITY DEFINER writers run (the server can't write the catalog directly). */
let owner: PsqlSession;

async function ok(s: PsqlSession, sql: string) {
  const r = await s.run(sql);
  assert.equal(r.error, null, `${sql}\n${r.error}`);
  return r.rows;
}
/** b runs `sql` while `holder` holds its change; b must wait, then see the commit. */
async function waitsThenSees(sql: string, holder: PsqlSession = a) {
  const pending = b.run(sql);
  await pg!.waitUntilBlocked(b.pid);
  await ok(holder, "commit;");
  return pending;
}

before(async () => {
  if (!pg) return;
  await pg.start();
  for (const [label, sql] of regulatorySchema()) pg.exec(sql, label);
  a = await pg.session();
  b = await pg.session();
  owner = await pg.session();
  for (const s of [a, b]) await ok(s, "set role service_role;");
});
beforeEach(async () => {
  if (!pg) return;
  for (const s of [a, b, owner]) await s.run("rollback;");
});
after(async () => { await pg?.stop(); });

test("a regulatory change and a new job: the job waits, then is refused", { skip }, async () => {
  const p = product("registered");
  const c = chemical(p.number, p);
  await ok(a, "begin;");
  await ok(a, regulatoryArchive(p.id));
  await ok(b, "begin;");
  const r = await waitsThenSees(jobSql(c));
  assert.match(r.error ?? "", /can't be used on a job: GrowLink archived this product for a regulatory reason/);
  await ok(b, "rollback;");
  assert.equal(pg!.query(`select count(*) from pest_control_todos where chemical_id = '${c}'`)[0], "0");
});

test("a new job first and a regulatory change second: the change waits; the job stays, and gets no new tank", { skip }, async () => {
  const p = product("registered");
  const c = chemical(p.number, p);
  const job = crypto.randomUUID();
  await ok(b, "begin;");
  await ok(b, jobSql(c, job));
  await ok(a, "begin;");
  const pending = a.run(regulatoryArchive(p.id));
  await pg!.waitUntilBlocked(a.pid);
  await ok(b, "commit;");
  assert.equal((await pending).error, null);
  await ok(a, "commit;");
  const tank = await b.run(tankSql(job, 1));
  assert.match(tank.error ?? "", /No new tank can be added to this job/);
  assert.equal(pg!.query(`select count(*) from pest_job_mixes where todo_id = '${job}'`)[0], "0");
});

test("a new version suspending the registration and a new tank: the tank waits, then is refused, whatever status it is sent with", { skip }, async () => {
  const p = product("registered");
  const c = chemical(p.number, p);
  const job = crypto.randomUUID();
  pg!.exec(jobSql(c, job), "job");
  await ok(owner, "begin;");
  await ok(owner, publish(p));
  await ok(b, "begin;");
  const r = await waitsThenSees(tankSql(job, 1), owner);
  assert.match(r.error ?? "", /No new tank can be added to this job: Its registration in CA is suspended/);
  await ok(b, "rollback;");
  const finished = await b.run(tankSql(job, 1).replace('"chemicals":[]', '"chemicals":[],"status":"completed"'));
  assert.match(finished.error ?? "", /No new tank can be added/);
});

test("relinking to a product that can't be used and a new job: the job waits, then is refused", { skip }, async () => {
  const good = product("registered");
  const bad = product("cancelled");
  const c = chemical(good.number, good);
  await ok(a, "begin;");
  await ok(a, `select public.pest_chemical_link('${ORG}', '${OWNER}', 'Owner', '${c}', 1, '${bad.id}', '${bad.v1}', null, false, false, 'Relabelled product, checked the jug');`);
  await ok(b, "begin;");
  const r = await waitsThenSees(jobSql(c));
  assert.match(r.error ?? "", /can't be used on a job/);
  await ok(b, "rollback;");
});

test("a regulatory change and an unlink or a registration number edit: they wait, then are refused", { skip }, async () => {
  const p = product("registered");
  const c = chemical(p.number, p);
  await ok(a, "begin;");
  await ok(a, regulatoryArchive(p.id));
  await ok(b, "begin;");
  const unlink = await waitsThenSees(`select public.pest_chemical_unlink('${ORG}', '${OWNER}', 'Owner', '${c}', 1, 'No longer needed');`);
  assert.match(unlink.error ?? "", /can't be unlinked/);
  await ok(b, "rollback;");

  const q = product("registered");
  const d = chemical(q.number, q);
  await ok(a, "begin;");
  await ok(a, regulatoryArchive(q.id));
  await ok(b, "begin;");
  const edit = await waitsThenSees(`update pest_chemicals set registration_number = '99999' where id = '${d}';`);
  assert.match(edit.error ?? "", /registration number can't be changed meanwhile/);
  await ok(b, "rollback;");
  assert.equal(pg!.query(`select registration_number from pest_chemicals where id = '${d}'`)[0], q.number);
});

test("two tanks started at once on the same job: one is added, the other is told the number was taken", { skip }, async () => {
  const p = product("registered");
  const c = chemical(p.number, p);
  const job = crypto.randomUUID();
  pg!.exec(jobSql(c, job), "job");
  await ok(a, "begin;");
  await ok(a, tankSql(job, 1));
  await ok(b, "begin;");
  const r = await waitsThenSees(tankSql(job, 1));
  assert.match(r.error ?? "", /Mix #1 was already recorded/);
  await ok(b, "rollback;");
  assert.equal(pg!.query(`select count(*) from pest_job_mixes where todo_id = '${job}'`)[0], "1");
});
