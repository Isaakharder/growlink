import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Product Libraries · Imports (A3b-2): only the kinds a person may import are
// offered; templates are header-only; every row's check is shown; rows that
// need fixing or are already in the library can't be chosen; possible
// duplicates and repeated files need an explicit confirmation; products
// arrive as drafts. All data here is fictional.

const IMPORT = "dddddddd-0000-4000-8000-000000000001";
const PRODUCT = "bbbbbbbb-0000-4000-8000-000000000009";
let me: { isOwner: boolean; permissions: string[]; mfa: { aal: string; verified: boolean } } | null = null;
let previous: { id: string; committedAt: string; committedBy: string }[] = [];
const requested: { method: string; path: string; body?: unknown }[] = [];

const guide = {
  limits: { maxBytes: 2097152, maxRows: 2000 },
  kinds: [
    { kind: "chemicals", permission: "catalog:edit_drafts", columns: [
      { name: "product_ref", level: "product", type: "text", required: true, description: "Your label for the product.", options: null },
      { name: "trade_name", level: "product", type: "text", required: false, description: "Trade name.", options: null },
      { name: "category", level: "product", type: "choice", required: false, description: "What it is.", options: ["Fungicide", "Insecticide"] }
    ] },
    { kind: "biologicals", permission: "catalog:edit_drafts", columns: [{ name: "product_ref", level: "product", type: "text", required: true, description: "x", options: null }] },
    { kind: "manufacturers", permission: "catalog:manage_directory", columns: [{ name: "name", level: "record", type: "text", required: true, description: "x", options: null }] },
    { kind: "suppliers", permission: "catalog:manage_directory", columns: [{ name: "name", level: "record", type: "text", required: true, description: "x", options: null }] }
  ]
};
const base = {
  id: IMPORT, kind: "chemicals", fileName: "batch.csv", fileSha256: "a".repeat(64), fileSizeBytes: 2048, rowCount: 5,
  summary: { rows: 5, records: 4, valid: 1, errors: 1, exactDuplicates: 1, possibleDuplicates: 1 },
  createdBy: "editor@example.test", createdAt: "2026-12-28T10:00:00Z", cancelledBy: null, cancelledAt: null, expiresAt: "2999-01-01T00:00:00Z"
};
const groups = [
  { key: "P1", rows: [2, 3], name: "Northwind 50", status: "valid", messages: [], duplicates: [], payload: { draft: { actives: [{}, {}], packages: [{}], names: [] }, suppliers: [{}] } },
  { key: "P2", rows: [4], name: "Southwind", status: "error", messages: [{ row: 4, column: "manufacturer", message: "\"Unknown Maker\" isn't in the Manufacturers directory." }], duplicates: [], payload: null },
  { key: "P3", rows: [5], name: "Harvest Guard", status: "exact_duplicate", messages: [], duplicates: [{ id: PRODUCT, name: "Harvest Guard", status: "published", reason: "same_registration" }], payload: null },
  { key: "P4", rows: [6], name: "Harvest Guard 200", status: "possible_duplicate", messages: [], duplicates: [{ id: PRODUCT, name: "Harvest Guard", status: "published", reason: "similar_name" }], payload: { draft: {}, suppliers: [] } }
].map((g) => ({ ...g, outcome: "pending", entityType: null, entityId: null, entityStatus: null, duplicateNote: null }));
const previewed = () => ({ ...base, status: "previewed", result: null, committedBy: null, committedAt: null, previousImports: previous, groups });

vi.mock("../../../lib/supabase", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null }, error: null }) } } }));
vi.mock("../../../lib/api", () => ({
  apiFetch: async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    requested.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (path === "/api/platform/me") return me ? json(200, me) : json(403, { message: "Forbidden" });
    const lib = path.replace("/api/platform/library", "");
    if (lib === "/options") return json(200, {});
    if (lib === "/imports/guide") return json(200, guide);
    if (lib.startsWith("/imports?")) {
      return json(200, { total: 1, imports: [{ ...base, status: "committed", result: { imported: 3, notSelected: 1 }, committedBy: "editor@example.test", committedAt: "2026-12-28T10:05:00Z" }] });
    }
    if (lib === `/imports/${IMPORT}` && method === "GET") return json(200, previewed());
    if (lib === "/imports" && method === "POST") return json(201, previewed());
    if (lib === `/imports/${IMPORT}/commit`) {
      const body = JSON.parse(String(init?.body));
      if (previous.length && !body.confirmRepeat) return json(409, { code: "repeat_import", message: "This file was imported before." });
      return json(200, {
        ...base, status: "committed", result: { imported: body.keys.length, notSelected: 4 - body.keys.length }, committedBy: "editor@example.test",
        committedAt: "2026-12-28T10:05:00Z", previousImports: previous,
        groups: groups.map((g) => (body.keys.includes(g.key)
          ? { ...g, outcome: "imported", entityType: "product", entityId: PRODUCT, entityStatus: "draft" }
          : { ...g, outcome: "not_selected" }))
      });
    }
    return json(404, {});
  }
}));

import { LibraryImportPage, LibraryImportsPage } from "../LibraryImportsPage";

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/libraries/imports" element={<LibraryImportsPage />} />
        <Route path="/admin/libraries/imports/:importId" element={<LibraryImportPage />} />
      </Routes>
    </MemoryRouter>
  );
}
const staff = (...perms: string[]) => ({ isOwner: false, permissions: ["catalog:view_drafts", ...perms], mfa: { aal: "aal1", verified: false } });

beforeEach(() => {
  me = staff("catalog:edit_drafts");
  previous = [];
  requested.length = 0;
});

describe("Product Libraries imports", () => {
  it("viewers see the import history but can't upload", async () => {
    me = staff();
    renderAt("/admin/libraries/imports");
    expect(await screen.findByText("batch.csv")).toBeTruthy();
    expect(screen.getByText(/Importing needs permission/)).toBeTruthy();
    expect(screen.queryByLabelText("CSV file")).toBeNull();
  });

  it("offers only the kinds a person may import, and the template is the header row only", async () => {
    const created: Blob[] = [];
    const createObjectURL = vi.fn((b: Blob) => { created.push(b); return "blob:x"; });
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    renderAt("/admin/libraries/imports");
    const select = (await screen.findByLabelText("The file contains")) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["chemicals", "biologicals"]);
    const download = await screen.findByRole("button", { name: /Download chemicals template/ });
    await waitFor(() => expect((download as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(download);
    expect(await created[0].text()).toBe("product_ref,trade_name,category\r\n");
    await userEvent.click(screen.getByRole("button", { name: "Show columns" }));
    expect(screen.getByText(/Allowed: Fungicide, Insecticide/)).toBeTruthy();
  });

  it("uploading checks the file first and opens the preview; nothing is imported yet", async () => {
    const view = renderAt("/admin/libraries/imports");
    const input = await screen.findByLabelText("CSV file");
    await userEvent.upload(input, new File(["product_ref,trade_name\nP1,Northwind 50\n"], "batch.csv", { type: "text/csv" }));
    await userEvent.click(screen.getByRole("button", { name: "Check file" }));
    expect(await screen.findByText(/Rows that need fixing or are already in the library can't be imported/)).toBeTruthy();
    const post = requested.find((r) => r.method === "POST");
    expect(post?.path).toBe("/api/platform/library/imports");
    expect(post?.body).toBeInstanceOf(FormData);
    expect(requested.some((r) => r.path.endsWith("/commit"))).toBe(false);
    view.unmount();
  });

  it("shows every row's check; only ready rows are chosen, and a possible duplicate needs a written reason", async () => {
    renderAt(`/admin/libraries/imports/${IMPORT}`);
    const ready = (await screen.findByLabelText("Import Northwind 50")) as HTMLInputElement;
    const broken = screen.getByLabelText("Import Southwind") as HTMLInputElement;
    const exact = screen.getByLabelText("Import Harvest Guard") as HTMLInputElement;
    const possible = screen.getByLabelText("Import Harvest Guard 200") as HTMLInputElement;
    expect([ready.checked, broken.disabled, exact.disabled, possible.checked, possible.disabled]).toEqual([true, true, true, false, false]);
    expect(screen.getByText(/Row 4 · manufacturer: "Unknown Maker" isn't in the Manufacturers directory/)).toBeTruthy();
    expect(screen.getByText(/Same registration number/)).toBeTruthy();
    expect(screen.getByText("2 active ingredients · 1 package · 1 supplier")).toBeTruthy();

    await userEvent.click(possible);
    const importButton = screen.getByRole("button", { name: "Import 2 rows as drafts" }) as HTMLButtonElement;
    expect(importButton.disabled).toBe(true);
    const reason = screen.getByLabelText("Reason for importing Harvest Guard 200");
    await userEvent.type(reason, "too short");
    expect(importButton.disabled).toBe(true);
    await userEvent.type(reason, " – different maker");
    expect(importButton.disabled).toBe(false);
    await userEvent.click(importButton);
    expect(await screen.findByText(/2 imported as drafts/)).toBeTruthy();
    const commit = requested.find((r) => r.path.endsWith("/commit"));
    expect(commit?.body).toEqual({ keys: ["P1", "P4"], duplicateNotes: { P4: "too short – different maker" }, confirmRepeat: false });
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("link", { name: "Draft" })).toHaveLength(2);
    expect(within(table).getAllByText("Not imported")).toHaveLength(2);
  });

  it("a file imported before is flagged, and importing it again must be confirmed", async () => {
    previous = [{ id: "e1", committedAt: "2026-12-27T09:00:00Z", committedBy: "editor@example.test" }];
    renderAt(`/admin/libraries/imports/${IMPORT}`);
    expect(await screen.findByText(/This file was imported before/)).toBeTruthy();
    const importButton = screen.getByRole("button", { name: "Import 1 row as drafts" }) as HTMLButtonElement;
    expect(importButton.disabled).toBe(true);
    await userEvent.click(screen.getByLabelText("Import from this file again."));
    await userEvent.click(importButton);
    expect(await screen.findByText(/1 imported as drafts/)).toBeTruthy();
  });
});
