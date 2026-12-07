import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

// Setup → Products with Pencil Peppers in the catalog (migration 0161): it is
// listed as available (off) in kg, next to Cucumbers, until an admin enables it.
const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../lib/api", () => ({ apiFetch: apiFetchMock }));
vi.mock("../../hooks/usePermissions", () => ({
  usePermissions: () => ({ loading: false, isOwnerOrAdmin: true, can: () => true, canAny: () => true })
}));

import { ProductsSetupPage } from "../ProductsSetupPage";

const KG = { code: "kg", name: "Kilograms", dimension: "weight" };
const PCS = { code: "pcs", name: "Pieces", dimension: "count" };
const PEPPERS = {
  code: "bell_pepper", name: "Bell Peppers", tracksColour: true, tracksSizes: true, status: "active",
  defaultUnit: KG, supportedUnits: [KG], varietyCount: 9, activeVarietyCount: 8
};
const CUCUMBERS_AVAILABLE = { code: "cucumber", name: "Cucumbers", tracksColour: false, tracksSizes: false, defaultUnit: KG, supportedUnits: [KG, PCS] };
const PENCIL_AVAILABLE = { code: "pencil_pepper", name: "Pencil Peppers", tracksColour: false, tracksSizes: false, defaultUnit: KG, supportedUnits: [KG] };
const PENCIL_ENABLED = { ...PENCIL_AVAILABLE, status: "active", varietyCount: 0, activeVarietyCount: 0 };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const rows = (table: HTMLElement) =>
  Array.from(table.querySelectorAll("tbody tr")).map((row) => Array.from(row.querySelectorAll("td")).map((cell) => cell.textContent));

describe("Setup → Products — Pencil Peppers", () => {
  afterEach(() => apiFetchMock.mockReset());

  it("is listed as available and off, in kg; enabling it adds it in kg and leaves Bell Peppers unchanged", async () => {
    const user = userEvent.setup();
    apiFetchMock
      .mockResolvedValueOnce(json({ products: [PEPPERS], available: [CUCUMBERS_AVAILABLE, PENCIL_AVAILABLE] }))
      .mockResolvedValueOnce(json({ products: [PEPPERS, PENCIL_ENABLED], available: [CUCUMBERS_AVAILABLE] }));
    render(<ProductsSetupPage />);

    await screen.findByRole("cell", { name: "Bell Peppers" });
    const [enabled, available] = screen.getAllByRole("table");
    expect(rows(enabled).map((r) => r[0])).toEqual(["Bell Peppers"]);
    expect(rows(available).map((r) => r[0])).toEqual(["Cucumbers", "Pencil Peppers"]);
    // kg is its only unit, so there's no unit to choose before enabling.
    expect(rows(available)[1].slice(0, 3)).toEqual(["Pencil Peppers", "Kilograms (kg)", "kg"]);
    expect(screen.queryByRole("combobox", { name: /Pencil Peppers/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Enable Pencil Peppers" }));
    expect(apiFetchMock).toHaveBeenLastCalledWith("/api/products/pencil_pepper/enable", { method: "POST", body: JSON.stringify({ unit_code: "kg" }) });
    await screen.findByRole("cell", { name: "Pencil Peppers" });
    const [after] = screen.getAllByRole("table");
    expect(rows(after).map((r) => r.slice(0, 5))).toEqual([
      ["Bell Peppers", "Kilograms (kg)", "kg", "8 active of 9", "Active"],
      ["Pencil Peppers", "Kilograms (kg)", "kg", "0 active of 0", "Active"]
    ]);
  });
});
