import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Greenhouse Setup → Rows: a row can be marked Walkway (non-growing,
// migration 0165). It stays in the list, keeps its size, and is left out of
// the phase's m², plants and slabs. The setting is sent only for the rows
// whose Walkway box changed; before 0165 there is no column and nothing new
// is sent.
type Call = { path: string; method: string; body?: any };
const calls: Call[] = [];
let withColumn = true;

const P1 = "g1";
const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: `r${n}`, group_id: P1, section_id: null, row_number: n, slab_count: 106, plants_per_slab: 3, stems_per_plant: 2,
  width_meters: 1.61, length_meters: 58.52, created_at: "", updated_at: "", ...(withColumn ? { non_growing: false } : {}), ...over
});
const setup = () => ({
  groups: [{ id: P1, organization_id: "o", type: "phase", name: "Phase 1", status: "active", created_at: "", updated_at: "" }],
  rowSections: [],
  rows: [row(1), row(2), row(3, { slab_count: 0, ...(withColumn ? { non_growing: true } : {}) }), row(4, { slab_count: 53 })],
  varietyAssignments: [],
  varieties: [],
  rowValves: []
});

vi.mock("../../lib/api", () => ({
  apiUrl: (path: string) => path,
  apiFetch: (path: string, options: { method?: string; body?: string } = {}) => {
    const method = options.method ?? "GET";
    calls.push({ path, method, body: options.body ? JSON.parse(options.body) : undefined });
    const body = method === "GET" && path === "/api/greenhouse-setup" ? setup() : method === "GET" ? {} : { ok: true };
    return Promise.resolve({ ok: true, status: 200, json: async () => body });
  }
}));

import { GreenhouseSetupPage } from "../GreenhouseSetupPage";

beforeEach(() => {
  calls.length = 0;
  withColumn = true;
});
afterEach(() => vi.clearAllMocks());

const stat = (label: string) => screen.getAllByText(label, { selector: ".greenhouse-stat-label" })[0].nextElementSibling!.textContent;
const rowOf = (n: number) => screen.getAllByRole("row").find((r) => r.querySelector("td")?.textContent === String(n))!;

describe("Greenhouse Setup → Rows: Walkway", () => {
  it("a walkway row is shown as Walkway and left out of the phase's m², plants and slabs; a half-row counts", async () => {
    const user = userEvent.setup();
    render(<GreenhouseSetupPage />);
    await screen.findByRole("columnheader", { name: "Walkway" });
    await user.click(screen.getByRole("button", { name: "Show all rows" }));
    expect(within(rowOf(3)).getByText("Walkway")).toBeInTheDocument();
    expect(stat("Plants")).toBe((2 * 318 + 159).toLocaleString());
    expect(stat("Slabs")).toBe(String(2 * 106 + 53));
    expect(stat("m²")).toBe((Math.round(3 * 1.61 * 58.52 * 100) / 100).toLocaleString());
  });

  it("Edit Rows → tick Walkway sends non_growing only for that row; the others keep theirs", async () => {
    const user = userEvent.setup();
    render(<GreenhouseSetupPage />);
    await user.click(await screen.findByRole("button", { name: "Edit Rows" }));
    await user.click(screen.getByRole("checkbox", { name: "Row 2 is a walkway (non-growing)" }));
    await user.click(screen.getByRole("button", { name: "Save All Changed Rows (1)" }));
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => c.path)).toEqual(["/api/greenhouse-rows/r2"]);
    expect(puts[0].body).toEqual({ row_number: 2, slab_count: 106, plants_per_slab: 3, stems_per_plant: 2, width_meters: 1.61, length_meters: 58.52, non_growing: true });
  });

  it("before migration 0165 there's no Walkway column and a row save sends no walkway setting", async () => {
    withColumn = false;
    const user = userEvent.setup();
    render(<GreenhouseSetupPage />);
    await user.click(await screen.findByRole("button", { name: "Edit Rows" }));
    expect(screen.queryByRole("columnheader", { name: "Walkway" })).toBeNull();
    const slabs = within(rowOf(2)).getAllByRole("spinbutton")[0];
    await user.clear(slabs);
    await user.type(slabs, "100");
    await user.click(screen.getByRole("button", { name: "Save All Changed Rows (1)" }));
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.body).not.toHaveProperty("non_growing");
    expect(put.body.slab_count).toBe(100);
  });
});
