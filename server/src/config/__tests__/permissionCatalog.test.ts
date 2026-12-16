// The server's permission catalog must list exactly the keys the customer
// Settings page offers, or edits would be refused (server stricter) or keys
// would be stored that no screen shows (client looser).
// Run: node --require tsx/cjs --test src/config/__tests__/permissionCatalog.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import path from "path";
import { PERMISSION_KEYS } from "../permissionCatalog";

test("server catalog matches the keys on the Settings page", () => {
  const settings = readFileSync(path.resolve(__dirname, "../../../../client/src/pages/SettingsPage.tsx"), "utf8");
  const start = settings.indexOf("const PERMISSION_GROUPS");
  assert.ok(start >= 0, "PERMISSION_GROUPS not found");
  const block = settings.slice(start, settings.indexOf("];", start));
  const clientKeys = [...block.matchAll(/key:\s*"([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual([...PERMISSION_KEYS].sort(), clientKeys);
});
