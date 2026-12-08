import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Crop Planner → Plants, preview of dated plantings: Add planting is one flow
// (crop, existing or new variety, dates, Link rows checked but not saved,
// Save planting writes it all together); a card's Link rows → Save rows
// changes that planting only. Conflicts list
// the exact rows and the planting they're linked to; the person leaves them
// out or opens that planting in its own editor, where some rows can be ended
// early (partial pull-out) without ending the planting.

const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../lib/api", () => ({ apiFetch: apiFetchMock }));
let canEdit = true;
vi.mock("../../hooks/usePermissions", () => ({
  usePermissions: () => ({ loading: false, isOwnerOrAdmin: canEdit, can: (k: string) => k === "greenhouse_setup:view" || canEdit, canAny: () => true })
}));

import { PlantsPage } from "../PlantsPage";

const P1 = "g1";
const P2 = "g2";
type Row = { group_id: string; row_number: number; pull_out_date: string | null };
type Planting = { id: string; variety_id: string; planting_date: string; pull_out_date: string | null; notes: null; rows: Row[] };

let plantings: Planting[];
let writes: Array<{ path: string; method: string; body: any }>;
let failNextRowsSave: "server" | "network" | null;
let failNextPlantingSave: "server" | "grant" | null;
let nextId: number;

const greenhouse = {
  today: "2026-11-13",
  timeZone: "America/Toronto",
  groups: [{ id: P1, type: "phase", name: "Phase 1", status: "active" }, { id: P2, type: "phase", name: "Phase 2", status: "active" }],
  rows: [
    ...Array.from({ length: 10 }, (_, i) => ({ group_id: P1, row_number: i + 1, slab_count: 106, plants_per_slab: 3, stems_per_plant: 2, area_m2: 100 })),
    ...Array.from({ length: 4 }, (_, i) => ({ group_id: P2, row_number: i + 1, slab_count: 90, plants_per_slab: 4, stems_per_plant: 1, area_m2: 80 }))
  ],
  varieties: [] as Array<{ id: string; name: string; color: string | null; status: string; product_code: string; planting_date: null; pull_out_date: null }>,
  products: [
    { code: "bell_pepper", name: "Bell Peppers", status: "active", tracksColour: true },
    { code: "cucumber", name: "Cucumbers", status: "active", tracksColour: false },
    { code: "pencil_pepper", name: "Pencil Peppers", status: "active", tracksColour: false }
  ]
};
const VARIETIES = [
  { id: "cad", name: "Cadalora", color: "red", status: "active", product_code: "bell_pepper", planting_date: null, pull_out_date: null },
  { id: "cad27", name: "Cadalora 2027", color: "red", status: "active", product_code: "bell_pepper", planting_date: null, pull_out_date: null },
  { id: "bon", name: "Bonbon", color: null, status: "active", product_code: "cucumber", planting_date: null, pull_out_date: null }
];
const ROWS = structuredClone(greenhouse.rows) as Array<(typeof greenhouse.rows)[number] & { measurements?: Array<{ effective_from: string | null; width_m: number; length_m: number; area_m2: number }> }>;
const rows = (from: number, to: number, group = P1): Row[] => Array.from({ length: to - from + 1 }, (_, i) => ({ group_id: group, row_number: from + i, pull_out_date: null }));
const refs = (from: number, to: number, group = P1) => rows(from, to, group).map(({ group_id, row_number }) => ({ group_id, row_number }));
const end = (rowEnd: string | null, pEnd: string | null) => (rowEnd && pEnd ? (rowEnd < pEnd ? rowEnd : pEnd) : rowEnd ?? pEnd);
const overlaps = (aS: string, aE: string | null, bS: string, bE: string | null) => aS <= (bE ?? "9999") && bS <= (aE ?? "9999");
const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, text: async () => (body === null ? "" : JSON.stringify(body)) });
const nameOf = (id: string) => greenhouse.varieties.find((v) => v.id === id)!.name;

function conflictsFor(p: { id: string; planting_date: string; pull_out_date: string | null }, wanted: Array<{ group_id: string; row_number: number; pull_out_date?: string | null }>) {
  return plantings
    .filter((o) => o.id !== p.id)
    .flatMap((o) =>
      o.rows
        .filter((r) => {
          const w = wanted.find((x) => x.group_id === r.group_id && x.row_number === r.row_number);
          return w && overlaps(p.planting_date, end(w.pull_out_date ?? null, p.pull_out_date), o.planting_date, end(r.pull_out_date, o.pull_out_date));
        })
        .map((r) => ({ group_id: r.group_id, row_number: r.row_number, planting_id: o.id, variety_id: o.variety_id, variety_name: nameOf(o.variety_id), planting_date: o.planting_date, pull_out_date: o.pull_out_date, row_pull_out_date: r.pull_out_date }))
    );
}

function fakeServer(path: string, init: RequestInit = {}) {
  const method = init.method ?? "GET";
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  if (method !== "GET") writes.push({ path, method, body });
  if (path === "/api/greenhouse-map") return json(200, { map: null, setup: { groups: [], rows: [] } });
  if (path === "/api/crop-planner/dated-plantings" && method === "GET") return json(200, { ...greenhouse, plantings: structuredClone(plantings) });
  if (path === "/api/crop-planner/dated-plantings/on") {
    const t = greenhouse.today;
    const live = plantings.map((p) => ({ p, n: p.rows.filter((r) => p.planting_date <= t && (end(r.pull_out_date, p.pull_out_date) ?? "9999") >= t).length })).filter((x) => x.n);
    return json(200, { date: t, today: t, rows: [], totals: live.map(({ p, n }) => ({ variety_id: p.variety_id, rows: n, m2: n * 100, plants: n * 318, heads: n * 636, rows_missing_inputs: 0 })) });
  }
  if (path === "/api/crop-planner/dated-plantings/check-rows") {
    const conflicts = conflictsFor({ id: "", planting_date: body.planting_date, pull_out_date: body.pull_out_date }, body.rows);
    if (conflicts.length) return json(409, { message: "Some rows are already linked to another planting at that time", conflicts });
    return json(200, { ok: true, rows: body.rows });
  }
  if (path === "/api/crop-planner/dated-plantings" && method === "POST") {
    // Like create_planting_with_rows: everything or nothing.
    if (failNextPlantingSave) {
      const kind = failNextPlantingSave;
      failNextPlantingSave = null;
      // "grant": the server's database role can't run 0162's helpers (production before 0164).
      return kind === "grant"
        ? json(500, { message: "Nothing was saved: the database isn't allowing the server to save plantings yet (migration 0164 is missing). Your choices are kept, so you can save again once it's applied." })
        : json(500, { message: "Failed to add the planting." });
    }
    const conflicts = conflictsFor({ id: "", planting_date: body.planting_date, pull_out_date: body.pull_out_date }, body.rows ?? []);
    if (conflicts.length) return json(409, { message: "Some rows are already linked to another planting at that time. Nothing was saved.", conflicts });
    let varietyId = body.variety_id;
    if (body.new_variety) {
      varietyId = `v${nextId++}`;
      greenhouse.varieties.push({ id: varietyId, name: body.new_variety.name, color: body.new_variety.color, status: "active", product_code: body.new_variety.product_code, planting_date: null, pull_out_date: null });
    }
    const p: Planting = { id: `p${nextId++}`, variety_id: varietyId, planting_date: body.planting_date, pull_out_date: body.pull_out_date, notes: null, rows: (body.rows ?? []).map((r: any) => ({ ...r, pull_out_date: null })) };
    plantings.push(p);
    return json(201, { ...p, variety_created: Boolean(body.new_variety) });
  }
  const pullOut = path.match(/^\/api\/crop-planner\/dated-plantings\/([^/]+)\/rows\/pull-out$/);
  if (pullOut) {
    const p = plantings.find((x) => x.id === pullOut[1])!;
    const conflicts = conflictsFor(p, body.rows.map((r: any) => ({ ...r, pull_out_date: body.pull_out_date })));
    if (conflicts.length) return json(409, { message: "Those rows would overlap another planting", conflicts });
    for (const r of p.rows) if (body.rows.some((w: any) => w.group_id === r.group_id && w.row_number === r.row_number)) r.pull_out_date = body.pull_out_date;
    return json(200, { id: p.id });
  }
  const rowsMatch = path.match(/^\/api\/crop-planner\/dated-plantings\/([^/]+)\/rows$/);
  if (rowsMatch) {
    if (failNextRowsSave) {
      const kind = failNextRowsSave;
      failNextRowsSave = null;
      if (kind === "network") throw new TypeError("Failed to fetch");
      return json(500, { message: "Failed to save the rows." });
    }
    const p = plantings.find((x) => x.id === rowsMatch[1])!;
    const asked = body.rows.map((r: any) => ({ ...r, pull_out_date: p.rows.find((k) => k.group_id === r.group_id && k.row_number === r.row_number)?.pull_out_date ?? null }));
    const conflicts = conflictsFor(p, asked);
    if (conflicts.length) return json(409, { message: "Some rows are already linked to another planting at that time", conflicts });
    p.rows = asked;
    return json(200, { id: p.id, rows: body.rows });
  }
  const one = path.match(/^\/api\/crop-planner\/dated-plantings\/([^/]+)$/);
  if (one && method === "PUT") {
    const p = plantings.find((x) => x.id === one[1])!;
    const next = { ...p, ...body };
    const conflicts = conflictsFor(next, p.rows);
    if (conflicts.length) return json(409, { message: "These dates overlap another planting on some of this planting's rows", conflicts });
    Object.assign(p, body);
    return json(200, p);
  }
  throw new Error(`unexpected ${method} ${path}`);
}

beforeEach(() => {
  canEdit = true;
  nextId = 1;
  failNextRowsSave = null;
  failNextPlantingSave = null;
  greenhouse.varieties = structuredClone(VARIETIES);
  greenhouse.rows = structuredClone(ROWS);
  writes = [];
  // This year's crop: Phase 1 rows 1-8 and Phase 2 rows 1-4, no pull-out date yet.
  plantings = [{ id: "this", variety_id: "cad", planting_date: "2025-12-15", pull_out_date: null, notes: null, rows: [...rows(1, 8), ...rows(1, 4, P2)] }];
  apiFetchMock.mockImplementation(async (path: string, init?: RequestInit) => fakeServer(path, init));
});
afterEach(() => apiFetchMock.mockReset());

function renderPage() {
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <PlantsPage />
    </MemoryRouter>
  );
  return user;
}
const card = (name: string) => screen.getByRole("article", { name });
const linkDialog = () => screen.getByRole("dialog", { name: /^Link rows/ });
const editorDialog = () => screen.getByRole("dialog", { name: /^Edit planting/ });
const tile = (phase: string, n: number, inside = linkDialog()) => within(inside).getByRole("button", { name: new RegExp(`^${phase} row ${n}(:|,|$)`) });
const todayStrip = () => Object.fromEntries(Array.from(screen.getByRole("region", { name: "In the ground today" }).querySelectorAll(".plants-totals div")).map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]));
const writesTo = (re: RegExp) => writes.filter((w) => re.test(w.path));

async function addNextYear(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "+ Add planting" }));
  await user.selectOptions(screen.getByLabelText("Variety"), "cad27");
  await user.type(screen.getByLabelText("Planting date"), "2026-12-08");
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save planting" }));
  return screen.findByRole("article", { name: "Cadalora 2027" });
}
async function linkPhase1(user: ReturnType<typeof userEvent.setup>, next: HTMLElement) {
  await user.click(within(next).getByRole("button", { name: "Link rows" }));
  await user.click(within(linkDialog()).getByRole("button", { name: /^Select Phase 1/ }));
  await user.click(within(linkDialog()).getByRole("button", { name: "Save rows" }));
  return within(linkDialog()).findByLabelText("Rows that need attention");
}

const figures = (el: HTMLElement) =>
  Object.fromEntries(Array.from(within(el).getByLabelText("Selected rows add up to").querySelectorAll("div")).map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]));

describe("Plants (dated plantings preview)", () => {
  it("shows today's planting, its phases, and what today's reports would count", async () => {
    renderPage();
    const c = await screen.findByRole("article", { name: "Cadalora" });
    expect(within(screen.getByRole("region", { name: "Active plantings" })).getByRole("article")).toBe(c);
    // One short line per phase: the linked-row count and the lowest and highest row, not the full list.
    expect(within(within(c).getByRole("list", { name: "Cadalora phases" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Phase 1 · 8 linked rows · spanning 1–8",
      "Phase 2 · 4 linked rows · spanning 1–4"
    ]);
    expect(within(c).queryByRole("table")).toBeNull();
    expect(within(c).queryByRole("button", { name: /more phase/ })).toBeNull();
    expect(todayStrip()).toMatchObject({ Varieties: "1", Rows: "12" });
  });

  it("phase lines count the linked rows (alternating rows too); past two phases, + N more opens the rest over the card", async () => {
    greenhouse.groups = [...greenhouse.groups, { id: "g3", type: "phase", name: "Phase 3", status: "active" }];
    greenhouse.rows = [...greenhouse.rows, ...Array.from({ length: 20 }, (_, i) => ({ group_id: "g3", row_number: 211 + i, slab_count: 90, plants_per_slab: 4, stems_per_plant: 1, area_m2: 80 }))];
    // E20B.0759-style: every other row from 218 to 230 = 7 rows, not 13.
    const alternate = [218, 220, 222, 224, 226, 228, 230].map((row_number) => ({ group_id: "g3", row_number, pull_out_date: null }));
    plantings = [{ id: "this", variety_id: "cad", planting_date: "2025-12-15", pull_out_date: null, notes: null, rows: [...rows(1, 8), ...rows(1, 4, P2), ...alternate] }];
    const user = renderPage();
    const c = await screen.findByRole("article", { name: "Cadalora" });
    expect(within(within(c).getByRole("list", { name: "Cadalora phases" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Phase 1 · 8 linked rows · spanning 1–8",
      "Phase 2 · 4 linked rows · spanning 1–4"
    ]);
    const more = within(c).getByRole("button", { name: "+ 1 more phase" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    const panel = document.getElementById(more.getAttribute("aria-controls")!)!;
    expect(panel).not.toBeVisible();
    await user.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "More phases of Cadalora" })).toHaveTextContent("Phase 3 · 7 linked rows · spanning 218–230");
    await user.keyboard("{Escape}");
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(more).toHaveFocus();
    // Rows, Area, Plants, Heads, in that order; numbers stay whole.
    expect(Array.from(c.querySelectorAll(".plants-totals dt")).map((d) => d.textContent)).toEqual(["Rows", "Area", "Plants", "Heads"]);
    // The exact rows are still in Link rows.
    await user.click(within(c).getByRole("button", { name: "Link rows" }));
    expect(within(linkDialog()).getByText("19 rows selected")).toBeInTheDocument();
  });

  it("Add planting → variety → dates creates an Upcoming card; the Link rows window opens only when asked", async () => {
    const user = renderPage();
    await user.click(await screen.findByRole("button", { name: "+ Add planting" }));
    await user.selectOptions(screen.getByLabelText("Crop"), "cucumber");
    expect(within(screen.getByLabelText("Variety")).getAllByRole("option").map((o) => o.textContent)).toEqual(["Choose a variety…", "Bonbon", "+ New variety…"]);
    await user.selectOptions(screen.getByLabelText("Crop"), "bell_pepper");
    await user.selectOptions(screen.getByLabelText("Variety"), "cad27");
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Link rows" })).toBeDisabled();
    await user.type(screen.getByLabelText("Planting date"), "2026-12-08");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save planting" }));
    const next = await screen.findByRole("article", { name: "Cadalora 2027" });
    expect(writes[0]).toEqual({ path: "/api/crop-planner/dated-plantings", method: "POST", body: { variety_id: "cad27", planting_date: "2026-12-08", pull_out_date: null, rows: [] } });
    expect(within(screen.getByRole("region", { name: "Upcoming plantings" })).getByRole("article")).toBe(next);
    // No rows: Area says so; there's no separate warning for it.
    expect(within(next).getByText("No rows linked", { selector: "dd span" })).toBeInTheDocument();
    expect(within(next).queryByRole("button", { name: /^(Incomplete|Needs attention)/ })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Link rows preselects the planting's rows; Save rows writes only that planting, closes, and returns to the card", async () => {
    const user = renderPage();
    await user.click(within(await screen.findByRole("article", { name: "Cadalora" })).getByRole("button", { name: "Link rows" }));
    expect(tile("Phase 1", 1)).toHaveAttribute("aria-pressed", "true");
    expect(tile("Phase 1", 9)).toHaveAttribute("aria-pressed", "false");
    expect(within(linkDialog()).getByText("12 rows selected")).toBeInTheDocument();
    await user.click(tile("Phase 1", 9));
    await user.keyboard("{Shift>}");
    await user.click(tile("Phase 1", 10));
    await user.keyboard("{/Shift}");
    expect(within(linkDialog()).getByText("14 rows selected")).toBeInTheDocument();
    await user.click(within(linkDialog()).getByRole("button", { name: "Save rows" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual(["PUT /api/crop-planner/dated-plantings/this/rows"]);
    const c = card("Cadalora");
    expect(c).toHaveClass("plants-card--updated");
    expect(within(c).getByRole("heading", { level: 3 })).toHaveFocus();
    expect(c.querySelector(".plants-totals dd")!.textContent).toBe("14");
  });

  it("Cancel leaves the original selection alone", async () => {
    const user = renderPage();
    await user.click(within(await screen.findByRole("article", { name: "Cadalora" })).getByRole("button", { name: "Link rows" }));
    await user.click(within(linkDialog()).getByRole("button", { name: /^Select Phase 2/ }));
    await user.click(tile("Phase 1", 1));
    await user.click(within(linkDialog()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(writes).toEqual([]);
    await user.click(within(card("Cadalora")).getByRole("button", { name: "Link rows" }));
    expect(tile("Phase 1", 1)).toHaveAttribute("aria-pressed", "true");
    expect(within(linkDialog()).getByText("12 rows selected")).toBeInTheDocument();
  });

  it("a conflict names the exact rows and the planting they're linked to, and offers Leave out or Open — never an action on the other planting", async () => {
    const user = renderPage();
    await screen.findByRole("article", { name: "Cadalora" });
    const next = await addNextYear(user);
    await user.click(within(next).getByRole("button", { name: "Link rows" }));
    expect(tile("Phase 1", 1)).toHaveClass("occupied");
    expect(tile("Phase 1", 9)).not.toHaveClass("occupied");
    await user.click(within(linkDialog()).getByRole("button", { name: /^Select Phase 1/ }));
    await user.click(within(linkDialog()).getByRole("button", { name: "Save rows" }));
    const attention = await within(linkDialog()).findByLabelText("Rows that need attention");
    const group = within(attention).getByRole("region", { name: "Linked to Cadalora" });
    expect(group).toHaveTextContent("Already linked to Cadalora, planted Dec 15, 2025, no pull-out date:");
    expect(within(group).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Phase 1: rows 1–8"]);
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(["Leave these 8 rows out", "Open Cadalora"]);
    expect(tile("Phase 1", 3)).toHaveClass("conflict");
    // Only this planting's rows were ever written; the other planting is untouched.
    expect(writes.filter((w) => w.method !== "POST").map((w) => w.path)).toEqual(["/api/crop-planner/dated-plantings/p1/rows"]);
    expect(plantings[0].rows.every((r) => r.pull_out_date === null) && plantings[0].pull_out_date === null).toBe(true);
  });

  it("Leave these rows out drops only the conflicting rows", async () => {
    const user = renderPage();
    await screen.findByRole("article", { name: "Cadalora" });
    const next = await addNextYear(user);
    const attention = await linkPhase1(user, next);
    await user.click(within(attention).getByRole("button", { name: "Leave these 8 rows out" }));
    expect(within(linkDialog()).getByText("2 rows selected")).toBeInTheDocument();
    await user.click(within(linkDialog()).getByRole("button", { name: "Save rows" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(plantings[1].rows.map((r) => r.row_number)).toEqual([9, 10]);
    expect(plantings[0].rows).toHaveLength(12);
  });

  it("Open the existing planting in its own editor: end only the conflicting rows (partial pull-out), go back, Save rows; today's counts don't move", async () => {
    const user = renderPage();
    await screen.findByRole("article", { name: "Cadalora" });
    const before = todayStrip();
    const next = await addNextYear(user);
    const attention = await linkPhase1(user, next);
    await user.click(within(attention).getByRole("button", { name: "Open Cadalora (planted Dec 15, 2025) in its own editor" }));

    // The editor opens on top; the conflicting rows are selected and the end date suggested.
    const editor = editorDialog();
    expect(editor).toHaveTextContent("Opened from Link rows for Cadalora 2027. Changes here apply to Cadalora only.");
    expect(tile("Phase 1", 1, editor)).toHaveAttribute("aria-pressed", "true");
    expect(tile("Phase 2", 1, editor)).toHaveAttribute("aria-pressed", "false");
    expect(within(editor).getByLabelText("End on")).toHaveValue("2026-12-07");
    expect(within(editor).queryByRole("button", { name: "Delete planting" })).toBeNull();

    await user.click(within(editor).getByRole("button", { name: "End 8 rows on Dec 7, 2026" }));
    expect(await within(editor).findByRole("status")).toHaveTextContent("Phase 1 rows 1–8 now end Dec 7, 2026. The planting and its other rows carry on.");
    expect(writes.at(-1)).toEqual({ path: "/api/crop-planner/dated-plantings/this/rows/pull-out", method: "PUT", body: { rows: refs(1, 8), pull_out_date: "2026-12-07" } });
    // Only those rows end; the planting and Phase 2 carry on.
    expect(plantings[0].pull_out_date).toBeNull();
    expect(plantings[0].rows.filter((r) => r.pull_out_date).map((r) => `${r.group_id}:${r.row_number}`)).toEqual(refs(1, 8).map((r) => `${r.group_id}:${r.row_number}`));

    // Escape closes the editor only; Link rows keeps the selection and sees the rows are free.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: /^Edit planting/ })).toBeNull();
    expect(within(linkDialog()).getByText("10 rows selected")).toBeInTheDocument();
    expect(within(linkDialog()).getByRole("status")).toHaveTextContent("8 rows are no longer in conflict. Save rows to link them.");
    expect(within(linkDialog()).queryByLabelText("Rows that need attention")).toBeNull();

    await user.click(within(linkDialog()).getByRole("button", { name: "Save rows" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(card("Cadalora 2027").querySelector(".plants-totals dd")!.textContent).toBe("10");
    const details = within(card("Cadalora")).getByRole("button", { name: /pulled out early|^Needs attention|^Incomplete/ });
    await user.click(details);
    expect(within(screen.getByRole("region", { name: "Details for Cadalora" })).getByRole("list", { name: "Rows pulled out early" })).toHaveTextContent("Phase 1 rows 1–8 pulled out Dec 7, 2026");
    expect(card("Cadalora")).toHaveTextContent("Pull-out not set");
    expect(todayStrip()).toEqual(before);
  });

  it("Edit planting from a card: partial pull-out and undo, and dates that would overlap are refused with the rows listed", async () => {
    plantings = [
      { id: "this", variety_id: "cad", planting_date: "2025-12-15", pull_out_date: "2026-11-27", notes: null, rows: rows(1, 8) },
      { id: "next", variety_id: "cad27", planting_date: "2026-12-08", pull_out_date: null, notes: null, rows: rows(1, 8) }
    ];
    const user = renderPage();
    await user.click(within(await screen.findByRole("article", { name: "Cadalora" })).getByRole("button", { name: "Edit planting" }));
    const editor = editorDialog();
    // End rows 7-8 early, then keep them to the planting's end again.
    await user.click(tile("Phase 1", 7, editor));
    await user.click(tile("Phase 1", 8, editor));
    await user.type(within(editor).getByLabelText("End on"), "2026-10-01");
    await user.click(within(editor).getByRole("button", { name: "End 2 rows on Oct 1, 2026" }));
    await within(editor).findByRole("status");
    expect(tile("Phase 1", 7, editorDialog())).toHaveAccessibleName("Phase 1 row 7, ends Oct 1, 2026");
    await user.click(within(editorDialog()).getByRole("button", { name: "Keep 2 ended rows to the planting's end" }));
    await waitFor(() => expect(plantings[0].rows.every((r) => r.pull_out_date === null)).toBe(true));

    // Clearing the planting's pull-out date would run it into next year's crop.
    await user.clear(within(editorDialog()).getByLabelText("Pull-out date (optional)"));
    await user.click(within(editorDialog()).getByRole("button", { name: "Save dates" }));
    expect(await within(editorDialog()).findByRole("alert")).toHaveTextContent("These dates overlap another planting");
    expect(within(editorDialog()).getByRole("list", { name: "Rows that need attention" })).toHaveTextContent("Phase 1 rows 1–8: linked to Cadalora 2027 (Dec 8, 2026 – no pull-out date)");
    expect(plantings[0].pull_out_date).toBe("2026-11-27");
    // Every write went to this planting only.
    expect(writes.every((w) => w.path.startsWith("/api/crop-planner/dated-plantings/this"))).toBe(true);
  });

  it("a failed save keeps the window open with the selection and says nothing changed", async () => {
    const user = renderPage();
    await user.click(within(await screen.findByRole("article", { name: "Cadalora" })).getByRole("button", { name: "Link rows" }));
    await user.click(tile("Phase 1", 9));
    failNextRowsSave = "server";
    await user.click(within(linkDialog()).getByRole("button", { name: "Save rows" }));
    expect(await within(linkDialog()).findByRole("alert")).toHaveTextContent("Failed to save the rows.");
    expect(tile("Phase 1", 9)).toHaveAttribute("aria-pressed", "true");
    failNextRowsSave = "network";
    await user.click(within(linkDialog()).getByRole("button", { name: "Save rows" }));
    expect(await within(linkDialog()).findByRole("alert")).toHaveTextContent("no connection");
    expect(plantings[0].rows).toHaveLength(12);
  });

  it("walkway rows (Greenhouse Setup): a linked walkway isn't counted and is noted; Link rows can't pick one and leaves it out on request", async () => {
    // Phase 1 row 7 (linked to Cadalora) and row 9 (free) are walkways: no slabs, but a size.
    for (const r of greenhouse.rows) if (r.group_id === P1 && (r.row_number === 7 || r.row_number === 9)) Object.assign(r, { slab_count: 0, non_growing: true });
    const user = renderPage();
    const c = await screen.findByRole("article", { name: "Cadalora" });
    expect(c.querySelector(".plants-totals dd")!.textContent).toBe("11");
    expect(within(c).getByRole("list", { name: "Cadalora phases" })).toHaveTextContent("Phase 1 · 7 linked rows");
    expect(within(c).queryByText(/missing inputs/)).toBeNull();
    await user.click(within(c).getByRole("button", { name: /^Needs attention · 1 note/ }));
    expect(within(c).getByRole("list", { name: "Needs attention" })).toHaveTextContent(
      "Phase 1 row 7: a walkway in Greenhouse Setup, still linked. Not counted; leave it out in Link rows."
    );

    await user.click(within(c).getByRole("button", { name: "Link rows" }));
    // The walkways are gaps: no tile to click, and a phase or range selection skips them.
    expect(within(linkDialog()).queryByRole("button", { name: /^Phase 1 row 9(:|,|$)/ })).toBeNull();
    expect(within(linkDialog()).queryByRole("button", { name: /^Phase 1 row 7(:|,|$)/ })).toBeNull();
    await user.click(within(linkDialog()).getByRole("button", { name: /^Select Phase 1/ }));
    expect(within(linkDialog()).getByText("12 rows selected")).toBeInTheDocument();
    const note = within(linkDialog()).getByRole("note", { name: "Walkways in the selection" });
    expect(note).toHaveTextContent("Walkways in Greenhouse Setup, not counted: Phase 1 row 7.");
    await user.click(within(note).getByRole("button", { name: "Leave it out" }));
    expect(within(linkDialog()).queryByRole("note", { name: "Walkways in the selection" })).toBeNull();
    await user.click(within(linkDialog()).getByRole("button", { name: "Save rows" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const saved = writesTo(/\/this\/rows$/)[0].body.rows.filter((r: any) => r.group_id === P1).map((r: any) => r.row_number);
    expect(saved).toEqual([1, 2, 3, 4, 5, 6, 8, 10]);
  });

  it("viewers see the cards without Add planting, Link rows or Edit planting", async () => {
    canEdit = false;
    renderPage();
    await screen.findByRole("article", { name: "Cadalora" });
    expect(screen.queryByRole("button", { name: "+ Add planting" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Link rows" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit planting" })).toBeNull();
  });
});

describe("Add planting in one flow (Pencil Peppers → Pietro)", () => {
  const addDialog = () => screen.getByRole("dialog", { name: "Add planting" });

  async function startPietro(user: ReturnType<typeof userEvent.setup>, plantingDate = "2027-03-01") {
    await user.click(await screen.findByRole("button", { name: "+ Add planting" }));
    await user.selectOptions(within(addDialog()).getByLabelText("Crop"), "pencil_pepper");
    await user.selectOptions(within(addDialog()).getByLabelText("Variety"), "__new__");
    await user.type(within(addDialog()).getByLabelText("Variety name"), "Pietro");
    await user.type(within(addDialog()).getByLabelText("Case weight (kg)"), "4.5");
    await user.type(within(addDialog()).getByLabelText("Planting date"), plantingDate);
  }
  async function linkRows(user: ReturnType<typeof userEvent.setup>, phase: string, from: number, to: number) {
    await user.click(within(addDialog()).getByRole("button", { name: /^(Link rows|Change rows)$/ }));
    expect(linkDialog()).toHaveTextContent("Link rows · Pietro");
    await user.click(tile(phase, from));
    await user.keyboard("{Shift>}");
    await user.click(tile(phase, to));
    await user.keyboard("{/Shift}");
    await user.click(within(linkDialog()).getByRole("button", { name: "Save rows" }));
  }

  it("planting area is shown only as far as it's known: measured subtotal, No rows linked, Area unavailable; the Add planting preview too", async () => {
    // Phase 1 rows 9-10 and Phase 2 rows 3-4 have no size.
    const unsized = new Set([`${P1}:9`, `${P1}:10`, `${P2}:3`, `${P2}:4`]);
    greenhouse.rows = greenhouse.rows.map((r) => (unsized.has(`${r.group_id}:${r.row_number}`) ? { ...r, area_m2: null as unknown as number } : r));
    plantings = [
      { id: "this", variety_id: "cad", planting_date: "2025-12-15", pull_out_date: null, notes: null, rows: [...rows(1, 8), ...rows(1, 4, P2)] },
      { id: "none", variety_id: "cad27", planting_date: "2027-03-01", pull_out_date: null, notes: null, rows: [] },
      { id: "unk", variety_id: "bon", planting_date: "2026-12-01", pull_out_date: "2027-01-31", notes: null, rows: rows(9, 10) }
    ];
    const user = renderPage();
    const area = (card: HTMLElement) => {
      const dl = card.querySelector("dl.plants-totals")!;
      return Array.from(dl.querySelectorAll("div")).find((d) => d.querySelector("dt")!.textContent === "Area")!.querySelector("dd")!.textContent;
    };

    const cad = await screen.findByRole("article", { name: "Cadalora" });
    // The card shows which of the three it is; how many rows lack a measurement is under Incomplete.
    expect(area(cad)).toBe("960 m² measured");
    await user.click(within(cad).getByRole("button", { name: "Incomplete · 2 rows missing inputs" }));
    expect(screen.getByRole("region", { name: "Details for Cadalora" })).toHaveTextContent("Area: 960 m² measured · 2 of 12 linked rows missing measurements.");
    await user.keyboard("{Escape}");
    expect(area(screen.getByRole("article", { name: "Cadalora 2027" }))).toBe("No rows linked");
    const bon = screen.getByRole("article", { name: "Bonbon" });
    expect(area(bon)).toBe("Area unavailable");
    await user.click(within(bon).getByRole("button", { name: "Incomplete · 2 rows missing inputs" }));
    expect(screen.getByRole("region", { name: "Details for Bonbon" })).toHaveTextContent("Area: Area unavailable · 2 rows missing measurements.");
    await user.keyboard("{Escape}");
    expect(screen.queryByText(/^0 m²/)).toBeNull();

    // Add planting: the preview follows the same rule.
    await user.click(screen.getByRole("button", { name: "+ Add planting" }));
    await user.selectOptions(within(addDialog()).getByLabelText("Variety"), "cad27");
    await user.type(within(addDialog()).getByLabelText("Planting date"), "2027-03-01");
    expect(within(addDialog()).getByRole("region", { name: "Rows of this planting" })).toHaveTextContent("No rows linked yet.");
    await user.click(within(addDialog()).getByRole("button", { name: "Link rows" }));
    expect(within(linkDialog()).getByLabelText("Selection")).toHaveTextContent("No rows selected");
    await user.click(tile("Phase 1", 9));
    await user.keyboard("{Shift>}");
    await user.click(tile("Phase 1", 10));
    await user.keyboard("{/Shift}");
    expect(within(linkDialog()).getByLabelText("Selection")).toHaveTextContent("Area unavailable · 2 rows missing measurements");
    await user.click(within(linkDialog()).getByRole("button", { name: "Save rows" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Link rows/ })).toBeNull());
    expect(figures(within(addDialog()).getByRole("region", { name: "Rows of this planting" })).Area).toBe("Area unavailable · 2 rows missing measurements");
  });

  it("new variety, dates, rows from the map with a preview, then Save planting writes it all at once; it's Upcoming and today's counts don't move", async () => {
    // Setup → Map: Phase 1 row 9 is lengthened from 2027-01-01; row 10 has no slabs set.
    greenhouse.rows = greenhouse.rows.map((r) =>
      r.group_id === P1 && r.row_number === 9
        ? { ...r, measurements: [{ effective_from: null, width_m: 1.6, length_m: 62.5, area_m2: 100 }, { effective_from: "2027-01-01", width_m: 1.6, length_m: 70, area_m2: 112 }] }
        : r.group_id === P1 && r.row_number === 10
          ? { ...r, slab_count: 0 }
          : r
    );
    const user = renderPage();
    await screen.findByRole("article", { name: "Cadalora" });
    const before = todayStrip();
    await startPietro(user);
    // Pencil Peppers have no colour.
    expect(within(addDialog()).queryByLabelText("Colour")).toBeNull();
    await linkRows(user, "Phase 1", 9, 10);

    // Back on the form, with the rows and what they add up to on the planting date.
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Link rows/ })).toBeNull());
    const rowsSection = within(addDialog()).getByRole("region", { name: "Rows of this planting" });
    expect(rowsSection).toHaveTextContent("2 rows · Phase 1 rows 9–10");
    expect(figures(rowsSection)).toEqual({ Area: "212 m²", Plants: "318 + 1 row missing", Heads: "636 + 1 row missing" });
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual(["POST /api/crop-planner/dated-plantings/check-rows"]);

    await user.click(within(addDialog()).getByRole("button", { name: "Save planting" }));
    const pietro = await screen.findByRole("article", { name: "Pietro" });
    expect(writes.at(-1)).toEqual({
      path: "/api/crop-planner/dated-plantings",
      method: "POST",
      body: { new_variety: { name: "Pietro", product_code: "pencil_pepper", case_kg: 4.5, color: null }, planting_date: "2027-03-01", pull_out_date: null, rows: refs(9, 10) }
    });
    expect(writes.filter((w) => w.path === "/api/crop-planner/dated-plantings")).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "Upcoming plantings" })).getByRole("article")).toBe(pietro);
    expect(pietro).toHaveTextContent("Pencil Peppers");
    expect(todayStrip()).toEqual(before);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Pietro can be planted again next season from the list; the area follows that planting's date", async () => {
    greenhouse.varieties.push({ id: "pietro", name: "Pietro", color: null, status: "active", product_code: "pencil_pepper", planting_date: null, pull_out_date: null });
    greenhouse.rows = greenhouse.rows.map((r) =>
      r.group_id === P1 && r.row_number === 9
        ? { ...r, measurements: [{ effective_from: null, width_m: 1.6, length_m: 62.5, area_m2: 100 }, { effective_from: "2027-01-01", width_m: 1.6, length_m: 70, area_m2: 112 }] }
        : r
    );
    const user = renderPage();
    await user.click(await screen.findByRole("button", { name: "+ Add planting" }));
    await user.selectOptions(within(addDialog()).getByLabelText("Crop"), "pencil_pepper");
    expect(within(within(addDialog()).getByLabelText("Variety")).getAllByRole("option").map((o) => o.textContent)).toEqual(["Choose a variety…", "Pietro", "+ New variety…"]);
    await user.selectOptions(within(addDialog()).getByLabelText("Variety"), "pietro");
    await user.type(within(addDialog()).getByLabelText("Planting date"), "2026-12-20");
    await user.click(within(addDialog()).getByRole("button", { name: "Link rows" }));
    await user.click(tile("Phase 1", 9));
    await user.click(within(linkDialog()).getByRole("button", { name: "Save rows" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Link rows/ })).toBeNull());
    // Before the resize the row is 100 m²; the same row from 2027 would be 112 m².
    expect(figures(within(addDialog()).getByRole("region", { name: "Rows of this planting" })).Area).toBe("100 m²");
    await user.clear(within(addDialog()).getByLabelText("Planting date"));
    await user.type(within(addDialog()).getByLabelText("Planting date"), "2027-02-01");
    expect(figures(within(addDialog()).getByRole("region", { name: "Rows of this planting" })).Area).toBe("112 m²");
    expect(within(addDialog()).getByRole("note")).toHaveTextContent("The dates changed: the rows are checked again when you save.");
    await user.click(within(addDialog()).getByRole("button", { name: "Save planting" }));
    await screen.findByRole("article", { name: "Pietro" });
    expect(writes.at(-1)!.body).toEqual({ variety_id: "pietro", planting_date: "2027-02-01", pull_out_date: null, rows: refs(9, 9) });
    expect(greenhouse.varieties.filter((v) => v.name === "Pietro")).toHaveLength(1);
  });

  it("Cancel after linking rows saves nothing: no planting and no Pietro in Varieties", async () => {
    const user = renderPage();
    await screen.findByRole("article", { name: "Cadalora" });
    await startPietro(user);
    await linkRows(user, "Phase 1", 9, 10);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Link rows/ })).toBeNull());
    await user.click(within(addDialog()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(writes.filter((w) => w.path === "/api/crop-planner/dated-plantings")).toEqual([]);
    expect(greenhouse.varieties.map((v) => v.name)).not.toContain("Pietro");
    expect(plantings).toHaveLength(1);
  });

  it("conflicting rows: Link rows lists them with Cadalora; leave them out; the existing planting is never changed", async () => {
    const user = renderPage();
    await screen.findByRole("article", { name: "Cadalora" });
    await startPietro(user, "2026-12-20");
    await linkRows(user, "Phase 1", 7, 10);
    const attention = await within(linkDialog()).findByLabelText("Rows that need attention");
    expect(within(attention).getByRole("region", { name: "Linked to Cadalora" })).toHaveTextContent("Phase 1: rows 7–8");
    await user.click(within(attention).getByRole("button", { name: "Leave these 2 rows out" }));
    await user.click(within(linkDialog()).getByRole("button", { name: "Save rows" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Link rows/ })).toBeNull());
    expect(within(addDialog()).getByRole("region", { name: "Rows of this planting" })).toHaveTextContent("2 rows · Phase 1 rows 9–10");
    await user.click(within(addDialog()).getByRole("button", { name: "Save planting" }));
    await screen.findByRole("article", { name: "Pietro" });
    expect(plantings[0].rows).toHaveLength(12);
    expect(plantings[0].pull_out_date).toBeNull();
    expect(writes.every((w) => !w.path.includes("/this"))).toBe(true);
  });

  it("resolving a conflict in the other planting's own editor: end Cadalora's rows early, come back, and the form keeps Pietro", async () => {
    const user = renderPage();
    await screen.findByRole("article", { name: "Cadalora" });
    await startPietro(user, "2026-12-20");
    await linkRows(user, "Phase 1", 7, 10);
    const attention = await within(linkDialog()).findByLabelText("Rows that need attention");
    await user.click(within(attention).getByRole("button", { name: "Open Cadalora (planted Dec 15, 2025) in its own editor" }));
    const editor = editorDialog();
    expect(editor).toHaveTextContent("Opened from Link rows for Pietro. Changes here apply to Cadalora only.");
    expect(within(editor).getByLabelText("End on")).toHaveValue("2026-12-19");
    await user.click(within(editor).getByRole("button", { name: "End 2 rows on Dec 19, 2026" }));
    await within(editor).findByRole("status");
    await user.click(within(editorDialog()).getByRole("button", { name: "Back to Link rows" }));
    expect(within(linkDialog()).getByRole("status")).toHaveTextContent("2 rows are no longer in conflict.");
    await user.click(within(linkDialog()).getByRole("button", { name: "Save rows" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Link rows/ })).toBeNull());
    expect(within(addDialog()).getByLabelText("Variety name")).toHaveValue("Pietro");
    expect(within(addDialog()).getByRole("region", { name: "Rows of this planting" })).toHaveTextContent("4 rows · Phase 1 rows 7–10");
    await user.click(within(addDialog()).getByRole("button", { name: "Save planting" }));
    await screen.findByRole("article", { name: "Pietro" });
    // Cadalora changed only by its own editor: rows 7-8 end early, the planting carries on.
    expect(plantings[0].pull_out_date).toBeNull();
    expect(plantings[0].rows.filter((r) => r.pull_out_date === "2026-12-19").map((r) => r.row_number)).toEqual([7, 8]);
  });

  it("a failed save keeps the form, writes no variety, and conflicts found at save can be left out or opened", async () => {
    const user = renderPage();
    await screen.findByRole("article", { name: "Cadalora" });
    await startPietro(user, "2026-12-20");
    await linkRows(user, "Phase 1", 9, 10);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Link rows/ })).toBeNull());

    failNextPlantingSave = "server";
    await user.click(within(addDialog()).getByRole("button", { name: "Save planting" }));
    expect(await within(addDialog()).findByRole("alert")).toHaveTextContent("Failed to add the planting.");
    expect(greenhouse.varieties.map((v) => v.name)).not.toContain("Pietro");
    expect(within(addDialog()).getByLabelText("Variety name")).toHaveValue("Pietro");

    // Someone links rows 9-10 to another planting before we save again.
    plantings.push({ id: "late", variety_id: "cad27", planting_date: "2026-12-01", pull_out_date: null, notes: null, rows: rows(9, 9) });
    await user.click(within(addDialog()).getByRole("button", { name: "Save planting" }));
    const attention = await within(addDialog()).findByLabelText("Rows that need attention");
    expect(within(attention).getByRole("region", { name: "Linked to Cadalora 2027" })).toHaveTextContent("Phase 1 row 9: already linked to Cadalora 2027, planted Dec 1, 2026, no pull-out date.");
    expect(greenhouse.varieties.map((v) => v.name)).not.toContain("Pietro");
    expect(within(attention).getByRole("button", { name: "Open Cadalora 2027" })).toBeInTheDocument();
    await user.click(within(attention).getByRole("button", { name: "Leave this row out" }));
    expect(within(addDialog()).getByRole("region", { name: "Rows of this planting" })).toHaveTextContent("1 row · Phase 1 row 10");
    await user.click(within(addDialog()).getByRole("button", { name: "Save planting" }));
    await screen.findByRole("article", { name: "Pietro" });
    expect(plantings.find((p) => p.id === "late")!.rows).toHaveLength(1);
    expect(greenhouse.varieties.filter((v) => v.name === "Pietro")).toHaveLength(1);
  });

  it("an existing variety on future dates: a save the database refuses says why, keeps crop, variety, dates and rows, and saves on retry", async () => {
    // First Light, 2026-12-07: Pietro (Pencil Peppers) already in Varieties; Jan 25 to Dec 18, 2027.
    greenhouse.varieties.push({ id: "pie", name: "Pietro", color: null, status: "active", product_code: "pencil_pepper", planting_date: null, pull_out_date: null });
    const user = renderPage();
    await user.click(await screen.findByRole("button", { name: "+ Add planting" }));
    await user.selectOptions(within(addDialog()).getByLabelText("Crop"), "pencil_pepper");
    await user.selectOptions(within(addDialog()).getByLabelText("Variety"), "pie");
    await user.type(within(addDialog()).getByLabelText("Planting date"), "2027-01-25");
    await user.type(within(addDialog()).getByLabelText("Pull-out date (optional)"), "2027-12-18");
    await linkRows(user, "Phase 1", 9, 10);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Link rows/ })).toBeNull());
    const selected = within(addDialog()).getByRole("region", { name: "Rows of this planting" }).textContent;

    failNextPlantingSave = "grant";
    await user.click(within(addDialog()).getByRole("button", { name: "Save planting" }));
    expect(await within(addDialog()).findByRole("alert")).toHaveTextContent(
      "Nothing was saved: the database isn't allowing the server to save plantings yet (migration 0164 is missing). Your choices are kept, so you can save again once it's applied."
    );
    expect(within(addDialog()).getByLabelText("Crop")).toHaveValue("pencil_pepper");
    expect(within(addDialog()).getByLabelText("Variety")).toHaveValue("pie");
    expect(within(addDialog()).getByLabelText("Planting date")).toHaveValue("2027-01-25");
    expect(within(addDialog()).getByLabelText("Pull-out date (optional)")).toHaveValue("2027-12-18");
    expect(within(addDialog()).getByRole("region", { name: "Rows of this planting" }).textContent).toBe(selected);
    expect(plantings.some((p) => p.variety_id === "pie")).toBe(false);

    await user.click(within(addDialog()).getByRole("button", { name: "Save planting" }));
    await screen.findByRole("article", { name: "Pietro" });
    const saved = writes.filter((w) => w.path === "/api/crop-planner/dated-plantings" && w.method === "POST").map((w) => w.body);
    expect(saved).toHaveLength(2);
    expect(saved[1]).toEqual({ variety_id: "pie", planting_date: "2027-01-25", pull_out_date: "2027-12-18", rows: refs(9, 10) });
    expect(greenhouse.varieties.filter((v) => v.name === "Pietro")).toHaveLength(1);
  });

  it("a new name that's already in Varieties points to it; Bell Peppers ask for a colour", async () => {
    const user = renderPage();
    await user.click(await screen.findByRole("button", { name: "+ Add planting" }));
    await user.selectOptions(within(addDialog()).getByLabelText("Variety"), "__new__");
    expect(within(addDialog()).getByLabelText("Colour")).toBeInTheDocument();
    await user.type(within(addDialog()).getByLabelText("Variety name"), "cadalora");
    await user.click(within(addDialog()).getByRole("button", { name: "Use Cadalora" }));
    expect(within(addDialog()).getByLabelText("Variety")).toHaveValue("cad");
    expect(within(addDialog()).queryByLabelText("Variety name")).toBeNull();

    // In another crop the name is still taken (names are unique per organization).
    await user.selectOptions(within(addDialog()).getByLabelText("Crop"), "pencil_pepper");
    await user.selectOptions(within(addDialog()).getByLabelText("Variety"), "__new__");
    await user.type(within(addDialog()).getByLabelText("Variety name"), "Bonbon");
    expect(within(addDialog()).getByRole("alert")).toHaveTextContent("There's already a variety called Bonbon (Cucumbers). Choose another name.");
    await user.type(within(addDialog()).getByLabelText("Case weight (kg)"), "4");
    await user.type(within(addDialog()).getByLabelText("Planting date"), "2027-03-01");
    expect(within(addDialog()).getByRole("button", { name: "Save planting" })).toBeDisabled();
  });
});
