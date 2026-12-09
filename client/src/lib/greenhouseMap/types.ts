// DTOs for /api/greenhouse-map (server/src/routes/greenhouseMap.ts, migration 0155).
// Feet; x eastward from the land's west edge, y southward from its north edge.
// A phase is placed on the land; its rows are placed relative to the phase.

export type Orientation = "horizontal" | "vertical";

export type MapRow = {
  row_number: number;
  x_ft: number;
  y_ft: number;
  width_ft: number;
  length_ft: number;
  orientation: Orientation;
};

/**
 * A landmark post (migration 0166): a point relative to its phase's north-west
 * corner, so it moves with the phase. Drawing only; never a row or walkway.
 */
export type MapPost = {
  id?: string;
  x_ft: number;
  y_ft: number;
  label: string | null;
  /** Builder draft only: the Place post line that added it, so the whole line can be undone before saving. Never stored. */
  line?: string;
};

export type MapPhase = {
  group_id: string;
  x_feet_from_west: number;
  y_feet_from_north: number;
  east_west_feet: number;
  north_south_feet: number;
  sort_order: number | null;
  rows: MapRow[];
  posts?: MapPost[];
};

export type GreenhouseMap = {
  id?: string;
  name: string;
  east_west_feet: number;
  north_south_feet: number;
  source?: "builder" | "labourlink_import";
  updated_at?: string;
  phases: MapPhase[];
};

export type SetupGroup = { id: string; name: string; type: string; status?: string | null };
export type SetupRow = { group_id: string; row_number: number };

export type GreenhouseMapResponse = {
  map: GreenhouseMap | null;
  setup: { groups: SetupGroup[]; rows: SetupRow[] };
  /** false until migration 0166 is applied: posts can't be saved yet. */
  posts_available?: boolean;
};

/** Where a click at a land point places a post: the topmost phase under it, phase-relative, snapped and kept inside. */
export function placePostAt(
  phases: Array<Pick<MapPhase, "group_id" | "x_feet_from_west" | "y_feet_from_north" | "east_west_feet" | "north_south_feet">>,
  xFt: number,
  yFt: number,
  snapFeet: number
): { groupId: string; x_ft: number; y_ft: number } | null {
  for (let i = phases.length - 1; i >= 0; i--) {
    const p = phases[i];
    const x = xFt - p.x_feet_from_west;
    const y = yFt - p.y_feet_from_north;
    if (x < 0 || y < 0 || x > p.east_west_feet || y > p.north_south_feet) continue;
    return { groupId: p.group_id, ...snapInPhase(p, x, y, snapFeet) };
  }
  return null;
}

/** A phase-relative point snapped to the Snap grid (when on) and kept inside the phase. */
export function snapInPhase(phase: Pick<MapPhase, "east_west_feet" | "north_south_feet">, x: number, y: number, snapFeet: number) {
  const snap = (v: number) => (snapFeet > 0 ? Math.round(v / snapFeet) * snapFeet : v);
  const clamp = (v: number, max: number) => Math.round(Math.max(0, Math.min(v, max)) * 100) / 100;
  return { x_ft: clamp(snap(x), phase.east_west_feet), y_ft: clamp(snap(y), phase.north_south_feet) };
}

/** On-map width/height of a row: a horizontal row runs east-west. */
export function rowExtent(row: Pick<MapRow, "width_ft" | "length_ft" | "orientation">) {
  return row.orientation === "horizontal" ? { width: row.length_ft, height: row.width_ft } : { width: row.width_ft, height: row.length_ft };
}

// LabourLink import report (POST /api/greenhouse-map/import/preview).
export type PhaseReport = {
  source_name: string;
  status: "matched" | "resolved" | "unmatched" | "ambiguous" | "skipped";
  group_id: string | null;
  group_name: string | null;
  candidates: Array<{ id: string; name: string; type: string }>;
  reason: string | null;
  source_rows: number;
  matched_rows: number;
};
export type RowIssue = {
  key: string;
  phase: string;
  row_number: number;
  status: "unmatched" | "ambiguous" | "resolved" | "skipped";
  reason: string;
  resolved_row_number: number | null;
  available_row_numbers?: number[];
};
export type ImportReport = {
  lands: string[];
  land: { name: string; east_west_feet: number; north_south_feet: number } | null;
  phases: PhaseReport[];
  matched_rows: number;
  resolved_rows: number;
  skipped_rows: number;
  row_issues: RowIssue[];
  setup_rows_not_on_map: Array<{ group_id: string; group_name: string; row_numbers: number[] }>;
  groups_not_on_map: Array<{ group_id: string; group_name: string; rows: number }>;
  geometry_problems: string[];
  unresolved: number;
  ready: boolean;
};
