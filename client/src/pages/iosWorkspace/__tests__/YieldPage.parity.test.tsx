import type { ReactNode } from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LAST_YEAR, yieldRoutes, type Reply } from "./yieldFixtures";

// The compact iOS Yield page against the desktop Yield Analytics page: for
// the same data, crop and period, every Variety Summary figure and every
// chart series must be identical. Both pages render here, side by side, from
// the same in-memory fixtures.

const server = vi.hoisted(() => ({ route: (_path: string): { status: number; body?: unknown } => ({ status: 404 }) }));
vi.mock("../../../lib/api", () => ({
  apiFetch: async (path: string) => {
    const reply = server.route(path);
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body };
  }
}));
vi.mock("../../../lib/downloadFile", () => ({ downloadBlobFile: () => undefined }));

// Each line chart exposes the series it was given.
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
    Line: ({ dataKey }: { dataKey: string }) => <span data-testid="line" data-key={dataKey} />,
    CartesianGrid: Nothing,
    Legend: Nothing,
    Tooltip: Nothing,
    XAxis: Nothing,
    YAxis: Nothing
  };
});

import { YieldAnalyticsPage } from "../../YieldAnalyticsPage";
import YieldPage from "../YieldPage";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  server.route = yieldRoutes();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function settle() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
/** Both pages' figures without units or grouping: "3,500.5 kg" and "3500.5" both read 3500.5. */
const plain = (value: string) => value.replace(/,/g, "").replace(/ (kg|g)$/, "").trim();

type Filters = { crop?: string; year?: number; mode?: "full-year" | "single-week" | "week-range"; week?: number; from?: number; to?: number };
type Row = Record<string, string>;

/** Desktop column → the iOS card's label for the same figure. */
const COLUMNS: Record<string, string> = {
  Variety: "name",
  Unit: "unit",
  Entries: "Entries",
  "Total kg": "Total kg",
  "Total pieces": "Total pieces",
  "Waste %": "Waste",
  "Avg fw (g)": "Avg FW",
  "kg / m²": "kg/m²",
  "Pieces / m²": "Pieces/m²"
};

async function choose(user: ReturnType<typeof userEvent.setup>, label: RegExp, value: string) {
  await user.selectOptions(screen.getByLabelText(label, { selector: "select" }), value);
  await settle();
}

async function applyFilters(user: ReturnType<typeof userEvent.setup>, f: Filters) {
  if (f.crop) await choose(user, /^Crop$/, f.crop);
  if (f.year) await choose(user, /^Year$/, String(f.year));
  if (f.mode) await choose(user, /^(Filter mode|Weeks)$/, f.mode);
  if (f.week) await choose(user, /^Week$/, String(f.week));
  if (f.from) await choose(user, /^From week$/i, String(f.from));
  if (f.to) await choose(user, /^To week$/i, String(f.to));
}

/** The desktop Variety Summary: body rows then the Average rows, each as {figure: value}. */
async function desktopRows(f: Filters): Promise<{ rows: Row[]; charts: Record<string, unknown> }> {
  const user = userEvent.setup();
  render(<YieldAnalyticsPage />);
  await screen.findByRole("region", { name: "Summary metrics" });
  await settle();
  await applyFilters(user, f);
  const table = screen.getByRole("heading", { name: "Variety Summary" }).closest("section")!.querySelector("table");
  const headers = table ? Array.from(table.querySelectorAll("thead th")).map(text) : [];
  const read = (tr: Element): Row => {
    const cells = Array.from(tr.querySelectorAll("th, td")).map(text);
    const row: Row = {};
    headers.forEach((h, i) => {
      if (cells[i] === "") return; // a column that doesn't apply to this unit
      const key = COLUMNS[h] ?? `size:${h.replace(/ %$/, "")}`;
      row[key] = key === "name" || key === "unit" ? cells[i] : plain(cells[i]);
    });
    return row;
  };
  const body = table ? Array.from(table.querySelectorAll("tbody tr")).map(read) : [];
  const foot = table ? Array.from(table.querySelectorAll("tfoot tr")).map(read) : [];
  // Desktop shows all charts at once, in this order.
  const series = screen.getAllByTestId("line-chart").map((c) => JSON.parse(c.getAttribute("data-points")!));
  const charts: Record<string, unknown> = { kgm2: series[0], afw: series[1], ...(series[2] ? { pcsm2: series[2] } : {}) };
  cleanup();
  return { rows: [...foot, ...body], charts };
}

/** The iOS cards (Average first, as the page shows them), each as {figure: value}. */
async function iosRows(f: Filters): Promise<{ rows: Row[]; charts: Record<string, unknown> }> {
  const user = userEvent.setup();
  render(<YieldPage />);
  await screen.findByRole("list", { name: "Variety Summary" }).catch(() => screen.findByText(/No yield entries/));
  await settle();
  await applyFilters(user, f);
  const list = screen.queryByRole("list", { name: "Variety Summary" });
  const rows = list
    ? within(list)
        .getAllByRole("listitem")
        .map((card) => {
          const row: Row = { name: text(card.querySelector(".iosws-card-title")) };
          const unit = card.querySelector(".iosws-yield-unit");
          if (unit) row.unit = text(unit);
          for (const m of card.querySelectorAll(".iosws-yield-metric")) row[text(m.querySelector("dt"))] = plain(text(m.querySelector("dd")));
          for (const s of card.querySelectorAll(".iosws-yield-sizes > div")) row[`size:${text(s.querySelector("dt"))}`] = text(s.querySelector("dd"));
          return row;
        })
    : [];
  const charts: Record<string, unknown> = {};
  for (const [id, label] of [
    ["kgm2", "kg / m² Over Time"],
    ["afw", "Average Fruit Weight Over Time"],
    ["pcsm2", "Pieces / m² Over Time"]
  ]) {
    const open = screen.queryByRole("button", { name: `Open ${label} full screen` });
    if (!open) continue;
    await user.click(open);
    const dialog = await screen.findByRole("dialog", { name: label });
    const chart = within(dialog).queryByTestId("line-chart");
    charts[id] = chart ? JSON.parse(chart.getAttribute("data-points")!) : [];
    await user.click(within(dialog).getByRole("button", { name: "Close graph" }));
  }
  cleanup();
  return { rows, charts };
}

const SCENARIOS: Array<[string, Filters, () => void]> = [
  ["Bell Peppers, full year", {}, () => undefined],
  ["Bell Peppers, weeks 11 → 10 (entered backwards)", { mode: "week-range", from: 11, to: 10 }, () => undefined],
  ["Bell Peppers, single week 20", { mode: "single-week", week: 20 }, () => undefined],
  ["Bell Peppers, last year", { year: LAST_YEAR }, () => undefined],
  ["Cucumbers, full year (kg and pieces, optional sizes)", { crop: "cucumber" }, () => undefined],
  ["Cucumbers, single week 12 (pieces only)", { crop: "cucumber", mode: "single-week", week: 12 }, () => undefined],
  ["Cucumbers, week 30 (nothing recorded)", { crop: "cucumber", mode: "single-week", week: 30 }, () => undefined],
  [
    "a server without products (one crop)",
    {},
    () => {
      server.route = yieldRoutes({}, { sizes: [{ id: "s-xl", name: "XL", sort_order: 1 }], rows: [] });
    }
  ],
  [
    "without the variety list (no areas)",
    {},
    () => {
      server.route = yieldRoutes({ "/api/varieties": { status: 403 } as Reply });
    }
  ]
];

describe("compact iOS Yield matches desktop Yield Analytics", () => {
  it.each(SCENARIOS)("%s", async (_name, filters, setup) => {
    setup();
    const desktop = await desktopRows(filters);
    setup();
    const ios = await iosRows(filters);

    expect(ios.rows).toEqual(desktop.rows);
    expect(ios.charts).toEqual(desktop.charts);
    // A real comparison, not two empty pages agreeing (except the one empty period).
    expect(desktop.rows.length > 0).toBe(filters.week !== 30);
  });
});
