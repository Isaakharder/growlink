import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Yield Analytics with Pencil Peppers (migration 0161) next to Bell Peppers
// and Cucumbers: Pencil Peppers is a crop of its own in the Crop selector,
// with its own harvests, sizes, totals and CSV, and none of its kg reaches the
// Bell Pepper or Cucumber figures. Bell Pepper colour reports stay Bell
// Pepper only.
// Yield Analytics for an organization growing Bell Peppers and Cucumbers:
// the Crop selector decides which harvests every figure, chart and export is
// built from, so cucumber kg never lands in a pepper total and the files
// match the screen.
const apiFetch = vi.fn();
vi.mock("../../lib/api", () => ({ apiFetch: (path: string, options?: RequestInit) => apiFetch(path, options) }));

const downloads: Array<{ name: string; blob: Blob }> = [];
vi.mock("../../lib/downloadFile", () => ({
  downloadBlobFile: (blob: Blob, name: string) => downloads.push({ name, blob })
}));

import { YieldAnalyticsPage } from "../YieldAnalyticsPage";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

const YEAR = new Date().getFullYear();
const jsonOk = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

const PRODUCTS = [
  { code: "bell_pepper", name: "Bell Peppers", tracksColour: true, tracksSizes: true, status: "active" },
  { code: "cucumber", name: "Cucumbers", tracksColour: false, tracksSizes: false, status: "active" },
  { code: "pencil_pepper", name: "Pencil Peppers", tracksColour: false, tracksSizes: false, status: "active" }
];
const SIZES = [
  { id: "s1", name: "Large", sort_order: 1, product_code: "bell_pepper" },
  { id: "pp-lo", name: "Long", sort_order: 1, product_code: "pencil_pepper" }
];
const VARIETIES = [
  { id: "v-cad", name: "Cadalora", area_m2: 1000, color: "red", case_kg: 5, product_code: "bell_pepper" },
  { id: "v-bon", name: "Bonbon", area_m2: 400, color: null, case_kg: 12, product_code: "cucumber" },
  { id: "v-snk", name: "Snackers", area_m2: 500, color: null, case_kg: 4, product_code: "pencil_pepper" }
];
const ENTRIES = [
  { id: "e1", variety_id: "v-cad", variety_name: "Cadalora", product_code: "bell_pepper", year: YEAR, week: 30, total_kg: 1000, kg_per_m2: 1, average_fruit_weight_g: 200, size_kg: { s1: 1000 } },
  { id: "e2", variety_id: "v-bon", variety_name: "Bonbon", product_code: "cucumber", year: YEAR, week: 30, total_kg: 1200, kg_per_m2: 3, average_fruit_weight_g: null, size_kg: {} },
  { id: "e3", variety_id: "v-bon", variety_name: "Bonbon", product_code: "cucumber", year: YEAR, week: 31, total_kg: 800, kg_per_m2: 2, average_fruit_weight_g: null, size_kg: {} },
  // Pencil Peppers: one harvest sized with its own "Long", one a total only.
  { id: "e4", variety_id: "v-snk", variety_name: "Snackers", product_code: "pencil_pepper", year: YEAR, week: 30, total_kg: 300, kg_per_m2: 0.6, average_fruit_weight_g: 25, size_kg: { "pp-lo": 300 } },
  { id: "e5", variety_id: "v-snk", variety_name: "Snackers", product_code: "pencil_pepper", year: YEAR, week: 31, total_kg: 200, kg_per_m2: 0.4, average_fruit_weight_g: 25, size_kg: {} }
];
const SUMMARY = { sizes: SIZES, rows: [], products: PRODUCTS };
const colorTotals = Object.fromEntries(["red", "orange", "yellow", "green"].map((c) => [c, { kg: 0, cases: 0 }]));
const SHIPPED = {
  sync: null, weeks: [],
  totals: { colors: colorTotals, mixedCases: 0, shippedCases: 0, measuredCases: 0, unmeasuredCases: 0, attentionCases: 0, kg: 0, complete: true, nonPepper: [], weekCount: 0, packWeeks: 0, legacyWeeks: 0 }
};
// Cadalora: 10 rows × 100 m². Bonbon: 4 rows × 100 m². Snackers: 5 rows × 100 m², each of its own.
const AREA_FOOTPRINTS = {
  rows: [
    ...Array.from({ length: 10 }, (_, i) => ({ key: `g1:${i + 1}`, groupId: "g1", areaM2: 100 })),
    ...Array.from({ length: 4 }, (_, i) => ({ key: `g2:${i + 1}`, groupId: "g2", areaM2: 100 })),
    ...Array.from({ length: 5 }, (_, i) => ({ key: `g3:${i + 1}`, groupId: "g3", areaM2: 100 }))
  ],
  footprints: {
    "v-cad": Array.from({ length: 10 }, (_, i) => `g1:${i + 1}`),
    "v-bon": Array.from({ length: 4 }, (_, i) => `g2:${i + 1}`),
    "v-snk": Array.from({ length: 5 }, (_, i) => `g3:${i + 1}`)
  },
  linksAvailable: true
};

let summary: unknown = SUMMARY;

function route(path: string) {
  if (path === "/api/yield-analytics/summary") return jsonOk(summary);
  if (path === "/api/yield-entries?units=all") return jsonOk(ENTRIES);
  if (path.startsWith("/api/shipped-yield")) return jsonOk(SHIPPED);
  if (path === "/api/varieties") return jsonOk(VARIETIES);
  if (path === "/api/waste-imports") return jsonOk([]);
  if (path === "/api/yield-analytics/area-footprints") return jsonOk(AREA_FOOTPRINTS);
  return jsonOk([]);
}

beforeEach(() => {
  summary = SUMMARY;
  downloads.length = 0;
  apiFetch.mockImplementation((path: string) => Promise.resolve().then(() => route(path)));
});
afterEach(() => vi.clearAllMocks());

const metric = (label: string) =>
  within(screen.getByRole("region", { name: "Summary metrics" })).getByText(label).closest(".ya-kpi") as HTMLElement;
const summaryTable = () => within(screen.getByRole("region", { name: "Variety Summary" })).getByRole("table");

async function renderLoaded() {
  const user = userEvent.setup();
  render(<YieldAnalyticsPage />);
  await screen.findByRole("region", { name: "Summary metrics" });
  return user;
}

async function exportCsv(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Export" }));
  await user.click(screen.getByRole("button", { name: "Export CSV" }));
  await user.click(await screen.findByRole("button", { name: "Download CSV" }));
  const file = downloads[downloads.length - 1];
  return { name: file.name, text: await file.blob.text() };
}

// 300 of Snackers' 500 kg was sized Long; the 200 kg total-only harvest is "Not sized". 500 kg ÷ 500 m².
const PENCIL_CSV = [
  "Variety,Entries,Total kg,Waste %,Avg fw (g),kg / m2,Long %,Not sized %",
  "Snackers,2,500,0.0%,25,1.0,60%,40%",
  "Average,2,500,0.0%,25,1.0,60%,40%"
];

describe("Yield Analytics — Pencil Peppers", () => {
  it("is a separate crop in the selector; Bell Peppers stays the default with only its own kg", async () => {
    await renderLoaded();
    const crop = screen.getByRole("combobox", { name: "Crop" });
    expect(crop).toHaveValue("bell_pepper");
    expect(within(crop).getAllByRole("option").map((o) => o.textContent)).toEqual(["Bell Peppers", "Cucumbers", "Pencil Peppers"]);
    expect(metric("Total kg")).toHaveTextContent("1,000 kg");
    expect(within(summaryTable()).getAllByRole("rowheader").map((r) => r.textContent)).toEqual(["Cadalora", "Average"]);
    expect(within(summaryTable()).queryByRole("columnheader", { name: "Long %" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Harvest vs Shipped" })).toBeInTheDocument();
  });

  it("Pencil Peppers shows only its own harvests, area and sizes, with no colour report", async () => {
    const user = await renderLoaded();
    await user.selectOptions(screen.getByRole("combobox", { name: "Crop" }), "pencil_pepper");

    expect(metric("Total kg")).toHaveTextContent("500 kg");
    expect(metric("Entries")).toHaveTextContent("2");
    expect(metric("Entries")).toHaveTextContent(`Pencil Peppers · ${YEAR} · Full Year`);
    // 500 kg over Snackers' own 500 m².
    expect(metric("kg / m²")).toHaveTextContent("500 kg ÷ 500 m² of unique growing area");
    expect(within(summaryTable()).getAllByRole("rowheader").map((r) => r.textContent)).toEqual(["Snackers", "Average"]);
    // Its own size, never the Bell Pepper "Large".
    expect(within(summaryTable()).getByRole("columnheader", { name: "Long %" })).toBeInTheDocument();
    expect(within(summaryTable()).queryByRole("columnheader", { name: "Large %" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Harvest vs Shipped" })).not.toBeInTheDocument();
  });

  it("Cucumbers is unchanged by Pencil Peppers", async () => {
    const user = await renderLoaded();
    await user.selectOptions(screen.getByRole("combobox", { name: "Crop" }), "cucumber");
    expect(metric("Total kg")).toHaveTextContent("2,000 kg");
    expect(within(summaryTable()).getAllByRole("rowheader").map((r) => r.textContent)).toEqual(["Bonbon", "Average"]);
  });

  it("exports: a Pencil Peppers CSV of its own, and the Bell Pepper CSV is exactly as before", async () => {
    const user = await renderLoaded();

    const pepper = await exportCsv(user);
    expect(pepper.name).toBe(`growlink-variety-summary-bell-peppers-${YEAR}.csv`);
    expect(pepper.text.trim().split("\n")).toEqual([
      "Variety,Entries,Total kg,Waste %,Avg fw (g),kg / m2,Large %",
      "Cadalora,1,1000,0.0%,200,1.0,100%",
      "Average,1,1000,0.0%,200,1.0,100%"
    ]);

    await user.selectOptions(screen.getByRole("combobox", { name: "Crop" }), "pencil_pepper");
    const pencil = await exportCsv(user);
    expect(pencil.name).toBe(`growlink-variety-summary-pencil-peppers-${YEAR}.csv`);
    expect(pencil.text.trim().split("\n")).toEqual(PENCIL_CSV);
  });
});
