import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The compact CSV Imports page: saved templates, choosing a file, the check
// (the server's own preview), the intentional Import tap, results, and
// Recent Imports — all through the desktop's existing endpoints.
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

const AWETA = { id: "t-aweta", name: "Aweta CSV Imports", version: 4, isActive: true, isCurrent: true };
const FLOW = { id: "t-flow", name: "FlowMaster Lots", version: 2, isActive: true, isCurrent: true };
const OFF = { id: "t-off", name: "Disabled template", version: 1, isActive: false, isCurrent: true };

const rows = (included: number, ignored: number) => [
  ...Array.from({ length: included }, () => ({ action: "included" })),
  ...Array.from({ length: ignored }, () => ({ action: "ignored" }))
];
const group = (key: string, lot: string, packedDate: string, kg: number, included: number, ignored: number, ignoredKg = 0) => ({
  groupKey: key,
  varietyRaw: "Roma",
  packedDate,
  isoYear: 2026,
  isoWeek: 41,
  lotNumber: lot,
  sizeKg: { Large: kg },
  pieceCount: 1200,
  averageFruitWeightG: 150.25,
  averageFruitWeightBasis: { kg, pieces: 1200 },
  reconciliation: { recognizedSizeKg: kg, ignoredKg, rawRowWeightKg: kg + ignoredKg, distributedKg: 0, unresolvedKg: 0, difference: null },
  rows: rows(included, ignored)
});
const G1 = group("lot-1", "2610050001", "2026-10-05", 2400.2, 120, 2, 12.5);
const G2 = group("lot-2", "2610060002", "2026-10-06", 2421.5, 125, 0);
const GOOD = { groups: [G1, G2], validationIssues: [], warnings: [{ code: "missing_source_afw", message: "AFW calculated from pieces." }], canImport: true };
const RECENT = {
  files: [
    { id: "s1", filename: "Aweta_20261005.csv", uploadedAt: "2026-10-05T14:30:00Z", rowCount: 130, columnCount: 20, status: "imported", templateName: "Aweta CSV Imports" },
    { id: "s2", filename: "unknown_layout.csv", uploadedAt: "2026-10-04T09:00:00Z", rowCount: 12, columnCount: 4, status: "needs_template", templateName: null }
  ]
};

function deferred<T>() {
  let resolveFn!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolveFn = r));
  return { promise, resolve: resolveFn };
}

const csvFile = (name = "Aweta_20261006.csv", text = "LOT,WEIGHT,AVG,PCS,WEIGHT,AVG,PCS\n1,2,3,4,5,6,7\n") =>
  new File([text], name, { type: "text/csv" });
const posts = (path: string) => server.calls.filter((c) => c.method === "POST" && c.path === path);
const gets = (path: string) => server.calls.filter((c) => c.method === "GET" && c.path === path);

function renderPage() {
  return render(
    <WorkspaceDataProvider>
      <CsvImportsPage />
    </WorkspaceDataProvider>
  );
}

async function chooseFile(user: ReturnType<typeof userEvent.setup>, file = csvFile()) {
  await screen.findByRole("combobox", { name: "Template" });
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  await user.upload(input, file);
}

beforeEach(() => {
  perms.edit = true;
  server.calls = [];
  server.handlers = {
    "GET /api/csv-templates": () => ({ status: 200, body: [AWETA, FLOW, OFF] }),
    "GET /api/csv-templates/source-files?limit=5": () => ({ status: 200, body: RECENT }),
    "GET /api/csv-templates/pending/weekly-cards": () => ({ status: 200, body: { cards: [], unmatched: [] } }),
    "POST /api/csv-templates/parse-grid": () => ({
      status: 200,
      body: { sourceFileId: "src-1", grid: [], match: { kind: "exact", templateId: AWETA.id, templateName: AWETA.name } }
    }),
    "POST /api/csv-templates/preview": () => ({ status: 200, body: { preview: GOOD, templateId: AWETA.id } }),
    "POST /api/csv-templates/import": ({ body }) => ({
      status: 201,
      body: { mode: (body as { groupKey: string }).groupKey === "lot-1" ? "create" : "append", entryId: "e", varietyId: "v" }
    })
  };
});
afterEach(() => vi.clearAllMocks());

describe("loading", () => {
  it("shows the title, subtitle, and only the enabled current templates, writing nothing", async () => {
    renderPage();
    expect(screen.getByRole("heading", { name: "CSV Imports" })).toBeInTheDocument();
    expect(screen.getByText("Upload production CSV files using templates configured in GrowLink.")).toBeInTheDocument();
    const select = await screen.findByRole("combobox", { name: "Template" });
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["Aweta CSV Imports", "FlowMaster Lots"]);
    expect(server.calls.every((c) => c.method === "GET")).toBe(true);
    // No template management on mobile.
    expect(screen.queryByRole("button", { name: /create|edit|delete|duplicate|mapping/i })).toBeNull();
  });

  it("points to desktop when no template is set up", async () => {
    server.handlers["GET /api/csv-templates"] = () => ({ status: 200, body: [OFF] });
    renderPage();
    expect(await screen.findByText(/No CSV templates are set up yet/)).toBeInTheDocument();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it("says so when the member has no access", async () => {
    server.handlers["GET /api/csv-templates"] = () => ({ status: 403, body: { message: "Forbidden" } });
    renderPage();
    expect(await screen.findByText("You don't have access to CSV imports.")).toBeInTheDocument();
  });

  it("shows Recent Imports without an uploader to a member without yield:edit", async () => {
    perms.edit = false;
    renderPage();
    expect(await screen.findByText(/Importing CSV files needs Yield edit access/)).toBeInTheDocument();
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(screen.getByText("Aweta_20261005.csv")).toBeInTheDocument();
  });
});

describe("choosing and checking a file", () => {
  it("uploads to the existing parse endpoint, previews with the chosen template, and shows the server's figures — without importing", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("combobox", { name: "Template" });
    await chooseFile(user);

    const facts = await screen.findByLabelText("File check");
    const fact = (term: string) => within(facts).getByText(term).nextElementSibling!.textContent;
    expect(fact("File")).toBe("Aweta_20261006.csv");
    expect(fact("Template")).toBe("Aweta CSV Imports");
    expect(fact("Rows")).toBe("247 detected");
    expect(fact("Pack dates")).toBe("Oct 5 – Oct 6, 2026");
    expect(fact("Mapped weight")).toBe("4,821.7 kg");
    expect(fact("Lots")).toBe("2 lots");
    expect(fact("Ignored")).toBe("2 rows · 12.5 kg");
    expect(within(facts).getByText("Ready to import")).toBeInTheDocument();
    expect(within(facts).getByText("1 note")).toBeInTheDocument();

    const [upload] = posts("/api/csv-templates/parse-grid");
    expect((upload.body as FormData).get("file")).toBeInstanceOf(File);
    expect(posts("/api/csv-templates/preview").map((c) => c.body)).toEqual([{ sourceFileId: "src-1", templateId: AWETA.id }]);
    expect(posts("/api/csv-templates/import")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Import CSV" })).toBeEnabled();
  });

  it("only offers CSV files, and refuses anything else before uploading", async () => {
    const user = userEvent.setup({ applyAccept: false });
    renderPage();
    await screen.findByRole("combobox", { name: "Template" });
    expect(document.querySelector('input[type="file"]')).toHaveAttribute("accept", expect.stringContaining(".csv"));
    await chooseFile(user, new File(["x"], "photo.jpg", { type: "image/jpeg" }));
    expect(await screen.findByText("Choose a .csv file.")).toBeInTheDocument();
    expect(posts("/api/csv-templates/parse-grid")).toHaveLength(0);
  });

  it("re-checks the same stored file when the template changes", async () => {
    const user = userEvent.setup();
    renderPage();
    await chooseFile(user);
    await screen.findByLabelText("File check");
    await user.selectOptions(screen.getByRole("combobox", { name: "Template" }), FLOW.id);
    await waitFor(() => expect(posts("/api/csv-templates/preview")).toHaveLength(2));
    expect(posts("/api/csv-templates/preview")[1].body).toEqual({ sourceFileId: "src-1", templateId: FLOW.id });
    expect(posts("/api/csv-templates/parse-grid")).toHaveLength(1);
  });
});

describe("failed validation", () => {
  it("blocks Import, explains a layout mismatch in plain words, and offers the template the file matches", async () => {
    server.handlers["POST /api/csv-templates/parse-grid"] = () => ({
      status: 200,
      body: { sourceFileId: "src-1", match: { kind: "exact", templateId: FLOW.id, templateName: FLOW.name } }
    });
    server.handlers["POST /api/csv-templates/preview"] = ({ body }) =>
      (body as { templateId: string }).templateId === AWETA.id
        ? {
            status: 200,
            body: {
              preview: {
                groups: [G1],
                validationIssues: [{ code: "layout_mismatch", message: "The uploaded file's structure no longer matches this template. Please review before importing." }],
                canImport: false
              }
            }
          }
        : { status: 200, body: { preview: GOOD } };
    const user = userEvent.setup();
    renderPage();
    await chooseFile(user);

    expect(await screen.findByText(/This file's layout doesn't match the selected template/)).toBeInTheDocument();
    expect(screen.getByText("This file can't be imported yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import CSV" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Use FlowMaster Lots" }));
    expect(await screen.findByText("Ready to import")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Template" })).toHaveValue(FLOW.id);
    expect(screen.getByRole("button", { name: "Import CSV" })).toBeEnabled();
  });

  it("blocks Import for a lot that's already been imported (the server's duplicate check)", async () => {
    server.handlers["POST /api/csv-templates/preview"] = () => ({
      status: 200,
      body: { preview: { groups: [G1], validationIssues: [{ code: "duplicate_raw_kg", message: "Lot 2610050001 has already been imported.", groupKey: "lot-1" }], canImport: false } }
    });
    const user = userEvent.setup();
    renderPage();
    await chooseFile(user);
    expect(await screen.findByText("Lot 2610050001 has already been imported.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import CSV" })).toBeDisabled();
  });

  it("never shows a server error's internals", async () => {
    server.handlers["POST /api/csv-templates/parse-grid"] = () => ({ status: 500, body: { message: "relation csv_import_source_files violates constraint" } });
    const user = userEvent.setup();
    renderPage();
    await chooseFile(user);
    expect(await screen.findByText("GrowLink couldn't read this file. Check it's a CSV export and try again.")).toBeInTheDocument();
    expect(screen.queryByText(/violates constraint/)).toBeNull();
  });
});

describe("importing", () => {
  it("imports each group with exactly the group shown, then reports the server-confirmed result and refreshes Recent Imports", async () => {
    const user = userEvent.setup();
    renderPage();
    await chooseFile(user);
    await user.click(await screen.findByRole("button", { name: "Import CSV" }));

    expect(await screen.findByText("Import complete")).toBeInTheDocument();
    expect(posts("/api/csv-templates/import").map((c) => c.body)).toEqual([
      { sourceFileId: "src-1", templateId: AWETA.id, groupKey: "lot-1", approvedGroup: G1 },
      { sourceFileId: "src-1", templateId: AWETA.id, groupKey: "lot-2", approvedGroup: G2 }
    ]);
    expect(screen.getByText("245 rows processed")).toBeInTheDocument();
    expect(screen.getByText("4,821.7 kg imported")).toBeInTheDocument();
    expect(screen.getByText("2 rows ignored")).toBeInTheDocument();
    expect(screen.getByText("New weekly entry")).toBeInTheDocument();
    expect(screen.getByText("Added to existing week")).toBeInTheDocument();
    await waitFor(() => expect(gets("/api/csv-templates/source-files?limit=5")).toHaveLength(2));

    await user.click(screen.getByRole("button", { name: "Import another file" }));
    expect(screen.getByText("Upload CSV")).toBeInTheDocument();
  });

  it("can't be submitted twice: one request per group, and the button is disabled while importing", async () => {
    const first = deferred<Reply>();
    let n = 0;
    server.handlers["POST /api/csv-templates/import"] = () => (++n === 1 ? first.promise : { status: 201, body: { mode: "append" } });
    const user = userEvent.setup();
    renderPage();
    await chooseFile(user);
    const button = await screen.findByRole("button", { name: "Import CSV" });
    await user.click(button);
    await user.click(button);
    await user.dblClick(button);

    expect(screen.getByRole("button", { name: "Importing 1 of 2…" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Template" })).toBeDisabled();
    expect(document.querySelector('input[type="file"]')).toBeDisabled();
    expect(posts("/api/csv-templates/import")).toHaveLength(1);

    await act(async () => first.resolve({ status: 201, body: { mode: "create" } }));
    expect(await screen.findByText("Import complete")).toBeInTheDocument();
    expect(posts("/api/csv-templates/import")).toHaveLength(2);
  });

  it("reports each group's import error, showing the server's safe messages but not its internals", async () => {
    server.handlers["POST /api/csv-templates/import"] = ({ body }) =>
      (body as { groupKey: string }).groupKey === "lot-1"
        ? { status: 409, body: { message: "This data (lot 2610050001) has already been imported." } }
        : { status: 500, body: { message: "duplicate key value violates unique constraint" } };
    const user = userEvent.setup();
    renderPage();
    await chooseFile(user);
    await user.click(await screen.findByRole("button", { name: "Import CSV" }));

    expect(await screen.findByText("Import failed")).toBeInTheDocument();
    expect(screen.getByText("This data (lot 2610050001) has already been imported.")).toBeInTheDocument();
    expect(screen.getByText("This data couldn't be imported right now. Nothing was saved for it — try again.")).toBeInTheDocument();
    expect(screen.queryByText(/violates unique constraint/)).toBeNull();
    expect(screen.queryByText(/kg imported/)).toBeNull();
    // Nothing was imported, so Recent Imports isn't reloaded.
    expect(gets("/api/csv-templates/source-files?limit=5")).toHaveLength(1);
  });

  it("reports a partial import with only the groups the server accepted", async () => {
    server.handlers["POST /api/csv-templates/import"] = ({ body }) =>
      (body as { groupKey: string }).groupKey === "lot-1"
        ? { status: 201, body: { mode: "create" } }
        : { status: 409, body: { message: "The preview has changed since it was approved. Please re-review before importing." } };
    const user = userEvent.setup();
    renderPage();
    await chooseFile(user);
    await user.click(await screen.findByRole("button", { name: "Import CSV" }));

    expect(await screen.findByText("Import partly complete")).toBeInTheDocument();
    expect(screen.getByText("2,400.2 kg imported")).toBeInTheDocument();
    expect(screen.getByText("120 rows processed")).toBeInTheDocument();
  });
});

describe("Recent Imports", () => {
  it("lists the organization's latest files with template, time, rows and status — and no invented kg", async () => {
    renderPage();
    const list = await screen.findByRole("list", { name: "Recent Imports" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText("Aweta_20261005.csv")).toBeInTheDocument();
    expect(within(items[0]).getByText("Imported")).toBeInTheDocument();
    expect(items[0]).toHaveTextContent(/Aweta CSV Imports · .+ · 130 rows/);
    expect(within(items[1]).getByText("Needs template")).toBeInTheDocument();
    expect(list).not.toHaveTextContent(/kg/);
    expect(gets("/api/csv-templates/source-files?limit=5")).toHaveLength(1);
  });

  it("says when there are none", async () => {
    server.handlers["GET /api/csv-templates/source-files?limit=5"] = () => ({ status: 200, body: { files: [] } });
    renderPage();
    expect(await screen.findByText("No CSV files uploaded yet.")).toBeInTheDocument();
  });
});

describe("styles", () => {
  const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return css.match(new RegExp(`\\n${escaped}\\s*\\{([^}]*)\\}`))![1];
  };
  it("gives every control a thumb-sized target", () => {
    for (const sel of [".iosws-csv-select", ".iosws-csv-pick", ".iosws-csv-import", ".iosws-csv-secondary"]) {
      const height = Number(rule(sel).match(/min-height:\s*(\d+)px/)![1]);
      expect(height).toBeGreaterThanOrEqual(44);
    }
  });
});
