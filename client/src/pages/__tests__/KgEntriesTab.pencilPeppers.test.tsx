import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Manual Entry for Pencil Peppers (migration 0161): a Pencil Pepper variety
// shows its own crop's configured sizes (never the Bell Pepper or Cucumber
// ones); with none configured it shows a single Total harvested kg.
type Call = { path: string; method: string; body: string | undefined };
const calls: Call[] = [];
const state = vi.hoisted(() => ({ pencilSizes: true }));

vi.mock("../../lib/api", () => ({
  apiFetch: (path: string, options: { method?: string; body?: string } = {}) => {
    const method = options.method ?? "GET";
    calls.push({ path, method, body: options.body });
    return Promise.resolve({ ok: true, status: 200, json: async () => route(path, method) });
  }
}));

const VARIETIES = [
  { id: "v-cad", name: "Cadalora", area_m2: 1000, case_kg: 5, status: "active", color: "red", product_code: "bell_pepper" },
  { id: "v-bon", name: "Bonbon", area_m2: 400, case_kg: 12, status: "active", color: null, product_code: "cucumber" },
  { id: "v-snk", name: "Snackers", area_m2: 500, case_kg: 4, status: "active", color: null, product_code: "pencil_pepper" }
];
const PEPPER_SIZES = [
  { id: "p-lg", name: "Large", sort_order: 1, status: "active", product_code: "bell_pepper" },
  { id: "p-xl", name: "XL", sort_order: 2, status: "active", product_code: "bell_pepper" }
];
const CUCUMBER_SIZES = [{ id: "c-st", name: "Straight", sort_order: 1, status: "active", product_code: "cucumber" }];
const PENCIL_SIZES = [
  { id: "pp-sh", name: "Short", sort_order: 2, status: "active", product_code: "pencil_pepper" },
  { id: "pp-lo", name: "Long", sort_order: 1, status: "active", product_code: "pencil_pepper" },
  { id: "pp-old", name: "Curly", sort_order: 3, status: "inactive", product_code: "pencil_pepper" }
];
const PRODUCT = (code: string, name: string, tracksColour: boolean, tracksSizes: boolean) =>
  ({ code, name, tracksColour, tracksSizes, status: "active", defaultUnitCode: "kg" });

function route(path: string, method: string) {
  if (method !== "GET") return { message: null };
  if (path === "/api/yield-entry-options") {
    return {
      varieties: VARIETIES,
      yieldSizes: PEPPER_SIZES.map(({ product_code: _p, ...size }) => size),
      sizes: [...PEPPER_SIZES, ...CUCUMBER_SIZES, ...(state.pencilSizes ? PENCIL_SIZES : [])],
      products: [
        PRODUCT("bell_pepper", "Bell Peppers", true, true),
        PRODUCT("cucumber", "Cucumbers", false, false),
        PRODUCT("pencil_pepper", "Pencil Peppers", false, false)
      ]
    };
  }
  if (path.startsWith("/api/yield-entries/recent")) return { entries: [], nextCursor: null, hasMore: false };
  if (path.startsWith("/api/yield-entries?")) return [];
  if (path.startsWith("/api/agent-pending-imports")) return { weeks: [] };
  return [];
}

import { KgEntriesTab } from "../KgEntriesTab";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 6, 22, 9, 30));
  calls.length = 0;
  state.pencilSizes = true;
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const writes = () => calls.filter((c) => c.method !== "GET" && c.path.startsWith("/api/yield-entries"));
const sizeLabels = (dialog: HTMLElement) =>
  Array.from(dialog.querySelectorAll(".yield-size-fields label")).map((label) => label.textContent?.trim() ?? "");

async function openForm() {
  const user = userEvent.setup();
  render(<KgEntriesTab />);
  const open = await screen.findByRole("button", { name: "Enter Kg Manually" });
  await waitFor(() => expect(open).toBeEnabled());
  await user.click(open);
  const dialog = await screen.findByRole("dialog", { name: "Enter Kg" });
  return { user, dialog };
}

describe("Manual Entry — Pencil Peppers", () => {
  it("shows the Pencil Pepper sizes only, active and in their order, and saves kg per size", async () => {
    const { user, dialog } = await openForm();
    await user.selectOptions(within(dialog).getByLabelText("Variety"), "v-snk");
    expect(sizeLabels(dialog)).toEqual(["Long (kg)", "Short (kg)"]);
    expect(within(dialog).queryByLabelText("Large (kg)")).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText("Straight (kg)")).not.toBeInTheDocument();
    // No colour is asked for.
    expect(within(dialog).queryByLabelText(/colou?r/i)).not.toBeInTheDocument();

    await user.type(within(dialog).getByLabelText("Long (kg)"), "120.5");
    await user.type(within(dialog).getByLabelText("Short (kg)"), "30");
    expect(within(dialog).getByLabelText("Total kg")).toHaveValue(150.5);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(JSON.parse(writes()[0].body!)).toEqual({
      variety_id: "v-snk", year: 2026, week: 30, packed_date: "2026-07-22",
      size_kg: { "pp-lo": 120.5, "pp-sh": 30 }, average_fruit_weight_g: null
    });
  });

  it("with no Pencil Pepper sizes configured, a single Total harvested kg", async () => {
    state.pencilSizes = false;
    const { user, dialog } = await openForm();
    await user.selectOptions(within(dialog).getByLabelText("Variety"), "v-snk");
    expect(sizeLabels(dialog)).toEqual([]);
    await user.type(within(dialog).getByLabelText("Total harvested kg"), "412.75");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(JSON.parse(writes()[0].body!)).toMatchObject({ variety_id: "v-snk", size_kg: {}, total_kg: 412.75 });
  });

  it("a Bell Pepper variety is unchanged: its own sizes, no Pencil Pepper ones", async () => {
    const { dialog } = await openForm();
    expect(within(dialog).getByLabelText("Variety")).toHaveValue("v-cad");
    expect(sizeLabels(dialog)).toEqual(["Large (kg)", "XL (kg)"]);
  });
});
