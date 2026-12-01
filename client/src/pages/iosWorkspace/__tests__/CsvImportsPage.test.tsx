import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The compact CSV Imports page: Pending Imports and Recent Imports, no
// upload. A pending lot opens to the server's preview and validation; with
// yield:edit it can be imported (desktop's per-group import) or deleted from
// the queue (desktop's Remove) after a confirmation naming the lot and file.

const perms = vi.hoisted(() => ({ edit: true }));
vi.mock("../../../hooks/usePermissions", () => ({
  usePermissions: () => ({ loading: false, isOwnerOrAdmin: false, can: (p: string) => (p === "yield:edit" ? perms.edit : true), canAny: () => true })
}));

type Reply = { status: number; body?: unknown };
type Call = { path: string; method: string; body: unknown };
const server = vi.hoisted(() => ({ calls: [] as Call[], handlers: {} as Record<string, (call: Call) => Reply | Promise<Reply>> }));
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

const group = (key: string, lot: string, kg: number, included = 7, ignored = 4) => ({
  groupKey: key, varietyRaw: "Cadalora", packedDate: "2026-09-22", isoYear: 2026, isoWeek: 39, lotNumber: lot,
  reconciliation: { recognizedSizeKg: kg, ignoredKg: 63.6 },
  rows: [...Array.from({ length: included }, () => ({ action: "included" })), ...Array.from({ length: ignored }, () => ({ action: "ignored" }))]
});
const preview = (lot: string, kg: number, issues: Array<{ code: string; message: string }> = []) => ({
  groups: [group(`g-${lot}`, lot, kg)], validationIssues: issues, warnings: [], canImport: issues.length === 0
});
const pending = (id: string, filename: string, extra: Record<string, unknown>) => ({
  id, sourceFilename: filename, sourceFileId: `src-${id}`, uploadedAt: "2026-09-26T10:00:00Z", needsTemplate: false,
  templateId: "tpl", templateName: "FlowMaster Cadalora", templateVersion: 1, matchKind: null, preview: null, error: null, ...extra
});

const READY = pending("p-ready", "lot-2609220440.csv", { preview: preview("2609220440", 2155.857) });
const ISSUES = pending("p-issues", "lot-2609230446.csv", { preview: preview("2609230446", 900, [{ code: "variety_unresolved", message: "Variety \"Cadalora X\" isn't set up." }]) });
const DONE = pending("p-done", "lot-2609210438.csv", { preview: preview("2609210438", 0, [{ code: "duplicate_raw_kg", message: "Lot 2609210438 has already been imported." }]) });
const NO_TEMPLATE = pending("p-none", "mystery.csv", { needsTemplate: true, templateId: null, templateName: null });
const RECENT = { files: [{ id: "s1", filename: "Aweta_20261005.csv", uploadedAt: "2026-10-05T14:30:00Z", rowCount: 130, status: "imported", templateName: "Aweta CSV Imports" }] };

let pendingFiles: unknown[];
beforeEach(() => {
  perms.edit = true;
  server.calls.length = 0;
  pendingFiles = [READY, ISSUES, DONE, NO_TEMPLATE];
  server.handlers = {
    "GET /api/csv-templates/pending": () => ({ status: 200, body: { files: pendingFiles } }),
    "GET /api/csv-templates/source-files?limit=25": () => ({ status: 200, body: RECENT }),
    "POST /api/csv-templates/preview": (call) => {
      const lot = [READY, ISSUES, DONE].find((p) => p.sourceFileId === (call.body as { sourceFileId: string }).sourceFileId)!;
      return { status: 200, body: { preview: lot.preview } };
    },
    "POST /api/csv-templates/import": () => ({ status: 200, body: { mode: "create" } }),
    "DELETE /api/agent-pending-imports/p-issues": () => ({ status: 200, body: { success: true } }),
    "DELETE /api/agent-pending-imports/p-none": () => ({ status: 200, body: { success: true } })
  };
});
afterEach(() => vi.clearAllMocks());

function renderPage() {
  const user = userEvent.setup();
  render(
    <WorkspaceDataProvider>
      <CsvImportsPage />
    </WorkspaceDataProvider>
  );
  return user;
}
const pendingList = () => screen.findByRole("list", { name: "Pending Imports" });
const openLot = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
  await user.click(within(await pendingList()).getByRole("button", { name }));
};
const writes = () => server.calls.filter((c) => c.method !== "GET" && c.path !== "/api/csv-templates/preview");

describe("lists", () => {
  it("shows Pending Imports with lot number, file and status, and Recent Imports — and no upload anywhere", async () => {
    renderPage();
    const items = within(await pendingList()).getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    expect(items).toEqual([
      "Lot 2609220440, lot-2609220440.csv, Ready to import",
      "Lot 2609230446, lot-2609230446.csv, Has issues",
      "Lot 2609210438, lot-2609210438.csv, Already imported",
      "Lot number not known, mystery.csv, Needs template"
    ]);
    expect(within(screen.getByRole("list", { name: "Recent Imports" })).getByText("Aweta_20261005.csv")).toBeInTheDocument();
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(screen.queryByRole("button", { name: /upload/i })).toBeNull();
    expect(screen.queryByText("Upload CSV")).toBeNull();
    expect(writes()).toEqual([]);
  });
});

describe("reviewing and importing a pending lot", () => {
  it("runs the server's preview for the lot and shows its validation before anything is imported", async () => {
    const user = renderPage();
    await openLot(user, /^Lot 2609220440/);
    expect(await screen.findByLabelText("File check")).toHaveTextContent(/Mapped weight2,155\.9 kg/);
    expect(screen.getByText("Ready to import")).toBeInTheDocument();
    expect(server.calls.find((c) => c.path === "/api/csv-templates/preview")!.body).toEqual({ sourceFileId: "src-p-ready", templateId: "tpl" });
    expect(writes()).toEqual([]);
  });

  it("imports every group of the lot through desktop's import, then shows the result", async () => {
    const user = renderPage();
    await openLot(user, /^Lot 2609220440/);
    await user.click(await screen.findByRole("button", { name: "Import" }));
    expect(await screen.findByText("Import complete")).toBeInTheDocument();
    expect(screen.getByText("New weekly entry")).toBeInTheDocument();
    const imports = writes();
    expect(imports).toHaveLength(1);
    expect(imports[0]).toMatchObject({ method: "POST", path: "/api/csv-templates/import", body: { sourceFileId: "src-p-ready", templateId: "tpl", groupKey: "g-2609220440" } });
    expect((imports[0].body as { approvedGroup: { lotNumber: string } }).approvedGroup.lotNumber).toBe("2609220440");
    expect(screen.queryByRole("button", { name: "Delete pending lot" })).toBeNull();
  });

  it("shows the server's refusal when an import fails", async () => {
    server.handlers["POST /api/csv-templates/import"] = () => ({ status: 409, body: { message: "This data (lot 2609220440) has already been imported." } });
    const user = renderPage();
    await openLot(user, /^Lot 2609220440/);
    await user.click(await screen.findByRole("button", { name: "Import" }));
    expect(await screen.findByText("Import failed")).toBeInTheDocument();
    expect(screen.getByText("This data (lot 2609220440) has already been imported.")).toBeInTheDocument();
  });

  it("won't import a lot with validation issues", async () => {
    const user = renderPage();
    await openLot(user, /^Lot 2609230446/);
    expect(await screen.findByText(/This file can't be imported yet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
  });

  it("lets a member without yield:edit review a lot but not import or delete it", async () => {
    perms.edit = false;
    const user = renderPage();
    await openLot(user, /^Lot 2609220440/);
    await screen.findByLabelText("File check");
    expect(screen.queryByRole("button", { name: "Import" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete pending lot" })).toBeNull();
    expect(screen.getByText(/needs Yield edit access/)).toBeInTheDocument();
  });
});

describe("deleting a pending lot", () => {
  it("confirms with the lot number and file, then removes only the queue row", async () => {
    const user = renderPage();
    await openLot(user, /^Lot 2609230446/);
    await user.click(await screen.findByRole("button", { name: "Delete pending lot" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete pending lot?" });
    const facts = Object.fromEntries(Array.from(within(dialog).getByLabelText("Pending lot").querySelectorAll("div")).map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]));
    expect(facts).toEqual({ Lot: "2609230446", File: "lot-2609230446.csv" });
    expect(dialog).toHaveTextContent("It doesn't delete any recorded yield");

    // Cancel sends nothing.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(writes()).toEqual([]);

    pendingFiles = [READY, DONE, NO_TEMPLATE];
    await user.click(screen.getByRole("button", { name: "Delete pending lot" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete pending lot" }));
    expect(await screen.findByText("Deleted pending lot 2609230446 (lot-2609230446.csv). No yield was changed.")).toBeInTheDocument();
    expect(writes()).toEqual([{ path: "/api/agent-pending-imports/p-issues", method: "DELETE", body: undefined }]);
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Pending Imports" })).getAllByRole("button")).toHaveLength(3));
  });

  it("offers delete for a file with no template, naming it without a lot number", async () => {
    const user = renderPage();
    await openLot(user, /^Lot number not known/);
    expect(screen.getByText(/No saved template matches this file yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Import" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Delete pending lot" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Pending lot")).toHaveTextContent("LotNot known (no template yet)Filemystery.csv");
  });

  it("doesn't offer delete (or import) for a lot that has already been imported", async () => {
    const user = renderPage();
    await openLot(user, /^Lot 2609210438/);
    expect(await screen.findByText(/Lot 2609210438 has already been imported\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete pending lot" })).toBeNull();
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
    expect(screen.getByText(/already been imported, so it can't be imported again or deleted here/)).toBeInTheDocument();
  });

  it("keeps the dialog open with the server's message if the delete fails", async () => {
    server.handlers["DELETE /api/agent-pending-imports/p-issues"] = () => ({ status: 500, body: { message: "internals" } });
    const user = renderPage();
    await openLot(user, /^Lot 2609230446/);
    await user.click(await screen.findByRole("button", { name: "Delete pending lot" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete pending lot" }));
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent("This pending lot couldn't be deleted right now. Try again.");
  });
});

describe("styles", () => {
  const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return css.match(new RegExp(`\\n${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  };
  it("gives the actions 44pt targets and has no uploader styles", () => {
    for (const sel of [".iosws-csv-delete", ".iosws-csv-danger", ".iosws-csv-secondary", ".iosws-csv-back"]) expect(rule(sel)).toMatch(/min-height:\s*44px/);
    expect(rule(".iosws-csv-import")).toMatch(/min-height:\s*52px/);
    for (const gone of ["iosws-csv-uploader", "iosws-csv-pick", "iosws-csv-file-input"]) expect(css).not.toContain(gone);
  });
});
