// Automated tests must never reach a production database.
//
// server/.env points at the production Supabase project, and several test
// files load it (`import "dotenv/config"`). Every Supabase client the server
// creates sends its requests through guardedFetch: during an automated test
// run it refuses any request that isn't to a local database, or to the one
// isolated test project named in GROWLINK_TEST_SUPABASE_URL — and the
// production project is refused even if it is named there. Nothing is sent,
// so a refused test fails without touching data.
//
// Outside tests (the running server, scripts), requests pass through unchanged.

/** Supabase project refs that are production. Tests may never connect to these. */
export const PRODUCTION_SUPABASE_PROJECT_REFS = ["revkaepkvgfeumtykibq"];

/** Env var naming the isolated Supabase project tests may use (full URL, e.g. https://<ref>.supabase.co). */
export const TEST_DATABASE_URL_ENV = "GROWLINK_TEST_SUPABASE_URL";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

type Env = Record<string, string | undefined>;

/** True inside node --test / Vitest, or when a *.test.* file is run directly. */
export function isAutomatedTestRun(env: Env = process.env, argv: string[] = process.argv): boolean {
  if (env.NODE_TEST_CONTEXT || env.VITEST || env.NODE_ENV === "test") return true;
  const script = argv[1] ?? "";
  return /\.test\.[cm]?[jt]sx?$/.test(script) || /[\\/]__tests__[\\/]/.test(script);
}

function projectRef(host: string): string | null {
  const match = /^([a-z0-9]+)\.supabase\.(co|in)$/.exec(host);
  return match ? match[1] : null;
}

/** Why a URL is refused for tests, or null when tests may use it. */
export function refusalReason(target: string, env: Env = process.env): string | null {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return `not a valid URL (${target})`;
  }
  const host = url.hostname.toLowerCase();
  const ref = projectRef(host);
  if (ref && PRODUCTION_SUPABASE_PROJECT_REFS.includes(ref)) {
    return `${host} is the production Supabase project`;
  }
  if (LOCAL_HOSTS.has(host)) return null;

  const declared = env[TEST_DATABASE_URL_ENV];
  if (declared) {
    try {
      if (new URL(declared).host.toLowerCase() === url.host.toLowerCase()) return null;
    } catch {
      return `${TEST_DATABASE_URL_ENV} is not a valid URL`;
    }
  }
  return `${host} is not a local database or the isolated test project in ${TEST_DATABASE_URL_ENV}`;
}

export class TestDatabaseRefusedError extends Error {}

/**
 * Set to "1" to make the server's Supabase clients read-only for this
 * process: only GET and HEAD requests are sent (PostgREST reads); inserts,
 * updates, deletes and RPC calls are refused before anything is sent. Used by
 * the Daily Yield retention dry run.
 */
export const READ_ONLY_ENV = "GROWLINK_DB_READ_ONLY";

export class ReadOnlyDatabaseError extends Error {}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase();
  if (typeof input === "object" && "method" in input && typeof input.method === "string") return input.method.toUpperCase();
  return "GET";
}

/**
 * fetch for Supabase clients. In an automated test run, a request to a
 * refused host throws before anything is sent. In read-only mode, any
 * request that isn't a read throws before anything is sent.
 */
export function createGuardedFetch(
  label: string,
  baseFetch: typeof fetch = (...args) => fetch(...args),
  env: Env = process.env,
  argv: string[] = process.argv
): typeof fetch {
  return (input, init) => {
    if (env[READ_ONLY_ENV] === "1") {
      const method = requestMethod(input, init);
      if (method !== "GET" && method !== "HEAD") {
        const message = `Refusing ${method} to ${label}: this process is read-only (${READ_ONLY_ENV}=1).`;
        console.error(message);
        return Promise.reject(new ReadOnlyDatabaseError(message));
      }
    }
    if (isAutomatedTestRun(env, argv)) {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const reason = refusalReason(target, env);
      if (reason) {
        const message =
          `Refusing to connect to ${label} from an automated test: ${reason}. ` +
          `Use a PGlite test database, a local Supabase, or set ${TEST_DATABASE_URL_ENV} to an isolated test project.`;
        console.error(message);
        return Promise.reject(new TestDatabaseRefusedError(message));
      }
    }
    return baseFetch(input, init);
  };
}
