// In-memory Yield Analytics fixtures shared by the compact Yield page's
// tests: two crops, kg and piece counts, per-crop and optional sizes, waste,
// area footprints and shipped totals, with the awkward values real data has
// (missing / zero / text fruit weights, entries without a product, variety
// ids the variety list doesn't know). Nothing here reaches a server.

export const YEAR = new Date().getFullYear();
export const LAST_YEAR = YEAR - 1;

export const PRODUCTS = [
  { code: "bell_pepper", name: "Bell Peppers", tracksColour: true, tracksSizes: true, status: "active" },
  { code: "cucumber", name: "Cucumbers", tracksColour: false, tracksSizes: false, status: "active" }
];

export const SIZES = [
  { id: "s-xl", name: "XL", sort_order: 1, product_code: "bell_pepper" },
  { id: "s-l", name: "L", sort_order: 2 },
  { id: "c-s", name: "Straight", sort_order: 1, product_code: "cucumber" }
];

export const VARIETIES = [
  { id: "v-cad", name: "Cadalora", area_m2: 1000, color: "red", case_kg: 5 },
  { id: "v-mat", name: "Mathieu", area_m2: 500, color: " Yellow ", case_kg: 5 },
  { id: "v-zero", name: "Zero Area", area_m2: 0, color: "orange", case_kg: 5 },
  { id: "v-bad", name: "Bad Area", area_m2: "abc", color: "green", case_kg: 5 },
  { id: "v-bon", name: "Bonbon", area_m2: 400, color: null, case_kg: 12 }
];

const pepper = (
  id: string,
  variety_id: string,
  variety_name: string,
  week: number,
  total_kg: unknown,
  average_fruit_weight_g: unknown,
  size_kg: Record<string, unknown>,
  extra: Record<string, unknown> = {}
) => ({ id, variety_id, variety_name, product_code: "bell_pepper", year: YEAR, week, total_kg, kg_per_m2: Number(total_kg) / 1000, average_fruit_weight_g, size_kg, ...extra });

export const ENTRIES = [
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
  { id: "c1", variety_id: "v-bon", variety_name: "Bonbon", product_code: "cucumber", year: YEAR, week: 10, total_kg: 1200, kg_per_m2: 3, average_fruit_weight_g: null, size_kg: { "c-s": 1000 } },
  { id: "c2", variety_id: "v-bon", variety_name: "Bonbon", product_code: "cucumber", year: YEAR, week: 11, total_kg: 800, kg_per_m2: 2, average_fruit_weight_g: null, size_kg: {} },
  { id: "p1", variety_id: "v-bon", variety_name: "Bonbon", product_code: "cucumber", unit_code: "pcs", year: YEAR, week: 10, total_kg: 999, kg_per_m2: null, average_fruit_weight_g: null, total_pieces: 5000, size_pieces: { "c-s": 4000 }, pieces_per_m2: 12.5 },
  { id: "p2", variety_id: "v-bon", variety_name: "Bonbon", product_code: "cucumber", unit_code: "pcs", year: YEAR, week: 12, total_kg: null, kg_per_m2: null, average_fruit_weight_g: null, total_pieces: 3000, size_pieces: { "c-s": "x" }, pieces_per_m2: 7.5 }
];

export const WASTE = [
  { id: "w1", variety_id: "v-cad", year: YEAR, week: 10, waste_kg: 50 },
  { id: "w2", variety_id: "v-cad", year: YEAR, week: 20, waste_kg: 20 },
  { id: "w3", variety_id: "v-mat", year: YEAR, week: 12, waste_kg: 10.5 },
  { id: "w4", variety_id: null, year: YEAR, week: 10, waste_kg: 40 },
  { id: "w5", variety_id: "v-cad", year: LAST_YEAR, week: 10, waste_kg: 999 },
  { id: "w6", variety_id: "v-mat", year: YEAR, week: 11, waste_kg: -5 },
  { id: "w7", variety_id: "v-bon", year: YEAR, week: 10, waste_kg: 100 },
  { id: "w8", variety_id: "v-cad", year: YEAR, week: 10, waste_kg: "abc" }
];

export const AREA_FOOTPRINTS = {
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

export const SHIPPED = {
  sync: null,
  weeks: [],
  totals: {
    colors: { red: { kg: 600, cases: 120 }, orange: { kg: 0, cases: 0 }, yellow: { kg: 100.25, cases: 20 }, green: { kg: 0, cases: 0 } },
    mixedCases: 3, shippedCases: 143, measuredCases: 140, unmeasuredCases: 3, attentionCases: 0, kg: 700.25,
    complete: false, nonPepper: [], weekCount: 3, packWeeks: 3, legacyWeeks: 0
  }
};

export type Reply = { status: number; body?: unknown };

/** The Yield Analytics endpoints, as both pages request them. */
export function yieldRoutes(overrides: Record<string, Reply> = {}, summary: unknown = { sizes: SIZES, rows: [], products: PRODUCTS }) {
  return (path: string): Reply => {
    const key = path.startsWith("/api/shipped-yield") ? "/api/shipped-yield" : path;
    if (overrides[key]) return overrides[key];
    switch (key) {
      case "/api/yield-analytics/summary":
        return { status: 200, body: summary };
      case "/api/yield-entries?units=all":
        return { status: 200, body: ENTRIES };
      case "/api/varieties":
        return { status: 200, body: VARIETIES };
      case "/api/waste-imports":
        return { status: 200, body: WASTE };
      case "/api/yield-analytics/area-footprints":
        return { status: 200, body: AREA_FOOTPRINTS };
      case "/api/shipped-yield":
        return { status: 200, body: SHIPPED };
      default:
        throw new Error(`Unexpected request in a Yield test: ${path}`);
    }
  };
}
