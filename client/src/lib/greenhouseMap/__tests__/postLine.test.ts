import { describe, expect, it } from "vitest";
import { planPostLine, type PostLineInput } from "../postLine";
import type { MapRow } from "../types";

const h = (row_number: number, y_ft: number, x_ft = 0, length_ft = 200): MapRow => ({ row_number, x_ft, y_ft, width_ft: 5, length_ft, orientation: "horizontal" });
const v = (row_number: number, x_ft: number, y_ft = 0, length_ft = 100): MapRow => ({ row_number, x_ft, y_ft, width_ft: 5, length_ft, orientation: "vertical" });
const plan = (rows: MapRow[], input: Partial<PostLineInput>) =>
  planPostLine({ rows }, { rowA: 20, rowB: 22, direction: "west_to_east", count: 16, spacing: 12, offset: 6, ...input });
const ok = (p: ReturnType<typeof planPostLine>) => {
  if (!p.ok) throw new Error(p.error);
  return p;
};

describe("planPostLine: horizontal rows", () => {
  // Row 20 at y 0-5, row 22 at y 8-13: the walkway between them is y 5-8, centre 6.5.
  const rows = [h(20, 0), h(22, 8), h(24, 16)];

  it("West → East: 16 posts 12 ft apart from 6 ft in, centred between the rows", () => {
    const p = ok(plan(rows, {}));
    expect(p.posts).toHaveLength(16);
    expect(p.posts[0]).toEqual({ x_ft: 6, y_ft: 6.5 });
    expect(p.posts[15]).toEqual({ x_ft: 186, y_ft: 6.5 });
    expect(p.posts.map((t) => t.x_ft)).toEqual(Array.from({ length: 16 }, (_, i) => 6 + i * 12));
    expect(p).toMatchObject({ available: 200, needed: 186, section: { from: 0, to: 200 }, crosses: [] });
  });

  it("East → West starts from the east end of the shared section", () => {
    const p = ok(plan(rows, { direction: "east_to_west" }));
    expect(p.posts[0]).toEqual({ x_ft: 194, y_ft: 6.5 });
    expect(p.posts[15]).toEqual({ x_ft: 14, y_ft: 6.5 });
  });

  it("measures the offset from the section where both rows overlap, and the row order doesn't matter", () => {
    const partial = [h(20, 0, 0, 200), h(22, 8, 20, 160)]; // overlap x 20-180
    const p = ok(plan(partial, { rowA: 22, rowB: 20, count: 3, offset: 0 }));
    expect(p.posts.map((t) => t.x_ft)).toEqual([20, 32, 44]);
    expect(p.section).toEqual({ from: 20, to: 180 });
    expect(ok(plan(partial, { count: 3, offset: 0, direction: "east_to_west" })).posts.map((t) => t.x_ft)).toEqual([180, 168, 156]);
  });

  it("keeps the entered spacing exact from a fractional start (nothing is snapped)", () => {
    const p = ok(plan([h(20, 0, 1.61), h(22, 8, 1.61)], { spacing: 12.3, offset: 0.7, count: 10 }));
    const xs = p.posts.map((t) => t.x_ft);
    for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeCloseTo(12.3, 6);
    expect(xs[0]).toBeCloseTo(2.31, 6);
  });

  it("a line that won't fit is refused with the space available, never shortened", () => {
    const p = plan([h(20, 0, 0, 200), h(22, 8, 20, 160)], {}); // 160 ft shared
    expect(p.ok).toBe(false);
    if (p.ok) return;
    expect(p.available).toBe(160);
    expect(p.error).toBe(
      "Won't fit: 16 posts 12 ft apart, starting 6 ft from the west end, need 186 ft, but rows 20 and 22 overlap for only 160 ft east-west. At most 13 posts fit at this spacing and offset."
    );
    // Exactly filling the space is fine.
    expect(ok(plan([h(20, 0, 0, 186), h(22, 8, 0, 186)], { offset: 6, count: 16 })).posts.at(-1)!.x_ft).toBe(186);
    expect(plan([h(20, 0), h(22, 8)], { offset: 250, count: 2 })).toMatchObject({ ok: false, error: expect.stringMatching(/start offset alone is longer/) });
  });

  it("notes a row the line would cross", () => {
    const p = ok(plan([h(20, 0), h(21, 4, 0, 200), h(22, 8)], { count: 2 }));
    expect(p.crosses).toEqual([21]);
  });
});

describe("planPostLine: vertical rows", () => {
  // Row 20 at x 0-5, row 22 at x 9-14: centre 7. Rows run y 0-100.
  const rows = [v(20, 0), v(22, 9)];
  it("North → South and South → North", () => {
    const ns = ok(plan(rows, { direction: "north_to_south", count: 8, offset: 10 }));
    expect(ns.posts.map((t) => [t.x_ft, t.y_ft])).toEqual([10, 22, 34, 46, 58, 70, 82, 94].map((y) => [7, y]));
    const sn = ok(plan(rows, { direction: "south_to_north", count: 8, offset: 10 }));
    expect(sn.posts.map((t) => t.y_ft)).toEqual([90, 78, 66, 54, 42, 30, 18, 6]);
  });
  it("won't fit: says how much north-south space there is", () => {
    const p = plan(rows, { direction: "north_to_south", count: 9, offset: 10 });
    expect(p).toMatchObject({ ok: false, available: 100 });
    expect(!p.ok && p.error).toMatch(/need 106 ft, but rows 20 and 22 overlap for only 100 ft north-south\. At most 8 posts fit/);
  });
  it("only offers North/South directions for vertical rows", () => {
    expect(plan(rows, { direction: "west_to_east" })).toMatchObject({ ok: false, orientation: "vertical", error: "Choose North → South or South → North for vertical rows." });
  });
});

describe("planPostLine: refusals", () => {
  it("rows must be two different mapped rows, running the same way, with space between them", () => {
    expect(plan([h(20, 0)], {})).toMatchObject({ ok: false, error: "Row 22 isn't on the map in this phase." });
    expect(plan([h(20, 0), h(22, 8)], { rowB: 20 })).toMatchObject({ ok: false, error: "Choose two different rows." });
    expect(plan([h(20, 0), v(22, 9)], {})).toMatchObject({ ok: false, error: expect.stringMatching(/different directions/) });
    expect(plan([h(20, 0), h(22, 3)], {})).toMatchObject({ ok: false, error: expect.stringMatching(/overlap each other/) });
    expect(plan([h(20, 0, 0, 50), h(22, 8, 60, 50)], {})).toMatchObject({ ok: false, error: expect.stringMatching(/don't overlap east-west/) });
    expect(plan([h(20, 0), h(22, 8)], { count: 0 })).toMatchObject({ ok: false });
    expect(plan([h(20, 0), h(22, 8)], { spacing: 0 })).toMatchObject({ ok: false, error: "Spacing must be greater than 0 ft." });
    expect(plan([h(20, 0), h(22, 8)], { offset: -1 })).toMatchObject({ ok: false });
  });
});
