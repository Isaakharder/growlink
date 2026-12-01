import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The compact CSV Imports page is read-only: Recent Imports and their
// statuses, from the same list desktop's CSV Templates page reads. It never
// uploads, previews, imports, retries or re-matches anything — CSV uploads
// stay on desktop and with the GrowLink Agent.

type Reply = { status: number; body?: unknown };
type Call = { path: string; method: string };
const server = vi.hoisted(() => ({ calls: [] as Call[], reply: null as null | (() => Reply | Promise<Reply>) }));
vi.mock("../../../lib/api", () => ({
  apiFetch: async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    server.calls.push({ path, method });
    if (method !== "GET" || path !== "/api/csv-templates/source-files?limit=25") throw new Error(`Unexpected request: ${method} ${path}`);
    const reply = await server.reply!();
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body };
  }
}));

import CsvImportsPage from "../CsvImportsPage";
import { WorkspaceDataProvider } from "../workspaceData";

const RECENT = {
  files: [
    { id: "s1", filename: "Aweta_20261005.csv", uploadedAt: "2026-10-05T14:30:00Z", rowCount: 130, columnCount: 20, status: "imported", templateName: "Aweta CSV Imports" },
    { id: "s2", filename: "lot-2609220440.csv", uploadedAt: "2026-10-05T12:00:00Z", rowCount: 12, columnCount: 14, status: "pending", templateName: "FlowMaster Lots" },
    { id: "s3", filename: "unknown_layout.csv", uploadedAt: "2026-10-04T09:00:00Z", rowCount: 1250, columnCount: 4, status: "needs_template", templateName: null },
    { id: "s4", filename: "sample.csv", uploadedAt: "2026-10-03T08:00:00Z", rowCount: null, columnCount: 4, status: "not_queued", templateName: null }
  ]
};

beforeEach(() => {
  server.calls.length = 0;
  server.reply = () => ({ status: 200, body: RECENT });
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
const page = () => screen.getByRole("region", { name: "CSV Imports" });
const cards = () => within(screen.getByRole("list", { name: "Recent Imports" })).getAllByRole("listitem");

describe("read-only CSV Imports", () => {
  it("lists recent imports with their status, template, time and rows", async () => {
    renderPage();
    await screen.findByRole("list", { name: "Recent Imports" });
    const seen = cards().map((c) => [c.querySelector("h4")!.textContent, c.querySelector(".iosws-csv-status")!.textContent]);
    expect(seen).toEqual([
      ["Aweta_20261005.csv", "Imported"],
      ["lot-2609220440.csv", "Awaiting review"],
      ["unknown_layout.csv", "Needs template"],
      ["sample.csv", "Not imported"]
    ]);
    expect(cards()[0]).toHaveTextContent(/Aweta CSV Imports · Oct 5.* · 130 rows/);
    expect(cards()[2]).toHaveTextContent("1,250 rows");
    expect(cards()[3].querySelector(".iosws-csv-recent-meta")!.textContent).not.toMatch(/rows/);
  });

  it("has no upload, file selection, or import, retry or re-match actions", async () => {
    renderPage();
    await screen.findByRole("list", { name: "Recent Imports" });
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(screen.queryByText(/Upload CSV/)).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    // The only control is the page's Refresh.
    expect(within(page()).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Refresh CSV Imports"]);
    expect(within(page()).queryByRole("link")).toBeNull();
    expect(screen.getByText(/Upload and import CSV files in GrowLink on desktop\./)).toBeInTheDocument();
  });

  it("only ever reads: one GET on load and one on Refresh, nothing else", async () => {
    const user = renderPage();
    await screen.findByRole("list", { name: "Recent Imports" });
    await user.click(within(page()).getByRole("button", { name: "Refresh CSV Imports" }));
    await screen.findByText(/Updated/);
    expect(server.calls).toEqual([
      { path: "/api/csv-templates/source-files?limit=25", method: "GET" },
      { path: "/api/csv-templates/source-files?limit=25", method: "GET" }
    ]);
  });

  it("says so when nothing has been uploaded", async () => {
    server.reply = () => ({ status: 200, body: { files: [] } });
    renderPage();
    expect(await screen.findByText("No CSV files uploaded yet.")).toBeInTheDocument();
  });

  it("shows no access for a member the server refuses, without a retry", async () => {
    server.reply = () => ({ status: 403, body: { message: "Forbidden" } });
    renderPage();
    expect(await within(page()).findByRole("alert")).toHaveTextContent("You don't have access to CSV imports.");
    expect(within(page()).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers Try again when the list can't load, and recovers", async () => {
    server.reply = () => ({ status: 500, body: {} });
    const user = renderPage();
    expect(await within(page()).findByRole("alert")).toHaveTextContent("Couldn't load recent imports.");
    server.reply = () => ({ status: 200, body: RECENT });
    await user.click(within(page()).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "Recent Imports" })).toBeInTheDocument();
  });
});

describe("styles", () => {
  const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf-8");
  it("keeps only the read-only list's styles (no uploader, preview or pending-import styles)", () => {
    expect(css).toMatch(/\.iosws-csv-recent\s*\{/);
    for (const gone of ["iosws-csv-uploader", "iosws-csv-pick", "iosws-csv-import", "iosws-csv-preview", "iosws-csv-pending", "iosws-csv-result"]) {
      expect(css).not.toContain(gone);
    }
  });
});
