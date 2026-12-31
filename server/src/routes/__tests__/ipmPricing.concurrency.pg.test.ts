// Prices (0186) under real concurrency: two PostgreSQL sessions at once, on a
// throwaway local cluster (testHelpers/localPostgres). One session holds a
// change open, the other's is shown to wait for it (pg_stat_activity), and
// the outcome is checked once the first commits. Both run as service_role, as
// the server's queries do. Skipped unless GROWLINK_TEST_PG_BIN is set, e.g.
//   GROWLINK_TEST_PG_BIN="C:/Program Files/PostgreSQL/18/bin" node --require tsx/cjs --test src/routes/__tests__/ipmPricing.concurrency.pg.test.ts
// Every product, supplier and price here is fictional.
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
const EDITOR = "bbbbbbbb-0000-4000-8000-000000000006";
const STAFF = "aaaaaaaa-0000-4000-8000-000000000004";

const repo = (...p: string[]) => path.resolve(__dirname, "../../../..", ...p);
const migration = (name: string) => readFileSync(repo("supabase/migrations", name), "utf8");

function schema(): [string, string][] {
  const m0173 = migration("0173_database_access_lockdown.sql");
  const a = m0173.indexOf("create or replace function public.prevent_history_truncate()");
  const m0177 = migration("0177_ipm_foundation.sql");
  const parts: [string, string][] = [["preamble", `
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key, email text);
    insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test'), ('${EDITOR}', 'editor@example.test'), ('${STAFF}', 'staff@example.test');
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb, version text, unique (bucket_id, name));
    create table organizations (id uuid primary key, name text not null, created_at timestamptz not null default now(), updated_at timestamptz default now());
    insert into organizations (id, name) values ('${ORG}', 'Valley Growers');
    create table memberships (id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
      user_id uuid not null unique, role text not null check (role in ('owner','admin','member')), position text, permissions jsonb not null default '{}',
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    insert into memberships (organization_id, user_id, role, permissions) values ('${ORG}', '${OWNER}', 'owner', '{}'),
      ('${ORG}', '${EDITOR}', 'member', '{"ipm:view": true, "pricing:view": true, "pricing:edit": true}');
    create table food_safety_cleaning_locations (id uuid primary key default gen_random_uuid(), organization_id uuid not null, name text, created_at timestamptz default now());
    create table food_safety_cleaning_tasks (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
    create table food_safety_cleaning_checklists (id uuid primary key default gen_random_uuid(), organization_id uuid not null, created_at timestamptz default now());
    create table food_safety_cleaning_reports (id uuid primary key default gen_random_uuid(), organization_id uuid not null, completed_at timestamptz not null);
    create table food_safety_h1_logs (id uuid primary key default gen_random_uuid(), organization_id uuid not null, created_at timestamptz default now());
    create table organization_invites (id uuid primary key default gen_random_uuid(), organization_id uuid, email text, position text, permissions jsonb,
      token_hash text, invited_by uuid, expires_at timestamptz, accepted_at timestamptz, created_at timestamptz default now());
    grant all on all tables in schema public to anon, authenticated, service_role;`]];
  parts.push(["0169", migration("0169_access_hardening.sql")], ["0170", migration("0170_platform_features.sql")]);
  parts.push(["truncate guard", m0173.slice(a, m0173.indexOf("$$;", a) + 3)]);
  parts.push(["settings", m0177.slice(m0177.indexOf("-- ── settings ──"), m0177.indexOf("create table if not exists public.user_display_preferences")) + `
    alter table public.organization_settings enable row level security;
    alter table public.organization_settings_events enable row level security;
    revoke all on table public.organization_settings, public.organization_settings_events from anon, authenticated, public, service_role;
    grant select, insert, update, delete on table public.organization_settings to service_role;
    grant select, insert on table public.organization_settings_events to service_role;`]);
  for (const n of ["0178_platform_staff_delegation.sql", "0179_product_libraries.sql", "0180_library_csv_import.sql",
    "0181_customer_catalog.sql", "0186_input_prices.sql"]) parts.push([n, migration(n)]);
  return parts;
}

/** A published product with one 10 L package, enabled for the organization with one supplier-less combination; returns the combination. */
function combination(): string {
  const product = crypto.randomUUID(), version = crypto.randomUUID(), mine = crypto.randomUUID(), option = crypto.randomUUID(), pkg = crypto.randomUUID();
  pg!.exec(`
    set session_replication_role = replica;
    insert into input_products (id, library, status, published_version_id, created_by, updated_by) values ('${product}', 'crop_protection', 'published', '${version}', '${STAFF}', '${STAFF}');
    insert into input_product_versions (id, product_id, state, version_number, trade_name, created_by, published_at) values ('${version}', '${product}', 'published', 1, 'Example', '${STAFF}', now());
    insert into input_version_packages (version_id, package_key, position, size_value, size_unit, container_type) values ('${version}', '${pkg}', 1, 10, 'L', 'Drum');
    insert into organization_input_products (id, organization_id, product_id, enabled_version_id, created_by, updated_by) values ('${mine}', '${ORG}', '${product}', '${version}', '${OWNER}', '${OWNER}');
    insert into organization_input_product_options (id, organization_id, organization_product_id, product_id, package_key, created_by, updated_by)
      values ('${option}', '${ORG}', '${mine}', '${product}', '${pkg}', '${OWNER}', '${OWNER}');
    set session_replication_role = origin;`, `combination-${option}`);
  return option;
}

const setPrice = (option: string, date: string, amount: string, who = OWNER, replaces: string | null = null, reason: string | null = null) =>
  `select public.input_price_set('${ORG}', '${who}', 'Someone', '${option}', '${date}', ${amount}, 'CAD', null, ${replaces ? `'${replaces}'` : "null"}, ${reason ? `'${reason}'` : "null"})->>'id';`;
const confirm = (ids: string[], who = OWNER) =>
  `select public.input_price_confirm('${ORG}', '${who}', 'Someone', array[${ids.map((i) => `'${i}'`).join(",")}]::uuid[])->>'confirmed';`;
const withdraw = (id: string) => `select public.input_price_withdraw('${ORG}', '${OWNER}', 'Someone', '${id}', 'Quote withdrawn')->>'id';`;

/** An unconfirmed copy of `source` on `date`, as A4b's copy will make it. */
function copied(source: string, date: string): string {
  return pg!.query(`
    with e as (insert into organization_input_price_entries (organization_id, option_id, organization_product_id, product_id, supplier_id, package_key,
        effective_from, kind, amount, currency, product_version_id, package_size_value, package_size_unit, package_canonical_quantity,
        package_canonical_unit, package_container_type, source, copied_from_entry_id, needs_confirmation, created_by, created_by_name)
      select organization_id, option_id, organization_product_id, product_id, supplier_id, package_key, date '${date}', 'price', amount, currency,
        product_version_id, package_size_value, package_size_unit, package_canonical_quantity, package_canonical_unit, package_container_type,
        'copied', id, true, created_by, created_by_name from organization_input_price_entries where id = '${source}' returning *),
    s as (insert into organization_input_price_slots (option_id, organization_id, effective_from, entry_id)
      select option_id, organization_id, effective_from, id from e returning entry_id)
    select entry_id from s;`)[0];
}

let a: PsqlSession;
let b: PsqlSession;

async function ok(s: PsqlSession, sql: string) {
  const r = await s.run(sql);
  assert.equal(r.error, null, `${sql}\n${r.error}`);
  return r.rows;
}
async function waitsThenSees(sql: string) {
  const pending = b.run(sql);
  await pg!.waitUntilBlocked(b.pid);
  await ok(a, "commit;");
  return pending;
}
const inForce = (option: string, date: string) =>
  pg!.query(`select entry_id from organization_input_price_slots where option_id = '${option}' and effective_from = '${date}'`)[0];

before(async () => {
  if (!pg) return;
  await pg.start();
  for (const [label, sql] of schema()) pg.exec(sql, label);
  a = await pg.session();
  b = await pg.session();
  for (const s of [a, b]) await ok(s, "set role service_role;");
});
after(async () => { await pg?.stop(); });
beforeEach(async () => {
  if (!pg) return;
  for (const s of [a, b]) await s.run("rollback;");
});

test("two new prices for one combination and date: the second waits, then is told a price already starts that day", { skip }, async () => {
  const option = combination();
  await ok(a, "begin;");
  const [first] = await ok(a, setPrice(option, "2027-01-01", "400"));
  await ok(b, "begin;");
  const r = await waitsThenSees(setPrice(option, "2027-01-01", "401", EDITOR));
  assert.match(r.error ?? "", /A price already starts on this date/);
  await ok(b, "rollback;");
  assert.equal(inForce(option, "2027-01-01"), first);
  assert.equal(pg!.query(`select amount from organization_input_price_entries where option_id = '${option}'`).join(), "400.0000");
});

test("two corrections of the same price: the second waits, then is refused; the first and the original both stay", { skip }, async () => {
  const option = combination();
  const original = pg!.query(setPrice(option, "2027-01-01", "400"))[0];
  await ok(a, "begin;");
  const [fixed] = await ok(a, setPrice(option, "2027-01-01", "405", OWNER, original, "Quote revised"));
  await ok(b, "begin;");
  const r = await waitsThenSees(setPrice(option, "2027-01-01", "410", EDITOR, original, "Other revision"));
  assert.match(r.error ?? "", /These prices changed since you loaded them/);
  await ok(b, "rollback;");
  assert.equal(inForce(option, "2027-01-01"), fixed);
  assert.deepEqual(pg!.query(`select kind || ':' || amount from organization_input_price_entries where option_id = '${option}' order by created_at`),
    ["price:400.0000", "correction:405.0000"]);
});

test("confirming a copied price while it is corrected or withdrawn: the confirmation waits, then is refused", { skip }, async () => {
  const option = combination();
  const source = pg!.query(setPrice(option, "2026-01-01", "380"))[0];
  const copy = copied(source, "2027-01-01");
  await ok(a, "begin;");
  await ok(a, setPrice(option, "2027-01-01", "395", OWNER, copy, "New quote"));
  await ok(b, "begin;");
  const r = await waitsThenSees(confirm([copy], EDITOR));
  assert.match(r.error ?? "", /These prices changed since you loaded them/);
  await ok(b, "rollback;");
  assert.equal(pg!.query(`select count(*) from organization_input_price_confirmations where entry_id = '${copy}'`)[0], "0");

  const other = combination();
  const src2 = pg!.query(setPrice(other, "2026-01-01", "380"))[0];
  const copy2 = copied(src2, "2027-01-01");
  await ok(a, "begin;");
  await ok(a, withdraw(copy2));
  await ok(b, "begin;");
  const w = await waitsThenSees(confirm([copy2], EDITOR));
  assert.match(w.error ?? "", /These prices changed since you loaded them/);
  await ok(b, "rollback;");
});

test("a correction while the price is being confirmed: the correction waits, then applies; the confirmation stays with the original", { skip }, async () => {
  const option = combination();
  const source = pg!.query(setPrice(option, "2026-01-01", "380"))[0];
  const copy = copied(source, "2027-01-01");
  await ok(a, "begin;");
  assert.deepEqual(await ok(a, confirm([copy])), ["1"]);
  await ok(b, "begin;");
  const r = await waitsThenSees(setPrice(option, "2027-01-01", "390", EDITOR, copy, "Price changed after confirming"));
  assert.equal(r.error, null);
  await ok(b, "commit;");
  const now = inForce(option, "2027-01-01");
  assert.notEqual(now, copy);
  assert.equal(pg!.query(`select count(*) from organization_input_price_confirmations where entry_id = '${copy}'`)[0], "1");
});

test("the same copied price confirmed twice at once: one confirmation is recorded", { skip }, async () => {
  const option = combination();
  const source = pg!.query(setPrice(option, "2026-01-01", "380"))[0];
  const copy = copied(source, "2027-01-01");
  await ok(a, "begin;");
  assert.deepEqual(await ok(a, confirm([copy])), ["1"]);
  await ok(b, "begin;");
  const r = await waitsThenSees(confirm([copy], EDITOR));
  assert.equal(r.error, null);
  assert.deepEqual(r.rows, ["0"]);
  await ok(b, "commit;");
  assert.equal(pg!.query(`select count(*) from organization_input_price_confirmations where entry_id = '${copy}'`)[0], "1");
});
