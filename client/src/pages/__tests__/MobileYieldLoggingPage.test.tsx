import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Yield Logging (mobile website): the desktop Enter Kg Manually form on a
// phone. Same payloads, validation and existing-week rule as desktop
// (KgEntriesTab.*.test.tsx), because both use useManualYieldEntry.
type Call = { path: string; method: string; body: string | undefined };
const calls: Call[] = [];
const state = vi.hoisted(() => ({
  defaults: { bell_pepper: "kg", onion: "kg", tomato: "lb", cucumber: "pcs" } as Record<string, string>,
  weekEntries: [] as unknown[],
  recent: [] as unknown[],
  failSave: null as string | null
}));

vi.mock("../../lib/api", () => ({
  apiFetch: (path: string, options: { method?: string; body?: string } = {}) => {
    const method = options.method ?? "GET";
    calls.push({ path, method, body: options.body });
    if (method !== "GET" && state.failSave) {
      return Promise.resolve({ ok: false, status: 400, json: async () => ({ message: state.failSave }) });
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => route(path, method) });
  }
}));

const KG_PER_LB = 0.45359237;
const products = () =>
  [
    ["bell_pepper", "Bell Peppers", true, true],
    ["cucumber", "Cucumbers", false, false],
    ["onion", "Onions", false, false],
    ["tomato", "Tomatoes", false, false],
    ["pencil_pepper", "Pencil Peppers", false, false] // enabled, but no variety: not offered
  ].map(([code, name, tracksColour, tracksSizes]) => ({
    code, name, tracksColour, tracksSizes, status: "active", defaultUnitCode: state.defaults[code as string] ?? "kg"
  }));
const VARIETIES = [
  { id: "v-cad", name: "Cadalora", area_m2: 1000, case_kg: 5, status: "active", color: "red", product_code: "bell_pepper" },
  { id: "v-bon", name: "Bonbon", area_m2: 400, case_kg: 12, status: "active", color: null, product_code: "cucumber" },
  { id: "v-red", name: "Red Baron", area_m2: 500, case_kg: 10, status: "active", color: null, product_code: "onion" },
  { id: "v-mer", name: "Merlice", area_m2: 500, case_kg: 10, status: "active", color: null, product_code: "tomato" },
  { id: "v-bru", name: "Brioso", area_m2: 250, case_kg: 5, status: "active", color: null, product_code: "tomato" }
];
const SIZES = [
  { id: "s-lg", name: "LG", sort_order: 1, status: "active", product_code: "bell_pepper" },
  { id: "s-xl", name: "XL", sort_order: 2, status: "active", product_code: "bell_pepper" }
];

function route(path: string, method: string) {
  if (method !== "GET") return { message: null };
  if (path === "/api/yield-entry-options") return { varieties: VARIETIES, yieldSizes: SIZES, sizes: SIZES, products: products() };
  if (path.startsWith("/api/yield-entries/recent")) return { entries: state.recent, nextCursor: null, hasMore: false };
  if (path.startsWith("/api/yield-entries?")) {
    const all = path.includes("units=all");
    return state.weekEntries.filter((e) => all || (e as { unit_code?: string }).unit_code !== "pcs");
  }
  return [];
}

import { MobileYieldLoggingPage } from "../MobileYieldLoggingPage";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 7, 12, 9, 30)); // week 33
  calls.length = 0;
  state.defaults = { bell_pepper: "kg", onion: "kg", tomato: "lb", cucumber: "pcs" };
  state.weekEntries = [];
  state.recent = [];
  state.failSave = null;
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const writes = () => calls.filter((c) => c.method !== "GET" && c.path.startsWith("/api/yield-entries"));
const lastBody = () => JSON.parse(writes()[writes().length - 1].body!);

async function openPage() {
  const user = userEvent.setup();
  render(<MobileYieldLoggingPage />);
  const form = (await screen.findByLabelText("Crop")).closest("form")!;
  return { user, form: within(form) };
}
async function pickCrop(user: ReturnType<typeof userEvent.setup>, form: ReturnType<typeof within>, crop: string, variety?: string) {
  await user.selectOptions(form.getByLabelText("Crop"), crop);
  if (variety) await user.selectOptions(form.getByLabelText("Variety"), variety);
}

describe("Yield Logging — crop and variety", () => {
  it("offers each crop that has varieties, and a crop's own varieties", async () => {
    const { user, form } = await openPage();
    const crop = form.getByLabelText("Crop");
    expect(within(crop).getAllByRole("option").map((o) => o.textContent)).toEqual(["Bell Peppers", "Cucumbers", "Onions", "Tomatoes"]);
    expect(within(form.getByLabelText("Variety")).getAllByRole("option").map((o) => o.textContent)).toEqual(["Cadalora"]);
    await user.selectOptions(crop, "tomato");
    expect(within(form.getByLabelText("Variety")).getAllByRole("option").map((o) => o.textContent)).toEqual(["Merlice", "Brioso"]);
    expect(form.getByLabelText("Variety")).toHaveValue("v-mer");
    // Year and week default to this week, packed today.
    expect(form.getByLabelText("Year")).toHaveValue("2026");
    expect(form.getByLabelText("Week")).toHaveValue("33");
    expect(form.getByLabelText("Packed date")).toHaveValue("2026-08-12");
  });

  it("Bell Peppers: kg per size, with an optional average fruit weight", async () => {
    const { user, form } = await openPage();
    for (const [label, kg] of [["LG (kg)", "60"], ["XL (kg)", "40.5"]]) {
      const input = form.getByLabelText(label);
      expect(input).toHaveAttribute("inputmode", "decimal");
      await user.clear(input);
      await user.type(input, kg);
    }
    expect(form.getByLabelText("Totals")).toHaveTextContent("Total kg100.5");
    await user.type(form.getByLabelText("Average fruit weight (g, optional)"), "210");
    await user.click(form.getByRole("button", { name: "Save harvest" }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: "POST", path: "/api/yield-entries" });
    expect(lastBody()).toEqual({
      variety_id: "v-cad", year: 2026, week: 33, packed_date: "2026-08-12",
      size_kg: { "s-lg": 60, "s-xl": 40.5 }, average_fruit_weight_g: 210
    });
    expect(await screen.findByRole("status")).toHaveTextContent("Saved Cadalora, week 33, 2026.");
  });
});

describe("Yield Logging — new harvests in the crop's default unit", () => {
  it("kg: Total harvested kg, saved as kg, with kg/m² and cases", async () => {
    const { user, form } = await openPage();
    await pickCrop(user, form, "onion");
    expect(form.getByText("Onions is recorded in kilograms (kg) (Setup → Products).")).toBeInTheDocument();
    await user.type(form.getByLabelText("Total harvested kg"), "100");
    expect(form.getByLabelText("Totals")).toHaveTextContent("kg/m²0.2");
    expect(form.getByLabelText("Totals")).toHaveTextContent("Cases10");
    await user.click(form.getByRole("button", { name: "Save harvest" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(lastBody()).toEqual({
      variety_id: "v-red", year: 2026, week: 33, packed_date: "2026-08-12", size_kg: {}, total_kg: 100, average_fruit_weight_g: null
    });
  });

  it("lb: the field is pounds, the kg it is saved as is shown, and pounds are sent", async () => {
    const { user, form } = await openPage();
    await pickCrop(user, form, "tomato", "v-bru");
    expect(form.queryByLabelText("Total harvested kg")).not.toBeInTheDocument();
    const lb = form.getByLabelText("Total harvested lb");
    expect(lb).toHaveAttribute("inputmode", "decimal");
    await user.type(lb, "220");
    expect(form.getByLabelText("Totals")).toHaveTextContent("Saved as99.79 kg");
    await user.click(form.getByRole("button", { name: "Save harvest" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(lastBody()).toEqual({
      variety_id: "v-bru", year: 2026, week: 33, packed_date: "2026-08-12",
      average_fruit_weight_g: null, unit_code: "lb", size_lb: {}, total_lb: 220
    });
  });

  it("pcs: whole counts on a numeric keypad, no fruit weight, kept apart from weight", async () => {
    const { user, form } = await openPage();
    await pickCrop(user, form, "cucumber");
    const pieces = form.getByLabelText("Total harvested pieces");
    expect(pieces).toHaveAttribute("inputmode", "numeric");
    expect(form.queryByLabelText("Average fruit weight (g, optional)")).not.toBeInTheDocument();
    expect(form.getByText(/Whole counts only; pieces are kept apart from weight\./)).toBeInTheDocument();

    await user.type(pieces, "12.5");
    await user.click(form.getByRole("button", { name: "Save harvest" }));
    expect(await form.findByRole("alert")).toHaveTextContent("Pieces must be a whole number of 0 or more.");
    expect(writes()).toHaveLength(0);

    await user.clear(pieces);
    await user.type(pieces, "5000");
    expect(form.getByLabelText("Totals")).toHaveTextContent("Pieces/m²12.5");
    await user.click(form.getByRole("button", { name: "Save harvest" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(lastBody()).toEqual({ variety_id: "v-bon", year: 2026, week: 33, packed_date: "2026-08-12", unit_code: "pcs", total_pieces: 5000 });
  });

  it("an empty total is refused with the desktop's message", async () => {
    const { user, form } = await openPage();
    await pickCrop(user, form, "onion");
    await user.click(form.getByRole("button", { name: "Save harvest" }));
    expect(await form.findByRole("alert")).toHaveTextContent("Total kg is required.");
    expect(writes()).toHaveLength(0);
  });

  it("the server's refusal is shown and the form keeps what was typed", async () => {
    state.failSave = "New Onions harvests are recorded in Pounds (lb). Reload the page and enter it again.";
    const { user, form } = await openPage();
    await pickCrop(user, form, "onion");
    await user.type(form.getByLabelText("Total harvested kg"), "100");
    await user.click(form.getByRole("button", { name: "Save harvest" }));
    expect(await form.findByRole("alert")).toHaveTextContent(state.failSave);
    expect(form.getByLabelText("Total harvested kg")).toHaveValue(100);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});

describe("Yield Logging — a week that already has a harvest", () => {
  const existingKg = {
    id: "e-kg", unit_code: "kg", entry_unit_code: "kg", variety_id: "v-mer", variety_name: "Merlice", product_code: "tomato",
    year: 2026, week: 33, packed_date: "2026-08-10", size_kg: {}, total_kg: 80, average_fruit_weight_g: null
  };

  it("asks to add to it, as desktop does; Add to Existing saves", async () => {
    state.weekEntries = [existingKg];
    const { user, form } = await openPage();
    await pickCrop(user, form, "tomato");
    await user.type(form.getByLabelText("Total harvested lb"), "10");
    await user.click(form.getByRole("button", { name: "Save harvest" }));

    const confirm = await screen.findByRole("dialog", { name: "Add to Existing Entry?" });
    expect(confirm).toHaveTextContent("An entry already exists for Merlice Week 33, 2026. Add these pounds (saved as kg) to the existing weekly total?");
    expect(writes()).toHaveLength(0);
    await user.click(within(confirm).getByRole("button", { name: "Add to Existing" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(lastBody()).toMatchObject({ unit_code: "lb", total_lb: 10 });
  });

  it("Cancel saves nothing and keeps the form", async () => {
    state.weekEntries = [existingKg];
    const { user, form } = await openPage();
    await pickCrop(user, form, "tomato");
    await user.type(form.getByLabelText("Total harvested lb"), "10");
    await user.click(form.getByRole("button", { name: "Save harvest" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Add to Existing Entry?" })).getByRole("button", { name: "Cancel" }));
    expect(writes()).toHaveLength(0);
    expect(form.getByLabelText("Total harvested lb")).toHaveValue(10);
  });

  it("a piece count never merges into a weight harvest: no prompt", async () => {
    state.weekEntries = [{ ...existingKg, variety_id: "v-bon", product_code: "cucumber" }];
    const { user, form } = await openPage();
    await pickCrop(user, form, "cucumber");
    await user.type(form.getByLabelText("Total harvested pieces"), "300");
    await user.click(form.getByRole("button", { name: "Save harvest" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(calls.some((c) => c.path === "/api/yield-entries?year=2026&week=33&units=all")).toBe(true);
  });
});

describe("Yield Logging — editing keeps the recorded unit", () => {
  const lbEntry = {
    id: "e-lb", unit_code: "kg", entry_unit_code: "lb", variety_id: "v-red", variety_name: "Red Baron", product_code: "onion",
    year: 2026, week: 31, packed_date: "2026-07-29", size_kg: {}, total_kg: 220 * KG_PER_LB, average_fruit_weight_g: null
  };
  const kgEntry = { ...lbEntry, id: "e-kg", entry_unit_code: "kg", variety_id: "v-mer", variety_name: "Merlice", product_code: "tomato", week: 30, total_kg: 80 };
  const pcsEntry = {
    id: "e-pcs", unit_code: "pcs", variety_id: "v-red", variety_name: "Red Baron", product_code: "onion", year: 2026, week: 32,
    packed_date: "2026-08-05", total_pieces: 640, size_pieces: {}, pieces_per_m2: 1.28
  };

  it("lists recent harvests in their units; a pound harvest is edited in pounds though Onions is now kg", async () => {
    state.recent = [lbEntry, kgEntry, pcsEntry];
    const user = userEvent.setup();
    render(<MobileYieldLoggingPage />);
    const list = await screen.findByRole("list");
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Red BaronWeek 31, 2026 · 220 lb (99.79 kg)Edit",
      "MerliceWeek 30, 2026 · 80 kgEdit",
      "Red BaronWeek 32, 2026 · 640 pcsEdit"
    ]);

    await user.click(screen.getByRole("button", { name: "Edit Red Baron week 31, 2026" }));
    expect(screen.getByRole("heading", { name: "Edit harvest" })).toBeInTheDocument();
    const form = within(screen.getByLabelText("Crop").closest("form")!);
    expect(form.getByText("This harvest was recorded in pounds (lb), so it is edited in pounds (lb).")).toBeInTheDocument();
    expect(form.getByLabelText("Total harvested lb")).toHaveValue(220);
    await user.clear(form.getByLabelText("Total harvested lb"));
    await user.type(form.getByLabelText("Total harvested lb"), "250");
    await user.click(form.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: "PUT", path: "/api/yield-entries/e-lb" });
    expect(lastBody()).toMatchObject({ unit_code: "lb", total_lb: 250, week: 31 });
    // No existing-week prompt for an edit; back to a new harvest after saving.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await screen.findByRole("status")).toHaveTextContent("Updated Red Baron, week 31, 2026.");
    expect(screen.getByRole("heading", { name: "New harvest" })).toBeInTheDocument();
  });

  it("a kg harvest is edited in kg though Tomatoes is now pounds", async () => {
    state.recent = [kgEntry];
    const user = userEvent.setup();
    render(<MobileYieldLoggingPage />);
    await user.click(await screen.findByRole("button", { name: "Edit Merlice week 30, 2026" }));
    const form = within(screen.getByLabelText("Crop").closest("form")!);
    expect(form.getByLabelText("Total harvested kg")).toHaveValue(80);
    expect(form.queryByLabelText("Total harvested lb")).not.toBeInTheDocument();
    await user.click(form.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(lastBody()).toMatchObject({ total_kg: 80 });
    expect(lastBody()).not.toHaveProperty("unit_code");
  });

  it("a piece count is edited in pieces though Onions is now kg; Cancel edit goes back to a new harvest", async () => {
    state.recent = [pcsEntry];
    const user = userEvent.setup();
    render(<MobileYieldLoggingPage />);
    await user.click(await screen.findByRole("button", { name: "Edit Red Baron week 32, 2026" }));
    const form = within(screen.getByLabelText("Crop").closest("form")!);
    expect(form.getByLabelText("Total harvested pieces")).toHaveValue(640);
    await user.clear(form.getByLabelText("Total harvested pieces"));
    await user.type(form.getByLabelText("Total harvested pieces"), "700");
    await user.click(form.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: "PUT", path: "/api/yield-entries/e-pcs" });
    expect(lastBody()).toEqual({ variety_id: "v-red", year: 2026, week: 32, packed_date: "2026-08-05", unit_code: "pcs", total_pieces: 700 });

    await user.click(screen.getByRole("button", { name: "Edit Red Baron week 32, 2026" }));
    await user.click(screen.getByRole("button", { name: "Cancel edit" }));
    expect(screen.getByRole("heading", { name: "New harvest" })).toBeInTheDocument();
    expect(within(screen.getByLabelText("Crop").closest("form")!).getByLabelText("Total harvested kg")).toHaveValue(null);
  });
});
