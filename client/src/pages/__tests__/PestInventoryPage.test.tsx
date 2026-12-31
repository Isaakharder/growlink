import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock("../../lib/api", () => ({ apiFetch }));
vi.mock("../../components/ModalOverlay", () => ({
  ModalOverlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}));

import { formatInventoryQuantity, PestInventoryPage } from "../PestInventoryPage";

function chemical(id: string, quantity: number | null | undefined, unit: string) {
  return {
    id,
    name: id,
    active: true,
    inventory_qty: quantity as number,
    inventory_unit: unit,
    pest_target: "",
    notes: null,
    phi: null,
    rei: null,
    chemical_group: null,
    chemical_type: "fungicide" as const,
    active_ingredients: null,
    registration_number: null,
    label_pdf_path: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z"
  };
}

describe("PestInventoryPage stock display", () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  it.each([
    [3.0828545599999995, "3.1"],
    [3.79, "3.8"],
    [271.94277200000477, "271.9"],
    [3935, "3,935.0"],
    [0, "0.0"]
  ])("formats %s to one normally rounded decimal", (input, output) => {
    expect(formatInventoryQuantity(input)).toBe(output);
  });

  it("keeps missing quantities blank instead of displaying zero", () => {
    expect(formatInventoryQuantity(null)).toBe("");
    expect(formatInventoryQuantity(undefined)).toBe("");
  });

  it("shows formatted stock with its original unit and preserves missing stock", async () => {
    apiFetch.mockResolvedValue({
      ok: true,
      json: async () => [
        chemical("Liquid", 3.0828545599999995, "L"),
        chemical("Granules", 3935, "g"),
        chemical("Unspecified", null, "ml")
      ]
    });

    render(<PestInventoryPage />);

    const table = await screen.findByRole("table");
    await waitFor(() => expect(within(table).getByText("3.1 L")).toBeInTheDocument());
    expect(within(table).getByText("3,935.0 g")).toBeInTheDocument();
    expect(within(table).getByText("ml", { exact: true })).toBeInTheDocument();
    expect(within(table).queryByText("0.0 ml")).not.toBeInTheDocument();

    fireEvent.click(within(within(table).getByRole("row", { name: /Liquid/ })).getByRole("button", { name: "Restock" }));
    expect(screen.getByLabelText("Current inventory")).toHaveValue("3.1 L");
  });
});
describe("PestInventoryPage deactivation (chemicals are never deleted)", () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  function respond(routes: Record<string, (init?: RequestInit) => { ok: boolean; status?: number; body: unknown }>) {
    apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${url}`;
      const handler = routes[key];
      if (!handler) throw new Error(`Unexpected request ${key}`);
      const { ok, status, body } = handler(init);
      return { ok, status: status ?? (ok ? 200 : 400), json: async () => body };
    });
  }

  it("offers Deactivate instead of Delete, needs a reason, and shows the chemical as inactive afterwards", async () => {
    const kontos = chemical("Kontos", 4, "L");
    respond({
      "GET /api/pest/chemicals": () => ({ ok: true, body: [kontos] }),
      "GET /api/pest/chemicals/Kontos/status-history": () => ({ ok: true, body: [] }),
      "POST /api/pest/chemicals/Kontos/deactivate": () => ({ ok: true, body: { ...kontos, active: false } })
    });

    render(<PestInventoryPage />);
    const table = await screen.findByRole("table");
    const row = within(table).getByRole("row", { name: /Kontos/ });
    expect(within(row).queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();

    fireEvent.click(within(row).getByRole("button", { name: "Deactivate" }));
    expect(await screen.findByText("No status changes recorded.")).toBeInTheDocument();
    expect(screen.getByLabelText("In stock")).toHaveValue("4.0 L");

    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: " x " } });
    fireEvent.submit(screen.getByLabelText("Reason").closest("form")!);
    expect(await screen.findByText("Give a reason (at least 3 characters).")).toBeInTheDocument();
    expect(apiFetch).not.toHaveBeenCalledWith("/api/pest/chemicals/Kontos/deactivate", expect.anything());

    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "  Label expired " } });
    fireEvent.submit(screen.getByLabelText("Reason").closest("form")!);
    await waitFor(() => expect(within(row).getByRole("button", { name: "Reactivate" })).toBeInTheDocument());
    expect(within(row).getByText("Inactive")).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledWith("/api/pest/chemicals/Kontos/deactivate", {
      method: "POST",
      body: JSON.stringify({ reason: "Label expired" })
    });
  });

  it("shows why a deactivation was refused and the chemical's status history", async () => {
    const kontos = chemical("Kontos", 4, "L");
    respond({
      "GET /api/pest/chemicals": () => ({ ok: true, body: [kontos] }),
      "GET /api/pest/chemicals/Kontos/status-history": () => ({
        ok: true,
        body: [{ id: "e1", action: "reactivated", reason: "New label received", actor_name: "Pat Owner", created_at: "2026-12-01T15:00:00Z" }]
      }),
      "POST /api/pest/chemicals/Kontos/deactivate": () => ({
        ok: false, status: 409,
        body: { message: "This chemical is on an open job. Complete or cancel the job before deactivating it." }
      })
    });

    render(<PestInventoryPage />);
    const table = await screen.findByRole("table");
    fireEvent.click(within(within(table).getByRole("row", { name: /Kontos/ })).getByRole("button", { name: "Deactivate" }));
    const history = await screen.findByRole("list", { name: "Status history" });
    expect(within(history).getByText("Reactivated")).toBeInTheDocument();
    expect(within(history).getByText(/Pat Owner/)).toBeInTheDocument();
    expect(within(history).getByText("New label received")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Switching product" } });
    fireEvent.submit(screen.getByLabelText("Reason").closest("form")!);
    expect(await screen.findByText(/on an open job/)).toBeInTheDocument();
    expect(within(table).getByRole("button", { name: "Deactivate" })).toBeInTheDocument();
  });

  it("editing a chemical can't change its status and doesn't send one", async () => {
    const kontos = chemical("Kontos", 4, "L");
    respond({
      "GET /api/pest/chemicals": () => ({ ok: true, body: [kontos] }),
      "PUT /api/pest/chemicals/Kontos": () => ({ ok: true, body: kontos })
    });

    render(<PestInventoryPage />);
    const table = await screen.findByRole("table");
    fireEvent.click(within(within(table).getByRole("row", { name: /Kontos/ })).getByRole("button", { name: "Edit" }));
    expect(screen.queryByLabelText("Status")).not.toBeInTheDocument();
    expect(screen.getByText(/in the list to change it/)).toBeInTheDocument();
    fireEvent.submit(screen.getByRole("heading", { name: "Edit Chemical" }).parentElement!.querySelector("form")!);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/api/pest/chemicals/Kontos", expect.objectContaining({ method: "PUT" })));
    const put = apiFetch.mock.calls.find(([url, init]) => url === "/api/pest/chemicals/Kontos" && init?.method === "PUT")!;
    expect(JSON.parse(put[1].body)).not.toHaveProperty("active");
  });
});
