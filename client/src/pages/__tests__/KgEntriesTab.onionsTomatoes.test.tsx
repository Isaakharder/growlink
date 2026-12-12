import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Manual Entry for Onions and Tomatoes (migration 0167) in each default unit
// chosen in Setup → Products: kg as before; pounds, with the weight fields
// labelled lb and sent as pounds for the server to convert to kg; pieces as
// whole counts, kept apart from weight. A harvest is edited in the unit it
// was recorded in, whatever the crop's default is now.
type Call = { path: string; method: string; body: string | undefined };
const calls: Call[] = [];
const state = vi.hoisted(() => ({
  weekEntries: [] as unknown[],
  recent: [] as unknown[],
  defaults: { onion: "kg", tomato: "kg" } as Record<string, string>,
  sizes: [] as unknown[]
}));

vi.mock("../../lib/api", () => ({
  apiFetch: (path: string, options: { method?: string; body?: string } = {}) => {
    const method = options.method ?? "GET";
    calls.push({ path, method, body: options.body });
    return Promise.resolve({ ok: true, status: 200, json: async () => route(path, method) });
  }
}));

const KG_PER_LB = 0.45359237;
const CROPS = [
  { code: "onion", name: "Onions", variety: { id: "v-onion", name: "Red Baron" } },
  { code: "tomato", name: "Tomatoes", variety: { id: "v-tomato", name: "Merlice" } }
] as const;

const products = () => [
  { code: "bell_pepper", name: "Bell Peppers", tracksColour: true, tracksSizes: true, status: "active", defaultUnitCode: "kg" },
  ...CROPS.map((c) => ({ code: c.code, name: c.name, tracksColour: false, tracksSizes: false, status: "active", defaultUnitCode: state.defaults[c.code] }))
];
// Each crop's only variety; 500 m², 10 kg cases.
const varietiesFor = (first: string) => {
  const all = CROPS.map((c) => ({ ...c.variety, area_m2: 500, case_kg: 10, status: "active", color: null, product_code: c.code }));
  return [...all.filter((v) => v.product_code === first), ...all.filter((v) => v.product_code !== first)];
};
let firstCrop = "onion";

function route(path: string, method: string) {
  if (method !== "GET") return { message: null };
  if (path === "/api/yield-entry-options") return { varieties: varietiesFor(firstCrop), yieldSizes: [], sizes: state.sizes, products: products() };
  if (path.startsWith("/api/yield-entries/recent")) return { entries: state.recent, nextCursor: null, hasMore: false };
  if (path.startsWith("/api/yield-entries?")) {
    const all = path.includes("units=all");
    return state.weekEntries.filter((e) => all || (e as { unit_code?: string }).unit_code !== "pcs");
  }
  if (path.startsWith("/api/agent-pending-imports")) return { weeks: [] };
  return [];
}

import { KgEntriesTab } from "../KgEntriesTab";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 7, 12, 9, 30));
  calls.length = 0;
  state.weekEntries = [];
  state.recent = [];
  state.sizes = [];
  state.defaults = { onion: "kg", tomato: "kg" };
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const writes = () => calls.filter((c) => c.method !== "GET" && c.path.startsWith("/api/yield-entries"));
const lastBody = () => JSON.parse(writes()[writes().length - 1].body!);

async function openForm(crop: string, title: string) {
  firstCrop = crop;
  const user = userEvent.setup();
  render(<KgEntriesTab />);
  const open = await screen.findByRole("button", { name: "Enter Kg Manually" });
  await waitFor(() => expect(open).toBeEnabled());
  await user.click(open);
  const dialog = await screen.findByRole("dialog", { name: title });
  return { user, dialog };
}

describe.each(CROPS)("Manual Entry — $name", (crop) => {
  it("in kg (the default): Total harvested kg, saved as kg", async () => {
    const { user, dialog } = await openForm(crop.code, "Enter Kg");
    expect(within(dialog).getByLabelText("Variety")).toHaveValue(crop.variety.id);
    await user.type(within(dialog).getByLabelText("Total harvested kg"), "100");
    expect(within(dialog).getByLabelText("kg/m²")).toHaveValue(0.2);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].method).toBe("POST");
    expect(lastBody()).toEqual({
      variety_id: crop.variety.id, year: 2026, week: 33, packed_date: "2026-08-12",
      size_kg: {}, total_kg: 100, average_fruit_weight_g: null
    });
  });

  it("in lb: the weight fields are pounds, the kg it is saved as is shown, and pounds are sent", async () => {
    state.defaults[crop.code] = "lb";
    const { user, dialog } = await openForm(crop.code, "Enter Pounds");
    expect(within(dialog).queryByLabelText("Total harvested kg")).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Total harvested lb"), "220");
    // 220 lb = 99.790 kg: kg/m² and cases are worked out from kg, as reports are.
    expect(dialog).toHaveTextContent(`${crop.name} is recorded in pounds (Setup → Products). Saved as 99.79 kg, so weight reports stay in kg.`);
    expect(within(dialog).getByLabelText("kg/m²")).toHaveValue(0.2);
    expect(within(dialog).getByLabelText("Total cases")).toHaveValue(9.979);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(lastBody()).toEqual({
      variety_id: crop.variety.id, year: 2026, week: 33, packed_date: "2026-08-12",
      average_fruit_weight_g: null, unit_code: "lb", size_lb: {}, total_lb: 220
    });
  });

  it("in lb with the crop's own sizes: each size labelled lb and sent in pounds", async () => {
    state.defaults[crop.code] = "lb";
    state.sizes = [
      { id: `${crop.code}-sm`, name: "Small", sort_order: 1, status: "active", product_code: crop.code },
      { id: `${crop.code}-lg`, name: "Large", sort_order: 2, status: "active", product_code: crop.code }
    ];
    const { user, dialog } = await openForm(crop.code, "Enter Pounds");
    await user.clear(within(dialog).getByLabelText("Small (lb)"));
    await user.type(within(dialog).getByLabelText("Small (lb)"), "30");
    await user.clear(within(dialog).getByLabelText("Large (lb)"));
    await user.type(within(dialog).getByLabelText("Large (lb)"), "70");
    expect(within(dialog).getByLabelText("Total lb")).toHaveValue(100);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(lastBody()).toMatchObject({ unit_code: "lb", size_lb: { [`${crop.code}-sm`]: 30, [`${crop.code}-lg`]: 70 } });
    expect(lastBody()).not.toHaveProperty("size_kg");
  });

  it("in pcs: whole counts only, no weight fields, sent as a piece count", async () => {
    state.defaults[crop.code] = "pcs";
    const { user, dialog } = await openForm(crop.code, "Enter Pieces");
    expect(within(dialog).queryByLabelText("Average fruit weight (g)")).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText("kg/m²")).not.toBeInTheDocument();
    dialog.querySelector("form")!.noValidate = true;
    await user.type(within(dialog).getByLabelText("Total harvested pieces"), "12.5");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText("Pieces must be a whole number of 0 or more.")).toBeInTheDocument();
    expect(writes()).toHaveLength(0);

    await user.clear(within(dialog).getByLabelText("Total harvested pieces"));
    await user.type(within(dialog).getByLabelText("Total harvested pieces"), "1200");
    expect(within(dialog).getByLabelText("Pieces/m²")).toHaveValue(2.4);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(lastBody()).toEqual({ variety_id: crop.variety.id, year: 2026, week: 33, packed_date: "2026-08-12", unit_code: "pcs", total_pieces: 1200 });
  });
});

const lbEntry = {
  id: "e-lb", unit_code: "kg", entry_unit_code: "lb", variety_id: "v-tomato", variety_name: "Merlice", product_code: "tomato",
  year: 2026, week: 31, packed_date: "2026-07-29", size_kg: {}, total_kg: 220 * KG_PER_LB, average_fruit_weight_g: null,
  kg_per_m2: (220 * KG_PER_LB) / 500, total_cases: (220 * KG_PER_LB) / 10,
  created_at: "2026-07-29T10:00:00Z", updated_at: "2026-07-29T10:00:00Z", daily_breakdowns: []
};
const kgEntry = { ...lbEntry, id: "e-kg", entry_unit_code: "kg", week: 30, total_kg: 80, kg_per_m2: 0.16, total_cases: 8 };

describe("recorded harvests keep the unit they were entered in", () => {
  it("Recent Entries shows a pound harvest in kg with its pounds; it is edited in pounds after the default changed to kg", async () => {
    state.recent = [lbEntry, kgEntry];
    firstCrop = "tomato";
    const user = userEvent.setup();
    render(<KgEntriesTab />);
    const row = (await screen.findByText(/entered as 220 lb/)).closest("tr")!;
    expect(row).toHaveTextContent("99.79");

    await user.click(within(row).getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Yield Entry" });
    expect(within(dialog).getByLabelText("Total harvested lb")).toHaveValue(220);
    expect(dialog).toHaveTextContent("This harvest was entered in pounds, so it is edited in pounds.");
    await user.clear(within(dialog).getByLabelText("Total harvested lb"));
    await user.type(within(dialog).getByLabelText("Total harvested lb"), "250");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: "PUT", path: "/api/yield-entries/e-lb" });
    expect(lastBody()).toMatchObject({ unit_code: "lb", total_lb: 250 });
  });

  it("a kg harvest is edited in kg after the default changed to pounds", async () => {
    state.defaults.tomato = "lb";
    state.recent = [kgEntry];
    firstCrop = "tomato";
    const user = userEvent.setup();
    render(<KgEntriesTab />);
    const row = (await screen.findAllByText("Merlice"))[0].closest("tr")!;
    expect(row).not.toHaveTextContent("entered as");
    await user.click(within(row).getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Yield Entry" });
    expect(within(dialog).getByLabelText("Total harvested kg")).toHaveValue(80);
    expect(within(dialog).queryByLabelText("Total harvested lb")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(lastBody()).toMatchObject({ total_kg: 80 });
    expect(lastBody()).not.toHaveProperty("unit_code");
  });

  it("a pound harvest in a week that already has a weight harvest asks to add the pounds to it", async () => {
    state.defaults.tomato = "lb";
    state.weekEntries = [{ ...kgEntry, week: 33 }];
    const { user, dialog } = await openForm("tomato", "Enter Pounds");
    await user.type(within(dialog).getByLabelText("Total harvested lb"), "10");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    const confirm = await screen.findByRole("dialog", { name: "Add to Existing Entry?" });
    expect(confirm).toHaveTextContent("Add these pounds (saved as kg) to the existing weekly total?");
  });
});
