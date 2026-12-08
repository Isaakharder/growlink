import { describe, expect, it } from "vitest";
import { areaSummary, areaText, assignmentRows, buildBoard, phaseSummaryText, buildPlantingBoard, compressRows, selectionTotals, statusOn, type PlantingsData } from "../plantingCards";
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

const P1 = "g1";
const P2 = "g2";
const row = (group_id: string, row_number: number, over: Partial<PlantingsData["rows"][number]> = {}) => ({
  group_id,
  row_number,
  slab_count: 106,
  plants_per_slab: 3,
  stems_per_plant: 2,
  area_m2: 100,
  ...over
});
const variety = (id: string, name: string, planting_date: string | null, pull_out_date: string | null = null) => ({
  id,
  name,
  color: "red",
  status: "active",
  product_code: "bell_pepper",
  planting_date,
  pull_out_date
});
const assign = (variety_id: string, group_id: string, start_row: number, end_row: number, assignment_pattern: "all" | "every_other" = "all") => ({
  id: `${variety_id}-${group_id}-${start_row}`,
  group_id,
  variety_id,
  start_row,
  end_row,
  assignment_pattern
});

function data(over: Partial<PlantingsData> = {}): PlantingsData {
  return {
    today: "2026-11-13",
    timeZone: "America/Toronto",
    groups: [
      { id: P1, type: "phase", name: "Phase 1", status: "active" },
      { id: P2, type: "phase", name: "Phase 2", status: "active" }
    ],
    rows: [...Array.from({ length: 10 }, (_, i) => row(P1, i + 1)), ...Array.from({ length: 6 }, (_, i) => row(P2, i + 1, { slab_count: 90, plants_per_slab: 4, stems_per_plant: 1 }))],
    assignments: [],
    varieties: [],
    products: [{ code: "bell_pepper", name: "Bell Peppers", status: "active" }],
    ...over
  };
}

describe("statusOn: the organization's local date decides", () => {
  it("is Active from the planting date through the pull-out date, Past the day after, Upcoming before", () => {
    expect(statusOn("2026-11-13", "2026-11-13", null)).toBe("active");
    expect(statusOn("2026-11-13", "2026-11-14", null)).toBe("upcoming");
    expect(statusOn("2026-11-13", "2025-12-15", "2026-11-13")).toBe("active");
    expect(statusOn("2026-11-14", "2025-12-15", "2026-11-13")).toBe("past");
    expect(statusOn("2026-11-13", null, null)).toBe("active");
  });
});

describe("rows", () => {
  it("expands every-other assignments from the start row, and compresses row lists", () => {
    expect(assignmentRows({ start_row: 3, end_row: 9, assignment_pattern: "every_other" })).toEqual([3, 5, 7, 9]);
    expect(compressRows([5, 1, 2, 3, 7, 3])).toBe("1–3, 5, 7");
  });
});

describe("buildPlantingBoard", () => {
  it("sorts cards into Active, Upcoming and Past and totals rows, m², plants and heads", () => {
    const board = buildPlantingBoard(
      data({
        varieties: [variety("cad", "Cadalora", "2025-12-15", "2026-11-20"), variety("sun", "Sunny", "2026-12-10"), variety("old", "Old", "2024-12-01", "2025-11-01")],
        assignments: [assign("cad", P1, 1, 4), assign("sun", P1, 1, 4), assign("old", P1, 5, 6)]
      })
    );
    expect(board.active.map((c) => c.varietyName)).toEqual(["Cadalora"]);
    expect(board.upcoming.map((c) => c.varietyName)).toEqual(["Sunny"]);
    expect(board.past.map((c) => c.varietyName)).toEqual(["Old"]);
    const cad = board.active[0];
    expect(cad.cropName).toBe("Bell Peppers");
    expect(cad.rowCount).toBe(4);
    expect(cad.m2).toEqual({ value: 400, missingRows: 0 });
    expect(cad.plants).toEqual({ value: 4 * 318, missingRows: 0 });
    expect(cad.heads).toEqual({ value: 4 * 636, missingRows: 0 });
    // Next year's crop on the same rows is Upcoming, not a clash with today's.
    expect(cad.issues).toEqual([]);
  });

  it("splits a planting across phases, with counts per phase", () => {
    const [card] = buildPlantingBoard(
      data({ varieties: [variety("cad", "Cadalora", "2025-12-15")], assignments: [assign("cad", P2, 1, 2), assign("cad", P1, 1, 9, "every_other")] })
    ).active;
    expect(card.phases.map((p) => [p.groupName, p.rowsLabel, p.m2.value, p.plants.value, p.heads.value])).toEqual([
      ["Phase 1", "1, 3, 5, 7, 9", 500, 5 * 318, 5 * 636],
      ["Phase 2", "1–2", 200, 2 * 360, 2 * 360]
    ]);
    expect(card.rowCount).toBe(7);
    expect(card.plants.value).toBe(5 * 318 + 2 * 360);
  });

  it("flags missing inputs instead of counting them as zero", () => {
    const rows = data().rows.map((r) =>
      r.group_id === P1 && r.row_number === 2 ? { ...r, area_m2: null } : r.group_id === P1 && r.row_number === 3 ? { ...r, slab_count: 0 } : r
    );
    const [card] = buildPlantingBoard(
      data({ rows, varieties: [variety("cad", "Cadalora", null)], assignments: [assign("cad", P1, 1, 3), assign("cad", P1, 11, 12)] })
    ).active;
    // rows 1-3 exist; 11-12 aren't in Greenhouse Setup
    expect(card.m2).toEqual({ value: 200, missingRows: 3 });
    expect(card.plants).toEqual({ value: 2 * 318, missingRows: 3 });
    expect(card.heads).toEqual({ value: 2 * 636, missingRows: 3 });
    expect(card.issues).toEqual([
      "No planting date. Set one on this planting.",
      "Phase 1: 2 rows not in Greenhouse Setup (11–12).",
      "1 row without a width or length: m² is incomplete.",
      "1 row without slabs or plants per slab: plants and heads are incomplete."
    ]);
  });

  it("flags a row assigned to two varieties that are both in the ground today, and counts a repeated row once", () => {
    const board = buildPlantingBoard(
      data({
        varieties: [variety("cad", "Cadalora", "2025-12-15"), variety("sun", "Sunny", "2025-12-20")],
        assignments: [assign("cad", P1, 1, 5), assign("cad", P1, 4, 6), assign("sun", P1, 5, 8)]
      })
    );
    const cad = board.active.find((c) => c.varietyName === "Cadalora")!;
    expect(cad.rowCount).toBe(6);
    expect(cad.issues).toEqual(["Phase 1 rows 5–6 are also assigned to Sunny today."]);
  });
});

describe("partial pull-out on cards", () => {
  it("lists rows pulled out early, and a row ended before today doesn't clash with today's planting", async () => {
    const { buildBoard } = await import("../plantingCards");
    const base = data({ varieties: [variety("cad", "Cadalora", null), variety("sun", "Sunny", null)] });
    const board = buildBoard(base, [
      {
        id: "a",
        variety_id: "cad",
        planting_date: "2025-12-15",
        pull_out_date: null,
        rows: [
          { group_id: P1, row_number: 1, pull_out_date: "2026-10-01" },
          { group_id: P1, row_number: 2, pull_out_date: "2026-10-01" },
          { group_id: P2, row_number: 1, pull_out_date: "2026-11-01" },
          { group_id: P1, row_number: 3, pull_out_date: null }
        ]
      },
      // Sunny went onto row 1 after Cadalora's row 1 was pulled out.
      { id: "b", variety_id: "sun", planting_date: "2026-10-15", pull_out_date: null, rows: [{ group_id: P1, row_number: 1 }] }
    ]);
    const cad = board.active.find((c) => c.varietyName === "Cadalora")!;
    expect(cad.endedEarly).toEqual([
      { date: "2026-10-01", rows: "Phase 1 rows 1–2" },
      { date: "2026-11-01", rows: "Phase 2 row 1" }
    ]);
    expect(cad.rowCount).toBe(4);
    expect([...cad.issues, ...board.active.find((c) => c.varietyName === "Sunny")!.issues].some((i) => i.includes("also assigned"))).toBe(false);
  });
});

describe("measured row sizes (Setup → Map)", () => {
  it("a card uses the size in effect on its planting date; plants and heads stay from the row's inputs; rows not built yet are flagged", async () => {
    const { buildBoard, rowAreaOn } = await import("../plantingCards");
    const r1 = {
      ...row(P1, 1),
      measurements: [
        { effective_from: null, width_m: 1.6, length_m: 91.44, area_m2: 1.6 * 91.44 },
        { effective_from: "2026-12-08", width_m: 1.6, length_m: 100.58, area_m2: 1.6 * 100.58 }
      ]
    };
    const r2 = { ...row(P1, 2), available_from: "2026-12-01", measurements: [{ effective_from: "2026-12-01", width_m: 1.6, length_m: 50, area_m2: 80 }] };
    expect(rowAreaOn(r1, "2026-11-13").area).toBeCloseTo(146.304, 6);
    expect(rowAreaOn(r1, "2026-12-08").area).toBeCloseTo(160.928, 6);
    expect(rowAreaOn(r2, "2026-11-13")).toEqual({ area: null, notYet: true });

    const base = data({ rows: [r1, r2], varieties: [variety("cad", "Cadalora", null), variety("c27", "Cadalora 2027", null)] });
    const board = buildBoard(base, [
      { id: "now", variety_id: "cad", planting_date: "2025-12-15", pull_out_date: "2026-11-27", rows: [{ group_id: P1, row_number: 1 }, { group_id: P1, row_number: 2 }] },
      { id: "next", variety_id: "c27", planting_date: "2026-12-08", pull_out_date: null, rows: [{ group_id: P1, row_number: 1 }, { group_id: P1, row_number: 2 }] }
    ]);
    const now = board.active[0];
    expect(now.m2.value).toBeCloseTo(146.304, 6);
    expect(now.m2.missingRows).toBe(1);
    expect(now.plants.value).toBe(2 * 318);
    expect(now.issues).toContain("Phase 1: 1 row not in the greenhouse yet on the planting date (2).");
    const next = board.upcoming[0];
    expect(next.m2.value).toBeCloseTo(160.928 + 80, 6);
    expect(next.plants.value).toBe(2 * 318);
    expect(next.issues).toEqual([]);
  });
});

describe("planting area: shown only as far as it's known, from the sizes in effect on the planting date", () => {
  // Phase 1 rows 1-2 measured 100 m² since the beginning and 112 m² from 2027-06-01;
  // rows 3-4 have no size at all; rows 5-6 measured 100 m².
  const measured = (from: string | null, area: number) => ({ effective_from: from, width_m: 1.6, length_m: area / 1.6, area_m2: area });
  const greenhouse = data({
    rows: [
      row(P1, 1, { measurements: [measured(null, 100), measured("2027-06-01", 112)] }),
      row(P1, 2, { measurements: [measured(null, 100), measured("2027-06-01", 112)] }),
      row(P1, 3, { area_m2: null }),
      row(P1, 4, { area_m2: null }),
      row(P1, 5, { measurements: [measured(null, 100)] }),
      row(P1, 6, { measurements: [measured(null, 100)] })
    ],
    varieties: [variety("pie", "Pietro", null)]
  });
  const card = (rowNumbers: number[], planting_date = "2027-01-25") => {
    const board = buildBoard(greenhouse, [{ id: "p", variety_id: "pie", planting_date, pull_out_date: "2027-12-18", rows: rowNumbers.map((n) => ({ group_id: P1, row_number: n })) }]);
    const c = [...board.active, ...board.upcoming, ...board.past][0];
    return { c, text: areaText(areaSummary(c.m2, c.rowCount)) };
  };

  it("no rows linked: says so instead of 0 m²", () => {
    const { c, text } = card([]);
    expect(areaSummary(c.m2, c.rowCount)).toEqual({ kind: "none" });
    expect(text).toEqual({ figure: "No rows linked", note: null });
  });

  it("no linked row measured: Area unavailable, with the missing-row count", () => {
    const { c, text } = card([3, 4]);
    expect(areaSummary(c.m2, c.rowCount)).toEqual({ kind: "unavailable", rows: 2, missingRows: 2 });
    expect(text).toEqual({ figure: "Area unavailable", note: "2 rows missing measurements" });
  });

  it("some measured: the measured subtotal, and how many linked rows are missing measurements", () => {
    const { c, text } = card([1, 2, 3]);
    expect(areaSummary(c.m2, c.rowCount)).toEqual({ kind: "partial", m2: 200, rows: 3, missingRows: 1 });
    expect(text).toEqual({ figure: "200 m² measured", note: "1 of 3 linked rows missing measurements" });
  });

  it("all measured: the total", () => {
    const { c, text } = card([1, 2, 5, 6]);
    expect(areaSummary(c.m2, c.rowCount)).toEqual({ kind: "complete", m2: 400, rows: 4 });
    expect(text).toEqual({ figure: "400 m²", note: null });
  });

  it("uses the size in effect on the planting date: a later resize changes only later plantings", () => {
    expect(card([1, 2], "2027-01-25").text.figure).toBe("200 m²");
    expect(card([1, 2], "2027-07-01").text.figure).toBe("224 m²");
  });

  it("a row not in the greenhouse yet on the planting date counts as missing", () => {
    const later = data({ rows: [row(P1, 1, { measurements: [measured("2028-01-01", 100)] }), row(P1, 2, { measurements: [measured(null, 100)] })], varieties: [variety("pie", "Pietro", null)] });
    const board = buildBoard(later, [{ id: "p", variety_id: "pie", planting_date: "2027-01-25", pull_out_date: null, rows: [{ group_id: P1, row_number: 1 }, { group_id: P1, row_number: 2 }] }]);
    const c = board.upcoming[0] ?? board.active[0];
    expect(areaText(areaSummary(c.m2, c.rowCount))).toEqual({ figure: "100 m² measured", note: "1 of 2 linked rows missing measurements" });
  });
});

describe("card phase lines and the Incomplete count (display only)", () => {
  it("counts the linked rows and shows the lowest and highest row; never works the count out from the span", () => {
    expect(phaseSummaryText({ groupName: "Phase 1", rowNumbers: [218, 220, 222, 224, 226, 228, 230] })).toBe("Phase 1 · 7 linked rows · spanning 218–230");
    expect(phaseSummaryText({ groupName: "Phase 3", rowNumbers: [772, 701, 735] })).toBe("Phase 3 · 3 linked rows · spanning 701–772");
    expect(phaseSummaryText({ groupName: "Phase 4", rowNumbers: [853] })).toBe("Phase 4 · 1 linked row · row 853");
  });

  it("missingInputRows counts each linked row missing any input once; the totals are unchanged", () => {
    const greenhouse = data({
      rows: [
        row(P1, 1),
        row(P1, 2, { area_m2: null }), // no size
        row(P1, 3, { slab_count: 0 }), // no slabs
        row(P1, 4, { area_m2: null, slab_count: 0 }) // both: still one row
      ],
      varieties: [variety("lev", "Levente", null)]
    });
    const board = buildBoard(greenhouse, [{ id: "p", variety_id: "lev", planting_date: "2025-01-10", pull_out_date: "2025-11-30", rows: [1, 2, 3, 4, 9].map((n) => ({ group_id: P1, row_number: n })) }]);
    const c = board.past[0];
    expect(c.missingInputRows).toBe(4); // rows 2, 3, 4 and row 9 (not in Setup)
    expect(c.m2).toEqual({ value: 200, missingRows: 3 });
    expect(c.plants).toEqual({ value: 636, missingRows: 3 });
  });
});

describe("walkway / non-growing rows (Greenhouse Setup)", () => {
  // First Light Phase 1: rows 79 and 81 are walkways (no slabs, 94.22 m² measured), row 83 a real half-row.
  const firstLight = (walkways: boolean) =>
    data({
      rows: [
        ...[77, 78, 80, 82, 84].map((n) => row(P1, n, { area_m2: 94.22 })),
        row(P1, 79, { slab_count: 0, area_m2: 94.22, ...(walkways ? { non_growing: true } : {}) }),
        row(P1, 81, { slab_count: 0, area_m2: 94.22, ...(walkways ? { non_growing: true } : {}) }),
        row(P1, 83, { slab_count: 53, area_m2: 47.11 })
      ],
      varieties: [variety("mat", "Mathieu", null), variety("lev", "Levente", null)]
    });
  const linked = range(77, 84).map((n) => ({ group_id: P1, row_number: n }));
  const plantings = [
    { id: "m", variety_id: "mat", planting_date: "2026-01-26", pull_out_date: "2026-12-15", rows: linked },
    { id: "l", variety_id: "lev", planting_date: "2027-01-25", pull_out_date: null, rows: linked }
  ];
  const cardsOf = (d: PlantingsData) => [...Object.values(buildBoard(d, plantings)).flat()];

  it("before marking: the walkways add their m² and are flagged as missing slabs on both plantings", () => {
    for (const card of cardsOf(firstLight(false))) {
      expect(card.rowCount).toBe(8);
      expect(card.m2.value).toBeCloseTo(7 * 94.22 + 47.11, 2);
      expect(card.plants.value).toBe(5 * 318 + 159);
      expect(card.missingInputRows).toBe(2);
    }
  });

  it("marked as walkways: still linked but left out of rows, m², plants, heads and warnings; the half-row counts", () => {
    for (const card of cardsOf(firstLight(true))) {
      expect(card.rowCount).toBe(6);
      expect(card.phases[0].rowNumbers).toEqual([77, 78, 80, 82, 83, 84]);
      expect(card.phases[0].rowsNonGrowing).toEqual([79, 81]);
      expect(card.m2).toEqual({ value: expect.closeTo(5 * 94.22 + 47.11, 2), missingRows: 0 });
      expect(card.plants).toEqual({ value: 5 * 318 + 159, missingRows: 0 });
      expect(card.heads).toEqual({ value: 2 * (5 * 318 + 159), missingRows: 0 });
      expect(card.missingInputRows).toBe(0);
      expect(card.issues).toEqual(["Phase 1 rows 79, 81: walkways in Greenhouse Setup, still linked. Not counted; leave them out in Link rows."]);
    }
  });

  it("a zero-slab row that isn't marked still warns: nothing is inferred from the slab count", () => {
    const d = firstLight(true);
    d.rows.push(row(P1, 85, { slab_count: 0 }));
    const [card] = Object.values(buildBoard(d, [{ ...plantings[0], rows: [...linked, { group_id: P1, row_number: 85 }] }])).flat();
    expect(card.missingInputRows).toBe(1);
    expect(card.plants.missingRows).toBe(1);
  });

  it("selectionTotals lists selected walkways apart and counts only growing rows", () => {
    const t = selectionTotals(firstLight(true), linked, "2027-01-25");
    expect(t.rows).toBe(6);
    expect(t.nonGrowing).toEqual([{ group_id: P1, row_number: 79 }, { group_id: P1, row_number: 81 }]);
    expect(t.plants).toEqual({ value: 5 * 318 + 159, missingRows: 0 });
  });
});
