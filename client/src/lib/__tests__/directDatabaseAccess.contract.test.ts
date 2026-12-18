// Contract: the app talks to the database directly (with the user's own
// Supabase session) for exactly two reads; everything else goes through the
// GrowLink server API. The database grants signed-in users SELECT on these two
// tables only (migration 0173), so any new direct table access, write, RPC,
// storage or realtime call here would fail in production. Route it through the
// server instead, or change the database grants deliberately in a migration.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../..");

const ALLOWED_TABLES = ["memberships", "organizations"];
const WRITE_METHODS = ["insert", "update", "upsert", "delete"];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue;
      out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

type Finding = { file: string; detail: string };

/** Every `.from("<literal>")` call: the table name and the call chain up to the end of the statement. */
function tableCalls(source: string) {
  const calls: { table: string; chain: string }[] = [];
  const re = /\.from\(\s*(["'`])([^"'`]+)\1\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const rest = source.slice(m.index + m[0].length);
    const end = rest.search(/;|\n\s*\n/);
    calls.push({ table: m[2], chain: end === -1 ? rest : rest.slice(0, end) });
  }
  return calls;
}

function scan() {
  const findings: Finding[] = [];
  const tables = new Set<string>();
  for (const file of sourceFiles(SRC)) {
    const source = readFileSync(file, "utf8");
    const rel = path.relative(SRC, file).split(path.sep).join("/");

    for (const { table, chain } of tableCalls(source)) {
      tables.add(table);
      if (!ALLOWED_TABLES.includes(table)) findings.push({ file: rel, detail: `direct access to "${table}"` });
      for (const method of WRITE_METHODS) {
        if (new RegExp(`\\.${method}\\s*\\(`).test(chain)) {
          findings.push({ file: rel, detail: `direct ${method} on "${table}"` });
        }
      }
      if (!/\.select\s*\(/.test(chain)) findings.push({ file: rel, detail: `"${table}" accessed without .select()` });
    }
    if (/\.rpc\s*\(/.test(source)) findings.push({ file: rel, detail: "direct RPC call" });
    if (/\bsupabase\s*\.\s*storage\b|\.storage\s*\.\s*from\s*\(/.test(source)) {
      findings.push({ file: rel, detail: "direct storage access" });
    }
    if (/\bsupabase\s*\.\s*(channel|removeChannel|realtime)\b/.test(source)) {
      findings.push({ file: rel, detail: "direct realtime access" });
    }
    if (/\bsupabase\s*\.\s*schema\s*\(/.test(source)) findings.push({ file: rel, detail: "direct schema access" });
  }
  return { findings, tables };
}

describe("direct database access contract", () => {
  const { findings, tables } = scan();

  it("only reads memberships and organizations directly; no writes, RPC, storage or realtime", () => {
    expect(findings).toEqual([]);
  });

  it("still finds the two known direct reads (the scan is looking at real code)", () => {
    expect([...tables].sort()).toEqual(ALLOWED_TABLES);
  });

  it("flags the kinds of access it is meant to catch", () => {
    const calls = tableCalls(`
      await supabase.from("varieties").select("id");
      await supabase
        .from("memberships")
        .update({ role: "owner" })
        .eq("user_id", id);
    `);
    expect(calls.map((c) => c.table)).toEqual(["varieties", "memberships"]);
    expect(/\.update\s*\(/.test(calls[1].chain)).toBe(true);
    expect(tableCalls(`const rows = Array.from(items);`)).toEqual([]);
  });
});
