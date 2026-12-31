import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Negotiated prices (A4a). All products, suppliers and prices are fictional.

let perms = new Set<string>();
let year: Record<string, any>;
const requested: { method: string; path: string; body?: any }[] = [];

vi.mock("../../../hooks/usePermissions", () => ({ usePermissions: () => ({ can: (k: string) => perms.has(k), isOwnerOrAdmin: false, loading: false }) }));
vi.mock("../../../lib/supabase", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null }, error: null }) } } }));
vi.mock("../../../lib/api", () => ({
  apiFetch: async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    requested.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const json = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
    if (path.startsWith("/api/ipm/pricing?") || path === "/api/ipm/pricing") return json(200, year);
    if (path.endsWith("/history")) return json(200, { entries: [] });
    if (path.endsWith("/prices")) return json(201, { entry: {} });
    if (path.endsWith("/withdraw")) return json(200, { entry: {} });
    if (path === "/api/ipm/pricing/confirm") return json(200, { confirmed: (JSON.parse(String(init!.body)).entryIds as string[]).length });
    if (path.startsWith("/api/ipm/catalog/requests?")) return json(200, { total: 0, unread: 0, items: [] });
    return json(404, {});
  }
}));

import { PricingPage } from "../PricingPage";
import { amountProblem, formatAmount } from "../pricingApi";

const entry = (over: Record<string, unknown> = {}) => ({
  id: "e1", optionId: "o1", effectiveFrom: "2027-03-01", year: 2027, kind: "price", amount: "412.5", currency: "CAD",
  package: { versionId: "v", packageKey: "k", sizeValue: "10", sizeUnit: "L", containerType: "Drum", organisms: null },
  perUnit: { unit: "L", amount: "41.25" }, perMillionOrganisms: null, replacesEntryId: null, source: "manual", copiedFromEntryId: null,
  copiedFrom: null, confirmed: true, note: null, reason: null, createdByName: "Pat", createdAt: "2027-01-02T00:00:00Z", ...over
});
const item = (over: Record<string, unknown> = {}) => ({
  optionId: "o1", productId: "p1", library: "crop_protection", tradeName: "Kontra 50 SC", displayName: null, productStatus: "published", enabled: true,
  optionStatus: "active", preferred: true, supplierId: "s1", supplierName: "Northfield Supply", supplierProductCode: null, packageKey: "k",
  package: { sizeValue: "10", sizeUnit: "L", containerType: "Drum" }, entries: [entry()], firstPriceFrom: "2027-03-01", unconfirmed: 0, ...over
});

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/pest-control/products/prices"]}>
      <Routes><Route path="/pest-control/products/prices" element={<PricingPage />} /></Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  perms = new Set(["ipm:view", "pricing:view", "pricing:edit"]);
  requested.length = 0;
  year = {
    year: 2027, currentYear: 2027, today: "2027-05-01", defaultCurrency: "CAD", currencies: ["CAD", "USD", "EUR"],
    items: [
      item(),
      item({ optionId: "o2", supplierName: "Southgate Distribution", preferred: false, package: { sizeValue: "1", sizeUnit: "L", containerType: "Jug" }, entries: [], firstPriceFrom: null }),
      item({ optionId: "o3", supplierName: "Eastline", preferred: false, packageKey: null, package: null, entries: [], firstPriceFrom: null }),
      item({ optionId: "o4", tradeName: "Example Predator Sachets", library: "biological", supplierName: "Northfield Supply", preferred: false,
             package: { sizeValue: "100", sizeUnit: "count", containerType: "Sachet box" }, firstPriceFrom: "2027-01-01", unconfirmed: 1,
             entries: [entry({ id: "e4", optionId: "o4", effectiveFrom: "2027-01-01", amount: "80", perUnit: { unit: "item", amount: "0.8" },
                               perMillionOrganisms: "3.2", confirmed: false, source: "copied", copiedFromEntryId: "e0",
                               copiedFrom: { year: 2026, effectiveFrom: "2026-01-01", amount: "76", currency: "CAD" } })] })
    ]
  };
});

describe("amounts as text", () => {
  it("formats without floating point and checks like the server", () => {
    expect(formatAmount("1234567.5")).toBe("1,234,567.50");
    expect(formatAmount("9999999999.9999")).toBe("9,999,999,999.9999");
    expect(formatAmount("0.8")).toBe("0.80");
    expect(amountProblem("412.50")).toBeNull();
    expect(amountProblem("1,000")).toMatch(/without symbols or separators/);
    expect(amountProblem("1.23456")).toMatch(/at most 4 decimals/);
    expect(amountProblem("0.00")).toMatch(/above zero/);
    expect(amountProblem(" ")).toMatch(/Enter the price/);
  });
});

describe("Prices page", () => {
  it("without pricing:view shows nothing and asks for nothing", async () => {
    perms = new Set(["ipm:view", "ipm:edit", "pest:view"]);
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("You need permission to see prices.");
    expect(requested.some((r) => r.path.startsWith("/api/ipm/pricing"))).toBe(false);
    expect(screen.queryByRole("link", { name: "Prices" })).not.toBeInTheDocument();
  });

  it("shows each combination's prices, missing prices, unconfirmed copies and costs per unit; view-only can't change them", async () => {
    perms = new Set(["ipm:view", "pricing:view"]);
    renderPage();
    const rows = await screen.findAllByRole("row");
    expect(screen.getByRole("link", { name: "Prices" })).toBeInTheDocument();
    expect(rows[1]).toHaveTextContent("Kontra 50 SC");
    expect(rows[1]).toHaveTextContent("From Mar 1, 2027: CAD 412.50 · CAD 41.25 per L");
    expect(within(rows[1]).getByText("No price before Mar 1, 2027")).toBeInTheDocument();
    expect(within(rows[2]).getByText("No price for 2027")).toBeInTheDocument();
    expect(rows[3]).toHaveTextContent("Choose a package for this supplier in My Products to price it.");
    expect(rows[4]).toHaveTextContent("CAD 0.80 per item · CAD 3.20 per million organisms");
    expect(within(rows[4]).getByText("Unconfirmed")).toBeInTheDocument();
    expect(rows[4]).toHaveTextContent("Copied from 2026: CAD 76.00 → CAD 80.00");
    expect(screen.getByLabelText("Year")).toHaveTextContent("4 combinations · 1 without a price in 2027 · 1 unconfirmed");
    expect(screen.queryByRole("button", { name: /Add price|Correct|Withdraw|Confirm/ })).not.toBeInTheDocument();
  });

  it("adds a price as the exact text typed, refusing what the server would refuse before sending", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add a price for Kontra 50 SC, Southgate Distribution, 1 L Jug" }));
    const dialog = screen.getByRole("dialog", { name: "Add a price" });
    expect(within(dialog).getByLabelText("Price starts")).toHaveValue("2027-01-01");
    expect(within(dialog).getByLabelText("Currency")).toHaveValue("CAD");
    await user.type(within(dialog).getByLabelText("Price per package"), "1,000");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/without symbols or separators/);
    expect(requested.some((r) => r.method === "POST")).toBe(false);
    await user.clear(within(dialog).getByLabelText("Price per package"));
    await user.type(within(dialog).getByLabelText("Price per package"), "19.9999");
    await user.selectOptions(within(dialog).getByLabelText("Currency"), "USD");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Price saved for Kontra 50 SC."));
    expect(requested.find((r) => r.method === "POST")).toMatchObject({
      path: "/api/ipm/pricing/options/o2/prices", body: { effectiveFrom: "2027-01-01", amount: "19.9999", currency: "USD", note: null }
    });
  });

  it("a correction needs a reason and names the price it replaces; a withdrawal explains nothing takes over", async () => {
    const user = userEvent.setup();
    renderPage();
    const rows = await screen.findAllByRole("row");
    await user.click(within(rows[1]).getByRole("button", { name: "Correct" }));
    let dialog = screen.getByRole("dialog", { name: "Correct a price" });
    await user.clear(within(dialog).getByLabelText("Price per package"));
    await user.type(within(dialog).getByLabelText("Price per package"), "405");
    await user.click(within(dialog).getByRole("button", { name: "Correct" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/Give a reason/);
    await user.type(within(dialog).getByLabelText("Reason"), "Typo on the quote");
    await user.click(within(dialog).getByRole("button", { name: "Correct" }));
    await waitFor(() => expect(requested.find((r) => r.method === "POST")?.body).toEqual({
      effectiveFrom: "2027-03-01", amount: "405", currency: "CAD", note: null, replacesEntryId: "e1", reason: "Typo on the quote"
    }));

    await user.click(within((await screen.findAllByRole("row"))[1]).getByRole("button", { name: "Withdraw" }));
    dialog = screen.getByRole("dialog", { name: "Withdraw a price" });
    expect(within(dialog).getByRole("note")).toHaveTextContent(/there will be no price: an earlier price doesn't take over/);
    await user.type(within(dialog).getByLabelText("Reason"), "Quote withdrawn");
    await user.click(within(dialog).getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(requested.find((r) => r.path.endsWith("/withdraw"))?.body).toEqual({ reason: "Quote withdrawn" }));
  });

  it("confirms copied prices one by one or the selected ones together", async () => {
    const user = userEvent.setup();
    renderPage();
    const rows = await screen.findAllByRole("row");
    await user.click(within(rows[4]).getByRole("checkbox", { name: /Select Example Predator Sachets/ }));
    await user.click(screen.getByRole("button", { name: "Confirm selected (1)" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("1 price confirmed."));
    expect(requested.find((r) => r.path === "/api/ipm/pricing/confirm")?.body).toEqual({ entryIds: ["e4"] });
    await user.click(within((await screen.findAllByRole("row"))[4]).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(requested.filter((r) => r.path === "/api/ipm/pricing/confirm")).toHaveLength(2));
  });

  it("moves between years and asks the server for each", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByRole("row");
    await user.click(screen.getByRole("button", { name: "Next year" }));
    await waitFor(() => expect(requested.some((r) => r.path === "/api/ipm/pricing?year=2028")).toBe(true));
  });
});
