// The app hides what the server would refuse, so both sides must agree on
// which permission keys belong to which feature.
// Run: node --require tsx/cjs --test src/config/__tests__/features.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import path from "path";
import { FEATURES, FEATURE_KEYS, featureForPermissionKey } from "../features";
import { PERMISSION_KEYS } from "../permissionCatalog";

test("client lib/features.ts lists the same features and permission keys as the server", () => {
  const client = readFileSync(path.resolve(__dirname, "../../../../client/src/lib/features.ts"), "utf8");
  const start = client.indexOf("FEATURE_PERMISSION_KEYS");
  const block = client.slice(start, client.indexOf("};", start));
  const clientMap: Record<string, string[]> = {};
  for (const m of block.matchAll(/(\w+):\s*\[([^\]]*)\]/g)) {
    clientMap[m[1]] = [...m[2].matchAll(/"([^"]+)"/g)].map((k) => k[1]);
  }
  const serverMap = Object.fromEntries(FEATURE_KEYS.map((k) => [k, [...FEATURES[k].permissionKeys]]));
  assert.deepEqual(clientMap, serverMap);
});

test("every live feature's keys are in the permission catalog; coming-soon IPM's are not yet", () => {
  for (const key of FEATURES.food_safety.permissionKeys) assert.ok((PERMISSION_KEYS as readonly string[]).includes(key), key);
  for (const key of FEATURES.ipm.permissionKeys) assert.ok(!(PERMISSION_KEYS as readonly string[]).includes(key), key);
  assert.equal(featureForPermissionKey("yield:view"), null);
  assert.equal(featureForPermissionKey("mobile:food_safety"), "food_safety");
});
