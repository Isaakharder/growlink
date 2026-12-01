import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Pending Imports on the compact CSV Imports page: the Agent's queue from
// the desktop's own endpoints (agent_pending_imports, data_source_type
// 'csv_template', as weekly cards), opening an item read-only, and the
// intentional Import. Every request is mocked — nothing reaches a server.
const perms = vi.hoisted(() => ({ edit: true }));
vi.mock("../../../hooks/usePermissions", () => ({
  usePermissions: () => ({
    loading: false,
    isOwnerOrAdmin: false,
    can: (p: string) => (p === "yield:edit" ? perms.edit : true),
    canAny: () => true
  })
}));

type Reply = { status: number; body?: unknown };
type Call = { path: string; method: string; body: unknown };
const server = vi.hoisted(() => ({
  calls: [] as Call[],
  handlers: {} as Record<string, (call: Call) => Reply | Promise<Reply>>
}));
vi.mock("../../../lib/api", () => ({
  apiFetch: async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    const call = { path, method, body };
    server.calls.push(call);
    const handler = server.handlers[`${method} ${path}`];
    if (!handler) throw new Error(`Unexpected request: ${method} ${path}`);
    const reply = await handler(call);
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body };
  }
}));

import CsvImportsPage from "../CsvImportsPage";
import { WorkspaceDataProvider } from "../workspaceData";

const ORG = "11111111-2222-3333-4444-555555555555";
const AWETA = { id: "t-aweta", name: "Aweta CSV Imports", version: 4, isActive: true, isCurrent: true };
const FLOW = { id: "t-flow", name: "FlowMaster Lots", version: 2, isActive: true, isCurrent: true };

const source = (id: string, lot: string, date: string, kg: number, extra: Record<string, unknown> = {}) => ({
  pendingImportId: id,
  sourceFileId: `src-${id}`,
  sourceFilename: `Aweta_${date.replace(/-/g, "")}_${lot}.csv`,
  uploadedAt: `${date}T18:05:00Z`,
  templateId: AWETA.id,
  templateName: AWETA.name,
  templateVersion: 4,
  matchStatus: "exact",
  lotNumber: lot,
  packedDate: date,
  mappedKg: kg,
  sizeKg: { Large: kg },
  averageFruitWeightG: 150,
  averageFruitWeightBasis: null,
  reconciliationOk: true,
  unresolvedLabels: [],
  blockingIssues: [],
  warnings: [],
  ...extra
});

const card = (overrides: Record<string, unknown> = {}) => ({
  cardKey: `${ORG}:roma:2026:41`,
  organizationId: ORG,
  varietyId: "var-roma",
  varietyName: "Roma",
  isoYear: 2026,
  isoWeek: 41,
  mappedKg: 3210.5,
  lotCount: 2,
  sourceFileCount: 2,
  templateNames: ["Aweta CSV Imports"],
  matchStatus: "exact",
  combinedAverageFruitWeightG: 148.2,
  ignoredKg: 12.5,
  distributedKg: 0,
  unresolvedKg: 0,
  reconciliationDifference: 0,
  reconciliationOk: true,
  kgPerM2: 0.64,
  lots: [
    { lotNumber: "2610050001", packedDate: "2026-10-05" },
    { lotNumber: "2610060002", packedDate: "2026-10-06" }
  ],
  sizeKg: { Large: 2000.25, Medium: 1210.25 },
  unresolvedLabelGroups: [],
  canImport: true,
  blockingIssues: [],
  warnings: [{ code: "missing_source_afw", message: "AFW calculated from pieces.", sourceFilename: "Aweta_20261005_2610050001.csv" }],
  sources: [source("p1", "2610050001", "2026-10-05", 1600.25), source("p2", "2610060002", "2026-10-06", 1610.25)],
  ...overrides
});

const UNMATCHED = { id: "p9", sourceFilename: "Aweta_new_layout.csv", sourceFileId: "src-p9", uploadedAt: "2026-10-06T07:30:00Z", matchKind: "none", error: null };
const RECENT = { files: [{ id: "s1", filename: "Aweta_20261004.csv", uploadedAt: "2026-10-04T14:30:00Z", rowCount: 130, status: "imported", templateName: "Aweta CSV Imports" }] };

let queue: { cards: unknown[]; unmatched: unknown[] };
const gets = (path: string) => server.calls.filter((c) => c.method === "GET" && c.path === path);
const posts = (path: string) => server.calls.filter((c) => c.method === "POST" && c.path === path);
const pendingList = () => screen.findByRole("list", { name: "Pending Imports" });

function deferred<T>() {
  let resolveFn!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolveFn = r));
  return { promise, resolve: resolveFn };
}

function renderPage() {
  return render(
    <WorkspaceDataProvider>
      <CsvImportsPage />
    </WorkspaceDataProvider>
  );
}

async function openCard(user: ReturnType<typeof userEvent.setup>, name = /Roma · Week 41, 2026/) {
  await user.click(within(await pendingList()).getByRole("button", { name }));
}

beforeEach(() => {
  perms.edit = true;
  server.calls = [];
  queue = { cards: [card()], unmatched: [UNMATCHED] };
  server.handlers = {
    "GET /api/csv-templates": () => ({ status: 200, body: [AWETA, FLOW] }),
    "GET /api/csv-templates/source-files?limit=5": () => ({ status: 200, body: RECENT }),
    "GET /api/csv-templates/pending/weekly-cards": () => ({ status: 200, body: queue }),
    "POST /api/csv-templates/pending/import-week": () => {
      queue = { cards: [], unmatched: [UNMATCHED] }; // the server deletes imported pending rows
      return {
        status: 201,
        body: {
          varietyName: "Roma",
          isoYear: 2026,
          isoWeek: 41,
          totalKgImported: 3210.5,
          results: [
            { sourceFilename: "a.csv", lotNumber: "2610050001", status: "imported", mode: "create" },
            { sourceFilename: "b.csv", lotNumber: "2610060002", status: "imported", mode: "append" }
          ]
        }
      };
    }
  };
});
afterEach(() => vi.clearAllMocks());

describe("loading the Agent's pending imports", () => {
  it("lists the desktop queue's weekly cards and files needing a template, between Upload CSV and Recent Imports", async () => {
    renderPage();
    const list = await pendingList();
    expect(gets("/api/csv-templates/pending/weekly-cards")).toHaveLength(1);

    const [cardRow, fileRow] = within(list).getAllByRole("button");
    expect(cardRow).toHaveTextContent("Roma · Week 41, 2026");
    expect(cardRow).toHaveTextContent("Ready");
    expect(cardRow).toHaveTextContent("3,210.5 kg · 2 lots · 2 files");
    expect(cardRow).toHaveTextContent(/Aweta CSV Imports · Received /);
    expect(fileRow).toHaveTextContent("Aweta_new_layout.csv");
    expect(fileRow).toHaveTextContent("Needs template");
    expect(screen.getByRole("heading", { name: /Pending Imports/ })).toHaveTextContent("2");

    // Page order: Template, Upload CSV, Pending Imports, Recent Imports.
    const order = [
      screen.getByRole("combobox", { name: "Template" }),
      screen.getByText("Upload CSV"),
      screen.getByRole("heading", { name: /Pending Imports/ }),
      screen.getByRole("heading", { name: "Recent Imports" })
    ];
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    // Loading writes nothing.
    expect(server.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("shows a clean empty state", async () => {
    queue = { cards: [], unmatched: [] };
    renderPage();
    expect(await screen.findByText("No pending imports.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Recent Imports" })).toBeInTheDocument();
  });

  it("explains, without a retry, when the server denies access, and still shows the rest of the page", async () => {
    server.handlers["GET /api/csv-templates/pending/weekly-cards"] = () => ({ status: 403, body: { message: "Forbidden" } });
    renderPage();
    expect(await screen.findByText("You don't have access to pending imports.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Recent Imports" })).toBeInTheDocument();
  });

  it("offers Try again when loading fails, without showing server internals", async () => {
    let fail = true;
    server.handlers["GET /api/csv-templates/pending/weekly-cards"] = () =>
      fail ? { status: 500, body: { message: "relation agent_pending_imports does not exist" } } : { status: 200, body: queue };
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText("Couldn't load pending imports. Check your connection and try again.")).toBeInTheDocument();
    expect(screen.queryByText(/does not exist/)).toBeNull();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await pendingList()).toBeInTheDocument();
  });
});

describe("opening a pending week", () => {
  it("shows the server's figures, sizes, files and notes — and opening it writes nothing", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCard(user);

    expect(screen.getByRole("heading", { name: "Roma · Week 41, 2026" })).toBeInTheDocument();
    const fact = (term: string) => screen.getByText(term, { selector: "dt" }).nextElementSibling!.textContent;
    expect(fact("Mapped weight")).toBe("3,210.5 kg");
    expect(fact("Lots")).toBe("2610050001 · Oct 5, 2026; 2610060002 · Oct 6, 2026");
    expect(fact("Template")).toBe("Aweta CSV Imports");
    expect(fact("Average fruit weight")).toBe("148.2 g");
    expect(fact("kg/m²")).toBe("0.64");
    expect(fact("Ignored")).toBe("12.5 kg");
    expect(fact("Large")).toBe("2,000.3 kg");
    expect(screen.getByText("Ready to import")).toBeInTheDocument();
    expect(screen.getByText("1 note")).toBeInTheDocument();
    const files = screen.getByRole("list", { name: "Files" });
    expect(within(files).getAllByRole("listitem")).toHaveLength(2);
    expect(within(files).getByText("Aweta_20261005_2610050001.csv")).toBeInTheDocument();

    expect(server.calls.filter((c) => c.method !== "GET")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Import 3,210.5 kg" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Pending Imports" }));
    expect(await pendingList()).toBeVisible();
  });

  it("blocks Import while the server reports unmapped labels or other blocking issues, and points to desktop", async () => {
    queue = {
      cards: [
        card({
          canImport: false,
          unresolvedLabelGroups: [{ rawValue: "XXL+", rowCount: 3, kg: 40, pieceCount: 0, lotNumbers: [], sourceFilenames: [], sourceFileIds: [], pendingImportIds: [] }],
          unresolvedKg: 40,
          blockingIssues: [{ code: "duplicate_raw_kg", message: "Lot 2610050001 has already been imported.", sourceFilename: "Aweta_20261005_2610050001.csv" }]
        })
      ],
      unmatched: []
    };
    const user = userEvent.setup();
    renderPage();
    await user.click(within(await pendingList()).getByRole("button", { name: /Needs attention/ }));

    expect(screen.getByText("This week can't be imported yet")).toBeInTheDocument();
    expect(screen.getByText(/Unmapped size labels: XXL\+\. Map them in GrowLink on desktop/)).toBeInTheDocument();
    expect(screen.getByText("Aweta_20261005_2610050001.csv: Lot 2610050001 has already been imported.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Import / })).toBeDisabled();
  });

  it("blocks Import when no active variety matches", async () => {
    queue = { cards: [card({ varietyId: null, canImport: false })], unmatched: [] };
    const user = userEvent.setup();
    renderPage();
    await user.click(within(await pendingList()).getByRole("button", { name: /Needs attention/ }));
    expect(screen.getByText("No active variety in GrowLink matches “Roma”.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Import / })).toBeDisabled();
  });

  it("rechecks a card whose template changed through the desktop's reprocess plan and confirm — importing nothing", async () => {
    const ids = ["p1", "p2"];
    const plan = {
      dryRun: true, total: 2, updated: 2, unchanged: 0, failed: 0, skippedImported: 0,
      targetTemplates: [{ id: AWETA.id, name: "Aweta CSV Imports", version: 5, sourceCount: 2 }], results: []
    };
    server.handlers[`GET /api/csv-templates/pending/reprocess-plan?pendingImportIds=${encodeURIComponent(ids.join(","))}`] = () => ({ status: 200, body: plan });
    server.handlers["POST /api/csv-templates/pending/reprocess"] = () => {
      queue = { cards: [card()], unmatched: [] };
      return { status: 200, body: { ...plan, dryRun: false } };
    };
    queue = {
      cards: [card({ matchStatus: "layout_mismatch", canImport: false, blockingIssues: [{ code: "layout_mismatch", message: "structure no longer matches" }] })],
      unmatched: []
    };
    const user = userEvent.setup();
    renderPage();
    await user.click(within(await pendingList()).getByRole("button", { name: /Needs attention/ }));
    expect(screen.getByText(/This file's layout doesn't match the selected template/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Recheck with current templates" }));
    expect(await screen.findByText(/Reprocess all 2 source files on this card using Aweta CSV Imports v5\? .*will not import anything/)).toBeInTheDocument();
    expect(posts("/api/csv-templates/pending/reprocess")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Recheck" }));
    expect(await screen.findByText("Rechecked: 2 files updated · 0 unchanged · 0 failed")).toBeInTheDocument();
    expect(posts("/api/csv-templates/pending/reprocess").map((c) => c.body)).toEqual([{ pendingImportIds: ids }]);
    expect(posts("/api/csv-templates/pending/import-week")).toHaveLength(0);
    // The refreshed card is now importable.
    expect(await screen.findByRole("button", { name: "Import 3,210.5 kg" })).toBeEnabled();
  });
});

describe("importing a pending week", () => {
  it("imports only on an explicit tap, through import-week with just the card key, then refreshes so the item leaves Pending Imports", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCard(user);
    expect(posts("/api/csv-templates/pending/import-week")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Import 3,210.5 kg" }));
    expect(await screen.findByText("Import complete")).toBeInTheDocument();
    expect(posts("/api/csv-templates/pending/import-week").map((c) => c.body)).toEqual([{ cardKey: `${ORG}:roma:2026:41` }]);
    expect(screen.getByText("3,210.5 kg imported")).toBeInTheDocument();
    expect(screen.getByText("New weekly entry")).toBeInTheDocument();
    expect(screen.getByText("Added to existing week")).toBeInTheDocument();

    await waitFor(() => expect(gets("/api/csv-templates/pending/weekly-cards")).toHaveLength(2));
    expect(gets("/api/csv-templates/source-files?limit=5")).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Back to Pending Imports" }));
    const list = await pendingList();
    expect(within(list).queryByText(/Roma · Week 41/)).toBeNull();
    expect(within(list).getByText("Aweta_new_layout.csv")).toBeInTheDocument();
  });

  it("can't be submitted twice", async () => {
    const reply = deferred<Reply>();
    server.handlers["POST /api/csv-templates/pending/import-week"] = () => reply.promise;
    const user = userEvent.setup();
    renderPage();
    await openCard(user);
    const button = screen.getByRole("button", { name: "Import 3,210.5 kg" });
    await user.click(button);
    await user.click(button);
    await user.dblClick(button);
    expect(screen.getByRole("button", { name: "Importing…" })).toBeDisabled();
    expect(posts("/api/csv-templates/pending/import-week")).toHaveLength(1);
    await act(async () => reply.resolve({ status: 201, body: { varietyName: "Roma", isoYear: 2026, isoWeek: 41, totalKgImported: 3210.5, results: [] } }));
    expect(posts("/api/csv-templates/pending/import-week")).toHaveLength(1);
  });

  it("shows the server's safe message for a refused import, and a fixed one for a server error", async () => {
    let status = 409;
    server.handlers["POST /api/csv-templates/pending/import-week"] = () =>
      status === 409
        ? { status, body: { message: "This card still has unresolved labels or other validation issues and cannot be imported yet." } }
        : { status, body: { message: "insert or update on table yield_entries violates foreign key" } };
    const user = userEvent.setup();
    renderPage();
    await openCard(user);
    await user.click(screen.getByRole("button", { name: "Import 3,210.5 kg" }));
    expect(await screen.findByText(/cannot be imported yet/)).toBeInTheDocument();

    status = 500;
    await user.click(screen.getByRole("button", { name: "Import 3,210.5 kg" }));
    expect(await screen.findByText("This week couldn't be imported right now. Nothing was saved — try again.")).toBeInTheDocument();
    expect(screen.queryByText(/violates foreign key/)).toBeNull();
  });

  it("reports a partial import with the server's per-file results", async () => {
    server.handlers["POST /api/csv-templates/pending/import-week"] = () => ({
      status: 201,
      body: {
        varietyName: "Roma", isoYear: 2026, isoWeek: 41, totalKgImported: 1600.25,
        results: [
          { sourceFilename: "a.csv", lotNumber: "2610050001", status: "imported", mode: "create" },
          { sourceFilename: "b.csv", lotNumber: "2610060002", status: "failed", error: "This data (lot 2610060002) has already been imported." }
        ]
      }
    });
    const user = userEvent.setup();
    renderPage();
    await openCard(user);
    await user.click(screen.getByRole("button", { name: "Import 3,210.5 kg" }));
    expect(await screen.findByText("Import partly complete")).toBeInTheDocument();
    expect(screen.getByText("1,600.3 kg imported")).toBeInTheDocument();
    expect(screen.getByText("This data (lot 2610060002) has already been imported.")).toBeInTheDocument();
  });

  it("says when an opened item is no longer pending after a refresh", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCard(user);
    queue = { cards: [], unmatched: [] };
    await user.click(screen.getByRole("button", { name: "Refresh CSV Imports" }));
    expect(await screen.findByText(/This item is no longer pending/)).toBeInTheDocument();
  });
});

describe("a file that needs a template", () => {
  it("explains what's needed and points to desktop, without importing", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(within(await pendingList()).getByRole("button", { name: /Aweta_new_layout\.csv/ }));
    expect(screen.getByText(/No saved template matches this file's layout\. Set one up in GrowLink on desktop/)).toBeInTheDocument();
    expect(server.calls.filter((c) => c.method !== "GET")).toHaveLength(0);
    // No template editor on mobile.
    expect(screen.queryByRole("button", { name: /create template|edit template|mapping/i })).toBeNull();
  });

  it("can be checked against a saved template and imported through the same per-group import as desktop", async () => {
    const group = {
      groupKey: "g1", varietyRaw: "Roma", packedDate: "2026-10-06", isoYear: 2026, isoWeek: 41, lotNumber: "2610060009",
      sizeKg: { Large: 500 }, reconciliation: { recognizedSizeKg: 500, ignoredKg: 0 }, rows: [{ action: "included" }, { action: "included" }]
    };
    server.handlers["POST /api/csv-templates/preview"] = () => ({ status: 200, body: { preview: { groups: [group], validationIssues: [], canImport: true } } });
    server.handlers["POST /api/csv-templates/import"] = () => {
      queue = { cards: [card()], unmatched: [] };
      return { status: 201, body: { mode: "create", entryId: "e", varietyId: "v" } };
    };
    const user = userEvent.setup();
    renderPage();
    await user.click(within(await pendingList()).getByRole("button", { name: /Aweta_new_layout\.csv/ }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Try a saved template" }), FLOW.id);
    await user.click(screen.getByRole("button", { name: "Check file with this template" }));

    expect(await screen.findByText("Ready to import")).toBeInTheDocument();
    expect(posts("/api/csv-templates/preview").map((c) => c.body)).toEqual([{ sourceFileId: "src-p9", templateId: FLOW.id }]);
    expect(posts("/api/csv-templates/import")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Import CSV" }));
    expect(await screen.findByText("Import complete")).toBeInTheDocument();
    expect(posts("/api/csv-templates/import").map((c) => c.body)).toEqual([
      { sourceFileId: "src-p9", templateId: FLOW.id, groupKey: "g1", approvedGroup: group }
    ]);
    await waitFor(() => expect(gets("/api/csv-templates/pending/weekly-cards")).toHaveLength(2));
  });

  it("keeps Import blocked when the chosen template doesn't fit", async () => {
    server.handlers["POST /api/csv-templates/preview"] = () => ({
      status: 200,
      body: { preview: { groups: [], validationIssues: [{ code: "layout_mismatch", message: "x" }], canImport: false } }
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(within(await pendingList()).getByRole("button", { name: /Aweta_new_layout\.csv/ }));
    await user.click(screen.getByRole("button", { name: "Check file with this template" }));
    expect(await screen.findByText(/This file's layout doesn't match the selected template/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import CSV" })).toBeDisabled();
  });
});

describe("permissions and organization", () => {
  it("lets a member without yield:edit review pending items but not import or recheck them", async () => {
    perms.edit = false;
    const user = userEvent.setup();
    renderPage();
    await openCard(user);
    expect(screen.getByText("Mapped weight")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Import/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Recheck with current templates" })).toBeNull();
    expect(screen.getByText(/Importing needs Yield edit access/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Pending Imports" }));
    await user.click(within(await pendingList()).getByRole("button", { name: /Aweta_new_layout\.csv/ }));
    expect(screen.queryByRole("combobox", { name: "Try a saved template" })).toBeNull();
  });

  it("never sends an organization id — the server scopes every request to the signed-in member", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCard(user);
    await user.click(screen.getByRole("button", { name: "Import 3,210.5 kg" }));
    await screen.findByText("Import complete");
    for (const call of server.calls) {
      expect(call.path).not.toMatch(/organi[sz]ation/i);
      const body = call.body && typeof call.body === "object" ? JSON.stringify(call.body) : "";
      expect(body).not.toMatch(/organi[sz]ationId|organization_id/);
    }
    // The only identifier sent to import is the card key the server itself issued.
    expect(Object.keys(posts("/api/csv-templates/pending/import-week")[0].body as object)).toEqual(["cardKey"]);
  });
});

describe("pending styles", () => {
  const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return css.match(new RegExp(`\\n${escaped}\\s*\\{([^}]*)\\}`))![1];
  };
  it("gives pending rows and the back button thumb-sized targets, and sets the section apart", () => {
    expect(Number(rule(".iosws-csv-pending-item").match(/min-height:\s*(\d+)px/)![1])).toBeGreaterThanOrEqual(44);
    expect(rule(".iosws-csv-back")).toMatch(/min-height:\s*44px/);
    expect(rule(".iosws-csv-pending")).toMatch(/background:/);
  });
});
