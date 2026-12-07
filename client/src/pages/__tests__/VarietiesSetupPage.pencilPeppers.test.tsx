import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Crop Planner → Varieties with Pencil Peppers (migration 0161): the crop
// appears in the Crop dropdown only once enabled, its varieties have no
// colour, and it starts with no sizes of its own (Bell Pepper sizes are not
// copied); Add Variety and Add Size join it.
type Call = { path: string; method: string; body?: string };
const calls: Call[] = [];
const state = vi.hoisted(() => ({ products: [] as unknown[] }));

const PEPPERS = { code: "bell_pepper", name: "Bell Peppers", tracksColour: true, tracksSizes: true, status: "active" };
const CUCUMBERS = { code: "cucumber", name: "Cucumbers", tracksColour: false, tracksSizes: false, status: "active" };
const PENCIL = { code: "pencil_pepper", name: "Pencil Peppers", tracksColour: false, tracksSizes: false, status: "active" };
const VARIETIES = [
  { id: "v-cad", name: "Cadalora", area_m2: 1000, case_kg: 5, planting_date: null, pull_out_date: null, status: "active", color: "red", product_code: "bell_pepper", created_at: "", updated_at: "" },
  { id: "v-bon", name: "Bonbon", area_m2: 400, case_kg: 12, planting_date: null, pull_out_date: null, status: "active", color: null, product_code: "cucumber", created_at: "", updated_at: "" }
];
const SIZES = [
  { id: "s-lg", name: "Large", sort_order: 1, status: "active", product_code: "bell_pepper", created_at: "", updated_at: "" },
  { id: "s-xl", name: "XL", sort_order: 2, status: "active", product_code: "bell_pepper", created_at: "", updated_at: "" },
  { id: "c-st", name: "Straight", sort_order: 1, status: "active", product_code: "cucumber", created_at: "", updated_at: "" }
];

vi.mock("../../lib/api", () => ({
  apiUrl: (path: string) => path,
  apiFetch: (path: string, options: { method?: string; body?: string } = {}) => {
    const method = options.method ?? "GET";
    calls.push({ path, method, body: options.body });
    let body: unknown = {};
    if (method === "GET" && path === "/api/products") body = { products: state.products, available: [] };
    else if (method === "GET" && path === "/api/varieties") body = VARIETIES;
    else if (method === "GET" && path === "/api/yield-sizes") body = SIZES;
    else if (method === "GET") body = [];
    return Promise.resolve({ ok: true, status: 200, json: async () => body });
  }
}));

import { VarietiesSetupPage } from "../VarietiesSetupPage";

beforeEach(() => {
  calls.length = 0;
  state.products = [PEPPERS, CUCUMBERS, PENCIL];
});
afterEach(() => vi.clearAllMocks());

const saves = (prefix: string) => calls.filter((c) => c.method !== "GET" && c.path.startsWith(prefix));
const tableUnder = (heading: string) => screen.getByRole("heading", { name: heading }).parentElement!.querySelector("table");
const rowsOf = (table: Element | null, cells = 1) =>
  Array.from(table?.querySelectorAll("tbody tr") ?? []).map((row) =>
    Array.from(row.querySelectorAll("td")).slice(0, cells).map((cell) => cell.textContent)
  );
const cropPicker = () => screen.getByLabelText("Crop") as HTMLSelectElement;

async function renderPage() {
  const user = userEvent.setup();
  render(<VarietiesSetupPage />);
  await screen.findByRole("cell", { name: "Cadalora" });
  return user;
}

describe("Varieties — Pencil Peppers", () => {
  it("is not in the Crop dropdown until it's enabled", async () => {
    state.products = [PEPPERS, CUCUMBERS];
    await renderPage();
    expect(within(cropPicker()).getAllByRole("option").map((o) => o.textContent)).toEqual(["Bell Peppers", "Cucumbers"]);
  });

  it("once enabled it's a crop of its own: no varieties or sizes yet, and Bell Pepper sizes aren't shown or copied", async () => {
    const user = await renderPage();
    expect(within(cropPicker()).getAllByRole("option").map((o) => o.textContent)).toEqual(["Bell Peppers", "Cucumbers", "Pencil Peppers"]);
    // Bell Peppers is still the default crop.
    expect(cropPicker()).toHaveValue("bell_pepper");

    await user.selectOptions(cropPicker(), "pencil_pepper");
    expect(rowsOf(tableUnder("Existing Varieties"))).toEqual([]);
    expect(rowsOf(tableUnder("Yield Sizes"))).toEqual([]);
    expect(screen.queryByRole("cell", { name: "Large" })).not.toBeInTheDocument();
    expect(screen.queryByRole("cell", { name: "Cadalora" })).not.toBeInTheDocument();
    // Nothing was written just by choosing the crop.
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("Add Variety saves a Pencil Pepper variety with no colour asked for or stored", async () => {
    const user = await renderPage();
    await user.selectOptions(cropPicker(), "pencil_pepper");
    await user.click(screen.getByRole("button", { name: "+ Add Variety" }));
    const dialog = await screen.findByRole("dialog", { name: "Add Variety" });
    expect(within(dialog).getByText("Pencil Peppers")).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("Color")).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Variety name"), "Snackers");
    await user.click(within(dialog).getByRole("button", { name: "Save variety" }));
    await waitFor(() => expect(saves("/api/varieties")).toHaveLength(1));
    expect(saves("/api/varieties")[0].method).toBe("POST");
    expect(JSON.parse(saves("/api/varieties")[0].body!)).toMatchObject({ name: "Snackers", product_code: "pencil_pepper", color: null });
  });

  it("Add Size adds a Pencil Pepper size", async () => {
    const user = await renderPage();
    await user.selectOptions(cropPicker(), "pencil_pepper");
    await user.click(screen.getByRole("button", { name: "+ Add Size" }));
    const dialog = await screen.findByRole("dialog", { name: "Add Size" });
    expect(within(dialog).getByText("Pencil Peppers")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Size name"), "Long");
    await user.clear(within(dialog).getByLabelText("Sort order"));
    await user.type(within(dialog).getByLabelText("Sort order"), "1");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saves("/api/yield-sizes")).toHaveLength(1));
    expect(JSON.parse(saves("/api/yield-sizes")[0].body!)).toEqual({ name: "Long", sort_order: 1, status: "active", product_code: "pencil_pepper" });
  });
});
