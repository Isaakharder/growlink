import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Linking Pest Control chemicals to the catalog (A3d). All data here is fictional.

const CHEM = "cccccccc-0000-4000-8000-000000000001";
const PRODUCT = "bbbbbbbb-0000-4000-8000-000000000001";
const VERSION = "bbbbbbbb-0000-4000-8000-0000000000a1";
const PKG = "dddddddd-0000-4000-8000-000000000001";
const REQ = "aaaaaaaa-0000-4000-8000-000000000001";

let perms = new Set<string>();
let ownerOrAdmin = false;
let settings: { regulatoryCountry: string | null; countries: { code: string; authority: string; name: string }[] };
let overview: Record<string, any>;
let detail: Record<string, any>;
let linkResponse: { status: number; body: unknown } = { status: 200, body: { action: "linked", linkVersion: 1, registrationMatch: "match" } };
const requested: { method: string; path: string; body?: any }[] = [];

vi.mock("../../../hooks/usePermissions", () => ({ usePermissions: () => ({ can: (k: string) => perms.has(k), isOwnerOrAdmin: ownerOrAdmin, loading: false }) }));
vi.mock("../../../lib/supabase", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null }, error: null }) } } }));
vi.mock("../../../lib/api", () => ({
  apiFetch: async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    requested.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const json = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
    if (path === "/api/pest/catalog-links") return json(200, overview);
    if (path === "/api/pest/catalog-links/settings") {
      if (method === "PUT") settings = { ...settings, regulatoryCountry: JSON.parse(String(init!.body)).regulatoryCountry };
      return json(200, settings);
    }
    if (path.startsWith(`/api/pest/catalog-links/${CHEM}/link`)) return json(linkResponse.status, linkResponse.body);
    if (path.startsWith(`/api/pest/catalog-links/${CHEM}/request`)) return json(201, { requestId: REQ });
    if (path.startsWith(`/api/pest/catalog-links/${CHEM}/registration-correction`)) {
      return json(200, { linkVersion: 2, onLinkedProduct: true, eligibility: { status: "eligible", allowed: true, country: "CA", reason: null } });
    }
    if (path.startsWith(`/api/pest/catalog-links/${CHEM}`)) return json(200, detail);
    if (path.startsWith("/api/ipm/catalog/requests?")) return json(200, { total: 0, unread: 0, items: [] });
    return json(404, {});
  }
}));

import { ChemicalLinkPage, ChemicalLinksPage } from "../ChemicalLinksPages";
import { compareRows, type Candidate, type LegacyChemical } from "../chemicalLinksApi";

const chemical = (over: Partial<LegacyChemical> = {}): LegacyChemical => ({
  id: CHEM, name: "Kontra 50", active: true, chemicalType: "fungicide", chemicalGroup: "11", activeIngredients: "Examplestrobin",
  registrationNumber: "98001", inventoryQty: 12.5, inventoryUnit: "L", phi: null, rei: null, hasLabel: false, ...over
});

const candidate = (over: Partial<Candidate> = {}): Candidate => ({
  productId: PRODUCT, status: "published", library: "crop_protection", score: 100, signals: ["registration"], registrationMatch: "match",
  registered: true, mine: null, linkedChemicals: 0,
  version: {
    id: VERSION, productId: PRODUCT, versionNumber: 2, publishedAt: "2026-12-01T00:00:00Z", current: true, tradeName: "Kontra 50 SC",
    manufacturerId: null, manufacturerName: "Example Maker", category: "fungicide", classification: "conventional", formulation: "SC",
    carrierMaterial: null, storageTempMinC: null, storageTempMaxC: null, shelfLifeDays: null, releaseMethods: [], description: null,
    names: [{ name: "Kontra 50", nameType: "alternate_trade_name", note: null }],
    actives: [{ ingredientName: "Examplestrobin", concentrationValue: 250, concentrationUnit: "g/L", resistanceScheme: "FRAC", resistanceGroup: "11" }] as any,
    registrations: [{ countryCode: "CA", authorityCode: "PMRA", registrationNumber: "98001", registrant: "Example Maker", registrationStatus: "registered", labelDocumentId: null }] as any,
    documents: [{ documentId: "doc", role: "label", title: "Label", mimeType: "application/pdf", sizeBytes: 1, documentDate: null, sourceUrl: null, verifiedAt: "2026-01-01" }],
    uses: [], organisms: [], targets: [], recommendations: [],
    packages: [{ packageKey: PKG, sizeValue: 10, sizeUnit: "L", containerType: "Drum", gtin: null, manufacturerSku: null, notes: null, contents: [] }]
  } as any,
  ...over
});

function baseDetail(over: Record<string, unknown> = {}) {
  return { chemical: chemical(), linkVersion: null, link: null, linked: null, suggestions: [candidate()], candidate: null,
           openRequest: null, requests: [], history: [], ...over };
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/pest-control/products/links" element={<ChemicalLinksPage />} />
        <Route path="/pest-control/products/links/:chemicalId" element={<ChemicalLinkPage />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  perms = new Set(["pest:view", "pest:edit", "ipm:view", "ipm:edit"]);
  requested.length = 0;
  ownerOrAdmin = false;
  settings = { regulatoryCountry: "CA", countries: [{ code: "CA", authority: "PMRA", name: "Pest Management Regulatory Agency" }] };
  linkResponse = { status: 200, body: { action: "linked", linkVersion: 1, registrationMatch: "match" } };
  detail = baseDetail();
  overview = { progress: { total: 0, linked: 0, suggested: 0, requested: 0, notInCatalog: 0 }, items: [] };
});

describe("compareRows", () => {
  it("marks matching fields as the same and never guesses missing legacy values", () => {
    const rows = Object.fromEntries(compareRows(chemical({ chemicalGroup: null }), candidate()).map((r) => [r.label, r]));
    expect(rows.Name.state).toBe("same");
    expect(rows.Registration.state).toBe("same");
    expect(rows.Registration.catalog).toBe("PMRA 98001 (registered)");
    expect(rows["Active ingredients"].catalog).toBe("Examplestrobin 250 g/L");
    expect(rows["Active ingredients"].state).toBe("same");
    expect(rows.Manufacturer.state).toBe("missing");
    expect(rows.Manufacturer.legacy).toBe("Not recorded in Pest Control");
    expect(rows["Resistance group"].state).toBe("missing");
    expect(rows.Formulation.state).toBe("missing");
    expect(rows.Label.catalog).toBe("Verified label");
    expect(rows["In stock"].legacy).toBe("12.5 L");
    expect(rows["In stock"].note).toMatch(/isn't a package size/);
  });

  it("highlights a conflicting registration number and other differences", () => {
    const rows = Object.fromEntries(compareRows(chemical({ name: "Other", chemicalType: "insecticide", chemicalGroup: "28" }),
      candidate({ registrationMatch: "conflict" })).map((r) => [r.label, r]));
    expect(rows.Name.state).toBe("different");
    expect(rows.Registration.state).toBe("different");
    expect(rows.Registration.note).toMatch(/reason is required/);
    expect(rows.Category.state).toBe("different");
    expect(rows["Resistance group"].state).toBe("different");
    expect(rows["Resistance group"].note).toMatch(/FRAC, IRAC or HRAC/);
  });
});

describe("Link chemicals overview", () => {
  it("shows progress and each chemical's status; an empty catalog leaves everything working", async () => {
    overview = {
      progress: { total: 3, linked: 1, suggested: 1, requested: 0, notInCatalog: 1 },
      items: [
        { chemical: chemical({ id: "c1", name: "Alpha" }), status: "linked", linkVersion: 1, suggestionCount: 0, topSuggestion: null, openRequest: null,
          link: { productId: PRODUCT, productStatus: "published", tradeName: "Alpha SC", linkedVersionNumber: 1, currentVersionNumber: 2, newerVersion: true } },
        { chemical: chemical({ id: "c2", name: "Beta", active: false }), status: "suggested", linkVersion: null, link: null, suggestionCount: 1,
          topSuggestion: { productId: PRODUCT, tradeName: "Beta WG", signals: ["registration"], registrationMatch: "match" }, openRequest: null },
        { chemical: chemical({ id: "c3", name: "Gamma" }), status: "not_in_catalog", linkVersion: null, link: null, suggestionCount: 0, topSuggestion: null, openRequest: null }
      ]
    };
    renderAt("/pest-control/products/links");
    expect(await screen.findByText("1 of 3 chemicals linked")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Chemicals linked" })).toHaveAttribute("aria-valuenow", "1");
    const table = screen.getByRole("table");
    const alpha = within(table).getByRole("row", { name: /Alpha/ });
    expect(within(alpha).getByText("Newer version")).toBeInTheDocument();
    const beta = within(table).getByRole("row", { name: /Beta/ });
    expect(within(beta).getByText("Inactive")).toBeInTheDocument();
    expect(within(beta).getByText(/needs your review/)).toBeInTheDocument();
    expect(within(within(table).getByRole("row", { name: /Gamma/ })).getByText("Not in the catalog yet")).toBeInTheDocument();
  });

  it("asks for Pest Control access before showing chemicals", async () => {
    perms = new Set(["ipm:view"]);
    renderAt("/pest-control/products/links");
    expect(await screen.findByText(/need access to Pest Control/)).toBeInTheDocument();
    expect(requested.some((r) => r.path === "/api/pest/catalog-links")).toBe(false);
  });
});

describe("Linking one chemical", () => {
  it("needs a confirmation and an explicit enable; acknowledging is optional and off by default", async () => {
    const user = userEvent.setup();
    renderAt(`/pest-control/products/links/${CHEM}`);
    await user.click(await screen.findByRole("button", { name: "Compare Kontra 50 SC" }));
    const compare = screen.getByRole("table", { name: "Comparison" });
    expect(within(compare).getByText("PMRA 98001 (registered)")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Link chemical" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Confirm that you compared both records.");
    await user.click(screen.getByRole("checkbox", { name: /I compared both records/ }));
    await user.click(screen.getByRole("button", { name: "Link chemical" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enable Kontra 50 SC for your organization to link it.");
    expect(requested.some((r) => r.method === "POST")).toBe(false);

    await user.click(screen.getByRole("checkbox", { name: "Enable Kontra 50 SC for your organization" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Package" }), PKG);
    await user.click(screen.getByRole("button", { name: "Link chemical" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Kontra 50 is linked to Kontra 50 SC."));
    const post = requested.find((r) => r.method === "POST")!;
    expect(post.path).toBe(`/api/pest/catalog-links/${CHEM}/link`);
    expect(post.body).toEqual({ productId: PRODUCT, versionId: VERSION, packageKey: PKG, expectedVersion: null, enable: true, acknowledge: false, reason: "" });
  });

  it("reuses an enabled product without an enable step, and needs a documented reason when registrations differ", async () => {
    const user = userEvent.setup();
    detail = baseDetail({ suggestions: [candidate({ registrationMatch: "conflict", signals: ["name"],
      mine: { status: "enabled", version: 3, acknowledgedVersionId: VERSION, acknowledgedVersionNumber: 2 } })] });
    renderAt(`/pest-control/products/links/${CHEM}`);
    await user.click(await screen.findByRole("button", { name: "Compare Kontra 50 SC" }));
    expect(screen.getByText(/already in your products; its settings are kept/)).toBeInTheDocument();
    expect(screen.getByText(/has acknowledged version 2/)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Enable/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: /I compared both records/ }));
    await user.type(screen.getByRole("textbox", { name: "Reason" }), "Typo");
    await user.click(screen.getByRole("button", { name: "Link chemical" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/at least 10 characters/);
    await user.type(screen.getByRole("textbox", { name: "Reason" }), " in our record, label shows 98002");
    await user.click(screen.getByRole("button", { name: "Link chemical" }));
    await waitFor(() => expect(requested.some((r) => r.method === "POST")).toBe(true));
    expect(requested.find((r) => r.method === "POST")!.body).toMatchObject({ enable: false, acknowledge: false, reason: "Typo in our record, label shows 98002" });
  });

  it("shows the server's refusal, for example a newer version", async () => {
    const user = userEvent.setup();
    linkResponse = { status: 409, body: { code: "newer_version", message: "A newer version was published since you loaded it; review it first." } };
    renderAt(`/pest-control/products/links/${CHEM}`);
    await user.click(await screen.findByRole("button", { name: "Compare Kontra 50 SC" }));
    await user.click(screen.getByRole("checkbox", { name: "Enable Kontra 50 SC for your organization" }));
    await user.click(screen.getByRole("checkbox", { name: /I compared both records/ }));
    await user.click(screen.getByRole("button", { name: "Link chemical" }));
    expect(await screen.findByText(/newer version was published/)).toBeInTheDocument();
  });

  it("warns that linking a product that can't be used keeps the chemical off new jobs", async () => {
    const user = userEvent.setup();
    detail = baseDetail({
      suggestions: [candidate({ registered: false })],
      productEligibility: { [PRODUCT]: { status: "ineligible", allowed: false, country: "CA", reason: "Its registration in CA is suspended." } }
    });
    renderAt(`/pest-control/products/links/${CHEM}`);
    expect(await screen.findByText("Can't be used in CA")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Compare Kontra 50 SC" }));
    expect(screen.getByRole("note")).toHaveTextContent(/suspended\. Linking records what the chemical is, and then keeps it off new jobs/);
  });

  it("with no match, offers a pre-filled request, and shows an open request instead of a second one", async () => {
    const user = userEvent.setup();
    detail = baseDetail({ suggestions: [] });
    const { unmount } = renderAt(`/pest-control/products/links/${CHEM}`);
    expect(await screen.findByText("No catalog product matches this chemical yet.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Request it from GrowLink" }));
    expect(screen.getByRole("textbox", { name: "Product name" })).toHaveValue("Kontra 50");
    expect(screen.getByRole("textbox", { name: "Registration number" })).toHaveValue("98001");
    expect(screen.getByRole("textbox", { name: "Details" })).toHaveValue("From our Pest Control inventory. Active ingredients: Examplestrobin. Type: fungicide.");
    await user.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/request was sent/));
    expect(requested.find((r) => r.method === "POST")!.body).toEqual({
      subject: "Kontra 50", registrationNumber: "98001", manufacturerName: "",
      details: "From our Pest Control inventory. Active ingredients: Examplestrobin. Type: fungicide."
    });
    unmount();

    detail = baseDetail({ suggestions: [], openRequest: { id: REQ, status: "in_review", subject: "Kontra 50", createdAt: "2026-12-30T00:00:00Z", madeForChemical: true } });
    renderAt(`/pest-control/products/links/${CHEM}`);
    expect(await screen.findByRole("link", { name: "Kontra 50" })).toHaveAttribute("href", `/pest-control/products/requests/${REQ}`);
    expect(screen.queryByRole("button", { name: "Request it from GrowLink" })).not.toBeInTheDocument();
  });

  it("people without edit permissions can compare but not link or request", async () => {
    const user = userEvent.setup();
    perms = new Set(["pest:view", "ipm:view"]);
    renderAt(`/pest-control/products/links/${CHEM}`);
    await user.click(await screen.findByRole("button", { name: "Compare Kontra 50 SC" }));
    expect(screen.getByRole("table", { name: "Comparison" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Link chemical" })).not.toBeInTheDocument();
    expect(screen.getByText(/Linking needs Pest Control and IPM edit permissions/)).toBeInTheDocument();
  });

  it("a linked chemical shows its link, history, and a removal that needs a reason", async () => {
    const user = userEvent.setup();
    detail = baseDetail({
      linkVersion: 2, suggestions: [],
      link: { productId: PRODUCT, productStatus: "published", tradeName: "Kontra 50 SC", linkedVersionId: VERSION, linkedVersionNumber: 1,
              currentVersionId: VERSION, currentVersionNumber: 2, newerVersion: true, registered: true, packageKey: PKG,
              package: { sizeValue: 10, sizeUnit: "L", containerType: "Drum" }, packageInCurrentVersion: false, organizationProductStatus: "enabled", linkedAt: "2026-12-30T00:00:00Z" },
      linked: candidate(),
      history: [{ action: "linked", productId: PRODUCT, tradeName: "Kontra 50 SC", versionNumber: 1, packageKey: PKG, previousTradeName: null,
                  previousVersionNumber: null, previousPackageKey: null, registrationMatch: "match", reason: null, details: {}, actorName: "Pat Grower", createdAt: "2026-12-30T00:00:00Z" }]
    });
    renderAt(`/pest-control/products/links/${CHEM}`);
    expect(await screen.findByText(/Version 2 has been published since this link was made/)).toBeInTheDocument();
    expect(screen.getByText(/linked package isn't in the new version/)).toBeInTheDocument();
    expect(screen.getByText("Linked to Kontra 50 SC (version 1)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove link" }));
    const form = screen.getByRole("form", { name: "Remove link" });
    expect(within(form).getByRole("textbox")).toBeRequired();
  });
});

describe("Regulatory eligibility (0185)", () => {
  it("shows each linked chemical's eligibility in the overview, and the country being checked", async () => {
    overview = {
      progress: { total: 2, linked: 2, suggested: 0, requested: 0, notInCatalog: 0 },
      regulatoryCountry: "CA",
      items: [
        { chemical: chemical({ id: "c1", name: "Alpha" }), status: "linked", linkVersion: 1, suggestionCount: 0, topSuggestion: null, openRequest: null,
          link: { productId: PRODUCT, productStatus: "published", tradeName: "Alpha SC", linkedVersionNumber: 1, currentVersionNumber: 1, newerVersion: false },
          eligibility: { status: "eligible", allowed: true, country: "CA", reason: null } },
        { chemical: chemical({ id: "c2", name: "Beta" }), status: "linked", linkVersion: 1, suggestionCount: 0, topSuggestion: null, openRequest: null,
          link: { productId: PRODUCT, productStatus: "published", tradeName: "Beta EC", linkedVersionNumber: 1, currentVersionNumber: 1, newerVersion: false },
          eligibility: { status: "ineligible", allowed: false, country: "CA", reason: "Its registration in CA is cancelled." } }
      ]
    };
    renderAt("/pest-control/products/links");
    const rows = await screen.findAllByRole("row");
    expect(within(rows[1]).getByText("Can be used in CA")).toBeInTheDocument();
    expect(within(rows[2]).getByText("Can't be used in CA")).toBeInTheDocument();
    expect(within(rows[2]).getByTitle("Its registration in CA is cancelled.")).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Registration country" })).toHaveTextContent(/checked for CA \(PMRA\)/);
    expect(screen.queryByRole("combobox", { name: "Registration country" })).not.toBeInTheDocument();
  });

  it("lets an owner or admin set the country when it isn't set; others are told to ask", async () => {
    settings = { ...settings, regulatoryCountry: null };
    const { unmount } = renderAt("/pest-control/products/links");
    expect(await screen.findByRole("note")).toHaveTextContent(/isn't set, so linked chemicals can't be used on jobs yet\. Ask an owner or admin/);
    expect(screen.queryByRole("combobox", { name: "Registration country" })).not.toBeInTheDocument();
    unmount();

    ownerOrAdmin = true;
    const user = userEvent.setup();
    renderAt("/pest-control/products/links");
    const select = await screen.findByRole("combobox", { name: "Registration country" });
    expect(screen.getByRole("button", { name: "Save country" })).toBeDisabled();
    await user.selectOptions(select, "CA");
    await user.click(screen.getByRole("button", { name: "Save country" }));
    await waitFor(() => expect(screen.getByRole("region", { name: "Registration country" })).toHaveTextContent(/checked for CA/));
    expect(requested.find((r) => r.method === "PUT")).toMatchObject({ path: "/api/pest/catalog-links/settings", body: { regulatoryCountry: "CA" } });
  });

  it("explains a held link, and offers relinking but not removal", async () => {
    detail = baseDetail({
      linkVersion: 1,
      link: { productId: PRODUCT, productStatus: "published", tradeName: "Kontra 50 SC", linkedVersionNumber: 2, currentVersionNumber: 2,
              newerVersion: false, packageInCurrentVersion: true, registered: false, package: null },
      linked: candidate(),
      eligibility: { status: "ineligible", allowed: false, country: "CA", reason: "Its registration in CA is suspended." }
    });
    renderAt(`/pest-control/products/links/${CHEM}`);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Can't be used in CA\. Its registration in CA is suspended\. It can't be put on new jobs/);
    expect(alert).toHaveTextContent(/link it to the product its registration number belongs to/);
    expect(screen.queryByRole("button", { name: "Remove link" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review current version" })).toBeInTheDocument();
  });

  it("an owner or admin corrects a wrong registration number, with a reason; others are told who can", async () => {
    const held = () => baseDetail({
      chemical: chemical({ registrationNumber: "98100" }),
      linkVersion: 3,
      link: { productId: PRODUCT, productStatus: "published", tradeName: "Kontra 50 SC", linkedVersionNumber: 2, currentVersionNumber: 2,
              newerVersion: false, packageInCurrentVersion: true, registered: true, package: null },
      linked: candidate(),
      eligibility: { status: "unknown", allowed: false, country: "CA", correctable: true,
                     reason: "The chemical's registration number (98100) isn't one of this product's registrations in CA." },
      history: [{ action: "registration_corrected", productId: PRODUCT, tradeName: "Kontra 50 SC", versionNumber: 2, packageKey: null, previousTradeName: null,
                  previousVersionNumber: null, previousPackageKey: null, registrationMatch: "match", reason: "Digits swapped",
                  details: { previousNumber: "98010", number: "98100" }, actorName: "Pat Grower", createdAt: "2026-12-30T00:00:00Z" }]
    });
    detail = held();
    const { unmount } = renderAt(`/pest-control/products/links/${CHEM}`);
    expect(await screen.findByRole("alert")).toHaveTextContent(/an owner or admin can correct it/);
    expect(screen.queryByRole("button", { name: "Correct registration number" })).not.toBeInTheDocument();
    expect(screen.getByText("Registration number corrected from 98010 to 98100")).toBeInTheDocument();
    unmount();

    ownerOrAdmin = true;
    detail = held();
    const user = userEvent.setup();
    renderAt(`/pest-control/products/links/${CHEM}`);
    expect(await screen.findByRole("alert")).toHaveTextContent(/correct it below/);
    await user.click(screen.getByRole("button", { name: "Correct registration number" }));
    const form = screen.getByRole("form", { name: "Correct registration number" });
    expect(form).toHaveTextContent(/Recorded now: 98100/);
    expect(within(form).getByRole("textbox", { name: "Why is the recorded number wrong?" })).toBeRequired();
    await user.type(within(form).getByRole("textbox", { name: "Registration number" }), "98001");
    await user.type(within(form).getByRole("textbox", { name: "Why is the recorded number wrong?" }), "Typed 98100 instead of 98001");
    await user.click(within(form).getByRole("button", { name: "Save registration number" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/registration number is corrected\. It can be used again/);
    expect(requested.find((r) => r.path.endsWith("/registration-correction"))).toMatchObject({
      method: "POST", body: { expectedVersion: 3, registrationNumber: "98001", reason: "Typed 98100 instead of 98001" }
    });
  });

  it("offers no correction when the chemical's number matches a registration whose status blocks it", async () => {
    ownerOrAdmin = true;
    detail = baseDetail({
      linkVersion: 1,
      link: { productId: PRODUCT, productStatus: "published", tradeName: "Kontra 50 SC", linkedVersionNumber: 2, currentVersionNumber: 2,
              newerVersion: false, packageInCurrentVersion: true, registered: false, package: null },
      linked: candidate(),
      eligibility: { status: "ineligible", allowed: false, country: "CA", correctable: false, reason: "Its registration in CA is suspended." }
    });
    renderAt(`/pest-control/products/links/${CHEM}`);
    expect(await screen.findByRole("alert")).not.toHaveTextContent(/correct it/);
    expect(screen.queryByRole("button", { name: "Correct registration number" })).not.toBeInTheDocument();
  });

  it("says a commercially discontinued product's stock can still be used", async () => {
    detail = baseDetail({
      linkVersion: 1,
      link: { productId: PRODUCT, productStatus: "archived", tradeName: "Kontra 50 SC", linkedVersionNumber: 2, currentVersionNumber: 2,
              newerVersion: false, packageInCurrentVersion: true, registered: true, package: null },
      linked: candidate({ status: "archived" }),
      eligibility: { status: "commercially_discontinued", allowed: true, country: "CA", reason: "It is no longer sold, but it is still registered in CA: stock you have can be used." }
    });
    renderAt(`/pest-control/products/links/${CHEM}`);
    expect(await screen.findByText(/stock you have can be used/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove link" })).toBeInTheDocument();
  });
});
