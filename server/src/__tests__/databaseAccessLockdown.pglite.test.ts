// Database access regression test for migration 0173.
//
// Builds the real schema by applying every migration in supabase/migrations
// to PGlite, starting from the hosted database's default privileges (every new
// table and sequence granted to anon, authenticated and service_role). Three
// migrations are organization-specific data imports that cannot run on an
// empty database; their schema statements (0139 only) are applied on their own.
//
// It then applies 0173 and checks:
//   - customers (anon, authenticated, PUBLIC) hold only the allowlisted access;
//   - service_role keeps every table privilege and function it had before,
//     apart from TRUNCATE on append-only history tables;
//   - server functions still run as service_role, including nested calls;
//   - append-only history tables refuse TRUNCATE for every role;
//   - future tables, sequences and functions give customers nothing;
//   - RLS still limits the two directly read tables to the caller's own rows;
//   - the migration is safe to re-run and its own assertions catch leftovers.
//
// It then applies 0174-0176: 0175 removes the quality display's anonymous
// access and 0176 removes 0174's display keys, and checks anon then holds
// nothing at all while the quality data itself is untouched. 0177 (IPM
// foundation), 0178 (platform staff delegation), 0179 (product libraries)
// 0180 (library CSV import), 0181 (customer catalog) and 0182 (catalog
// requests) follow, each audited.
//
// No network access and no real Supabase project are involved.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { before, test } from "node:test";
import { PGlite, type Extension } from "@electric-sql/pglite";

// The package exports this path, but the server's module resolution setting
// can't see subpath exports at type-check time.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { pgcrypto } = require("@electric-sql/pglite/contrib/pgcrypto") as { pgcrypto: Extension };

const MIGRATIONS_DIR = path.resolve(__dirname, "../../../supabase/migrations");
const LOCKDOWN = "0173_database_access_lockdown.sql";
const DISPLAY_KEYS = "0174_display_keys.sql";
const REMOVE_DISPLAY_ANON = "0175_remove_display_anon_access.sql";
const REMOVE_DISPLAY_KEYS = "0176_remove_display_keys.sql";
const IPM_FOUNDATION = "0177_ipm_foundation.sql";
const PLATFORM_STAFF = "0178_platform_staff_delegation.sql";
const PRODUCT_LIBRARIES = "0179_product_libraries.sql";
const LIBRARY_IMPORT = "0180_library_csv_import.sql";
const CUSTOMER_CATALOG = "0181_customer_catalog.sql";
const CATALOG_REQUESTS = "0182_catalog_requests.sql";
const CHEMICAL_DEACTIVATION = "0183_pest_chemical_deactivation.sql";
const CHEMICAL_LINKS = "0184_pest_chemical_catalog_links.sql";
const REGULATORY_ELIGIBILITY = "0185_pest_regulatory_eligibility.sql";
const INPUT_PRICES = "0186_input_prices.sql";
// Organization-specific data imports (no schema changes, except 0139's two tables).
const DATA_ONLY = new Set([
  "0135_import_mainlink_equipment_history.sql",
  "0136_import_mainlink_skyjack_tractor_history.sql",
  "0139_convert_legacy_levente.sql"
]);

const ORG_A = "0a0a0a0a-0000-4000-8000-00000000000a";
const ORG_B = "0b0b0b0b-0000-4000-8000-00000000000b";
const USER_A = "aaaaaaaa-0000-4000-8000-0000000000a1";
const USER_B = "bbbbbbbb-0000-4000-8000-0000000000b1";

const TV_COLUMNS: Record<string, string[]> = {
  quality_checks: ["checked_at", "employee_id", "organization_id", "stems_checked", "total_issues"],
  quality_employees: ["active", "id", "name", "organization_id"]
};

const HISTORY_TABLES = [
  "food_safety_cleaning_reports",
  "food_safety_cleaning_report_items",
  "food_safety_report_deletions",
  "maintenance_inventory_transactions",
  "maintenance_meter_readings",
  "maintenance_schedule_completions",
  "maintenance_work_logs",
  "maintenance_stock_count_lines",
  "pest_calibration_records",
  "pest_calibration_record_answers",
  "pest_calibration_record_repeating_rows",
  "pest_calibration_record_repeating_answers",
  "pest_control_records",
  "pest_job_mix_revisions",
  "organization_feature_events",
  "yield_entry_revisions"
];

const PRIVS = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "MAINTAIN"];

let db: PGlite;
let serviceTablesBefore: Record<string, string>;
let serviceFunctionsBefore: string[];

const readMigration = (name: string) => readFileSync(path.join(MIGRATIONS_DIR, name), "utf8");

async function tablePrivileges(role: string) {
  const { rows } = await db.query<{ t: string; p: string | null }>(
    `select c.relname t,
            (select string_agg(p, ',' order by p) from unnest($2::text[]) p where has_table_privilege($1, c.oid, p)) p
       from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f')
      order by 1`,
    [role, PRIVS]
  );
  return Object.fromEntries(rows.map((r) => [r.t, r.p ?? ""]));
}

async function executableFunctions(role: string) {
  const { rows } = await db.query<{ f: string }>(
    `select p.oid::regprocedure::text f from pg_proc p
      where p.pronamespace = 'public'::regnamespace and has_function_privilege($1, p.oid, 'EXECUTE')
      order by 1`,
    [role]
  );
  return rows.map((r) => r.f);
}

async function columnGrants(role: string) {
  const { rows } = await db.query<{ t: string; c: string; p: string }>(
    `select c.relname t, a.attname c, x.privilege_type p
       from pg_class c
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attacl is not null
       cross join lateral aclexplode(a.attacl) x
      where c.relnamespace = 'public'::regnamespace and x.grantee = $1::regrole
      order by 1, 2, 3`,
    [role]
  );
  return rows;
}

/** Runs sql as `role` (with optional JWT subject) inside a transaction that is always rolled back. */
async function as<T>(role: string, sql: string, sub?: string): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.query(`set local role ${role}`);
    if (sub) await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [sub]);
    try {
      return (await tx.query<T>(sql)).rows;
    } finally {
      await tx.rollback();
    }
  }) as Promise<T[]>;
}

before(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  // What the hosted platform provides before any migration runs.
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.role() returns text language sql stable as
      $$ select current_setting('request.jwt.claim.role', true) $$;
    create function auth.jwt() returns jsonb language sql stable as
      $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    grant usage on schema auth to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint,
      allowed_mime_types text[], owner uuid, created_at timestamptz, updated_at timestamptz);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text,
      owner uuid, metadata jsonb, version text);
    create schema extensions;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  `);

  const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  for (const file of files) {
    if (file === LOCKDOWN) break;
    if (DATA_ONLY.has(file)) {
      if (file.startsWith("0139_")) {
        const sql = readMigration(file);
        const start = sql.indexOf("create table if not exists public.variety_conversions");
        const endMarker = "grant select, insert, update, delete on table public.variety_conversion_rows to service_role;";
        await db.exec(sql.slice(start, sql.indexOf(endMarker) + endMarker.length));
      }
      continue;
    }
    await db.exec(readMigration(file));
  }

  // Production also has a quality display policy that was created outside the
  // migrations; reproduce its shape with a made-up organization.
  await db.exec(`
    insert into auth.users (id, email) values ('${USER_A}', 'a@example.test'), ('${USER_B}', 'b@example.test');
    insert into public.organizations (id, name) values ('${ORG_A}', 'Northfield'), ('${ORG_B}', 'Harbor Demo');
    insert into public.memberships (organization_id, user_id, role) values ('${ORG_A}', '${USER_A}', 'owner'), ('${ORG_B}', '${USER_B}', 'owner');
    insert into public.quality_employees (id, organization_id, name) values
      ('e0000000-0000-4000-8000-00000000000a', '${ORG_A}', 'Scout A'),
      ('e0000000-0000-4000-8000-00000000000b', '${ORG_B}', 'Scout B');
    insert into public.quality_checks (organization_id, employee_id, phase_name, row_number, stems_checked, total_issues, notes) values
      ('${ORG_A}', 'e0000000-0000-4000-8000-00000000000a', 'P1', 1, 10, 2, 'private note A'),
      ('${ORG_B}', 'e0000000-0000-4000-8000-00000000000b', 'P1', 1, 10, 3, 'private note B');
    create policy quality_checks_display_read on public.quality_checks for select to anon
      using (organization_id = '${ORG_A}'::uuid);
    create policy quality_employees_display_read on public.quality_employees for select to anon
      using (organization_id = '${ORG_A}'::uuid);
  `);

  serviceTablesBefore = await tablePrivileges("service_role");
  serviceFunctionsBefore = await executableFunctions("service_role");
});

test("before 0173, customers hold broad privileges (the starting point is realistic)", async () => {
  const auth = await tablePrivileges("authenticated");
  assert.ok(auth.varieties.includes("INSERT"), auth.varieties);
  assert.ok((await tablePrivileges("anon")).yield_entries.includes("TRUNCATE"));
  const written = await as<{ id: string }>(
    "authenticated",
    `insert into public.irrigation_groups (organization_id, type, name) values ('${ORG_A}', 'zone', 'Direct') returning id`,
    USER_A
  );
  assert.equal(written.length, 1);
});

test("0173 applies and leaves customers only the allowlisted access", async () => {
  await db.exec(readMigration(LOCKDOWN));

  for (const [t, p] of Object.entries(await tablePrivileges("anon"))) assert.equal(p, "", `anon on ${t}`);
  for (const [t, p] of Object.entries(await tablePrivileges("public"))) assert.equal(p, "", `PUBLIC on ${t}`);
  for (const [t, p] of Object.entries(await tablePrivileges("authenticated"))) {
    assert.equal(p, ["memberships", "organizations"].includes(t) ? "SELECT" : "", `authenticated on ${t}`);
  }

  const anonColumns = await columnGrants("anon");
  assert.deepEqual(
    anonColumns.map((r) => `${r.t}.${r.c}:${r.p}`),
    Object.entries(TV_COLUMNS).flatMap(([t, cols]) => cols.map((c) => `${t}.${c}:SELECT`))
  );
  assert.deepEqual(await columnGrants("authenticated"), []);

  assert.deepEqual(await executableFunctions("anon"), []);
  assert.deepEqual(await executableFunctions("authenticated"), ["is_org_member(uuid)"]);

  const { rows: seqs } = await db.query<{ s: string }>(
    `select c.relname s from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
       and (has_sequence_privilege('anon', c.oid, 'USAGE') or has_sequence_privilege('anon', c.oid, 'UPDATE')
         or has_sequence_privilege('authenticated', c.oid, 'USAGE') or has_sequence_privilege('authenticated', c.oid, 'UPDATE'))`
  );
  assert.deepEqual(seqs, []);

  const { rows: writePolicies } = await db.query<{ p: string }>(
    `select c.relname || '.' || pol.polname p from pg_policy pol join pg_class c on c.oid = pol.polrelid
      where c.relnamespace = 'public'::regnamespace and pol.polcmd <> 'r'`
  );
  assert.deepEqual(writePolicies, []);
  const { rows: openPolicies } = await db.query<{ p: string }>(
    `select pol.polname p from pg_policy pol join pg_class c on c.oid = pol.polrelid
      where c.relnamespace = 'public'::regnamespace and pg_get_expr(pol.polqual, pol.polrelid) = 'true'`
  );
  assert.deepEqual(openPolicies, []);
});

const AUDIT_SCRIPT = path.resolve(__dirname, "../../../scripts/security/db-access-audit.sql");

async function audit() {
  const results = await db.exec(readFileSync(AUDIT_SCRIPT, "utf8"));
  const report = results.find((r) => r.fields.some((f) => f.name === "category"));
  assert.ok(report, "audit query returned no result set");
  return (report.rows as { category: string; object: string; detail: string }[])
    .map((r) => `${r.category}|${r.object}|${r.detail}`)
    .sort();
}

// What 0173 kept for the quality display, which 0175 removes.
const DISPLAY_FINDINGS = [
  ...Object.entries(TV_COLUMNS).flatMap(([t, cols]) => cols.map((c) => `column privilege|${t}.${c}|anon has SELECT`)),
  "anon policy|quality_checks.quality_checks_display_read|policy applies to anon",
  "anon policy|quality_employees.quality_employees_display_read|policy applies to anon"
].sort();

test("after 0173 the audit script reports only the quality display access that 0175 removes", async () => {
  assert.deepEqual(await audit(), DISPLAY_FINDINGS);

  // ...and it does notice a regression.
  await db.exec(`grant insert on table public.varieties to authenticated`);
  try {
    assert.deepEqual(await audit(), [...DISPLAY_FINDINGS, "table privilege|varieties|authenticated has INSERT"].sort());
  } finally {
    await db.exec(`revoke insert on table public.varieties from authenticated`);
  }
});

test("service_role keeps every table privilege except TRUNCATE on history tables", async () => {
  const after = await tablePrivileges("service_role");
  for (const [t, before] of Object.entries(serviceTablesBefore)) {
    const expected = HISTORY_TABLES.includes(t)
      ? before.split(",").filter((p) => p !== "TRUNCATE").join(",")
      : before;
    assert.equal(after[t], expected, `service_role on ${t}`);
    if (!HISTORY_TABLES.includes(t)) continue;
    for (const p of ["SELECT", "INSERT"]) assert.ok(after[t].split(",").includes(p), `${t} still ${p}`);
  }
});

test("service_role can still run every function it could before, including nested calls", async () => {
  const after = await executableFunctions("service_role");
  for (const f of serviceFunctionsBefore) assert.ok(after.includes(f), `service_role lost ${f}`);

  // A non-SECURITY DEFINER function runs nested calls as service_role, so each
  // public function it calls must be executable by service_role too.
  const { rows: broken } = await db.query<{ caller: string; callee: string }>(
    `select p.oid::regprocedure::text caller, q.oid::regprocedure::text callee
       from pg_proc p join pg_proc q on q.pronamespace = 'public'::regnamespace and q.oid <> p.oid
      where p.pronamespace = 'public'::regnamespace and not p.prosecdef
        and has_function_privilege('service_role', p.oid, 'EXECUTE')
        and p.prosrc ~ ('\\m' || q.proname || '\\s*\\(')
        and not has_function_privilege('service_role', q.oid, 'EXECUTE')`
  );
  assert.deepEqual(broken, []);

  // Real calls as service_role, the way the server makes them.
  const calls = [
    `select public.is_org_member('${ORG_A}')`,
    `select public.iso_week_end_local(2026, 10, 'America/Toronto')`,
    `select public.yield_week_is_settled(2026, 10, now(), now())`,
    `select public.plantings_on('${ORG_A}', current_date)`,
    `select public.row_measurements_on('${ORG_A}', current_date)`,
    `select public.pest_job_mixes_load('${ORG_A}', gen_random_uuid())`,
    `select * from public.food_safety_latest_reports_for_locations('${ORG_A}', array[]::uuid[])`,
    `insert into public.organizations (id, name) values (gen_random_uuid(), 'Valley Growers')`,
    `insert into public.irrigation_groups (organization_id, type, name) values ('${ORG_A}', 'zone', 'Server write')`,
    `update public.quality_checks set notes = 'server edit' where organization_id = '${ORG_A}'`,
    `delete from public.irrigation_groups where organization_id = '${ORG_A}'`
  ];
  for (const sql of calls) {
    try {
      await as("service_role", sql);
    } catch (error) {
      assert.doesNotMatch(String((error as Error).message), /permission denied/i, sql);
    }
  }
});

test("append-only history tables refuse TRUNCATE for every role", async () => {
  for (const t of HISTORY_TABLES) {
    await assert.rejects(as("service_role", `truncate public.${t}`), /permission denied|not allowed/, `service_role ${t}`);
    await assert.rejects(as("authenticated", `truncate public.${t}`), /permission denied/, `authenticated ${t}`);
    await assert.rejects(as("anon", `truncate public.${t}`), /permission denied/, `anon ${t}`);
    // The table owner (and a superuser) is stopped by the trigger.
    await assert.rejects(
      db.transaction(async (tx) => {
        try {
          await tx.query(`truncate public.${t} cascade`);
        } finally {
          await tx.rollback();
        }
      }),
      /TRUNCATE is not allowed/,
      `owner ${t}`
    );
  }
});

test("customers cannot write directly; reads are limited to their own membership and organization", async () => {
  for (const sql of [
    `insert into public.irrigation_groups (organization_id, type, name) values ('${ORG_A}', 'zone', 'Direct')`,
    `update public.yield_entries set total_kg = 0`,
    `delete from public.varieties`,
    `select * from public.varieties`,
    `select * from public.organization_invites`,
    `truncate public.yield_entries`
  ]) {
    await assert.rejects(as("authenticated", sql, USER_A), /permission denied/, sql);
  }
  const memberships = await as<{ organization_id: string }>(
    "authenticated", `select organization_id from public.memberships`, USER_A
  );
  assert.deepEqual(memberships.map((r) => r.organization_id), [ORG_A]);
  const orgs = await as<{ id: string }>("authenticated", `select id from public.organizations`, USER_A);
  assert.deepEqual(orgs.map((r) => r.id), [ORG_A]);
  const orgsB = await as<{ id: string }>("authenticated", `select id from public.organizations`, USER_B);
  assert.deepEqual(orgsB.map((r) => r.id), [ORG_B]);

  await assert.rejects(as("anon", `select id from public.organizations`), /permission denied/);
  await assert.rejects(as("anon", `select * from public.memberships`), /permission denied/);
  await assert.rejects(as("anon", `select public.is_org_member('${ORG_A}')`), /permission denied/);
});

test("the quality display reads only its columns, only for its organization", async () => {
  const checks = await as<{ total_issues: number; organization_id: string }>(
    "anon",
    `select employee_id, stems_checked, total_issues, checked_at, organization_id from public.quality_checks
      where checked_at >= now() - interval '1 day' and organization_id = '${ORG_A}'`
  );
  assert.deepEqual(checks.map((r) => r.total_issues), [2]);
  const all = await as<{ organization_id: string }>("anon", `select organization_id from public.quality_checks`);
  assert.deepEqual(all.map((r) => r.organization_id), [ORG_A]);
  const employees = await as<{ name: string }>("anon", `select id, name, organization_id, active from public.quality_employees`);
  assert.deepEqual(employees.map((r) => r.name), ["Scout A"]);

  for (const sql of [
    `select notes from public.quality_checks`,
    `select * from public.quality_checks`,
    `select created_at from public.quality_employees`,
    `update public.quality_checks set total_issues = 0`,
    `insert into public.quality_employees (organization_id, name) values ('${ORG_A}', 'x')`
  ]) {
    await assert.rejects(as("anon", sql), /permission denied/, sql);
  }
});

test("future tables, sequences and functions give customers nothing and the server what it needs", async () => {
  await db.exec(`
    create table public.zz_future_table (id bigserial primary key, organization_id uuid);
    create sequence public.zz_future_seq;
    create function public.zz_future_fn() returns int language sql as $$ select 1 $$;
  `);
  const table = (role: string) => tablePrivileges(role).then((t) => t.zz_future_table);
  assert.equal(await table("anon"), "");
  assert.equal(await table("authenticated"), "");
  for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE"]) assert.ok((await table("service_role")).includes(p));

  const { rows } = await db.query<Record<string, boolean>>(`
    select has_sequence_privilege('anon', 'public.zz_future_seq', 'USAGE') anon_seq,
           has_sequence_privilege('authenticated', 'public.zz_future_seq', 'UPDATE') auth_seq,
           has_sequence_privilege('service_role', 'public.zz_future_seq', 'USAGE') svc_seq,
           has_sequence_privilege('service_role', 'public.zz_future_table_id_seq', 'USAGE') svc_serial,
           has_function_privilege('anon', 'public.zz_future_fn()', 'EXECUTE') anon_fn,
           has_function_privilege('authenticated', 'public.zz_future_fn()', 'EXECUTE') auth_fn,
           has_function_privilege('service_role', 'public.zz_future_fn()', 'EXECUTE') svc_fn`);
  assert.deepEqual(rows[0], {
    anon_seq: false, auth_seq: false, svc_seq: true, svc_serial: true, anon_fn: false, auth_fn: false, svc_fn: true
  });
  await as("service_role", `insert into public.zz_future_table (organization_id) values (null)`);
  await db.exec(`drop table public.zz_future_table; drop sequence public.zz_future_seq; drop function public.zz_future_fn();`);
});

test("0173 is safe to re-run and repairs a later broad grant", async () => {
  await db.exec(`grant all on table public.varieties to authenticated, anon;`);
  await db.exec(readMigration(LOCKDOWN));
  assert.equal((await tablePrivileges("authenticated")).varieties, "");
  assert.equal((await tablePrivileges("anon")).varieties, "");
  assert.equal((await tablePrivileges("authenticated")).memberships, "SELECT");
});

test("0173's own assertions abort when a customer write policy it does not know about exists", async () => {
  await assert.rejects(
    db.transaction(async (tx) => {
      try {
        await tx.exec(`create policy zz_new_write on public.varieties for insert to authenticated with check (true);`);
        await tx.exec(readMigration(LOCKDOWN));
      } finally {
        await tx.rollback();
      }
    }),
    /customer write policies remain: varieties\.zz_new_write/
  );
});

test("0174-0176 leave anon nothing and remove the display keys, keeping the quality data", async () => {
  await db.exec(readMigration(DISPLAY_KEYS));
  await db.exec(readMigration(REMOVE_DISPLAY_ANON));
  await db.exec(readMigration(REMOVE_DISPLAY_KEYS));

  assert.deepEqual(await columnGrants("anon"), []);
  for (const [t, p] of Object.entries(await tablePrivileges("anon"))) assert.equal(p, "", `anon on ${t}`);
  assert.deepEqual(await executableFunctions("anon"), []);
  const { rows: anonPolicies } = await db.query<{ p: string }>(
    `select pol.polname p from pg_policy pol join pg_class c on c.oid = pol.polrelid
      where c.relnamespace = 'public'::regnamespace and ('anon'::regrole = any(pol.polroles) or 0::oid = any(pol.polroles))`
  );
  assert.deepEqual(anonPolicies, []);
  assert.deepEqual(await audit(), []);

  for (const sql of [
    `select employee_id, stems_checked, total_issues, checked_at, organization_id from public.quality_checks`,
    `select id, name, organization_id, active from public.quality_employees`
  ]) {
    await assert.rejects(as("anon", sql), /permission denied/, sql);
  }

  // 0176 removed 0174's objects; the quality data and the server's access to it remain.
  const { rows: gone } = await db.query<{ t: string | null; f: number }>(
    `select to_regclass('public.organization_display_keys')::text t,
            (select count(*)::int from pg_proc where proname = 'quality_display_summary') f`
  );
  assert.deepEqual(gone, [{ t: null, f: 0 }]);
  const quality = await as<{ stems_checked: number }>("service_role", `select stems_checked from public.quality_checks where organization_id = '${ORG_A}'`);
  assert.deepEqual(quality.map((r) => r.stems_checked), [10]);

  // Authenticated access is unchanged.
  assert.equal((await tablePrivileges("authenticated")).memberships, "SELECT");
  assert.deepEqual(await executableFunctions("authenticated"), ["is_org_member(uuid)"]);

  // Safe to re-run.
  await db.exec(readMigration(REMOVE_DISPLAY_ANON));
  await db.exec(readMigration(REMOVE_DISPLAY_KEYS));
  assert.deepEqual(await audit(), []);
});

test("0175 also removes an anonymous policy or column grant it does not know by name", async () => {
  await db.exec(`
    create policy zz_anon_read on public.varieties for select to anon using (organization_id is not null);
    grant select (name) on table public.varieties to anon;
  `);
  await db.exec(readMigration(REMOVE_DISPLAY_ANON));
  assert.deepEqual(await columnGrants("anon"), []);
  assert.deepEqual(await audit(), []);
});

const IPM_TABLES = [
  "organization_sites",
  "greenhouse_phase_entrances",
  "greenhouse_row_entrances",
  "organization_settings",
  "organization_settings_events",
  "user_display_preferences"
];

test("0177 (IPM foundation) gives customers nothing, keeps settings history append-only and leaves the layout unchanged", async () => {
  const layout = `select coalesce(string_agg(md5(row(g.id, g.organization_id, g.type, g.name, g.status)::text), ',' order by g.id), '') h,
                         count(*)::int n from public.greenhouse_groups g`;
  await db.exec(`insert into public.greenhouse_groups (organization_id, type, name) values ('${ORG_A}', 'phase', 'Phase 1')`);
  const before = (await db.query<{ h: string; n: number }>(layout)).rows[0];

  await db.exec(readMigration(IPM_FOUNDATION));
  assert.deepEqual(await audit(), []);

  // Existing phases keep every value and have no site.
  assert.deepEqual((await db.query<{ h: string; n: number }>(layout)).rows[0], before);
  assert.equal((await db.query<{ n: number }>(`select count(*)::int n from public.greenhouse_groups where site_id is not null`)).rows[0].n, 0);

  const anon = await tablePrivileges("anon");
  const authenticated = await tablePrivileges("authenticated");
  const service = await tablePrivileges("service_role");
  for (const t of IPM_TABLES) {
    assert.equal(anon[t], "", `anon on ${t}`);
    assert.equal(authenticated[t], "", `authenticated on ${t}`);
    assert.equal(service[t], t === "organization_settings_events" ? "INSERT,SELECT" : "DELETE,INSERT,SELECT,UPDATE", `service_role on ${t}`);
  }
  assert.deepEqual(await executableFunctions("anon"), []);
  assert.deepEqual(await executableFunctions("authenticated"), ["is_org_member(uuid)"]);
  for (const t of IPM_TABLES) {
    await assert.rejects(as("authenticated", `select * from public.${t}`, USER_A), /permission denied/, `authenticated read ${t}`);
    await assert.rejects(as("anon", `select * from public.${t}`), /permission denied/, `anon read ${t}`);
  }

  // Every settings change is recorded by the trigger; an unchanged save adds nothing.
  await db.exec(`
    set role service_role;
    insert into public.organization_settings (organization_id, currency, updated_by) values ('${ORG_A}', 'USD', '${USER_A}');
    update public.organization_settings set updated_at = now() where organization_id = '${ORG_A}';
    update public.organization_settings set length_unit = 'ft' where organization_id = '${ORG_A}';
    reset role;
  `);
  const events = await db.query<{ currency: string; length_unit: string }>(
    `select currency, length_unit from public.organization_settings_events where organization_id = '${ORG_A}' order by created_at, length_unit`
  );
  assert.deepEqual(events.rows, [
    { currency: "USD", length_unit: "ft" },
    { currency: "USD", length_unit: "m" }
  ].sort((a, b) => a.length_unit.localeCompare(b.length_unit)));

  // The history can't be changed, deleted or truncated, by the server or the table owner.
  await assert.rejects(as("service_role", `update public.organization_settings_events set currency = 'EUR'`), /permission denied/);
  await assert.rejects(as("service_role", `delete from public.organization_settings_events`), /permission denied/);
  await assert.rejects(as("service_role", `truncate public.organization_settings_events`), /permission denied|not allowed/);
  for (const sql of [
    `update public.organization_settings_events set currency = 'EUR'`,
    `delete from public.organization_settings_events`,
    `truncate public.organization_settings_events`
  ]) {
    await assert.rejects(
      db.transaction(async (tx) => {
        try {
          await tx.query(sql);
        } finally {
          await tx.rollback();
        }
      }),
      /can't be changed or deleted|TRUNCATE is not allowed/,
      `owner: ${sql}`
    );
  }

  // A phase's site and entrance stay inside its organization.
  const phase = (await db.query<{ id: string }>(`select id from public.greenhouse_groups where organization_id = '${ORG_A}' and name = 'Phase 1'`)).rows[0].id;
  await db.exec(`insert into public.organization_sites (organization_id, name) values ('${ORG_B}', 'B site')`);
  await assert.rejects(
    db.exec(`update public.greenhouse_groups set site_id = (select id from public.organization_sites where organization_id = '${ORG_B}') where id = '${phase}'`),
    /foreign key/
  );
  await assert.rejects(
    db.exec(`insert into public.greenhouse_phase_entrances (organization_id, group_id, entrance_end) values ('${ORG_B}', '${phase}', 'north')`),
    /entrance must be for a phase of its organization/
  );

  // Safe to re-run.
  await db.exec(readMigration(IPM_FOUNDATION));
  assert.deepEqual(await audit(), []);
});

const PLATFORM_TABLES = ["platform_permissions", "platform_staff", "platform_staff_events"];
const SET_STAFF = "public.platform_staff_set(uuid, text, uuid, text[], timestamptz, integer, text)";

/** Calls platform_staff_set as service_role (rolled back unless keep). */
function setStaff(args: { actor: string; aal: string; staff: string; perms: string[]; expires?: string | null; version: number | null; reason?: string }) {
  const perms = `array[${args.perms.map((p) => `'${p}'`).join(", ")}]::text[]`;
  return `select public.platform_staff_set('${args.actor}', '${args.aal}', '${args.staff}', ${perms},
            ${args.expires ? `'${args.expires}'` : "null"}, ${args.version ?? "null"}, '${args.reason ?? "Catalog work"}') r`;
}

test("0178 (platform staff) gives customers nothing, lets the server change staff only through platform_staff_set, and keeps history append-only", async () => {
  await db.exec(readMigration(PLATFORM_STAFF));
  assert.deepEqual(await audit(), []);

  const anon = await tablePrivileges("anon");
  const authenticated = await tablePrivileges("authenticated");
  const service = await tablePrivileges("service_role");
  for (const t of PLATFORM_TABLES) {
    assert.equal(anon[t], "", `anon on ${t}`);
    assert.equal(authenticated[t], "", `authenticated on ${t}`);
    assert.equal(service[t], "SELECT", `service_role on ${t}`);
    await assert.rejects(as("authenticated", `select * from public.${t}`, USER_A), /permission denied/, `authenticated read ${t}`);
    await assert.rejects(as("anon", `select * from public.${t}`), /permission denied/, `anon read ${t}`);
  }
  assert.deepEqual(await executableFunctions("anon"), []);
  assert.deepEqual(await executableFunctions("authenticated"), ["is_org_member(uuid)"]);
  await assert.rejects(as("authenticated", setStaff({ actor: USER_A, aal: "aal2", staff: USER_B, perms: ["catalog:view_drafts"], version: null }), USER_A), /permission denied/);
  await assert.rejects(as("authenticated", `select public.platform_staff_effective_permissions('${USER_A}')`, USER_A), /permission denied/);

  // The server can't write the tables directly, so no change can skip validation or its event.
  await assert.rejects(
    as("service_role", `insert into public.platform_staff (user_id, status, permissions, granted_by, updated_by)
                        values ('${USER_B}', 'active', '{catalog:view_drafts}', '${USER_A}', '${USER_A}')`),
    /permission denied/
  );
  await assert.rejects(
    as("service_role", `insert into public.platform_staff_events (staff_user_id, actor_user_id, actor_aal, action, new_status, previous_permissions, new_permissions, staff_version, reason)
                        values ('${USER_B}', '${USER_A}', 'aal2', 'grant', 'active', '{}', '{catalog:view_drafts}', 1, 'forged')`),
    /permission denied/
  );

  // The writer refuses what the rules forbid.
  const refused: [Parameters<typeof setStaff>[0], RegExp][] = [
    [{ actor: USER_A, aal: "aal1", staff: USER_B, perms: ["catalog:view_drafts"], version: null }, /Multi-factor authentication is required/],
    [{ actor: USER_A, aal: "aal2", staff: USER_A, perms: ["catalog:view_drafts"], version: null }, /can't change your own/],
    [{ actor: USER_A, aal: "aal2", staff: USER_B, perms: ["platform:manage_staff"], version: null }, /Unknown platform permission/],
    [{ actor: USER_A, aal: "aal2", staff: USER_B, perms: ["catalog:publish"], version: null }, /missing what it requires/],
    [{ actor: USER_A, aal: "aal2", staff: USER_B, perms: ["catalog:view_drafts"], version: null, reason: "x" }, /A reason is required/],
    [{ actor: USER_A, aal: "aal2", staff: USER_B, perms: ["catalog:view_drafts"], version: null, expires: "2000-01-01T00:00:00Z" }, /expiry must be in the future/],
    [{ actor: USER_A, aal: "aal2", staff: USER_B, perms: ["catalog:view_drafts"], version: 3 }, /changed since you loaded them/],
    [{ actor: USER_A, aal: "aal2", staff: "cccccccc-0000-4000-8000-0000000000c1", perms: ["catalog:view_drafts"], version: null }, /User not found/]
  ];
  for (const [args, expected] of refused) {
    await assert.rejects(as("service_role", setStaff(args)), expected, JSON.stringify(args));
  }

  // A valid grant writes the staff row and its event together.
  await db.exec(`set role service_role; ${setStaff({ actor: USER_A, aal: "aal2", staff: USER_B, perms: ["catalog:publish", "catalog:view_drafts"], version: null })}; reset role;`);
  const staff = (await db.query<{ status: string; permissions: string[]; version: number }>(`select status, permissions, version from public.platform_staff`)).rows;
  assert.deepEqual(staff, [{ status: "active", permissions: ["catalog:publish", "catalog:view_drafts"], version: 1 }]);
  const events = (await db.query<{ action: string; actor_user_id: string; previous_permissions: string[]; new_permissions: string[]; reason: string }>(
    `select action, actor_user_id, previous_permissions, new_permissions, reason from public.platform_staff_events`
  )).rows;
  assert.deepEqual(events, [{ action: "grant", actor_user_id: USER_A, previous_permissions: [], new_permissions: ["catalog:publish", "catalog:view_drafts"], reason: "Catalog work" }]);
  assert.deepEqual(
    (await as<{ p: string[] }>("service_role", `select public.platform_staff_effective_permissions('${USER_B}') p`))[0].p,
    ["catalog:publish", "catalog:view_drafts"]
  );

  // Even the table owner can't store an unknown permission or skip a requirement.
  await assert.rejects(db.exec(`update public.platform_staff set permissions = '{catalog:edit_drafts}'`), /must be known, unique and include what they require/);
  await assert.rejects(db.exec(`update public.platform_staff set permissions = '{catalog:view_drafts,platform:manage_staff}'`), /must be known/);

  // The history can't be changed, deleted or truncated, by the server or the table owner.
  for (const sql of [
    `update public.platform_staff_events set reason = 'changed'`,
    `delete from public.platform_staff_events`,
    `truncate public.platform_staff_events`
  ]) {
    await assert.rejects(as("service_role", sql), /permission denied/, `service_role: ${sql}`);
    await assert.rejects(
      db.transaction(async (tx) => {
        try {
          await tx.query(sql);
        } finally {
          await tx.rollback();
        }
      }),
      /can't be changed or deleted|TRUNCATE is not allowed/,
      `owner: ${sql}`
    );
  }

  // Safe to re-run; existing grants are kept.
  await db.exec(readMigration(PLATFORM_STAFF));
  assert.deepEqual(await audit(), []);
  assert.equal((await db.query<{ n: number }>(`select count(*)::int n from public.platform_staff`)).rows[0].n, 1);
});

test("0179 (product libraries) gives customers nothing, lets the server only read, and keeps published versions immutable", async () => {
  await db.exec(readMigration(PRODUCT_LIBRARIES));
  assert.deepEqual(await audit(), []);

  const libraryTables = (await db.query<{ t: string }>(
    `select relname t from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname like 'input\\_%' order by 1`
  )).rows.map((r) => r.t);
  assert.ok(libraryTables.length >= 18, `library tables: ${libraryTables.join(", ")}`);
  const anon = await tablePrivileges("anon");
  const authenticated = await tablePrivileges("authenticated");
  const service = await tablePrivileges("service_role");
  for (const t of libraryTables) {
    assert.equal(anon[t], "", `anon on ${t}`);
    assert.equal(authenticated[t], "", `authenticated on ${t}`);
    assert.equal(service[t], "SELECT", `service_role on ${t}`);
    await assert.rejects(as("authenticated", `select * from public.${t}`, USER_A), /permission denied/, `authenticated read ${t}`);
  }
  assert.deepEqual(await executableFunctions("anon"), []);
  assert.deepEqual(await executableFunctions("authenticated"), ["is_org_member(uuid)"]);
  const bucket = (await db.query<{ public: boolean }>(`select public from storage.buckets where id = 'input-library'`)).rows;
  assert.deepEqual(bucket, [{ public: false }]);

  // The server writes only through the writers; a published version can't change, even for the table owner.
  const A = "'" + USER_A + "'";
  await assert.rejects(as("service_role", `insert into public.input_manufacturers (name, normalized_name, created_by, updated_by) values ('X', 'x', ${A}, ${A})`), /permission denied/);
  await assert.rejects(as("service_role", `select public.input_log('product', gen_random_uuid(), null, 'forged', ${A}, 'aal2', 'forged', '{}')`), /permission denied/);
  const m = (await as<{ r: { id: string } }>("service_role",
    `select public.input_directory_save(${A}, 'aal1', 'manufacturer', null, null, '{"name":"Example Maker (fictional)"}', 'Test record', '[]') r`))[0];
  assert.ok(m.r.id);

  // A customer storage policy open to every bucket would abort the migration.
  await db.exec(`create policy any_bucket_read on storage.objects for select to authenticated using (true)`);
  await assert.rejects(db.exec(readMigration(PRODUCT_LIBRARIES)), /a customer storage policy applies to every bucket/);
  await db.exec(`rollback; drop policy any_bucket_read on storage.objects`);

  // Safe to re-run.
  await db.exec(readMigration(PRODUCT_LIBRARIES));
  assert.deepEqual(await audit(), []);
});

test("0180 (library CSV import) gives customers nothing, lets the server only read, and keeps import history unchangeable", async () => {
  await db.exec(readMigration(LIBRARY_IMPORT));
  assert.deepEqual(await audit(), []);
  const anon = await tablePrivileges("anon");
  const authenticated = await tablePrivileges("authenticated");
  const service = await tablePrivileges("service_role");
  for (const t of ["input_imports", "input_import_groups"]) {
    assert.equal(anon[t], "", `anon on ${t}`);
    assert.equal(authenticated[t], "", `authenticated on ${t}`);
    assert.equal(service[t], "SELECT", `service_role on ${t}`);
  }
  assert.deepEqual(await executableFunctions("anon"), []);
  assert.deepEqual(await executableFunctions("authenticated"), ["is_org_member(uuid)"]);

  const A = "'" + USER_A + "'";
  await assert.rejects(as("service_role", `insert into public.input_imports (kind, file_name, file_sha256, file_size_bytes, row_count, created_by, created_aal) values ('suppliers', 'x.csv', '${"b".repeat(64)}', 1, 1, ${A}, 'aal1')`), /permission denied/);
  await assert.rejects(as("authenticated", `select public.input_import_stage(${A}, 'aal1', 'suppliers', 'x.csv', '${"b".repeat(64)}', 1, 1, '{}', '[]', 'imports/x.csv')`, USER_A), /permission denied/);
  // Stage and import one fictional supplier as the server would (kept, so the guards below have rows).
  const path = `imports/${"b".repeat(64)}.csv`;
  await db.query(`insert into storage.objects (bucket_id, name, version, metadata) values ('input-library-imports', $1, 'v1', '{}')`, [path]);
  await db.exec(`set role service_role`);
  const staged = (await db.query<{ r: { importId: string } }>(
    `select public.input_import_stage(${A}, 'aal1', 'suppliers', 'x.csv', '${"b".repeat(64)}', 10, 1, '{}',
       '[{"key":"row 2","rows":[2],"name":"Example Supplier (fictional)","status":"valid","payload":{"name":"Example Supplier (fictional)"}}]', '${path}') r`)).rows[0];
  const done = (await db.query<{ r: { imported: unknown[] } }>(
    `select public.input_import_commit(${A}, 'aal1', '${staged.r.importId}', array['row 2'], '{}', '{}') r`)).rows[0];
  await db.exec(`reset role`);
  assert.equal(done.r.imported.length, 1);
  await assert.rejects(db.query(`update public.input_imports set file_name = 'y.csv'`), /history can't be changed/);
  await assert.rejects(db.query(`delete from public.input_import_groups`), /history can't be changed/);
  await assert.rejects(db.query(`truncate public.input_imports cascade`));
  await assert.rejects(db.query(`delete from storage.objects where name = '${path}'`), /Imported files can't be deleted or replaced/);
  assert.deepEqual((await db.query(`select public from storage.buckets where id = 'input-library-imports'`)).rows, [{ public: false }]);

  // Safe to re-run.
  await db.exec(readMigration(LIBRARY_IMPORT));
  assert.deepEqual(await audit(), []);
});

test("0181 (customer catalog) gives customers nothing directly, lets the server only read, and keeps organization history", async () => {
  await db.exec(readMigration(CUSTOMER_CATALOG));
  assert.deepEqual(await audit(), []);
  const tables = ["organization_input_products", "organization_input_product_options", "organization_input_supplier_accounts", "organization_input_product_events"];
  const anon = await tablePrivileges("anon");
  const authenticated = await tablePrivileges("authenticated");
  const service = await tablePrivileges("service_role");
  for (const t of tables) {
    assert.equal(anon[t], "", `anon on ${t}`);
    assert.equal(authenticated[t], "", `authenticated on ${t}`);
    assert.equal(service[t], "SELECT", `service_role on ${t}`);
    await assert.rejects(as("authenticated", `select * from public.${t}`, USER_A), /permission denied/, `authenticated read ${t}`);
  }
  assert.deepEqual(await executableFunctions("anon"), []);
  assert.deepEqual(await executableFunctions("authenticated"), ["is_org_member(uuid)"]);
  const A = "'" + USER_A + "'";
  await assert.rejects(as("service_role", `insert into public.organization_input_product_events (organization_id, action, actor_user_id) values ('${ORG_A}', 'enabled', ${A})`), /permission denied/);
  await assert.rejects(as("service_role", `select public.input_catalog_log('${ORG_A}', null, null, null, 'enabled', ${A}, '{}')`), /permission denied/);
  await assert.rejects(as("authenticated", `select public.input_catalog_enable('${ORG_A}', ${A}, gen_random_uuid())`, USER_A), /permission denied/);
  // The server's writer refuses a product that isn't published, and someone outside the organization.
  await assert.rejects(as("service_role", `select public.input_catalog_enable('${ORG_A}', ${A}, gen_random_uuid())`), /isn't in the catalog/);
  await assert.rejects(as("service_role", `select public.input_catalog_enable('${ORG_B}', ${A}, gen_random_uuid())`), /Not a member/);

  // Safe to re-run.
  await db.exec(readMigration(CUSTOMER_CATALOG));
  assert.deepEqual(await audit(), []);
});

test("0182 (catalog requests) gives customers nothing directly, lets the server only read, and keeps request history and files", async () => {
  await db.exec(readMigration(CATALOG_REQUESTS));
  assert.deepEqual(await audit(), []);
  const tables = ["organization_input_requests", "organization_input_request_files", "organization_input_request_events"];
  const anon = await tablePrivileges("anon");
  const authenticated = await tablePrivileges("authenticated");
  const service = await tablePrivileges("service_role");
  for (const t of tables) {
    assert.equal(anon[t], "", `anon on ${t}`);
    assert.equal(authenticated[t], "", `authenticated on ${t}`);
    assert.equal(service[t], "SELECT", `service_role on ${t}`);
    await assert.rejects(as("authenticated", `select * from public.${t}`, USER_A), /permission denied/, `authenticated read ${t}`);
  }
  assert.deepEqual(await executableFunctions("anon"), []);
  assert.deepEqual(await executableFunctions("authenticated"), ["is_org_member(uuid)"]);
  const A = "'" + USER_A + "'";
  await assert.rejects(as("service_role", `insert into public.organization_input_requests (organization_id, kind, subject, created_by) values ('${ORG_A}', 'chemical', 'X product', ${A})`), /permission denied/);
  await assert.rejects(as("authenticated", `select public.input_request_create('${ORG_A}', ${A}, 'chemical', 'X product', null, null, null, null, null, null)`, USER_A), /permission denied/);
  await assert.rejects(as("authenticated", `select public.input_request_list_org('${ORG_A}', '{}')`, USER_A), /permission denied/);
  // The server's writer refuses someone outside the organization.
  await assert.rejects(as("service_role", `select public.input_request_create('${ORG_B}', ${A}, 'chemical', 'X product', null, null, null, null, null, null)`), /Not a member/);
  assert.deepEqual((await db.query(`select public from storage.buckets where id = 'input-library-requests'`)).rows, [{ public: false }]);

  // Safe to re-run.
  await db.exec(readMigration(CATALOG_REQUESTS));
  assert.deepEqual(await audit(), []);
});

test("0183 (chemical deactivation) keeps chemicals from being deleted or truncated and gives customers nothing new", async () => {
  const serviceBefore = (await tablePrivileges("service_role")).pest_chemicals;
  await db.exec(readMigration(CHEMICAL_DEACTIVATION));
  assert.deepEqual(await audit(), []);
  const anon = await tablePrivileges("anon");
  const authenticated = await tablePrivileges("authenticated");
  const service = await tablePrivileges("service_role");
  assert.equal(anon.pest_chemical_status_events, "");
  assert.equal(authenticated.pest_chemical_status_events, "");
  assert.equal(service.pest_chemical_status_events, "SELECT");
  assert.equal(anon.pest_chemicals, "");
  assert.equal(authenticated.pest_chemicals, "");
  // Only DELETE and TRUNCATE are taken from the server.
  assert.equal(service.pest_chemicals,
    serviceBefore.split(",").filter((p) => p !== "DELETE" && p !== "TRUNCATE").join(","));
  assert.deepEqual(await executableFunctions("anon"), []);
  assert.deepEqual(await executableFunctions("authenticated"), ["is_org_member(uuid)"]);
  for (const role of ["service_role", "postgres"]) {
    await assert.rejects(as(role, `truncate public.pest_chemicals cascade`), /permission denied|TRUNCATE is not allowed/, role);
  }
  await db.query(`insert into public.pest_chemicals (organization_id, name) values ($1, 'Kept')`, [ORG_A]);
  await assert.rejects(as("postgres", `delete from public.pest_chemicals`), /can't be deleted/);
  await assert.rejects(as("service_role", `delete from public.pest_chemicals`), /permission denied/);

  // Safe to re-run.
  await db.exec(readMigration(CHEMICAL_DEACTIVATION));
  assert.deepEqual(await audit(), []);
});

test("0184 (chemical catalog links) gives customers nothing, lets the server only read, and keeps link history", async () => {
  const chemicalsBefore = (await tablePrivileges("service_role")).pest_chemicals;
  await db.exec(readMigration(CHEMICAL_LINKS));
  assert.deepEqual(await audit(), []);
  const tables = ["pest_chemical_catalog_links", "pest_chemical_catalog_link_events", "pest_chemical_catalog_requests"];
  const anon = await tablePrivileges("anon");
  const authenticated = await tablePrivileges("authenticated");
  const service = await tablePrivileges("service_role");
  for (const t of tables) {
    assert.equal(anon[t], "", `anon on ${t}`);
    assert.equal(authenticated[t], "", `authenticated on ${t}`);
    assert.equal(service[t], "SELECT", `service_role on ${t}`);
    await assert.rejects(as("service_role", `truncate public.${t}`), /permission denied|TRUNCATE is not allowed/, t);
  }
  // Pest Control's own tables keep their privileges.
  assert.equal(service.pest_chemicals, chemicalsBefore);
  assert.deepEqual(await executableFunctions("anon"), []);
  assert.deepEqual(await executableFunctions("authenticated"), ["is_org_member(uuid)"]);
  const A = "'" + USER_A + "'";
  await assert.rejects(as("authenticated", `select public.pest_chemical_links_overview('${ORG_A}')`, USER_A), /permission denied/);
  // The server's writer refuses someone outside the organization.
  await assert.rejects(as("service_role", `select public.pest_chemical_unlink('${ORG_B}', ${A}, 'X', gen_random_uuid(), 1, 'Reason')`), /Not a member/);

  // Safe to re-run.
  await db.exec(readMigration(CHEMICAL_LINKS));
  assert.deepEqual(await audit(), []);
});

test("0185 (regulatory eligibility) gives customers nothing new and leaves every table's privileges as they were", async () => {
  const before = { anon: await tablePrivileges("anon"), authenticated: await tablePrivileges("authenticated"), service: await tablePrivileges("service_role") };
  await db.exec(readMigration(REGULATORY_ELIGIBILITY));
  assert.deepEqual(await audit(), []);
  assert.deepEqual(await tablePrivileges("anon"), before.anon);
  assert.deepEqual(await tablePrivileges("authenticated"), before.authenticated);
  assert.deepEqual(await tablePrivileges("service_role"), before.service);
  assert.deepEqual(await executableFunctions("anon"), []);
  assert.deepEqual(await executableFunctions("authenticated"), ["is_org_member(uuid)"]);
  await assert.rejects(as("authenticated", `select public.pest_chemicals_eligibility('${ORG_A}')`, USER_A), /permission denied/);
  // Settings history stays append-only with the new column.
  await assert.rejects(as("service_role", `update public.organization_settings_events set regulatory_country = 'CA'`), /permission denied|can't be changed/);

  // Safe to re-run.
  await db.exec(readMigration(REGULATORY_ELIGIBILITY));
  assert.deepEqual(await audit(), []);
});

test("0186 (negotiated prices) gives customers nothing, lets the server only read, and keeps price history", async () => {
  const optionsBefore = (await tablePrivileges("service_role")).organization_input_product_options;
  await db.exec(readMigration(INPUT_PRICES));
  assert.deepEqual(await audit(), []);
  const tables = ["organization_input_price_entries", "organization_input_price_slots", "organization_input_price_confirmations"];
  const anon = await tablePrivileges("anon");
  const authenticated = await tablePrivileges("authenticated");
  const service = await tablePrivileges("service_role");
  for (const t of tables) {
    assert.equal(anon[t], "", `anon on ${t}`);
    assert.equal(authenticated[t], "", `authenticated on ${t}`);
    assert.equal(service[t], "SELECT", `service_role on ${t}`);
    await assert.rejects(as("service_role", `truncate public.${t}`), /permission denied|TRUNCATE is not allowed/, t);
  }
  assert.equal(service.organization_input_product_options, optionsBefore);
  assert.deepEqual(await executableFunctions("anon"), []);
  assert.deepEqual(await executableFunctions("authenticated"), ["is_org_member(uuid)"]);
  const A = "'" + USER_A + "'";
  await assert.rejects(as("authenticated", `select public.input_prices_year('${ORG_A}', 2027)`, USER_A), /permission denied/);
  await assert.rejects(as("service_role", `select public.input_price_lock_option('${ORG_A}', gen_random_uuid())`), /permission denied/);
  // The server's writer refuses someone outside the organization.
  await assert.rejects(as("service_role", `select public.input_price_set('${ORG_B}', ${A}, 'X', gen_random_uuid(), '2027-01-01', 10, 'CAD', null, null, null)`), /Not a member/);

  // Safe to re-run.
  await db.exec(readMigration(INPUT_PRICES));
  assert.deepEqual(await audit(), []);
});
