import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// GrowLink Owner · Product Libraries: shown only to platform staff with
// catalog:view_drafts (organization roles never count); actions follow each
// permission; publishing waits for MFA; unknown label values read "Not
// stated"; manufacturer recommendations are labelled as such. All data here
// is fictional.

const P = "bbbbbbbb-0000-4000-8000-000000000001";
const DOC = "cccccccc-0000-4000-8000-000000000001";
let me: { isOwner: boolean; permissions: string[]; mfa: { aal: string; verified: boolean } } | null = null;
let aal: "aal1" | "aal2" = "aal1";
const requested: { method: string; path: string; body?: unknown }[] = [];

const opt = (...v: string[]) => v.map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, " ") }));
const options = {
  libraries: opt("crop_protection", "biological"), categories: opt("fungicide", "insecticide"), classifications: opt("conventional", "microbial"),
  concentrationUnits: [{ value: "g/L", label: "g/L" }], resistanceSchemes: opt("IRAC", "FRAC"), registrationStatuses: opt("registered"),
  documentKinds: opt("label", "product_sheet", "product_photo"), environments: opt("greenhouse"), rateUnits: [{ value: "L", label: "L" }],
  rateBases: [{ value: "per_hectare", label: "per hectare" }], applicationPeriods: opt("crop_cycle"), cumulativeUnits: [], cumulativeBases: [],
  organismTypes: opt("mite"), situations: opt("preventative", "curative"), releaseUnits: opt("organisms"), releaseBases: [{ value: "per_m2", label: "per m²" }],
  sizeUnits: [{ value: "L", label: "L" }], contentUnits: opt("organisms"), nameTypes: opt("alternate_trade_name"),
  authorities: [{ countryCode: "CA", authorityCode: "PMRA", name: "PMRA", numberLabel: "PCP registration number", numberPattern: "^[0-9]{1,6}$" }]
};
const version = {
  id: "v1", productId: P, state: "published", versionNumber: 1, basedOnVersionId: null, tradeName: "Example Fungicide (fictional)",
  manufacturerId: "m1", manufacturerName: "Alderbrook Agro", manufacturerStatus: "active", category: "fungicide", classification: "conventional",
  formulation: "SC", carrierMaterial: null, storageTempMinC: null, storageTempMaxC: null, shelfLifeDays: null, releaseMethods: [], description: null,
  notes: null, createdAt: "2026-12-20T10:00:00Z", updatedAt: "2026-12-20T10:00:00Z", publishedBy: "u1", publishedAt: "2026-12-20T10:00:00Z",
  publishReason: "First release", names: [], actives: [{ ingredientName: "examplestrobin", strain: null, concentrationValue: 250, concentrationUnit: "g/L", resistanceScheme: "FRAC", resistanceGroup: "11" }],
  registrations: [{ countryCode: "CA", authorityCode: "PMRA", registrationNumber: "99001", registrant: null, registrationStatus: "registered", labelDocumentId: DOC }],
  documents: [{ documentId: DOC, role: "label" }],
  uses: [{
    labelDocumentId: DOC, registrationNumber: "99001", crop: "Greenhouse pepper", cropGroup: null, environment: "greenhouse", targets: ["Powdery mildew"],
    applicationMethods: ["Foliar spray"], rateMin: 0.5, rateMax: 1, rateUnit: "L", rateBasis: "per_hectare", reiHours: null, reiNote: null, phiDays: 1, phiNote: null,
    maxApplications: null, maxApplicationsPeriod: null, minIntervalDays: null, maxCumulativeQuantity: null, maxCumulativeUnit: null, maxCumulativeBasis: null,
    restrictions: null, specialInstructions: null, labelPageReference: "p. 4"
  }],
  organisms: [], targets: [], recommendations: [], packages: [{ packageKey: "k1", sizeValue: 1, sizeUnit: "L", containerType: "Jug", gtin: null, manufacturerSku: null, notes: null, contents: [] }]
};
const detail = {
  id: P, library: "crop_protection", status: "published", version: 5, publishedVersionId: "v1", draftVersionId: "v2", createdAt: "", updatedAt: "",
  updatedBy: null, archivedAt: null, published: version, draft: { ...version, id: "v2", state: "draft", versionNumber: null },
  versions: [{ id: "v2", state: "draft", versionNumber: null, tradeName: version.tradeName, createdAt: "", publishedAt: null, publishedBy: null, publishReason: null },
    { id: "v1", state: "published", versionNumber: 1, tradeName: version.tradeName, createdAt: "", publishedAt: version.publishedAt, publishedBy: "u1", publishReason: "First release" }],
  documents: [{ id: DOC, kind: "label", title: "2026 label", originalFilename: "label.pdf", mimeType: "application/pdf", sizeBytes: 2048, sha256: "x", sourceUrl: "https://example.test",
    documentDate: "2026-01-15", verifiedAt: "2026-12-20T09:00:00Z", verifiedBy: "u1", verificationNote: "Checked", createdAt: "", usedByPublished: true }],
  suppliers: [], readiness: [], duplicates: [], emails: { u1: "editor@example.test" }
};

vi.mock("../../../lib/supabase", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: aal, nextLevel: "aal2" }, error: null }),
        listFactors: async () => ({ data: { totp: [{ id: "f1", factor_type: "totp", status: "verified" }], all: [] }, error: null }),
        challengeAndVerify: async ({ code }: { code: string }) => {
          if (code !== "123456") return { data: null, error: { message: "invalid" } };
          aal = "aal2";
          return { data: {}, error: null };
        }
      }
    }
  }
}));

vi.mock("../../../lib/api", () => ({
  apiFetch: async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    requested.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (path === "/api/platform/me") return me ? json(200, me) : json(403, { message: "Forbidden" });
    const lib = path.replace("/api/platform/library", "");
    if (lib === "/options") return json(200, options);
    if (lib === "/overview") {
      return json(200, { counts: [{ library: "crop_protection", status: "published", count: 1 }, { library: "biological", status: "draft", count: 2 }],
        draftsToReview: 3, missingDocumentation: 2, possibleDuplicates: 1, manufacturers: { active: 4, archived: 1 }, suppliers: { active: 2, archived: 0 } });
    }
    if (lib.startsWith("/products?")) {
      return json(200, { total: 1, items: [{ id: P, library: "crop_protection", status: "published", version: 5, tradeName: version.tradeName, manufacturerName: "Alderbrook Agro",
        category: "fungicide", classification: "conventional", hasDraft: true, publishedVersionNumber: 1, registrationNumbers: ["99001"], actives: ["examplestrobin"],
        organisms: [], missingDocumentation: false, updatedAt: "2026-12-20T10:00:00Z" }] });
    }
    if (lib === `/products/${P}`) return json(200, detail);
    if (lib === `/products/${P}/publish`) {
      return aal === "aal2" ? json(200, { result: { version: 6 } }) : json(403, { code: "mfa_required", message: "Verify with your authenticator app to continue." });
    }
    if (lib === `/products/${P}/archive`) return json(200, { result: { version: 6 } });
    if (lib.startsWith("/manufacturers") || lib.startsWith("/suppliers")) return json(200, { items: [] });
    if (lib.startsWith("/history")) return json(200, { total: 0, events: [] });
    return json(404, {});
  }
}));

vi.mock("../../../hooks/usePlatformAdmin", () => ({ usePlatformAdmin: () => ({ loading: false, isPlatformAdmin: false }) }));
vi.mock("../../../hooks/usePermissions", () => ({
  usePermissions: () => ({ loading: false, isOwnerOrAdmin: true, can: () => true, canAny: () => true })
}));

import { LibraryOverviewPage } from "../LibraryOverviewPage";
import { LibraryProductsPage } from "../LibraryProductsPage";
import { LibraryProductPage } from "../LibraryProductPage";
import { LibraryDirectoryPage } from "../LibraryDirectoryPage";
import { Sidebar } from "../../../components/layout/Sidebar";

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/libraries" element={<LibraryOverviewPage />} />
        <Route path="/admin/libraries/chemicals" element={<LibraryProductsPage library="crop_protection" />} />
        <Route path="/admin/libraries/products/:productId" element={<LibraryProductPage />} />
        <Route path="/admin/libraries/products/:productId/:tab" element={<LibraryProductPage />} />
        <Route path="/admin/libraries/manufacturers" element={<LibraryDirectoryPage kind="manufacturer" />} />
      </Routes>
    </MemoryRouter>
  );
}
const libraryRequests = () => requested.filter((r) => r.path.startsWith("/api/platform/library"));
const staff = (...perms: string[]) => ({ isOwner: false, permissions: ["catalog:view_drafts", ...perms], mfa: { aal: "aal1", verified: false } });

beforeEach(() => {
  me = staff();
  aal = "aal1";
  requested.length = 0;
});

describe("Product Libraries", () => {
  it("is hidden from customers, whatever their organization role, and asks the library for nothing", async () => {
    for (const value of [null, { isOwner: false, permissions: [], mfa: { aal: "aal2", verified: true } }]) {
      me = value;
      const view = renderAt("/admin/libraries");
      expect(await screen.findByText(/only available to GrowLink staff/)).toBeTruthy();
      view.unmount();
    }
    expect(libraryRequests()).toEqual([]);
  });

  it("the sidebar shows Product Libraries to a delegate, and not to a customer owner", async () => {
    const sidebar = () => render(<MemoryRouter><Sidebar mobileOpen={false} onCloseMobile={() => {}} /></MemoryRouter>);
    let view = sidebar();
    expect(await screen.findByRole("link", { name: "Product Libraries" })).toHaveAttribute("href", "/admin/libraries");
    view.unmount();
    me = null; // /api/platform/me refuses: an organization owner with no platform access
    view = sidebar();
    await waitFor(() => expect(requested.filter((r) => r.path === "/api/platform/me").length).toBe(2));
    expect(screen.queryByRole("link", { name: "Product Libraries" })).toBeNull();
    view.unmount();
  });

  it("the overview shows counts by library and status, drafts to review, missing documentation and possible duplicates", async () => {
    renderAt("/admin/libraries");
    expect(await screen.findByText("Drafts to review")).toBeTruthy();
    const stat = (label: string) => screen.getByText(label).previousElementSibling?.textContent;
    expect(stat("Drafts to review")).toBe("3");
    expect(stat("Missing verified documentation")).toBe("2");
    expect(stat("Possible duplicates")).toBe("1");
    expect(stat("Products in all libraries")).toBe("3");
    for (const tab of ["Overview", "Chemicals", "Biologicals", "Manufacturers", "Suppliers", "Imports", "History"]) {
      expect(within(screen.getByRole("navigation", { name: "Product Libraries" })).getByRole("link", { name: tab })).toBeTruthy();
    }
  });

  it("searching sends the query to the server; viewers get no New draft button", async () => {
    const user = userEvent.setup();
    renderAt("/admin/libraries/chemicals");
    expect(await screen.findByRole("link", { name: "Example Fungicide (fictional)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /New chemical draft/ })).toBeNull();
    await user.type(screen.getByRole("searchbox", { name: "Search" }), "99001");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(libraryRequests().some((r) => r.path.includes("q=99001") && r.path.includes("library=crop_protection"))).toBe(true));
  });

  it("shows what the label states, and 'Not stated' for what it doesn't, never zero", async () => {
    renderAt(`/admin/libraries/products/${P}`);
    expect(await screen.findByText("Greenhouse pepper — Greenhouse")).toBeTruthy();
    const use = screen.getByText("Greenhouse pepper — Greenhouse").parentElement!;
    const fact = (k: string) => within(use).getByText(k).nextElementSibling?.textContent;
    expect(fact("Rate")).toBe("0.5–1 L per hectare");
    expect(fact("PHI")).toBe("1 day");
    expect(fact("REI")).toBe("Not stated");
    expect(fact("Max applications")).toBe("Not stated");
    expect(fact("Min interval")).toBe("Not stated");
    expect(fact("Source")).toBe("2026 label, p. 4");
    expect(screen.queryByRole("button", { name: /Publish/ })).toBeNull();
  });

  it("publishing asks for the authenticator code before anything is sent", async () => {
    me = staff("catalog:edit_drafts", "catalog:publish");
    const user = userEvent.setup();
    renderAt(`/admin/libraries/products/${P}`);
    await user.click(await screen.findByRole("button", { name: "Publish revision" }));
    expect(await screen.findByText("Publishing a product needs a code from your authenticator app.")).toBeTruthy();
    expect(libraryRequests().some((r) => r.path.endsWith("/publish"))).toBe(false);
    await user.type(screen.getByLabelText("Authenticator code"), "123456");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    await user.type(await screen.findByRole("textbox", { name: /Reason/ }), "Amended label");
    await user.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(libraryRequests().find((r) => r.path.endsWith("/publish"))?.body).toEqual({ reason: "Amended label", expectedVersion: 5 }));
  });

  it("archiving says whether the reason is commercial or regulatory, which decides whether growers' stock can be used", async () => {
    me = staff("catalog:archive");
    aal = "aal2";
    const user = userEvent.setup();
    renderAt(`/admin/libraries/products/${P}`);
    await user.click(await screen.findByRole("button", { name: "Archive" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: /Reason/ }), "Withdrawn by the registrant");
    await user.click(within(dialog).getByRole("button", { name: "Archive" }));
    expect(await within(dialog).findByText("Say whether the product is archived for commercial or regulatory reasons.")).toBeTruthy();
    expect(libraryRequests().some((r) => r.path.endsWith("/archive"))).toBe(false);
    await user.click(within(dialog).getByRole("radio", { name: /A regulatory reason/ }));
    await user.click(within(dialog).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(libraryRequests().find((r) => r.path.endsWith("/archive"))?.body)
      .toEqual({ reason: "Withdrawn by the registrant", expectedVersion: 5, archiveKind: "regulatory" }));
  });

  it("directory changes need Manage directory", async () => {
    const view = renderAt("/admin/libraries/manufacturers");
    expect(await screen.findByText("No manufacturers yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add manufacturer" })).toBeNull();
    view.unmount();
    me = staff("catalog:manage_directory");
    renderAt("/admin/libraries/manufacturers");
    expect(await screen.findByRole("button", { name: "Add manufacturer" })).toBeTruthy();
  });
});
