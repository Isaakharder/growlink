import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Setup → Varieties keeps only reusable details: crop, name, case weight,
// colour (Bell Peppers) and status, plus the crop's yield sizes. Area and the
// variety-level dates are no longer listed or edited, and the form never sends
// them, so the server keeps the stored values the reports still read.
type Call = { path: string; method: string; body?: string };
const calls: Call[] = [];

const PEPPERS = { code: "bell_pepper", name: "Bell Peppers", tracksColour: true, tracksSizes: true, status: "active" };
const PENCIL = { code: "pencil_pepper", name: "Pencil Peppers", tracksColour: false, tracksSizes: false, status: "active" };
const CADALORA = {
  id: "v-cad", name: "Cadalora", area_m2: 1234.5, case_kg: 5, planting_date: "2026-01-10", pull_out_date: "2026-11-30",
  status: "active", color: "red", product_code: "bell_pepper", created_at: "", updated_at: ""
};
const SIZES = [{ id: "s-lg", name: "Large", sort_order: 1, status: "active", product_code: "bell_pepper", created_at: "", updated_at: "" }];

vi.mock("../../lib/api", () => ({
  apiUrl: (path: string) => path,
  apiFetch: (path: string, options: { method?: string; body?: string } = {}) => {
    const method = options.method ?? "GET";
    calls.push({ path, method, body: options.body });
    let body: unknown = {};
    if (method === "GET" && path === "/api/products") body = { products: [PEPPERS, PENCIL], available: [] };
    else if (method === "GET" && path === "/api/varieties") body = [CADALORA];
    else if (method === "GET" && path === "/api/yield-sizes") body = SIZES;
    else if (method === "GET") body = [];
    else body = { ...CADALORA, ...JSON.parse(options.body ?? "{}") };
    return Promise.resolve({ ok: true, status: method === "POST" ? 201 : 200, json: async () => body });
  }
}));

import { VarietiesSetupPage } from "../VarietiesSetupPage";

beforeEach(() => {
  calls.length = 0;
});
afterEach(() => vi.clearAllMocks());

const writes = () => calls.filter((c) => c.method !== "GET" && c.path.startsWith("/api/varieties")).map((c) => ({ method: c.method, path: c.path, body: JSON.parse(c.body ?? "{}") }));

async function renderPage() {
  const user = userEvent.setup();
  render(<VarietiesSetupPage />);
  await screen.findByRole("cell", { name: "Cadalora" });
  return user;
}

describe("Setup → Varieties without area or dates", () => {
  it("lists name, colour, case weight and status; no Area, Planting date or Pull-out date", async () => {
    await renderPage();
    const table = screen.getByRole("heading", { name: "Existing Varieties" }).parentElement!.querySelector("table")!;
    expect(Array.from(table.querySelectorAll("thead th")).map((th) => th.textContent)).toEqual(["Name", "Color", "Case kg", "Plant stages", "Status", "Actions"]);
    expect(screen.queryByText("1234.5")).toBeNull();
    expect(screen.queryByText("2026-01-10")).toBeNull();
    // Yield sizes are still managed here.
    expect(screen.getByRole("heading", { name: "Yield Sizes" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "Large" })).toBeInTheDocument();
  });

  it("Edit Variety has crop, name, case weight, colour and status only, and saving sends no area or dates", async () => {
    const user = await renderPage();
    await user.click(within(screen.getByRole("cell", { name: "Cadalora" }).closest("tr")!).getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Variety" });
    expect(within(dialog).getByLabelText("Variety name")).toHaveValue("Cadalora");
    expect(within(dialog).getByLabelText("Crop")).toHaveValue("bell_pepper");
    expect(within(dialog).getByLabelText("Case kg")).toHaveValue(5);
    expect(within(dialog).queryByLabelText(/Area/)).toBeNull();
    expect(within(dialog).queryByLabelText(/Planting date/)).toBeNull();
    expect(within(dialog).queryByLabelText(/Pull-out date/)).toBeNull();

    await user.clear(within(dialog).getByLabelText("Case kg"));
    await user.type(within(dialog).getByLabelText("Case kg"), "5.5");
    await user.click(within(dialog).getByRole("button", { name: "Save variety" }));

    const [put] = writes();
    expect(put.method).toBe("PUT");
    expect(put.path).toBe("/api/varieties/v-cad");
    expect(put.body.case_kg).toBe(5.5);
    for (const legacy of ["area_m2", "planting_date", "pull_out_date"]) expect(put.body).not.toHaveProperty(legacy);
  });

  it("Add Variety sends no area or dates either", async () => {
    const user = await renderPage();
    await user.click(screen.getByRole("button", { name: "+ Add Variety" }));
    const dialog = await screen.findByRole("dialog", { name: "Add Variety" });
    expect(within(dialog).queryByLabelText(/Area/)).toBeNull();
    expect(within(dialog).queryByLabelText(/Planting date/)).toBeNull();
    await user.type(within(dialog).getByLabelText("Variety name"), "Pietro");
    await user.clear(within(dialog).getByLabelText("Case kg"));
    await user.type(within(dialog).getByLabelText("Case kg"), "4.5");
    await user.click(within(dialog).getByRole("button", { name: "Save variety" }));
    const [post] = writes();
    expect(post.method).toBe("POST");
    expect(post.body).toMatchObject({ name: "Pietro", case_kg: 4.5, product_code: "bell_pepper" });
    for (const legacy of ["area_m2", "planting_date", "pull_out_date"]) expect(post.body).not.toHaveProperty(legacy);
  });
});
