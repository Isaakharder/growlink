// Place post line (Setup → Map → Map Builder): a straight line of posts
// centred between two mapped rows of one phase.
//
// All positions are phase-relative feet in compass terms (x eastward from the
// phase's west edge, y southward from its north edge), the same as rows and
// posts are stored, so the result never depends on how the map is rotated on
// screen.
//
// Horizontal rows run west-east: the line runs west-east, centred between
// the two rows' facing edges (north/south). Vertical rows run north-south:
// the line runs north-south, centred between their facing west/east edges.
// It is laid out along the section where both rows overlap, starting
// `offset` ft from the chosen end, with exactly `spacing` ft between posts.
// Nothing is snapped and nothing is shortened: a line that doesn't fit is
// refused with the space that is available.
import { rowExtent, type MapPhase, type MapRow } from "./types";

export type LineDirection = "west_to_east" | "east_to_west" | "north_to_south" | "south_to_north";

export const DIRECTIONS: Record<MapRow["orientation"], Array<{ value: LineDirection; label: string }>> = {
  horizontal: [
    { value: "west_to_east", label: "West → East" },
    { value: "east_to_west", label: "East → West" }
  ],
  vertical: [
    { value: "north_to_south", label: "North → South" },
    { value: "south_to_north", label: "South → North" }
  ]
};

export type PostLineInput = {
  rowA: number;
  rowB: number;
  direction: LineDirection;
  count: number;
  spacing: number;
  offset: number;
};

export type PostLinePlan =
  | {
      ok: true;
      orientation: MapRow["orientation"];
      posts: Array<{ x_ft: number; y_ft: number }>;
      /** Length of the section where both rows overlap, and where it starts and ends along the line's axis. */
      available: number;
      section: { from: number; to: number };
      /** Distance used from the chosen end: offset + (count - 1) × spacing. */
      needed: number;
      /** Rows other than A and B that the line would cross (a note, not a refusal). */
      crosses: number[];
    }
  | { ok: false; error: string; orientation?: MapRow["orientation"]; available?: number };

const EPS = 1e-6;
const clean = (v: number) => Math.round(v * 1e6) / 1e6;
const ft = (v: number) => `${Number(v.toFixed(2))} ft`;

export function planPostLine(phase: Pick<MapPhase, "rows">, input: PostLineInput): PostLinePlan {
  const { rowA, rowB, count, spacing, offset, direction } = input;
  if (!Number.isInteger(rowA) || !Number.isInteger(rowB)) return { ok: false, error: "Choose two rows." };
  if (rowA === rowB) return { ok: false, error: "Choose two different rows." };
  const a = phase.rows.find((r) => r.row_number === rowA);
  const b = phase.rows.find((r) => r.row_number === rowB);
  const missing = [a ? null : rowA, b ? null : rowB].filter((n) => n !== null);
  if (missing.length) return { ok: false, error: `Row${missing.length === 1 ? "" : "s"} ${missing.join(" and ")} ${missing.length === 1 ? "isn't" : "aren't"} on the map in this phase.` };
  if (a!.orientation !== b!.orientation) return { ok: false, error: `Rows ${rowA} and ${rowB} run in different directions; choose two rows that run the same way.` };
  const orientation = a!.orientation;
  if (!DIRECTIONS[orientation].some((d) => d.value === direction)) {
    return { ok: false, orientation, error: `Choose ${DIRECTIONS[orientation].map((d) => d.label).join(" or ")} for ${orientation} rows.` };
  }

  // Along = the rows' length axis; across = the axis the rows are stacked on.
  const box = (r: MapRow) => {
    const e = rowExtent(r);
    return orientation === "horizontal"
      ? { along0: r.x_ft, along1: r.x_ft + e.width, across0: r.y_ft, across1: r.y_ft + e.height }
      : { along0: r.y_ft, along1: r.y_ft + e.height, across0: r.x_ft, across1: r.x_ft + e.width };
  };
  const [first, second] = [box(a!), box(b!)].sort((p, q) => p.across0 - q.across0);
  if (second.across0 < first.across1 - EPS) return { ok: false, orientation, error: `Rows ${rowA} and ${rowB} overlap each other, so there's no space between them.` };
  const across = (first.across1 + second.across0) / 2;
  const from = Math.max(first.along0, second.along0);
  const to = Math.min(first.along1, second.along1);
  const available = clean(to - from);
  const axisWord = orientation === "horizontal" ? "east-west" : "north-south";
  if (available <= EPS) return { ok: false, orientation, available: 0, error: `Rows ${rowA} and ${rowB} don't overlap ${axisWord}, so there's no section between them to place posts in.` };

  if (!Number.isInteger(count) || count < 1) return { ok: false, orientation, available, error: "Number of posts must be a whole number, 1 or more." };
  if (count > 1000) return { ok: false, orientation, available, error: "Place at most 1,000 posts in one line." };
  if (count > 1 && !(spacing > 0)) return { ok: false, orientation, available, error: "Spacing must be greater than 0 ft." };
  if (!(offset >= 0)) return { ok: false, orientation, available, error: "Start offset must be 0 ft or more." };

  const step = count > 1 ? spacing : 0;
  const needed = clean(offset + (count - 1) * step);
  const end = direction === "west_to_east" || direction === "north_to_south" ? "west" : "east";
  const endWord = orientation === "horizontal" ? end : end === "west" ? "north" : "south";
  if (needed > available + EPS) {
    const fit = offset > available + EPS ? 0 : count > 1 ? Math.floor((available - offset) / spacing + EPS) + 1 : 1;
    const want = count > 1 ? `${count} posts ${ft(spacing)} apart, starting ${ft(offset)} from the ${endWord} end,` : `A post ${ft(offset)} from the ${endWord} end`;
    const hint = fit > 0 ? ` At most ${fit} post${fit === 1 ? "" : "s"} fit at this spacing and offset.` : " The start offset alone is longer than that.";
    return {
      ok: false,
      orientation,
      available,
      error: `Won't fit: ${want} need${count > 1 ? "" : "s"} ${ft(needed)}, but rows ${rowA} and ${rowB} overlap for only ${ft(available)} ${axisWord}.${hint}`
    };
  }

  const forward = end === "west";
  const along = (i: number) => clean(forward ? from + offset + i * step : to - offset - i * step);
  const posts = Array.from({ length: count }, (_, i) =>
    orientation === "horizontal" ? { x_ft: along(i), y_ft: clean(across) } : { x_ft: clean(across), y_ft: along(i) }
  );

  // Other rows the line runs across (e.g. a row drawn between A and B).
  const lo = Math.min(along(0), along(count - 1));
  const hi = Math.max(along(0), along(count - 1));
  const crosses = phase.rows
    .filter((r) => r.row_number !== rowA && r.row_number !== rowB && r.orientation === orientation)
    .filter((r) => {
      const q = box(r);
      return q.across0 < across - EPS && q.across1 > across + EPS && q.along0 < hi + EPS && q.along1 > lo - EPS;
    })
    .map((r) => r.row_number)
    .sort((p, q) => p - q);

  return { ok: true, orientation, posts, available, section: { from: clean(from), to: clean(to) }, needed, crosses };
}
