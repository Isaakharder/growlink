import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ReactNode } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LAST_YEAR, YEAR, yieldRoutes, type Reply } from "./yieldFixtures";

// The compact Yield page's own behaviour: loading / error / no-access
// states, the crop and week filters, the Variety Summary cards, and the
// trend charts opening full screen (portrait) with a variety picker.
// Figures are compared with desktop in YieldPage.parity.test.tsx.

const server = vi.hoisted(() => ({
  calls: [] as string[],
  route: (_path: string): { status: number; body?: unknown } => ({ status: 404 }),
  pending: null as Promise<void> | null
}));
vi.mock("../../../lib/api", () => ({
  apiFetch: async (path: string) => {
    server.calls.push(path);
    if (server.pending) await server.pending;
    const reply = server.route(path);
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body };
  }
}));
vi.mock("recharts", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  const Nothing = () => null;
  return {
    ResponsiveContainer: Pass,
    LineChart: ({ data, children }: { data: unknown; children?: ReactNode }) => (
      <div data-testid="line-chart" data-points={JSON.stringify(data)}>
        {children}
      </div>
    ),
    Line: ({ dataKey, name }: { dataKey: string; name: string }) => <span data-testid="line" data-key={dataKey} data-name={name} />,
    CartesianGrid: Nothing,
    Tooltip: Nothing,
    XAxis: Nothing,
    YAxis: Nothing
  };
});

import YieldPage from "../YieldPage";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  server.calls.length = 0;
  server.pending = null;
  server.route = yieldRoutes();
});
afterEach(() => vi.clearAllMocks());

async function settle() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function renderPage() {
  const user = userEvent.setup();
  render(<YieldPage />);
  await screen.findByRole("heading", { name: "Variety Summary" });
  await settle();
  return user;
}

const page = () => screen.getByRole("region", { name: "Yield" });
const cards = () => within(screen.getByRole("list", { name: "Variety Summary" })).getAllByRole("listitem");
const card = (name: string, unit?: string) =>
  cards().find((c) => c.querySelector(".iosws-card-title")?.textContent === name && (!unit || c.querySelector(".iosws-yield-unit")?.textContent === unit))!;
const figures = (el: HTMLElement) =>
  Object.fromEntries(Array.from(el.querySelectorAll(".iosws-yield-metric")).map((m) => [m.querySelector("dt")!.textContent, m.querySelector("dd")!.textContent]));
const select = (label: RegExp) => screen.getByLabelText(label, { selector: "select" }) as HTMLSelectElement;

describe("loading and access", () => {
  it("loads what desktop Yield Analytics loads, showing a loading state first", async () => {
    let release!: () => void;
    server.pending = new Promise((r) => (release = r));
    render(<YieldPage />);
    expect(within(page()).getByRole("status")).toHaveTextContent("Loading yield analytics…");
    release();
    await screen.findByRole("heading", { name: "Variety Summary" });
    expect(new Set(server.calls)).toEqual(
      new Set(["/api/yield-analytics/summary", "/api/yield-entries?units=all", "/api/varieties", "/api/waste-imports", "/api/yield-analytics/area-footprints"])
    );
  });

  it("says when the member has no access, without a retry", async () => {
    server.route = yieldRoutes({ "/api/yield-analytics/summary": { status: 403 } });
    render(<YieldPage />);
    expect(await within(page()).findByRole("alert")).toHaveTextContent("You don't have access to yield analytics.");
    expect(within(page()).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers Try again when the entries can't load, and recovers", async () => {
    server.route = yieldRoutes({ "/api/yield-entries?units=all": { status: 500 } });
    const user = userEvent.setup();
    render(<YieldPage />);
    expect(await within(page()).findByRole("alert")).toHaveTextContent("Couldn't load yield analytics.");
    server.route = yieldRoutes();
    await user.click(within(page()).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "Variety Summary" })).toBeInTheDocument();
  });

  it("still shows the summary without the variety list, and says why kg/m² is missing", async () => {
    server.route = yieldRoutes({ "/api/varieties": { status: 403 } as Reply });
    await renderPage();
    expect(screen.getByText(/Variety areas couldn.t be loaded/)).toBeInTheDocument();
    expect(figures(card("Cadalora"))["kg/m²"]).toBe("-");
  });
});

describe("filters and the Variety Summary", () => {
  it("defaults to Bell Peppers, full current year, with the Average card first", async () => {
    await renderPage();
    expect(select(/^Crop$/).value).toBe("bell_pepper");
    expect(select(/^Year$/).value).toBe(String(YEAR));
    expect(Array.from(select(/^Year$/).options).map((o) => o.value)).toEqual([String(YEAR), String(LAST_YEAR)]);
    expect(screen.getByText(`Bell Peppers · ${YEAR} · Full Year · 5 varieties`)).toBeInTheDocument();
    expect(cards()[0].querySelector(".iosws-card-title")?.textContent).toBe("Average");
    expect(figures(card("Cadalora"))).toEqual({ "Total kg": "2,400 kg", "kg/m²": "2.4", "Avg FW": "152 g", Waste: "2.9%", Entries: "4" });
  });

  it("narrows to a week or a range with their own week pickers", async () => {
    const user = await renderPage();
    expect(screen.queryByLabelText(/^Week$/)).toBeNull();
    await user.selectOptions(select(/^Weeks$/), "single-week");
    await user.selectOptions(select(/^Week$/), "20");
    expect(screen.getByText(`Bell Peppers · ${YEAR} · Week 20 · 1 variety`)).toBeInTheDocument();
    await user.selectOptions(select(/^Weeks$/), "week-range");
    expect(screen.queryByLabelText(/^Week$/)).toBeNull();
    await user.selectOptions(select(/^From week$/), "11");
    await user.selectOptions(select(/^To week$/), "10");
    expect(screen.getByText(`Bell Peppers · ${YEAR} · Weeks 10-11 · 5 varieties`)).toBeInTheDocument();
  });

  it("switches crop: piece counts get their own cards with a unit, and sizes include Not sized", async () => {
    const user = await renderPage();
    await user.selectOptions(select(/^Crop$/), "cucumber");
    expect(cards().map((c) => `${c.querySelector(".iosws-card-title")?.textContent} ${c.querySelector(".iosws-yield-unit")?.textContent}`)).toEqual([
      "Average kg",
      "Average pieces",
      "Bonbon kg",
      "Bonbon pieces"
    ]);
    expect(figures(card("Bonbon", "pieces"))).toEqual({ "Total pieces": "8,000", "Pieces/m²": "20.0", Entries: "2" });
    expect(within(card("Bonbon", "kg")).getByLabelText("Size mix")).toHaveTextContent("Straight50%Not sized50%");
  });

  it("says so when the period has no entries", async () => {
    const user = await renderPage();
    await user.selectOptions(select(/^Weeks$/), "single-week");
    await user.selectOptions(select(/^Week$/), "40");
    expect(screen.getByText(`No yield entries for Bell Peppers · ${YEAR} · Week 40.`)).toBeInTheDocument();
  });

  it("hides the Crop filter for an organization with one crop", async () => {
    server.route = yieldRoutes({}, { sizes: [], rows: [], products: [{ code: "bell_pepper", name: "Bell Peppers", tracksColour: true, tracksSizes: true, status: "active" }] });
    await renderPage();
    expect(screen.queryByLabelText(/^Crop$/)).toBeNull();
    expect(screen.getByText(`${YEAR} · Full Year · 5 varieties`)).toBeInTheDocument();
  });
});

describe("trend charts", () => {
  it("offers kg/m² and Avg FW, plus Pieces/m² only for a crop with piece counts", async () => {
    const user = await renderPage();
    const names = () => within(screen.getByRole("region", { name: "Trends" })).getAllByRole("button").map((b) => b.textContent);
    expect(names()).toEqual(["kg/m²", "Avg FW"]);
    await user.selectOptions(select(/^Crop$/), "cucumber");
    expect(names()).toEqual(["kg/m²", "Avg FW", "Pieces/m²"]);
  });

  it("opens full screen as a dialog, lets varieties be picked, and returns focus on Close", async () => {
    const user = await renderPage();
    const open = screen.getByRole("button", { name: "Open kg / m² Over Time full screen" });
    await user.click(open);
    const dialog = await screen.findByRole("dialog", { name: "kg / m² Over Time" });
    expect(dialog).toHaveClass("iosws-chart-full");
    expect(within(dialog).getByText("Bell Peppers · every recorded week")).toBeInTheDocument();
    const lines = () => within(dialog).queryAllByTestId("line").map((l) => l.getAttribute("data-name"));
    // Every series desktop draws, named from the variety list or the entries (an entry without a variety: "Unknown variety").
    expect(lines()).toEqual(["Bad Area", "Cadalora", "Ghost", "Mathieu", "Unknown variety", "Zero Area"]);

    const toggle = within(dialog).getByRole("button", { name: "Varieties 6/6" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    await user.click(within(dialog).getByRole("checkbox", { name: "Ghost" }));
    expect(lines()).toEqual(["Bad Area", "Cadalora", "Mathieu", "Unknown variety", "Zero Area"]);
    expect(within(dialog).getByRole("button", { name: "Varieties 5/6" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("checkbox", { name: "All" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "All" }));
    expect(within(dialog).getByText("Select a variety to plot.")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Close graph" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(open).toHaveFocus());
  });

  it("closes with Escape", async () => {
    const user = await renderPage();
    await user.click(screen.getByRole("button", { name: "Open Average Fruit Weight Over Time full screen" }));
    await screen.findByRole("dialog", { name: "Average Fruit Weight Over Time" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("narrow-phone and portrait styles", () => {
  const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return css.match(new RegExp(`\\n${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  };

  it("gives filters and buttons 44pt touch targets", () => {
    expect(rule(".iosws-yield-field select")).toMatch(/min-height:\s*44px/);
    expect(rule(".iosws-yield-chart-btn")).toMatch(/min-height:\s*44px/);
    expect(rule(".iosws-chart-btn")).toMatch(/min-height:\s*44px/);
  });

  it("lets filters and figures wrap to one column on a 320pt phone", () => {
    expect(rule(".iosws-yield-filters")).toMatch(/minmax\(min\(100%, 8\.5em\), 1fr\)/);
    expect(rule(".iosws-yield-metrics")).toMatch(/minmax\(min\(100%, 6\.5em\), 1fr\)/);
  });

  it("fills the screen in portrait, inside the safe areas, with the picker under the chart", () => {
    expect(rule(".iosws-chart-full")).toMatch(/position:\s*fixed/);
    expect(rule(".iosws-chart-full")).toMatch(/inset:\s*0/);
    expect(rule(".iosws-chart-full")).toMatch(/safe-area-inset-top/);
    expect(rule(".iosws-chart-body")).toMatch(/flex-direction:\s*column/);
    expect(css).not.toMatch(/orientation:\s*landscape/);
  });

  it("adds no dependency (no screen-orientation plugin)", () => {
    const pkg = readFileSync(resolve(process.cwd(), "package.json"), "utf-8");
    expect(pkg).not.toMatch(/screen-orientation/);
  });
});
