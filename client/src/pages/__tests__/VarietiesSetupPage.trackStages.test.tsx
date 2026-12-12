import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Add/Edit Variety → Track plant stages: off by default for new varieties and
// for existing ones; turning it on or off is saved with the variety; turning
// it off says that logged dates are kept. A variety from a server before 0168
// (no track_stages field) is saved without it.
type Call = { path: string; method: string; body?: string };
const calls: Call[] = [];

const PEPPERS = { code: "bell_pepper", name: "Bell Peppers", tracksColour: true, tracksSizes: true, status: "active" };
const base = { case_kg: 5, status: "active", color: "red", product_code: "bell_pepper", created_at: "", updated_at: "" };
const varieties = vi.hoisted(() => ({ list: [] as Record<string, unknown>[] }));

vi.mock("../../lib/api", () => ({
  apiUrl: (path: string) => path,
  apiFetch: (path: string, options: { method?: string; body?: string } = {}) => {
    const method = options.method ?? "GET";
    calls.push({ path, method, body: options.body });
    let body: unknown = {};
    if (method === "GET" && path === "/api/products") body = { products: [PEPPERS], available: [] };
    else if (method === "GET" && path === "/api/varieties") body = varieties.list;
    else if (method === "GET") body = [];
    else body = { id: "new", ...base, ...JSON.parse(options.body ?? "{}") };
    return Promise.resolve({ ok: true, status: method === "POST" ? 201 : 200, json: async () => body });
  }
}));

import { VarietiesSetupPage } from "../VarietiesSetupPage";

const writes = () =>
  calls.filter((c) => c.method !== "GET" && c.path.startsWith("/api/varieties")).map((c) => ({ method: c.method, path: c.path, body: JSON.parse(c.body ?? "{}") }));

beforeEach(() => {
  calls.length = 0;
  varieties.list = [
    { id: "v-a", name: "Red Bell A", track_stages: false, ...base },
    { id: "v-b", name: "Red Bell B", track_stages: true, ...base },
    { id: "v-legacy", name: "Legacy", ...base }
  ];
});

async function renderPage() {
  const user = userEvent.setup();
  render(<VarietiesSetupPage />);
  await screen.findByRole("cell", { name: "Red Bell A" });
  return user;
}
const rowOf = (name: string) => screen.getByRole("cell", { name }).closest("tr") as HTMLElement;

describe("Track plant stages on Add/Edit Variety", () => {
  it("the list shows which varieties track stages", async () => {
    await renderPage();
    expect(within(rowOf("Red Bell A")).getByText("Off")).toBeInTheDocument();
    expect(within(rowOf("Red Bell B")).getByText("Tracked")).toBeInTheDocument();
  });

  it("is off on Add Variety; left off, it isn't sent and the server's default (off) applies", async () => {
    const user = await renderPage();
    await user.click(screen.getByRole("button", { name: "+ Add Variety" }));
    const box = screen.getByRole("checkbox", { name: "Track plant stages" });
    expect(box).not.toBeChecked();
    await user.type(screen.getByLabelText("Variety name"), "New One");
    await user.click(screen.getByRole("button", { name: "Save variety" }));
    expect(writes()).toHaveLength(1);
    expect(writes()[0].body).not.toHaveProperty("track_stages");
  });

  it("turned on for a new variety, it is saved on", async () => {
    const user = await renderPage();
    await user.click(screen.getByRole("button", { name: "+ Add Variety" }));
    await user.type(screen.getByLabelText("Variety name"), "New One");
    await user.click(screen.getByRole("checkbox", { name: "Track plant stages" }));
    await user.click(screen.getByRole("button", { name: "Save variety" }));
    expect(writes()[0]).toMatchObject({ method: "POST", body: { name: "New One", track_stages: true } });
  });

  it("Edit shows the saved state; turning it off says logged dates are kept and saves off", async () => {
    const user = await renderPage();
    await user.click(within(rowOf("Red Bell B")).getByRole("button", { name: "Edit" }));
    const box = screen.getByRole("checkbox", { name: "Track plant stages" });
    expect(box).toBeChecked();
    await user.click(box);
    expect(box).toHaveAccessibleDescription(
      "Turning this off stops new stage logging. Dates already logged stay in Plant Stages and its stage history."
    );
    await user.click(screen.getByRole("button", { name: "Save variety" }));
    expect(writes()).toEqual([{ method: "PUT", path: "/api/varieties/v-b", body: expect.objectContaining({ track_stages: false }) }]);
  });

  it("editing other details keeps it as it was", async () => {
    const user = await renderPage();
    await user.click(within(rowOf("Red Bell A")).getByRole("button", { name: "Edit" }));
    await user.clear(screen.getByLabelText("Case kg"));
    await user.type(screen.getByLabelText("Case kg"), "6");
    await user.click(screen.getByRole("button", { name: "Save variety" }));
    expect(writes()[0].body).toMatchObject({ case_kg: 6, track_stages: false });
  });

  it("a variety from a server before 0168 is saved without the field", async () => {
    const user = await renderPage();
    await user.click(within(rowOf("Legacy")).getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("checkbox", { name: "Track plant stages" })).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Save variety" }));
    expect(writes()[0].body).not.toHaveProperty("track_stages");
  });
});
