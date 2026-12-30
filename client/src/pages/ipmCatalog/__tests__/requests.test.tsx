import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Product requests (A3c-2): customers ask GrowLink to add or correct
// something; GrowLink staff work the queue. All data here is fictional.

const REQ = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER = "aaaaaaaa-0000-4000-8000-000000000002";
const PRODUCT = "bbbbbbbb-0000-4000-8000-000000000001";
const FILE = "dddddddd-0000-4000-8000-000000000001";

let perms = new Set<string>();
let platformPerms: string[] = [];
let detail: Record<string, any>;
const requested: { method: string; path: string; body?: any; form?: Record<string, unknown[]> }[] = [];

vi.mock("../../../hooks/usePermissions", () => ({ usePermissions: () => ({ can: (k: string) => perms.has(k), loading: false }) }));
vi.mock("../../../hooks/usePlatformAccess", () => ({
  usePlatformAccess: () => ({ loading: false, isOwner: false, permissions: platformPerms, mfaVerified: false })
}));
vi.mock("../../../lib/supabase", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null }, error: null }) } } }));

let staffExtra: Record<string, unknown> = {};
const summary = (over: Record<string, unknown> = {}) => ({
  id: REQ, kind: "chemical", status: "needs_info", subject: "Example Miticide 50", registrationNumber: "99123", manufacturerName: "Example Maker",
  supplierName: null, website: "https://example.test", details: "For spider mites", createdAt: "2026-12-28T10:00:00Z",
  statusChangedAt: "2026-12-29T10:00:00Z", unread: true, product: null, availableProduct: null, availableDirectoryName: null, ...over
});

vi.mock("../../../lib/api", () => ({
  apiFetch: async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    let form: Record<string, unknown[]> | undefined;
    if (init?.body instanceof FormData) {
      form = {};
      for (const [k, v] of init.body.entries()) (form[k] ??= []).push(v);
    }
    requested.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined, form });
    const json = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
    if (path.startsWith("/api/ipm/catalog/requests?")) return json(200, { total: 2, unread: 1, items: [summary(), summary({ id: OTHER, status: "submitted", unread: false, subject: "Example Bio Labs", kind: "manufacturer" })] });
    if (path === "/api/ipm/catalog/requests" && method === "POST") return json(201, { requestId: REQ, version: 1 });
    if (path === `/api/ipm/catalog/requests/${REQ}`) return json(200, detail);
    if (path === `/api/ipm/catalog/requests/${REQ}/reply`) return json(200, { requestId: REQ });
    if (path === `/api/ipm/catalog/products/${PRODUCT}`) return json(200, { id: PRODUCT, mine: null, current: { tradeName: "Example Fungicide" } });
    if (path.startsWith("/api/platform/library/requests?")) {
      return json(200, { total: 1, counts: { in_review: 1 }, items: [{ id: REQ, kind: "chemical", status: "in_review", subject: "Example Miticide 50",
        registrationNumber: "99123", organizationId: "o1", organizationName: "Valley Growers", createdAt: "2026-12-28T10:00:00Z",
        statusChangedAt: "2026-12-28T10:00:00Z", version: 3, linkedProductId: null, fileCount: 1, awaitingStaff: true }] });
    }
    if (path === `/api/platform/library/requests/${REQ}` && method === "GET") {
      return json(200, { ...summary({ status: "in_review" }), version: 3, organizationId: "o1", organizationName: "Valley Growers", createdByEmail: "grower@example.test",
        product: null, linkedProduct: null, linkedManufacturer: null, linkedSupplier: null,
        files: [{ id: FILE, filename: "label.pdf", mimeType: "application/pdf", sizeBytes: 2048, createdAt: "2026-12-28T10:00:00Z" }],
        events: [{ id: "e1", action: "submitted", side: "customer", fromStatus: null, toStatus: "submitted", message: null, createdAt: "2026-12-28T10:00:00Z", visibleToCustomer: true, actorEmail: "grower@example.test" },
                 { id: "e2", action: "internal_note", side: "staff", fromStatus: null, toStatus: null, message: "Checking the PMRA register", createdAt: "2026-12-28T11:00:00Z", visibleToCustomer: false, actorEmail: "staff@example.test" }],
        related: [{ id: OTHER, status: "submitted", subject: "Example Miticide", kind: "chemical", organizationName: "Harbor Farms", createdAt: "2026-12-29T10:00:00Z" }],
        ...staffExtra });
    }
    if (path === `/api/platform/library/requests/${REQ}` && method === "PATCH") return json(200, { version: 4, status: "needs_info" });
    if (path === "/api/platform/library/options") return json(200, {});
    return json(404, {});
  }
}));

import { CatalogRequestPage, CatalogRequestsPage, NewCatalogRequestPage } from "../RequestsPages";
import { LibraryRequestPage, LibraryRequestsPage } from "../../productLibraries/LibraryRequestsPage";

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/pest-control/products/requests" element={<CatalogRequestsPage />} />
        <Route path="/pest-control/products/requests/new" element={<NewCatalogRequestPage />} />
        <Route path="/pest-control/products/requests/:requestId" element={<CatalogRequestPage />} />
        <Route path="/admin/libraries/requests" element={<LibraryRequestsPage />} />
        <Route path="/admin/libraries/requests/:requestId" element={<LibraryRequestPage />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  perms = new Set(["ipm:view", "ipm:edit"]);
  platformPerms = [];
  requested.length = 0;
  staffExtra = {};
  detail = {
    ...summary(),
    events: [
      { action: "submitted", side: "customer", fromStatus: null, toStatus: "submitted", message: null, createdAt: "2026-12-28T10:00:00Z" },
      { action: "status_changed", side: "staff", fromStatus: "submitted", toStatus: "needs_info", message: "Please send a photo of the label.", createdAt: "2026-12-29T10:00:00Z" }
    ],
    files: []
  };
});

describe("customer requests", () => {
  it("lists only the organization's requests, with the update count on the Requests tab", async () => {
    renderAt("/pest-control/products/requests");
    expect(await screen.findByText("Example Miticide 50")).toBeTruthy();
    expect(screen.getByText("More information required")).toBeTruthy();
    expect(screen.getByLabelText("Updated")).toBeTruthy();
    expect(await screen.findByLabelText("1 updated")).toBeTruthy();
    expect(screen.getByRole("link", { name: "New request" })).toBeTruthy();
  });

  it("viewers can't start a request", async () => {
    perms = new Set(["ipm:view"]);
    renderAt("/pest-control/products/requests");
    await screen.findByText("Example Miticide 50");
    expect(screen.queryByRole("link", { name: "New request" })).toBeNull();
  });

  it("sends a missing-product request with its details and files", async () => {
    renderAt("/pest-control/products/requests/new");
    await userEvent.type(screen.getByLabelText("Product name"), "Example Miticide 50");
    await userEvent.type(screen.getByLabelText(/Registration number/), "99123");
    const file = new File(["%PDF-1.4 fictional"], "label.pdf", { type: "application/pdf" });
    await userEvent.upload(screen.getByLabelText(/Supporting documents/), file);
    await userEvent.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(requested.some((r) => r.method === "POST" && r.path === "/api/ipm/catalog/requests")).toBe(true));
    const sent = requested.find((r) => r.method === "POST")!;
    expect(sent.form?.kind).toEqual(["chemical"]);
    expect(sent.form?.subject).toEqual(["Example Miticide 50"]);
    expect(sent.form?.registrationNumber).toEqual(["99123"]);
    expect(sent.form?.productId).toBeUndefined();
    expect((sent.form?.files?.[0] as File).name).toBe("label.pdf");
  });

  it("a package size request opened from a product carries that product", async () => {
    renderAt(`/pest-control/products/requests/new?kind=package_size&productId=${PRODUCT}`);
    expect(await screen.findByText("Example Fungicide")).toBeTruthy();
    await userEvent.type(screen.getByLabelText("Package size you need"), "20 L drum");
    await userEvent.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(requested.some((r) => r.method === "POST")).toBe(true));
    const sent = requested.find((r) => r.method === "POST")!;
    expect(sent.form?.kind).toEqual(["package_size"]);
    expect(sent.form?.productId).toEqual([PRODUCT]);
  });

  it("refuses files that aren't PDF or images before sending", async () => {
    renderAt("/pest-control/products/requests/new");
    await userEvent.type(screen.getByLabelText("Product name"), "Example Miticide 50");
    const exe = new File(["MZ"], "label.exe", { type: "application/x-msdownload" });
    await userEvent.upload(screen.getByLabelText(/Supporting documents/), exe, { applyAccept: false });
    await userEvent.click(screen.getByRole("button", { name: "Send request" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/isn't a PDF/);
    expect(requested.some((r) => r.method === "POST")).toBe(false);
  });

  it("shows GrowLink's question and lets the organization reply", async () => {
    renderAt(`/pest-control/products/requests/${REQ}`);
    expect(await screen.findByText("Please send a photo of the label.")).toBeTruthy();
    expect(screen.getByText(/GrowLink needs more information/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText("Message to GrowLink"), "Photo attached");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(requested.some((r) => r.path === `/api/ipm/catalog/requests/${REQ}/reply`)).toBe(true));
    expect(requested.find((r) => r.path.endsWith("/reply"))!.form?.message).toEqual(["Photo attached"]);
  });

  it("an added product is offered, never enabled for the organization", async () => {
    detail = { ...detail, status: "added", availableProduct: { id: PRODUCT, tradeName: "Example Miticide 50", library: "crop_protection", enabled: false } };
    renderAt(`/pest-control/products/requests/${REQ}`);
    expect(await screen.findByText(/GrowLink doesn't enable products for you/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the product" }).getAttribute("href")).toBe(`/pest-control/products/${PRODUCT}`);
    expect(screen.queryByLabelText("Message to GrowLink")).toBeNull();
    expect(screen.getByText(/This request is closed/)).toBeTruthy();
    expect(requested.some((r) => r.path.includes("/enable"))).toBe(false);
  });
});

describe("package sizes and corrections", () => {
  it("tells the customer which package is now in the catalog", async () => {
    detail = { ...detail, kind: "package_size", status: "added", subject: "20 L drum", product: { id: PRODUCT, tradeName: "Example Fungicide" },
               availablePackage: { sizeValue: 20, sizeUnit: "L", containerType: "Drum" } };
    renderAt(`/pest-control/products/requests/${REQ}`);
    expect(await screen.findByText("20 L drum", { selector: "strong" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the product" }).getAttribute("href")).toBe(`/pest-control/products/${PRODUCT}`);
  });

  it("staff choose the package from the published version; new ones are marked", async () => {
    platformPerms = ["catalog:view_drafts", "catalog:review_requests"];
    staffExtra = { kind: "package_size", product: { id: PRODUCT, status: "published", tradeName: "Example Fungicide" }, linkedPackageKey: null,
      packages: [{ packageKey: "k1", sizeValue: 1, sizeUnit: "L", containerType: "Jug", newSinceRequest: false },
                 { packageKey: "k20", sizeValue: 20, sizeUnit: "L", containerType: "Drum", newSinceRequest: true }] };
    renderAt(`/admin/libraries/requests/${REQ}`);
    const section = (await screen.findByRole("heading", { name: "Package" })).closest("section")!;
    expect(within(section).getAllByText("New since the request")).toHaveLength(1);
    await userEvent.click(within(section).getAllByRole("button", { name: "Choose" })[1]);
    await waitFor(() => expect(requested.some((r) => r.method === "PATCH")).toBe(true));
    expect(requested.find((r) => r.method === "PATCH")!.body).toEqual({ expectedVersion: 3, link: { packageKey: "k20" } });
  });

  it("staff see whether the product changed since a correction was reported", async () => {
    platformPerms = ["catalog:view_drafts", "catalog:review_requests"];
    staffExtra = { kind: "correction", product: { id: PRODUCT, status: "published", tradeName: "Example Fungicide" }, productUpdatedSinceRequest: false };
    renderAt(`/admin/libraries/requests/${REQ}`);
    expect(await screen.findByText(/unchanged since the request/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Catalog record" })).toBeNull();
  });
});

describe("GrowLink request queue", () => {
  it("needs catalog:review_requests", async () => {
    platformPerms = ["catalog:view_drafts"];
    renderAt(`/admin/libraries/requests/${REQ}`);
    expect(await screen.findByText("Example Miticide 50", { selector: "h1" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Requests" })).toBeNull();
  });

  it("lists every organization's requests and flags customer replies", async () => {
    platformPerms = ["catalog:view_drafts", "catalog:review_requests"];
    renderAt("/admin/libraries/requests");
    expect(await screen.findByText("Valley Growers")).toBeTruthy();
    expect(screen.getByText("Customer replied")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Requests" })).toBeTruthy();
  });

  it("shows internal notes and related requests to staff, and saves with the loaded version", async () => {
    platformPerms = ["catalog:view_drafts", "catalog:review_requests"];
    renderAt(`/admin/libraries/requests/${REQ}`);
    expect(await screen.findByText("Checking the PMRA register")).toBeTruthy();
    expect(screen.getByText("Harbor Farms")).toBeTruthy();
    expect(screen.getByText(/Customer files \(unverified\)/)).toBeTruthy();
    const respond = screen.getByRole("heading", { name: "Respond" }).closest("section")!;
    await userEvent.selectOptions(within(respond).getByLabelText("Status"), "needs_info");
    await userEvent.type(within(respond).getByLabelText(/Reply to the customer/), "Which crop?");
    await userEvent.click(within(respond).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requested.some((r) => r.method === "PATCH")).toBe(true));
    expect(requested.find((r) => r.method === "PATCH")!.body).toEqual({ expectedVersion: 3, status: "needs_info", message: "Which crop?", internalNote: null });
  });
});
