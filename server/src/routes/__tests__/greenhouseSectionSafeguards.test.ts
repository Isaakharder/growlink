// Unit tests for the protected section/row save helpers. No database.
// Run: node --require tsx/cjs --test src/routes/__tests__/greenhouseSectionSafeguards.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mapSafeguardError,
  parseConfirmation,
  parseOverwriteCorrections,
  publicPlan,
  toSectionRpcPayload
} from "../greenhouseSectionSafeguards";

test("a missing or malformed confirmation never matches a plan (-1)", () => {
  assert.deepEqual(parseConfirmation({}), { rows_to_remove: -1, valve_links_removed: -1, corrected_rows_overwritten: -1 });
  assert.deepEqual(parseConfirmation({ confirm: { rows_to_remove: "35", valve_links_removed: 1.5, corrected_rows_overwritten: -2 } }), {
    rows_to_remove: -1,
    valve_links_removed: -1,
    corrected_rows_overwritten: -1
  });
  assert.deepEqual(parseConfirmation(null), { rows_to_remove: -1, valve_links_removed: -1, corrected_rows_overwritten: -1 });
});

test("a confirmation passes the exact counts through", () => {
  assert.deepEqual(parseConfirmation({ confirm: { rows_to_remove: 35, valve_links_removed: 1, corrected_rows_overwritten: 0 } }), {
    rows_to_remove: 35,
    valve_links_removed: 1,
    corrected_rows_overwritten: 0
  });
});

test("corrections are only overwritten when explicitly true", () => {
  assert.equal(parseOverwriteCorrections({}), false);
  assert.equal(parseOverwriteCorrections({ overwrite_corrections: "true" }), false);
  assert.equal(parseOverwriteCorrections({ overwrite_corrections: 1 }), false);
  assert.equal(parseOverwriteCorrections({ overwrite_corrections: true }), true);
});

test("the plan sent to the browser has no internal row ids", () => {
  const plan = publicPlan({ rows_to_remove: [503], row_ids_to_remove: ["abc"], valve_links_removed: 1 });
  assert.deepEqual(plan, { rows_to_remove: [503], valve_links_removed: 1 });
});

test("the rpc payload carries only the section fields", () => {
  const payload = toSectionRpcPayload({
    group_id: "g",
    start_row: 502,
    end_row: 572,
    row_pattern: "all",
    slab_count: 182,
    plants_per_slab: 3,
    stems_per_plant: 2,
    width_meters: 1.6,
    length_meters: 100.58,
    // @ts-expect-error extra fields from the request body are dropped
    organization_id: "other-org"
  });
  assert.equal("organization_id" in payload, false);
  assert.equal(payload.row_pattern, "all");
});

test("database refusals become clear 409s for the page", () => {
  const confirm = mapSafeguardError({
    message: "GREENHOUSE_SECTION_CONFIRMATION_REQUIRED",
    details: JSON.stringify({ rows_to_remove: [503], row_ids_to_remove: ["x"], corrected_rows: [] })
  });
  assert.equal(confirm?.status, 409);
  assert.equal(confirm?.body.code, "confirmation_required");
  assert.deepEqual(confirm?.body.plan, { rows_to_remove: [503], corrected_rows: [] });

  const overlap = mapSafeguardError({ message: "GREENHOUSE_SECTION_OVERLAP", details: JSON.stringify([{ row_number: 503, section: "502-572 all" }]) });
  assert.equal(overlap?.status, 409);
  assert.equal(overlap?.body.code, "section_overlap");
  assert.equal((overlap?.body.conflicts as unknown[]).length, 1);

  const yieldRows = mapSafeguardError({ message: "GREENHOUSE_ROWS_HAVE_YIELD", details: "[505]" });
  assert.equal(yieldRows?.body.code, "rows_have_yield");
  assert.deepEqual(yieldRows?.body.rows, [505]);

  assert.equal(mapSafeguardError({ message: "GREENHOUSE_ROW_NOT_FOUND" })?.status, 404);
  assert.equal(mapSafeguardError({ message: "GREENHOUSE_GROUP_NOT_FOUND" })?.status, 400);
});

test("unknown errors are not mapped (server error, details hidden)", () => {
  assert.equal(mapSafeguardError({ message: "connection reset" }), null);
  assert.equal(mapSafeguardError(null), null);
  // Malformed details never throw.
  assert.equal(mapSafeguardError({ message: "GREENHOUSE_SECTION_OVERLAP", details: "not json" })?.body.code, "section_overlap");
});
