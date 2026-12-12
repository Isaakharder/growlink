import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

// Setup → Products: Onions and Tomatoes (migration 0167) are offered off, in
// kg, with kg, lb and pcs to choose from. Each is enabled on its own with the
// unit picked on its row, and its default can be changed later; that applies
// to new harvests only.
const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../lib/api", () => ({ apiFetch: apiFetchMock }));
vi.mock("../../hooks/usePermissions", () => ({
  usePermissions: () => ({ loading: false, isOwnerOrAdmin: true, can: () => true, canAny: () => true })
}));

import { ProductsSetupPage } from "../ProductsSetupPage";

const KG = { code: "kg", name: "Kilograms", dimension: "weight" };
const LB = { code: "lb", name: "Pounds", dimension: "weight" };
const PCS = { code: "pcs", name: "Pieces", dimension: "count" };
const PEPPERS = {
  code: "bell_pepper", name: "Bell Peppers", tracksColour: true, tracksSizes: true, status: "active",
  defaultUnit: KG, supportedUnits: [KG], varietyCount: 9, activeVarietyCount: 8
};
const available = (code: string, name: string) => ({ code, name, tracksColour: false, tracksSizes: false, defaultUnit: KG, supportedUnits: [KG, LB, PCS] });
const enabled = (code: string, name: string, unit = KG) => ({
  ...available(code, name), status: "active", defaultUnit: unit, varietyCount: 0, activeVarietyCount: 0
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("Setup → Products — Onions and Tomatoes", () => {
  afterEach(() => apiFetchMock.mockReset());

  it("each is offered in kg with kg, lb or pcs, and is enabled on its own in the unit chosen", async () => {
    const user = userEvent.setup();
    apiFetchMock
      .mockResolvedValueOnce(json({ products: [PEPPERS], available: [available("onion", "Onions"), available("tomato", "Tomatoes")] }))
      .mockResolvedValueOnce(json({ products: [PEPPERS, enabled("tomato", "Tomatoes", LB)], available: [available("onion", "Onions")] }));
    render(<ProductsSetupPage />);

    for (const name of ["Onions", "Tomatoes"]) {
      const unit = await screen.findByRole("combobox", { name: `Default unit for ${name}` });
      expect(unit).toHaveValue("kg");
      expect(within(unit).getAllByRole("option").map((o) => o.textContent)).toEqual(["Kilograms (kg)", "Pounds (lb)", "Pieces (pcs)"]);
    }

    await user.selectOptions(screen.getByRole("combobox", { name: "Default unit for Tomatoes" }), "lb");
    await user.click(screen.getByRole("button", { name: "Enable Tomatoes" }));
    expect(apiFetchMock).toHaveBeenLastCalledWith("/api/products/tomato/enable", { method: "POST", body: JSON.stringify({ unit_code: "lb" }) });
    // Onions stays off until it is enabled itself.
    expect(await screen.findByRole("button", { name: "Enable Onions" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Enable Tomatoes" })).not.toBeInTheDocument();
  });

  it("an enabled crop's default changes from kg to pounds for new entries only", async () => {
    const user = userEvent.setup();
    apiFetchMock
      .mockResolvedValueOnce(json({ products: [PEPPERS, enabled("onion", "Onions")], available: [] }))
      .mockResolvedValueOnce(json({ products: [PEPPERS, enabled("onion", "Onions", LB)], available: [] }));
    render(<ProductsSetupPage />);

    await user.selectOptions(await screen.findByRole("combobox", { name: "Default unit for Onions" }), "lb");
    await user.click(screen.getByRole("button", { name: "Save unit" }));
    expect(apiFetchMock).toHaveBeenLastCalledWith("/api/products/onion", { method: "PATCH", body: JSON.stringify({ default_unit_code: "lb" }) });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "New Onions harvests will be recorded in Pounds (lb). Existing harvests keep their units."
    );
  });
});
