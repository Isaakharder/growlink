import { test } from "node:test";
import assert from "node:assert/strict";
import { ilikeAnyFilter } from "../postgrestSearch";

test("ordinary search text becomes a quoted substring match on each column", () => {
  assert.equal(ilikeAnyFilter(["name", "asset_code"], " Pump 3 "), `name.ilike."%Pump 3%",asset_code.ilike."%Pump 3%"`);
  assert.equal(ilikeAnyFilter(["name"], "Sprayer A-12/B #4"), `name.ilike."%Sprayer A-12/B #4%"`);
  assert.equal(ilikeAnyFilter(["name"], "Café façade"), `name.ilike."%Café façade%"`);
});

test("filter syntax in the term cannot add conditions or break out of the value", () => {
  for (const term of [
    `x%,organization_id.neq.00000000-0000-0000-0000-000000000000`,
    `a",or(id.not.is.null),name.ilike."b`,
    `x)` + `,id.gt.0`,
    `ok \\"%*:()`
  ]) {
    const filter = ilikeAnyFilter(["name"], term) ?? "";
    const value = filter.slice(`name.ilike."%`.length, -2);
    assert.ok(filter.startsWith(`name.ilike."%`) && filter.endsWith(`%"`), filter);
    assert.doesNotMatch(value, /[,()"\\:*%]/, filter);
  }
});

test("nothing searchable left: no filter", () => {
  assert.equal(ilikeAnyFilter(["name"], "  ()%,  "), null);
});

test("long terms are capped", () => {
  const filter = ilikeAnyFilter(["name"], "a".repeat(500)) as string;
  assert.ok(filter.length < 120);
});
