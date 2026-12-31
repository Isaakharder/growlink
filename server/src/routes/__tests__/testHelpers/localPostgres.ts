// A throwaway PostgreSQL cluster for tests that need several real sessions at
// once (PGlite has only one), driven through psql. Used only when
// GROWLINK_TEST_PG_BIN names a folder holding initdb, pg_ctl and psql (for
// example "C:/Program Files/PostgreSQL/18/bin"); otherwise the tests that use
// it are skipped.
//
// The cluster is created in a new temporary folder, listens on 127.0.0.1 on a
// free port with trust authentication, and is stopped and deleted afterwards.
// It never connects to any other database.
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "child_process";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import net from "net";
import os from "os";
import path from "path";

const DB = "growlink_test";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

export class LocalPostgres {
  private dir = "";
  port = 0;
  private sessions: PsqlSession[] = [];

  private constructor(private bin: string) {}

  /** null when GROWLINK_TEST_PG_BIN isn't set: skip the test. */
  static fromEnv(): LocalPostgres | null {
    const bin = process.env.GROWLINK_TEST_PG_BIN;
    return bin ? new LocalPostgres(bin) : null;
  }

  private exe(name: string) {
    return path.join(this.bin, process.platform === "win32" ? `${name}.exe` : name);
  }

  async start() {
    this.dir = mkdtempSync(path.join(os.tmpdir(), "growlink-pg-"));
    this.port = await freePort();
    const data = path.join(this.dir, "data");
    const init = spawnSync(this.exe("initdb"), ["-D", data, "-U", "postgres", "--auth=trust", "-E", "UTF8", "--locale=C"], { encoding: "utf8" });
    if (init.status !== 0) throw new Error(`initdb failed: ${init.stderr}`);
    // The server outlives pg_ctl and would keep inherited pipes open, so
    // pg_ctl gets none; its messages are in log.txt.
    const start = spawnSync(this.exe("pg_ctl"), ["-D", data, "-o", `-p ${this.port} -c listen_addresses=127.0.0.1 -c max_connections=20`,
      "-l", path.join(this.dir, "log.txt"), "-w", "-t", "60", "start"], { stdio: "ignore" });
    if (start.status !== 0) throw new Error(`pg_ctl start failed; see ${path.join(this.dir, "log.txt")}`);
    this.psql(["-d", "postgres", "-c", `create database ${DB}`]);
  }

  async stop() {
    for (const s of this.sessions) s.close();
    if (!this.dir) return;
    spawnSync(this.exe("pg_ctl"), ["-D", path.join(this.dir, "data"), "-m", "immediate", "-w", "stop"], { stdio: "ignore" });
    rmSync(this.dir, { recursive: true, force: true });
    this.dir = "";
  }

  private psql(args: string[]) {
    const r = spawnSync(this.exe("psql"), ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", String(this.port), "-U", "postgres", ...args],
      { encoding: "utf8", env: { ...process.env, PGCLIENTENCODING: "UTF8" }, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`psql failed: ${r.stderr}`);
    return r.stdout;
  }

  /** Runs a whole SQL script (a migration, a schema) and throws on its first error. */
  exec(sql: string, label = "script") {
    const file = path.join(this.dir, `${label.replace(/[^a-z0-9_.-]/gi, "_")}.sql`);
    writeFileSync(file, sql, "utf8");
    return this.psql(["-d", DB, "-f", file]);
  }

  /** One row per line, columns separated by |. */
  query(sql: string): string[] {
    return this.psql(["-d", DB, "-A", "-t", "-c", sql]).split(/\r?\n/).filter((l) => l !== "");
  }

  async session(): Promise<PsqlSession> {
    const s = new PsqlSession(spawn(this.exe("psql"), ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=0", "-h", "127.0.0.1",
      "-p", String(this.port), "-U", "postgres", "-d", DB], { env: { ...process.env, PGCLIENTENCODING: "UTF8" } }));
    this.sessions.push(s);
    const r = await s.run("select pg_backend_pid();");
    s.pid = Number(r.rows[0]);
    return s;
  }

  /** Waits until session `pid` is waiting for a lock held by another session. */
  async waitUntilBlocked(pid: number, timeoutMs = 15000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const [w] = this.query(`select coalesce(wait_event_type, '') from pg_stat_activity where pid = ${pid}`);
      if (w === "Lock") return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`session ${pid} never waited for a lock`);
  }
}

/** One psql connection. run() resolves when the statement(s) finish, so a
 *  statement waiting for a lock stays pending until the lock is released. */
export class PsqlSession {
  pid = 0;
  private out = "";
  private err = "";
  private n = 0;
  private waiters: (() => void)[] = [];
  private closed = false;

  constructor(private proc: ChildProcessWithoutNullStreams) {
    proc.stdout.on("data", (d) => { this.out += String(d); this.poke(); });
    proc.stderr.on("data", (d) => { this.err += String(d); this.poke(); });
  }

  private poke() {
    for (const w of [...this.waiters]) w();
  }

  run(sql: string): Promise<{ rows: string[]; error: string | null }> {
    const marker = `@@done-${++this.n}@@`;
    this.proc.stdin.write(`${sql}\n\\echo ${marker}\n\\warn ${marker}\n`);
    return new Promise((resolve) => {
      const check = () => {
        const o = this.out.indexOf(marker);
        const e = this.err.indexOf(marker);
        if (o < 0 || e < 0) return;
        this.waiters = this.waiters.filter((w) => w !== check);
        const outText = this.out.slice(0, o);
        const errText = this.err.slice(0, e);
        this.out = this.out.slice(o + marker.length);
        this.err = this.err.slice(e + marker.length);
        const rows = outText.split(/\r?\n/).filter((l) => l !== "");
        const errors = errText.split(/\r?\n/).filter((l) => /^(ERROR|FATAL):/.test(l));
        resolve({ rows, error: errors.length ? errors.join("\n") : null });
      };
      this.waiters.push(check);
      check();
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.proc.stdin.end();
    this.proc.kill();
  }
}
