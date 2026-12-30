import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Pest Control → Products (A3c-1): the Global Catalog and My Products, the
// organization's private settings, and label updates that a person reviews
// (never acknowledged automatically). All data here is fictional.

const PRODUCT = "bbbbbbbb-0000-4000-8000-000000000001";
const V1 = "cccccccc-0000-4000-8000-000000000001";
const V2 = "cccccccc-0000-4000-8000-000000000002";
const LABEL = "dddddddd-0000-4000-8000-000000000001";
const PKG_1L = "eeeeeeee-0000-4000-8000-000000000001";
const PKG_10L = "eeeeeeee-0000-4000-8000-000000000002";
const NORTH = "ffffffff-0000-4000-8000-000000000001";
const SOUTH = "ffffffff-0000-4000-8000-000000000002";

let perms = new Set<string>();
let mine: Record<string, any> | null = null;
let status = "published";
const requested: { method: string; path: string; body?: any }[] = [];

vi.mock("../../../hooks/usePermissions", () => ({ usePermissions: () => ({ can: (k: string) => perms.has(k), loading: false }) }));
vi.mock("../../../lib/supabase", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null }, error: null }) } } }));

const version = (id: string, n: number, current: boolean) => ({
  id, productId: PRODUCT, versionNumber: n, publishedAt: "2026-12-01T10:00:00Z", current, tradeName: "Example Fungicide",
  manufacturerId: "m1", manufacturerName: "Alderbrook Agro", category: "fungicide", classification: "conventional", formulation: "SC",
  carrierMaterial: null, storageTempMinC: null, storageTempMaxC: null, shelfLifeDays: null, releaseMethods: [], description: null,
  names: [], actives: [{ ingredientName: "examplestrobin", strain: null, concentrationValue: 250, concentrationUnit: "g/L", resistanceScheme: "FRAC", resistanceGroup: "11" }],
  registrations: [{ countryCode: "CA", authorityCode: "PMRA", registrationNumber: "99001", registrant: "Example", registrationStatus: "registered", labelDocumentId: LABEL }],
  documents: [{ documentId: LABEL, role: "label", title: "Label 2026", mimeType: "application/pdf", sizeBytes: 100, documentDate: "2026-01-15", sourceUrl: null, verifiedAt: "2026-12-01T09:00:00Z" }],
  uses: [], organisms: [], targets: [], recommendations: [],
  packages: [
    { packageKey: PKG_1L, sizeValue: 1, sizeUnit: "L", containerType: "Jug", gtin: null, manufacturerSku: null, contents: [] },
    { packageKey: PKG_10L, sizeValue: 10, sizeUnit: "L", containerType: "Drum", gtin: null, manufacturerSku: null, contents: [] }
  ]
});

const item = () => ({
  id: PRODUCT, library: "crop_protection", status, tradeName: "Example Fungicide", manufacturerName: "Alderbrook Agro", category: "fungicide",
  classification: "conventional", versionNumber: 2, publishedAt: "2026-12-01T10:00:00Z", registrationNumbers: ["99001"], actives: ["examplestrobin"],
  organisms: [], hasLabel: true,
  mine: mine ? { status: mine.status, displayName: mine.displayName, version: mine.version, changeSinceAcknowledged: mine.changeSinceAcknowledged, optionCount: 0, preferredSupplierName: null } : null
});

vi.mock("../../../lib/api", () => ({
  apiFetch: async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    requested.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const json = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
    const p = path.replace("/api/ipm/catalog", "");
    if (p === "/options") return json(200, { categories: [{ value: "fungicide", label: "Fungicide" }], sizeUnits: [{ value: "L", label: "L" }] });
    if (p === "/filters") {
      return json(200, {
        manufacturers: [{ id: "m1", name: "Alderbrook Agro" }],
        suppliers: [
          { id: NORTH, name: "Northfield Supply", countryCode: "CA", regions: [], website: null, accountReference: null, accountNotes: null, accountVersion: null },
          { id: SOUTH, name: "Southgate Distribution", countryCode: "CA", regions: [], website: null, accountReference: null, accountNotes: null, accountVersion: null }
        ]
      });
    }
    if (p.startsWith("/products?")) return json(200, { total: 1, items: [item()] });
    if (p === `/products/${PRODUCT}` && method === "GET") {
      return json(200, {
        id: PRODUCT, library: "crop_protection", status, archivedAt: status === "archived" ? "2026-12-20T10:00:00Z" : null,
        current: version(V2, 2, true), viewing: null,
        versions: [{ id: V2, versionNumber: 2, publishedAt: "2026-12-01T10:00:00Z", current: true, changeFromPrevious: "label" },
                   { id: V1, versionNumber: 1, publishedAt: "2026-06-01T10:00:00Z", current: false, changeFromPrevious: null }],
        suppliers: [], mine, history: [], emails: {}
      });
    }
    if (p === `/products/${PRODUCT}/enable`) {
      mine = { id: "o1", status: "enabled", displayName: null, notes: null, version: 1, enabledAt: "2026-12-28T10:00:00Z", updatedAt: "2026-12-28T10:00:00Z",
               enabledVersionNumber: 2, acknowledgedVersionId: null, acknowledgedVersionNumber: null, acknowledgedAt: null,
               changeSinceAcknowledged: "not_acknowledged", options: [] };
      return json(200, { productId: PRODUCT, version: 1, status: "enabled", created: true });
    }
    if (p === `/products/${PRODUCT}/acknowledge`) {
      mine = { ...mine, acknowledgedVersionId: V2, acknowledgedVersionNumber: 2, changeSinceAcknowledged: null, version: mine!.version + 1 };
      return json(200, { productId: PRODUCT, version: mine.version });
    }
    if (p === `/products/${PRODUCT}/options`) return json(200, { productId: PRODUCT, version: 3 });
    if (p === `/documents/${LABEL}/file`) return json(200, { url: "https://storage.test/label", expiresInSeconds: 60 });
    return json(404, {});
  }
}));

import { CatalogPage } from "../CatalogPage";
import { CatalogProductPage } from "../CatalogProductPage";

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/pest-control/products" element={<CatalogPage scope="catalog" />} />
        <Route path="/pest-control/products/mine" element={<CatalogPage scope="mine" />} />
        <Route path="/pest-control/products/:productId" element={<CatalogProductPage />} />
      </Routes>
    </MemoryRouter>
  );
}
const writes = () => requested.filter((r) => r.method !== "GET");

beforeEach(() => {
  perms = new Set(["ipm:view", "ipm:edit"]);
  mine = null;
  status = "published";
  requested.length = 0;
});

describe("Global Catalog and My Products", () => {
  it("lists published products with filters, and enabling only adds the product (nothing else is sent)", async () => {
    renderAt("/pest-control/products");
    expect(await screen.findByRole("link", { name: "Example Fungicide" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Global Catalog" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "My Products" })).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText("Type"), "crop_protection");
    await userEvent.type(screen.getByLabelText("Search products"), "99001");
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(requested.some((r) => r.path.includes("library=crop_protection") && r.path.includes("q=99001") && r.path.includes("scope=catalog"))).toBe(true));
    await userEvent.click(screen.getByRole("button", { name: "Enable Example Fungicide" }));
    await waitFor(() => expect(writes().map((r) => r.path)).toEqual([`/api/ipm/catalog/products/${PRODUCT}/enable`]));
    expect(writes()[0].body).toEqual({});
  });

  it("people with ipm:view only can browse but get no enable buttons", async () => {
    perms = new Set(["ipm:view"]);
    renderAt("/pest-control/products");
    await screen.findByRole("link", { name: "Example Fungicide" });
    expect(screen.queryByRole("button", { name: /Enable/ })).toBeNull();
  });

  it("My Products filters by enabled status and shows updates to review", async () => {
    mine = { status: "enabled", displayName: "Our mildew spray", version: 2, changeSinceAcknowledged: "label" };
    renderAt("/pest-control/products/mine");
    expect(await screen.findByRole("link", { name: "Our mildew spray" })).toBeTruthy();
    expect(screen.getByText("New label")).toBeTruthy();
    await waitFor(() => expect(requested.some((r) => r.path.includes("scope=mine") && r.path.includes("status=enabled"))).toBe(true));
    await userEvent.click(screen.getByLabelText("Updates to review"));
    await waitFor(() => expect(requested.some((r) => r.path.includes("updates=true"))).toBe(true));
  });
});

describe("a product", () => {
  it("a new label is shown as an update and is acknowledged only when a person confirms the review", async () => {
    mine = { id: "o1", status: "enabled", displayName: null, notes: null, version: 4, enabledAt: "2026-06-02T10:00:00Z", updatedAt: "2026-06-02T10:00:00Z",
             enabledVersionNumber: 1, acknowledgedVersionId: V1, acknowledgedVersionNumber: 1, acknowledgedAt: "2026-06-02T10:00:00Z",
             changeSinceAcknowledged: "label", options: [] };
    renderAt(`/pest-control/products/${PRODUCT}`);
    expect(await screen.findByText(/GrowLink published a new label \(version 2\) since you last reviewed version 1/)).toBeTruthy();
    expect(writes()).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Review version 2" }));
    const dialog = screen.getByRole("dialog", { name: "Review version 2" });
    const confirm = within(dialog).getByRole("button", { name: "Mark as reviewed" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await userEvent.click(within(dialog).getByRole("checkbox"));
    await userEvent.click(confirm);
    await waitFor(() => expect(writes()).toEqual([{ method: "POST", path: `/api/ipm/catalog/products/${PRODUCT}/acknowledge`, body: { versionId: V2 } }]));
    expect(await screen.findByText("Version 2 marked as reviewed.")).toBeTruthy();
  });

  it("supplier and package combinations are optional, several can be listed, and one is preferred", async () => {
    mine = { id: "o1", status: "enabled", displayName: null, notes: null, version: 2, enabledAt: "2026-12-28T10:00:00Z", updatedAt: "2026-12-28T10:00:00Z",
             enabledVersionNumber: 2, acknowledgedVersionId: V2, acknowledgedVersionNumber: 2, acknowledgedAt: "2026-12-28T10:00:00Z",
             changeSinceAcknowledged: null, options: [] };
    renderAt(`/pest-control/products/${PRODUCT}`);
    expect(await screen.findByText("None chosen.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Add supplier or package" }));
    await userEvent.click(screen.getByRole("button", { name: "Add supplier or package" }));
    await waitFor(() => expect(screen.getByLabelText("Supplier 1")).toBeTruthy());
    await userEvent.selectOptions(screen.getByLabelText("Supplier 1"), NORTH);
    await userEvent.selectOptions(screen.getByLabelText("Package 1"), PKG_1L);
    await userEvent.type(screen.getByLabelText("Supplier product code 1"), "N-1L");
    await userEvent.selectOptions(screen.getByLabelText("Supplier 2"), SOUTH);
    await userEvent.selectOptions(screen.getByLabelText("Package 2"), PKG_10L);
    await userEvent.click(screen.getByLabelText("Preferred 2"));
    await userEvent.click(screen.getByRole("button", { name: "Save suppliers and packages" }));
    await waitFor(() => expect(writes().length).toBe(1));
    expect(writes()[0]).toEqual({
      method: "PUT", path: `/api/ipm/catalog/products/${PRODUCT}/options`,
      body: { expectedVersion: 2, options: [
        { supplierId: NORTH, packageKey: PKG_1L, supplierProductCode: "N-1L", notes: null, preferred: false },
        { supplierId: SOUTH, packageKey: PKG_10L, supplierProductCode: null, notes: null, preferred: true }
      ] }
    });
  });

  it("archived products stay readable with their settings but offer no enable and no new combinations", async () => {
    status = "archived";
    mine = { id: "o1", status: "enabled", displayName: null, notes: "Keep for records", version: 2, enabledAt: "2026-06-02T10:00:00Z", updatedAt: "2026-06-02T10:00:00Z",
             enabledVersionNumber: 1, acknowledgedVersionId: V2, acknowledgedVersionNumber: 2, acknowledgedAt: "2026-06-02T10:00:00Z",
             changeSinceAcknowledged: null,
             options: [{ id: "x", supplierId: NORTH, supplierName: "Northfield Supply", supplierActive: true, accountReference: null, packageKey: PKG_1L, packageListed: true,
                         supplierProductCode: "N-1L", notes: null, preferred: true }] };
    renderAt(`/pest-control/products/${PRODUCT}`);
    expect(await screen.findByText(/GrowLink archived this product/)).toBeTruthy();
    expect(screen.getByText("Northfield Supply")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add supplier or package" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Enable/ })).toBeNull();
    expect(screen.getByText(/you can keep or remove what's listed, but not add more/)).toBeTruthy();
  });

  it("opens a verified document through a short-lived link", async () => {
    const opened = { location: { href: "" }, opener: {} as unknown, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(opened as unknown as Window);
    renderAt(`/pest-control/products/${PRODUCT}`);
    await screen.findByRole("button", { name: "Open" });
    expect(screen.getByText(/Enable this product to keep your own name/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(opened.location.href).toBe("https://storage.test/label"));
    expect(opened.opener).toBeNull();
    expect(requested.some((r) => r.path === `/api/ipm/catalog/documents/${LABEL}/file`)).toBe(true);
    open.mockRestore();
  });
});
