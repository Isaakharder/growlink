import type { ReactNode } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Regression pin for every figure the desktop Yield Analytics page reports:
// the Variety Summary (screen and CSV export), the KPI cards, Harvest vs
// Shipped, and the chart series, for crop filtering, kg and pieces, sizes,
// waste, shipped yield and average fruit weight.
//
// The expected values were captured from the page BEFORE its calculations
// were moved into lib/yieldAnalytics/varietyAnalytics.ts, and must not change
// with that move. They deliberately include today's behaviour for a missing
// fruit weight (a null average_fruit_weight_g counts as 0 g in the AFW
// average and the AFW chart); fixing that is a separate, reviewed change.
//
// All data is in-memory fixtures; nothing here reaches a server.

const apiFetch = vi.fn();
vi.mock("../../lib/api", () => ({ apiFetch: (path: string, options?: RequestInit) => apiFetch(path, options) }));

const downloads: Array<{ name: string; blob: Blob }> = [];
vi.mock("../../lib/downloadFile", () => ({
  downloadBlobFile: (blob: Blob, name: string) => downloads.push({ name, blob })
}));

// Each line chart exposes the exact series it was given.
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

import { YieldAnalyticsPage } from "../YieldAnalyticsPage";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

const YEAR = new Date().getFullYear();
const LAST_YEAR = YEAR - 1;
const jsonOk = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

const PRODUCTS = [
  { code: "bell_pepper", name: "Bell Peppers", tracksColour: true, tracksSizes: true, status: "active" },
  { code: "cucumber", name: "Cucumbers", tracksColour: false, tracksSizes: false, status: "active" }
];
// "s-l" has no product_code: a server before migration 0152, so Bell Peppers.
const SIZES = [
  { id: "s-xl", name: "XL", sort_order: 1, product_code: "bell_pepper" },
  { id: "s-l", name: "L", sort_order: 2 },
  { id: "c-s", name: "Straight", sort_order: 1, product_code: "cucumber" }
];
// "v-bad" has a non-numeric area, so the page drops it from the variety list;
// "v-ghost" is not in the list at all.
const VARIETIES = [
  { id: "v-cad", name: "Cadalora", area_m2: 1000, color: "red", case_kg: 5 },
  { id: "v-mat", name: "Mathieu", area_m2: 500, color: " Yellow ", case_kg: 5 },
  { id: "v-zero", name: "Zero Area", area_m2: 0, color: "orange", case_kg: 5 },
  { id: "v-bad", name: "Bad Area", area_m2: "abc", color: "green", case_kg: 5 },
  { id: "v-bon", name: "Bonbon", area_m2: 400, color: null, case_kg: 12 }
];

const pepper = (id: string, variety_id: string, variety_name: string, week: number, total_kg: unknown, average_fruit_weight_g: unknown, size_kg: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id, variety_id, variety_name, product_code: "bell_pepper", year: YEAR, week, total_kg, kg_per_m2: Number(total_kg) / 1000, average_fruit_weight_g, size_kg, ...extra
});

const ENTRIES = [
  pepper("e1", "v-cad", "Cadalora", 10, 1000, 200, { "s-xl": 600, "s-l": 300 }),
  pepper("e2", "v-cad", "Cadalora", 11, 500, null, { "s-xl": 500 }),
  pepper("e3", "v-cad", "Cadalora", 20, 800, "180", { "s-xl": "400", "s-l": "x" }),
  pepper("e4", "v-mat", "Mathieu", 10, 400, 150, { "s-l": 400 }, { product_code: null }),
  pepper("e5", "v-mat", "Mathieu", 12, "250.5", 0, {}),
  pepper("e6", "v-zero", "Zero Area", 11, 300, 220, { "s-xl": 300 }),
  pepper("e7", "v-bad", "Bad Area", 10, 100, undefined, {}),
  pepper("e8", "v-ghost", "Ghost", 10, 50, 210, {}),
  pepper("e9", "", "No Variety", 10, 999, 100, {}),
  pepper("e10", "v-cad", "Cadalora", 10, 2000, 190, { "s-xl": 2000 }, { year: LAST_YEAR }),
  pepper("e11", "v-cad", "Cadalora", 10, 100, 205, { "s-xl": 100 }, { unit_code: "kg" }),
  // Cucumbers in kg: sizes optional, no fruit weight.
  { id: "c1", variety_id: "v-bon", variety_name: "Bonbon", product_code: "cucumber", year: YEAR, week: 10, total_kg: 1200, kg_per_m2: 3, average_fruit_weight_g: null, size_kg: { "c-s": 1000 } },
  { id: "c2", variety_id: "v-bon", variety_name: "Bonbon", product_code: "cucumber", year: YEAR, week: 11, total_kg: 800, kg_per_m2: 2, average_fruit_weight_g: null, size_kg: {} },
  // Cucumber piece counts: never kg, even when a kg field is present.
  { id: "p1", variety_id: "v-bon", variety_name: "Bonbon", product_code: "cucumber", unit_code: "pcs", year: YEAR, week: 10, total_kg: 999, kg_per_m2: null, average_fruit_weight_g: null, total_pieces: 5000, size_pieces: { "c-s": 4000 }, pieces_per_m2: 12.5 },
  { id: "p2", variety_id: "v-bon", variety_name: "Bonbon", product_code: "cucumber", unit_code: "pcs", year: YEAR, week: 12, total_kg: null, kg_per_m2: null, average_fruit_weight_g: null, total_pieces: 3000, size_pieces: { "c-s": "x" }, pieces_per_m2: 7.5 }
];

const WASTE = [
  { id: "w1", variety_id: "v-cad", year: YEAR, week: 10, waste_kg: 50 },
  { id: "w2", variety_id: "v-cad", year: YEAR, week: 20, waste_kg: 20 },
  { id: "w3", variety_id: "v-mat", year: YEAR, week: 12, waste_kg: 10.5 },
  { id: "w4", variety_id: null, year: YEAR, week: 10, waste_kg: 40 },
  { id: "w5", variety_id: "v-cad", year: LAST_YEAR, week: 10, waste_kg: 999 },
  { id: "w6", variety_id: "v-mat", year: YEAR, week: 11, waste_kg: -5 },
  { id: "w7", variety_id: "v-bon", year: YEAR, week: 10, waste_kg: 100 },
  { id: "w8", variety_id: "v-cad", year: YEAR, week: 10, waste_kg: "abc" }
];

// Cadalora 10 rows × 100 m², Mathieu 5 × 100 m², Bonbon 4 × 100 m²; Zero
// Area's one row is unmeasured; Bad Area and Ghost have no footprint.
const AREA_FOOTPRINTS = {
  rows: [
    ...Array.from({ length: 10 }, (_, i) => ({ key: `g1:${i + 1}`, groupId: "g1", areaM2: 100 })),
    ...Array.from({ length: 5 }, (_, i) => ({ key: `g2:${i + 1}`, groupId: "g2", areaM2: 100 })),
    ...Array.from({ length: 4 }, (_, i) => ({ key: `g3:${i + 1}`, groupId: "g3", areaM2: 100 })),
    { key: "g4:1", groupId: "g4", areaM2: null }
  ],
  footprints: {
    "v-cad": Array.from({ length: 10 }, (_, i) => `g1:${i + 1}`),
    "v-mat": Array.from({ length: 5 }, (_, i) => `g2:${i + 1}`),
    "v-bon": Array.from({ length: 4 }, (_, i) => `g3:${i + 1}`),
    "v-zero": ["g4:1"]
  },
  linksAvailable: true
};

const SHIPPED = {
  sync: null,
  weeks: [],
  totals: {
    colors: { red: { kg: 600, cases: 120 }, orange: { kg: 0, cases: 0 }, yellow: { kg: 100.25, cases: 20 }, green: { kg: 0, cases: 0 } },
    mixedCases: 3,
    shippedCases: 143,
    measuredCases: 140,
    unmeasuredCases: 3,
    attentionCases: 0,
    kg: 700.25,
    complete: false,
    nonPepper: [],
    weekCount: 3,
    packWeeks: 3,
    legacyWeeks: 0
  }
};

let summaryBody: unknown;
const shippedUrls: string[] = [];

function route(path: string) {
  if (path === "/api/yield-analytics/summary") return jsonOk(summaryBody);
  if (path === "/api/yield-entries?units=all") return jsonOk(ENTRIES);
  if (path.startsWith("/api/shipped-yield")) {
    shippedUrls.push(path);
    return jsonOk(SHIPPED);
  }
  if (path === "/api/varieties") return jsonOk(VARIETIES);
  if (path === "/api/waste-imports") return jsonOk(WASTE);
  if (path === "/api/yield-analytics/area-footprints") return jsonOk(AREA_FOOTPRINTS);
  throw new Error(`Unexpected request in a regression test: ${path}`);
}

beforeEach(() => {
  summaryBody = { sizes: SIZES, rows: [], products: PRODUCTS };
  downloads.length = 0;
  shippedUrls.length = 0;
  apiFetch.mockImplementation((path: string) => Promise.resolve().then(() => route(path)));
});
afterEach(() => vi.clearAllMocks());

const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

/** Snapshots name the years YEAR and LAST_YEAR so they hold in any calendar year. */
function yearless(value: unknown, key = ""): unknown {
  if (typeof value === "string") return value.replaceAll(String(YEAR), "YEAR").replaceAll(String(LAST_YEAR), "LAST_YEAR");
  if (typeof value === "number" && key === "sortKey") return `${Math.floor(value / 100) === YEAR ? "YEAR" : Math.floor(value / 100)}-W${value % 100}`;
  if (Array.isArray(value)) return value.map((item) => yearless(item));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, yearless(v, k)]));
  return value;
}

async function settle() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function renderPage() {
  const user = userEvent.setup();
  render(<YieldAnalyticsPage />);
  await screen.findByRole("region", { name: "Summary metrics" });
  await settle();
  return user;
}

function tableRows(sectionHeading: string) {
  const section = screen.getByRole("heading", { name: sectionHeading }).closest("section")!;
  const table = section.querySelector("table");
  if (!table) return null;
  return Array.from(table.querySelectorAll("tr")).map((tr) => Array.from(tr.querySelectorAll("th, td")).map(text).join(" | "));
}

function kpis() {
  const region = screen.getByRole("region", { name: "Summary metrics" });
  return Array.from(region.querySelectorAll(".ya-kpi")).map(text);
}

function charts() {
  return screen.getAllByTestId("line-chart").map((chart) => ({
    points: JSON.parse(chart.getAttribute("data-points") ?? "[]") as unknown,
    lines: within(chart).queryAllByTestId("line").map((line) => line.getAttribute("data-key"))
  }));
}

async function exportCsv(user: ReturnType<typeof userEvent.setup>) {
  downloads.length = 0;
  await user.click(screen.getByRole("button", { name: "Export" }));
  await user.click(screen.getByRole("button", { name: "Export CSV" }));
  await user.click(screen.getByRole("button", { name: "Download CSV" }));
  expect(downloads).toHaveLength(1);
  return { name: downloads[0].name, csv: await downloads[0].blob.text() };
}

/** Everything the page reports for the current filters. */
async function capture(user: ReturnType<typeof userEvent.setup>) {
  await settle();
  return yearless({
    kpis: kpis(),
    summary: tableRows("Variety Summary"),
    harvestVsShipped: screen.queryByRole("heading", { name: /Harvest vs Shipped/ }) ? tableRows(screen.getByRole("heading", { name: /Harvest vs Shipped/ }).textContent!) : null,
    lastShippedUrl: shippedUrls.at(-1) ?? null,
    export: await exportCsv(user)
  });
}

async function choose(user: ReturnType<typeof userEvent.setup>, label: string, value: string) {
  await user.selectOptions(screen.getByLabelText(label, { selector: "select" }), value);
  await settle();
}

describe("Yield Analytics calculations (desktop regression pin)", () => {
  it("Bell Peppers, full year", async () => {
    const user = await renderPage();
    expect(await capture(user)).toMatchInlineSnapshot(`
      {
        "export": {
          "csv": "Variety,Entries,Total kg,Waste %,Avg fw (g),kg / m2,XL %,L %
      Bad Area,1,100,0.0%,-,-,0%,0%
      Cadalora,4,2400,2.9%,152,2.4,67%,13%
      Ghost,1,50,0.0%,210,-,0%,0%
      Mathieu,2,650.5,1.6%,92,1.3,0%,61%
      Zero Area,1,300,0.0%,220,-,100%,0%
      Average,9,3500.5,2.3%,187,2.0,73%,27%
      ",
          "name": "growlink-variety-summary-bell-peppers-YEAR.csv",
        },
        "harvestVsShipped": [
          "Color | Harvested kg | Shipped Cases | Shipped kg | Remaining kg",
          "Red | 2400 | 120 | 600 | 1800",
          "Orange | 300 | 0 | 0 | 300",
          "Yellow | 650.5 | 20 | 100.3 | 550.3",
          "Green | 0 | 0 | 0 | 0",
        ],
        "kpis": [
          "Total kg3,500.5 kg5 varieties",
          "Entries9Bell Peppers · YEAR · Full Year",
          "Average fruit weight187 gCombined across varieties",
          "kg / m²2.03,050.5 kg ÷ 1,500 m² of unique growing areaCoverage: 450 kg from Zero Area, an unknown variety, an unknown variety isn’t linked to a growing area, so it’s left out of kg/m².",
          "Waste2.3%Weighted by kg",
        ],
        "lastShippedUrl": "/api/shipped-yield?fromYear=YEAR&fromWeek=1&toYear=YEAR",
        "summary": [
          "Variety | Entries | Total kg | Waste % | Avg fw (g) | kg / m² | XL % | L %",
          "Bad Area | 1 | 100 | 0.0% | - | - | 0% | 0%",
          "Cadalora | 4 | 2400 | 2.9% | 152 | 2.4 | 67% | 13%",
          "Ghost | 1 | 50 | 0.0% | 210 | - | 0% | 0%",
          "Mathieu | 2 | 650.5 | 1.6% | 92 | 1.3 | 0% | 61%",
          "Zero Area | 1 | 300 | 0.0% | 220 | - | 100% | 0%",
          "Average | 9 | 3500.5 | 2.3% | 187 | 2.0 | 73% | 27%",
        ],
      }
    `);
  });

  it("Bell Peppers, week range entered backwards (11 → 10)", async () => {
    const user = await renderPage();
    await choose(user, "Filter mode", "week-range");
    await choose(user, "From Week", "11");
    await choose(user, "To Week", "10");
    expect(await capture(user)).toMatchInlineSnapshot(`
      {
        "export": {
          "csv": "Variety,Entries,Total kg,Waste %,Avg fw (g),kg / m2,XL %,L %
      Bad Area,1,100,0.0%,-,-,0%,0%
      Cadalora,3,1600,3.1%,138,1.6,75%,19%
      Ghost,1,50,0.0%,210,-,0%,0%
      Mathieu,1,400,0.0%,150,0.8,0%,100%
      Zero Area,1,300,0.0%,220,-,100%,0%
      Average,7,2450,2.0%,190,1.3,68%,32%
      ",
          "name": "growlink-variety-summary-bell-peppers-YEAR-weeks-10-11.csv",
        },
        "harvestVsShipped": [
          "Color | Harvested kg | Shipped Cases | Shipped kg | Remaining kg",
          "Red | 1600 | 120 | 600 | 1000",
          "Orange | 300 | 0 | 0 | 300",
          "Yellow | 400 | 20 | 100.3 | 299.8",
          "Green | 0 | 0 | 0 | 0",
        ],
        "kpis": [
          "Total kg2,450 kg5 varieties",
          "Entries7Bell Peppers · YEAR · Weeks 10-11",
          "Average fruit weight190 gCombined across varieties",
          "kg / m²1.32,000 kg ÷ 1,500 m² of unique growing areaCoverage: 450 kg from Zero Area, an unknown variety, an unknown variety isn’t linked to a growing area, so it’s left out of kg/m².",
          "Waste2.0%Weighted by kg",
        ],
        "lastShippedUrl": "/api/shipped-yield?fromYear=YEAR&fromWeek=10&toYear=YEAR&toWeek=11",
        "summary": [
          "Variety | Entries | Total kg | Waste % | Avg fw (g) | kg / m² | XL % | L %",
          "Bad Area | 1 | 100 | 0.0% | - | - | 0% | 0%",
          "Cadalora | 3 | 1600 | 3.1% | 138 | 1.6 | 75% | 19%",
          "Ghost | 1 | 50 | 0.0% | 210 | - | 0% | 0%",
          "Mathieu | 1 | 400 | 0.0% | 150 | 0.8 | 0% | 100%",
          "Zero Area | 1 | 300 | 0.0% | 220 | - | 100% | 0%",
          "Average | 7 | 2450 | 2.0% | 190 | 1.3 | 68% | 32%",
        ],
      }
    `);
  });

  it("Bell Peppers, single week 20", async () => {
    const user = await renderPage();
    await choose(user, "Filter mode", "single-week");
    await choose(user, "Week", "20");
    expect(await capture(user)).toMatchInlineSnapshot(`
      {
        "export": {
          "csv": "Variety,Entries,Total kg,Waste %,Avg fw (g),kg / m2,XL %,L %
      Cadalora,1,800,2.5%,180,0.8,50%,0%
      Average,1,800,2.5%,180,0.8,100%,0%
      ",
          "name": "growlink-variety-summary-bell-peppers-YEAR-week-20.csv",
        },
        "harvestVsShipped": [
          "Color | Harvested kg | Shipped Cases | Shipped kg | Remaining kg",
          "Red | 800 | 120 | 600 | 200",
          "Orange | 0 | 0 | 0 | 0",
          "Yellow | 0 | 20 | 100.3 | -100.2",
          "Green | 0 | 0 | 0 | 0",
        ],
        "kpis": [
          "Total kg800 kg1 variety",
          "Entries1Bell Peppers · YEAR · Week 20",
          "Average fruit weight180 gCombined across varieties",
          "kg / m²0.8800 kg ÷ 1,000 m² of unique growing area",
          "Waste2.5%Weighted by kg",
        ],
        "lastShippedUrl": "/api/shipped-yield?fromYear=YEAR&fromWeek=20&toYear=YEAR&toWeek=20",
        "summary": [
          "Variety | Entries | Total kg | Waste % | Avg fw (g) | kg / m² | XL % | L %",
          "Cadalora | 1 | 800 | 2.5% | 180 | 0.8 | 50% | 0%",
          "Average | 1 | 800 | 2.5% | 180 | 0.8 | 100% | 0%",
        ],
      }
    `);
  });

  it("Bell Peppers, last year", async () => {
    const user = await renderPage();
    await choose(user, "Year", String(LAST_YEAR));
    expect(await capture(user)).toMatchInlineSnapshot(`
      {
        "export": {
          "csv": "Variety,Entries,Total kg,Waste %,Avg fw (g),kg / m2,XL %,L %
      Cadalora,1,2000,50.0%,190,2.0,100%,0%
      Average,1,2000,50.0%,190,2.0,100%,0%
      ",
          "name": "growlink-variety-summary-bell-peppers-LAST_YEAR.csv",
        },
        "harvestVsShipped": [
          "Color | Harvested kg | Shipped Cases | Shipped kg | Remaining kg",
          "Red | 2000 | 120 | 600 | 1400",
          "Orange | 0 | 0 | 0 | 0",
          "Yellow | 0 | 20 | 100.3 | -100.2",
          "Green | 0 | 0 | 0 | 0",
        ],
        "kpis": [
          "Total kg2,000 kg1 variety",
          "Entries1Bell Peppers · LAST_YEAR · Full Year",
          "Average fruit weight190 gCombined across varieties",
          "kg / m²2.02,000 kg ÷ 1,000 m² of unique growing area",
          "Waste50.0%Weighted by kg",
        ],
        "lastShippedUrl": "/api/shipped-yield?fromYear=LAST_YEAR&fromWeek=1&toYear=LAST_YEAR",
        "summary": [
          "Variety | Entries | Total kg | Waste % | Avg fw (g) | kg / m² | XL % | L %",
          "Cadalora | 1 | 2000 | 50.0% | 190 | 2.0 | 100% | 0%",
          "Average | 1 | 2000 | 50.0% | 190 | 2.0 | 100% | 0%",
        ],
      }
    `);
  });

  it("Cucumbers, full year: kg and pieces kept apart, optional sizes", async () => {
    const user = await renderPage();
    await choose(user, "Crop", "cucumber");
    expect(await capture(user)).toMatchInlineSnapshot(`
      {
        "export": {
          "csv": "Variety,Unit,Entries,Total kg,Total pieces,Waste %,Avg fw (g),kg / m2,Pieces / m2,Straight %,Not sized %
      Bonbon,kg,2,2000,,5.0%,0,5.0,,50%,50%
      Bonbon,pieces,2,,8000,,,,20.0,50%,50%
      Average,kg,2,2000,,5.0%,-,5.0,,50%,50%
      Average,pieces,2,,8000,,,,20.0,50%,50%
      ",
          "name": "growlink-variety-summary-cucumbers-YEAR.csv",
        },
        "harvestVsShipped": null,
        "kpis": [
          "Total kg2,000 kg1 variety",
          "Entries2Cucumbers · YEAR · Full Year",
          "Average fruit weight-Combined across varieties",
          "kg / m²5.02,000 kg ÷ 400 m² of unique growing area",
          "Waste5.0%Weighted by kg",
          "Total pieces8,000 pcs2 piece counts · counted, not weighed",
          "Pieces / m²20.08,000 pieces ÷ 400 m² of unique growing area",
        ],
        "lastShippedUrl": "/api/shipped-yield?fromYear=YEAR&fromWeek=1&toYear=YEAR",
        "summary": [
          "Variety | Unit | Entries | Total kg | Total pieces | Waste % | Avg fw (g) | kg / m² | Pieces / m² | Straight % | Not sized %",
          "Bonbon | kg | 2 | 2000 |  | 5.0% | 0 | 5.0 |  | 50% | 50%",
          "Bonbon | pieces | 2 |  | 8000 |  |  |  | 20.0 | 50% | 50%",
          "Average | kg | 2 | 2000 |  | 5.0% | - | 5.0 |  | 50% | 50%",
          "Average | pieces | 2 |  | 8000 |  |  |  | 20.0 | 50% | 50%",
        ],
      }
    `);
  });

  it("Cucumbers, single week 12: pieces only", async () => {
    const user = await renderPage();
    await choose(user, "Crop", "cucumber");
    await choose(user, "Filter mode", "single-week");
    await choose(user, "Week", "12");
    expect(await capture(user)).toMatchInlineSnapshot(`
      {
        "export": {
          "csv": "Variety,Unit,Entries,Total kg,Total pieces,Waste %,Avg fw (g),kg / m2,Pieces / m2,Straight %,Not sized %
      Bonbon,pieces,1,,3000,,,,7.5,0%,100%
      Average,pieces,1,,3000,,,,7.5,0%,100%
      ",
          "name": "growlink-variety-summary-cucumbers-YEAR-week-12.csv",
        },
        "harvestVsShipped": null,
        "kpis": [
          "Total pieces3,000 pcs1 piece count · counted, not weighed",
          "Pieces / m²7.53,000 pieces ÷ 400 m² of unique growing area",
        ],
        "lastShippedUrl": "/api/shipped-yield?fromYear=YEAR&fromWeek=12&toYear=YEAR&toWeek=12",
        "summary": [
          "Variety | Unit | Entries | Total kg | Total pieces | Waste % | Avg fw (g) | kg / m² | Pieces / m² | Straight % | Not sized %",
          "Bonbon | pieces | 1 |  | 3000 |  |  |  | 7.5 | 0% | 100%",
          "Average | pieces | 1 |  | 3000 |  |  |  | 7.5 | 0% | 100%",
        ],
      }
    `);
  });

  it("a server without products: one crop, nothing filtered by crop", async () => {
    summaryBody = { sizes: SIZES, rows: [] };
    const user = await renderPage();
    expect(await capture(user)).toMatchInlineSnapshot(`
      {
        "export": {
          "csv": "Variety,Unit,Entries,Total kg,Total pieces,Waste %,Avg fw (g),kg / m2,Pieces / m2,XL %,L %,Straight %
      Bad Area,kg,1,100,,0.0%,-,-,,0%,0%,0%
      Bonbon,kg,2,2000,,5.0%,0,5.0,,0%,0%,50%
      Bonbon,pieces,2,,8000,,,,20.0,0%,0%,50%
      Cadalora,kg,4,2400,,2.9%,152,2.4,,67%,13%,0%
      Ghost,kg,1,50,,0.0%,210,-,,0%,0%,0%
      Mathieu,kg,2,650.5,,1.6%,92,1.3,,0%,61%,0%
      Zero Area,kg,1,300,,0.0%,220,-,,100%,0%,0%
      Average,kg,11,5500.5,,3.3%,187,2.7,,53%,19%,28%
      Average,pieces,2,,8000,,,,20.0,0%,0%,50%
      ",
          "name": "growlink-variety-summary-YEAR.csv",
        },
        "harvestVsShipped": [
          "Color | Harvested kg | Shipped Cases | Shipped kg | Remaining kg",
          "Red | 2400 | 120 | 600 | 1800",
          "Orange | 300 | 0 | 0 | 300",
          "Yellow | 650.5 | 20 | 100.3 | 550.3",
          "Green | 0 | 0 | 0 | 0",
        ],
        "kpis": [
          "Total kg5,500.5 kg6 varieties",
          "Entries11YEAR · Full Year",
          "Average fruit weight187 gCombined across varieties",
          "kg / m²2.75,050.5 kg ÷ 1,900 m² of unique growing areaCoverage: 450 kg from Zero Area, an unknown variety, an unknown variety isn’t linked to a growing area, so it’s left out of kg/m².",
          "Waste3.3%Weighted by kg",
          "Total pieces8,000 pcs2 piece counts · counted, not weighed",
          "Pieces / m²20.08,000 pieces ÷ 400 m² of unique growing area",
        ],
        "lastShippedUrl": "/api/shipped-yield?fromYear=YEAR&fromWeek=1&toYear=YEAR",
        "summary": [
          "Variety | Unit | Entries | Total kg | Total pieces | Waste % | Avg fw (g) | kg / m² | Pieces / m² | XL % | L % | Straight %",
          "Bad Area | kg | 1 | 100 |  | 0.0% | - | - |  | 0% | 0% | 0%",
          "Bonbon | kg | 2 | 2000 |  | 5.0% | 0 | 5.0 |  | 0% | 0% | 50%",
          "Bonbon | pieces | 2 |  | 8000 |  |  |  | 20.0 | 0% | 0% | 50%",
          "Cadalora | kg | 4 | 2400 |  | 2.9% | 152 | 2.4 |  | 67% | 13% | 0%",
          "Ghost | kg | 1 | 50 |  | 0.0% | 210 | - |  | 0% | 0% | 0%",
          "Mathieu | kg | 2 | 650.5 |  | 1.6% | 92 | 1.3 |  | 0% | 61% | 0%",
          "Zero Area | kg | 1 | 300 |  | 0.0% | 220 | - |  | 100% | 0% | 0%",
          "Average | kg | 11 | 5500.5 |  | 3.3% | 187 | 2.7 |  | 53% | 19% | 28%",
          "Average | pieces | 2 |  | 8000 |  |  |  | 20.0 | 0% | 0% | 50%",
        ],
      }
    `);
  });

  it("requests shipped totals once on load and once per period change, never for a crop change", async () => {
    const user = await renderPage();
    expect(yearless(shippedUrls)).toEqual(["/api/shipped-yield?fromYear=YEAR&fromWeek=1&toYear=YEAR"]);
    await choose(user, "Crop", "cucumber");
    await choose(user, "Crop", "bell_pepper");
    expect(shippedUrls).toHaveLength(1);
    await choose(user, "Filter mode", "single-week");
    await choose(user, "Week", "20");
    expect(yearless(shippedUrls.slice(1))).toEqual([
      expect.stringMatching(/^\/api\/shipped-yield\?fromYear=YEAR&fromWeek=\d+&toYear=YEAR&toWeek=\d+$/),
      "/api/shipped-yield?fromYear=YEAR&fromWeek=20&toYear=YEAR&toWeek=20"
    ]);
  });

  it("chart series per crop", async () => {
    const user = await renderPage();
    const peppers = charts();
    await choose(user, "Crop", "cucumber");
    expect(yearless({ peppers, cucumbers: charts() })).toMatchInlineSnapshot(`
      {
        "cucumbers": [
          {
            "lines": [
              "v-bon",
            ],
            "points": [
              {
                "label": "W10 YEAR",
                "sortKey": "YEAR-W10",
                "v-bon": 3,
              },
              {
                "label": "W11 YEAR",
                "sortKey": "YEAR-W11",
                "v-bon": 2,
              },
            ],
          },
          {
            "lines": [
              "v-bon",
            ],
            "points": [
              {
                "label": "W10 YEAR",
                "sortKey": "YEAR-W10",
                "v-bon": 0,
              },
              {
                "label": "W11 YEAR",
                "sortKey": "YEAR-W11",
                "v-bon": 0,
              },
            ],
          },
          {
            "lines": [
              "v-bon",
            ],
            "points": [
              {
                "label": "W10 YEAR",
                "sortKey": "YEAR-W10",
                "v-bon": 12.5,
              },
              {
                "label": "W12 YEAR",
                "sortKey": "YEAR-W12",
                "v-bon": 7.5,
              },
            ],
          },
        ],
        "peppers": [
          {
            "lines": [
              "v-cad",
              "v-mat",
              "v-zero",
              "v-bad",
              "v-ghost",
              "",
            ],
            "points": [
              {
                "label": "W10 LAST_YEAR",
                "sortKey": "2025-W10",
                "v-cad": 2,
              },
              {
                "": 0.999,
                "label": "W10 YEAR",
                "sortKey": "YEAR-W10",
                "v-bad": 0.1,
                "v-cad": 0.1,
                "v-ghost": 0.05,
                "v-mat": 0.4,
              },
              {
                "label": "W11 YEAR",
                "sortKey": "YEAR-W11",
                "v-cad": 0.5,
                "v-zero": 0.3,
              },
              {
                "label": "W12 YEAR",
                "sortKey": "YEAR-W12",
                "v-mat": 0.251,
              },
              {
                "label": "W20 YEAR",
                "sortKey": "YEAR-W20",
                "v-cad": 0.8,
              },
            ],
          },
          {
            "lines": [
              "v-cad",
              "v-mat",
              "v-ghost",
              "",
              "v-zero",
            ],
            "points": [
              {
                "label": "W10 LAST_YEAR",
                "sortKey": "2025-W10",
                "v-cad": 190,
              },
              {
                "": 100,
                "label": "W10 YEAR",
                "sortKey": "YEAR-W10",
                "v-cad": 200.455,
                "v-ghost": 210,
                "v-mat": 150,
              },
              {
                "label": "W11 YEAR",
                "sortKey": "YEAR-W11",
                "v-cad": 0,
                "v-zero": 220,
              },
              {
                "label": "W12 YEAR",
                "sortKey": "YEAR-W12",
                "v-mat": 0,
              },
              {
                "label": "W20 YEAR",
                "sortKey": "YEAR-W20",
                "v-cad": 180,
              },
            ],
          },
        ],
      }
    `);
  });
});
