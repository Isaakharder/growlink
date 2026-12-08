import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Crop Planner → Draft Plans, Total Farm Plan card: the selected plan's saved
// assignments over every phase (area, plants, heads, slabs needed by slab
// type), whatever mode or selection is on screen; each row counted once;
// missing sizes, layouts and slab types flagged so a partial total doesn't
// look complete; separate draft plans never combined.
const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../lib/api", () => ({ apiFetch: apiFetchMock }));
vi.mock("../../hooks/usePermissions", () => ({
  usePermissions: () => ({ loading: false, isOwnerOrAdmin: true, can: () => true, canAny: () => true })
}));
vi.mock("../../lib/downloadFile", () => ({ downloadBlobFile: () => undefined }));

import { CropPlannerPage } from "../CropPlannerPage";

type Row = { group_id: string; row_number: number };
const P1 = "p1";
const P2 = "p2";
const P3 = "p3";
const PLAN_A = { id: "plan-a", season: "2027", name: "Plan A", notes: null, updated_at: "" };
const PLAN_B = { id: "plan-b", season: "2027", name: "Plan B", notes: null, updated_at: "" };
// Phase 1: 4 rows, 106 slabs x 3 plants, 2 stems, 100 m². Phase 2: rows 1-2 90 x 4, 1 stem, 80 m²;
// row 3 has no layout and no size. Phase 3: 2 rows, 50 x 5, 2 stems, 60 m².
const ROWS = [
  ...[1, 2, 3, 4].map((n) => ({ group_id: P1, row_number: n, slab_count: 106, plants_per_slab: 3, stems_per_plant: 2, area_m2: 100 })),
  ...[1, 2].map((n) => ({ group_id: P2, row_number: n, slab_count: 90, plants_per_slab: 4, stems_per_plant: 1, area_m2: 80 })),
  { group_id: P2, row_number: 3, slab_count: 0, plants_per_slab: 0, stems_per_plant: 1, area_m2: null },
  ...[1, 2].map((n) => ({ group_id: P3, row_number: n, slab_count: 50, plants_per_slab: 5, stems_per_plant: 2, area_m2: 60 }))
];
const rows = (group: string, ...numbers: number[]): Row[] => numbers.map((row_number) => ({ group_id: group, row_number }));
const planted = (variety_id: string, refs: Row[]) => refs.map((r) => ({ ...r, variety_id }));
const slabbed = (slab_type_id: string, refs: Row[]) => refs.map((r) => ({ ...r, slab_type_id }));

const PLANS: Record<string, { plan: typeof PLAN_A; plantings: unknown[]; slabs: unknown[]; layouts: unknown[] }> = {
  "plan-a": {
    plan: PLAN_A,
    plantings: [...planted("cad", rows(P1, 1, 2, 3, 4)), ...planted("sun", rows(P2, 1, 2, 3)), ...planted("cad", rows(P3, 1, 2))],
    // Phase 2 row 3 and Phase 3 row 2 are planted without a slab type.
    slabs: [...slabbed("exp", rows(P1, 1, 2, 3, 4)), ...slabbed("vit", rows(P2, 1, 2)), ...slabbed("exp", rows(P3, 1))],
    // Phase 3 row 1's layout comes from the plan: 25 x 2 slabs, 5 plants each (the same 50 x 5).
    layouts: [{ group_id: P3, row_number: 1, slabs_per_trough: 25, troughs_per_row: 2, plants_per_slab: 5 }]
  },
  "plan-b": {
    plan: PLAN_B,
    plantings: planted("cad", rows(P1, 1, 2)),
    slabs: slabbed("vit", rows(P1, 1, 2)),
    layouts: []
  }
};

let rowSizesAvailable: boolean;

beforeEach(() => {
  rowSizesAvailable = true;
  localStorage.clear();
  apiFetchMock.mockImplementation((path: string) => {
    let body: unknown = { message: "not found" };
    let status = 200;
    if (path === "/api/crop-planner/plans") body = [PLAN_A, PLAN_B];
    else if (path === "/api/greenhouse-map") body = { map: null };
    else if (PLANS[path.replace("/api/crop-planner/plans/", "")]) {
      const p = PLANS[path.replace("/api/crop-planner/plans/", "")];
      body = {
        ...p,
        oversow: [],
        rowSizesAvailable,
        greenhouse: {
          groups: [{ id: P1, type: "phase", name: "Phase 1" }, { id: P2, type: "phase", name: "Phase 2" }, { id: P3, type: "phase", name: "Phase 3" }],
          rows: rowSizesAvailable ? ROWS : ROWS.map((r) => ({ ...r, area_m2: null }))
        },
        varieties: [{ id: "cad", name: "Cadalora", product_code: "bell_pepper", status: "active" }, { id: "sun", name: "Sunny", product_code: "bell_pepper", status: "active" }],
        slabTypes: [{ id: "exp", name: "Expert", status: "active" }, { id: "vit", name: "Vital", status: "active" }],
        products: [{ code: "bell_pepper", name: "Bell Peppers", status: "active" }]
      };
    } else status = 404;
    return Promise.resolve({ ok: status < 400, status, json: async () => body });
  });
});
afterEach(() => vi.clearAllMocks());

const card = () => screen.getByRole("region", { name: "Total Farm Plan" });
const totals = () =>
  Object.fromEntries(Array.from(card().querySelectorAll(".crop-plan-farm-totals > div")).map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]));
const slabTable = () =>
  within(card())
    .getAllByRole("row")
    .slice(1)
    .map((tr) => Array.from(tr.querySelectorAll("td")).map((td) => td.textContent));

async function renderPage() {
  const user = userEvent.setup();
  render(<CropPlannerPage />);
  await screen.findByRole("region", { name: "Total Farm Plan" });
  await screen.findByRole("region", { name: "Phase 3" });
  return user;
}

describe("Crop Planner → Draft Plans: Total Farm Plan", () => {
  it("sums every phase of the selected plan: area, plants, heads and slabs by type, each row once, with the gaps listed", async () => {
    await renderPage();
    expect(within(card()).getByRole("heading", { level: 2 })).toHaveTextContent("Total Farm Plan · 2027 · Plan A");
    expect(totals()).toEqual({
      Phases: "3",
      "Planted rows": "9",
      // 4 x 100 + 2 x 80 + 2 x 60; Phase 2 row 3 has no size.
      "Assigned area": "680 m² + 1 row missing",
      // 4 x 318 + 2 x 360 + 2 x 250; Phase 2 row 3 has no layout.
      Plants: "2,492 + 1 row missing",
      // 1,272 x 2 + 720 x 1 + 500 x 2
      Heads: "4,264 + 1 row missing",
      // Expert 4 x 106 + 50; Vital 2 x 90
      "Slabs needed": "654"
    });
    expect(slabTable()).toEqual([
      ["Expert", "5", "474"],
      ["Vital", "2", "180"]
    ]);
    expect(within(card()).getByText("Incomplete")).toBeInTheDocument();
    const notes = within(card()).getByRole("list", { name: "Total Farm Plan needs attention" });
    expect(within(notes).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "1 row (Phase 2 row 3) has no size in Setup → Map: the area is incomplete.",
      "1 row (Phase 2 row 3) is missing layout inputs: plants and heads are incomplete.",
      "2 rows (Phase 2 row 3; Phase 3 row 2) are planted but have no slab type: slabs needed is incomplete."
    ]);
    // The area basis is said next to the figure: today's sizes, since a draft has no planting date.
    const area = Array.from(card().querySelectorAll(".crop-plan-farm-totals dd")).find((dd) => dd.textContent?.includes("m²"))!;
    const basis = document.getElementById(area.getAttribute("aria-describedby")!)!;
    expect(within(card()).getByText(/Area basis: today's row sizes/)).toBe(basis.querySelector("strong"));
    expect(basis).toHaveTextContent("Drafts don't have a planting date, so the area uses each row's size in effect today (Setup → Map).");
    // The slab totals are the order summary's own.
    const order = screen.getByRole("table", { name: "Slab order" });
    expect(within(order).getAllByRole("row").filter((tr) => tr.classList.contains("crop-plan-total-line")).map((tr) => tr.lastElementChild!.textContent)).toEqual([
      "474",
      "180"
    ]);
  });

  it("stays the same in Slabs mode and with rows selected", async () => {
    const user = await renderPage();
    const before = { totals: totals(), slabs: slabTable() };
    await user.click(screen.getByRole("tab", { name: "Slabs" }));
    expect({ totals: totals(), slabs: slabTable() }).toEqual(before);
    await user.click(within(screen.getByRole("region", { name: "Phase 1" })).getByRole("button", { name: "Select phase" }));
    expect({ totals: totals(), slabs: slabTable() }).toEqual(before);
    await user.click(screen.getByRole("tab", { name: "Planting" }));
    expect({ totals: totals(), slabs: slabTable() }).toEqual(before);
  });

  it("switching plans shows only that plan; separate drafts are never added together", async () => {
    const user = await renderPage();
    await user.selectOptions(screen.getByLabelText("Plan"), "plan-b");
    await waitFor(() => expect(within(card()).getByRole("heading", { level: 2 })).toHaveTextContent("Plan B"));
    expect(totals()).toEqual({ Phases: "1", "Planted rows": "2", "Assigned area": "200 m²", Plants: "636", Heads: "1,272", "Slabs needed": "212" });
    expect(slabTable()).toEqual([["Vital", "2", "212"]]);
    expect(within(card()).getByText("Complete")).toBeInTheDocument();
    expect(within(card()).queryByRole("list", { name: "Total Farm Plan needs attention" })).toBeNull();
  });

  it("when row sizes can't be loaded, area says unavailable instead of 0", async () => {
    rowSizesAvailable = false;
    await renderPage();
    expect(totals()["Assigned area"]).toBe("Unavailable");
    expect(within(card()).getByRole("list", { name: "Total Farm Plan needs attention" })).toHaveTextContent("Row sizes couldn't be loaded");
    expect(within(card()).getByText("Incomplete")).toBeInTheDocument();
  });
});
