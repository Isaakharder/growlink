// Crop Planner → Plants (stage 1, read-only): one card per variety that is
// assigned to rows in Greenhouse Setup, sorted into Active, Upcoming and Past
// by the variety's planting and pull-out dates against the organization's
// local date.
//
// Today a "planting" is a variety's live row assignments plus the dates on
// the variety itself; the dated planting model (stage 2) will give each
// planting its own dates and rows.
//
// Totals never count a missing input as zero. A row without a width or length
// leaves the m² total incomplete; a row without slabs or plants per slab
// leaves plants and heads incomplete. Each card lists what is missing.

export type PlantingStatus = "active" | "upcoming" | "past";

type AreaRow = { area_m2: number | null; measurements?: Array<{ effective_from: string | null; area_m2: number | null }>; available_from?: string | null };

/**
 * A row's m² on a date: the measured size in effect that day (so a resize or a
 * new row for a later season doesn't change an earlier figure). notYet when
 * the row isn't in the greenhouse yet on that date.
 */
export function rowAreaOn(row: AreaRow, date: string): { area: number | null; notYet: boolean } {
  if (!row.measurements?.length) return { area: row.area_m2 && row.area_m2 > 0 ? row.area_m2 : null, notYet: false };
  let found: { area_m2: number | null } | null = null;
  for (const v of row.measurements) if (v.effective_from === null || v.effective_from <= date) found = v;
  if (!found) return { area: null, notYet: true };
  return { area: found.area_m2 && found.area_m2 > 0 ? found.area_m2 : null, notYet: false };
}

/** The greenhouse and catalog every card is worked out against. */
export type PlantsGreenhouse = {
  today: string; // YYYY-MM-DD in the organization's time zone
  timeZone: string;
  groups: Array<{ id: string; type: string; name: string; status: string }>;
  rows: Array<{
    group_id: string;
    row_number: number;
    slab_count: number;
    plants_per_slab: number;
    stems_per_plant: number | null;
    /** The row's m² today: its measured size (Setup → Map), else Greenhouse Setup's; null when unknown. */
    area_m2: number | null;
    /** Dated measurements (0163): each size and the date it applies from (null = since the beginning). */
    measurements?: Array<{ effective_from: string | null; width_m: number | null; length_m: number | null; area_m2: number | null }>;
    /** The first day the row is in the greenhouse (null = always). */
    available_from?: string | null;
  }>;
  varieties: Array<{
    id: string;
    name: string;
    color: string | null;
    status: string;
    product_code: string | null;
    planting_date: string | null;
    pull_out_date: string | null;
  }>;
  products: Array<{ code: string; name: string; status: string; tracksColour?: boolean }>;
};

export type RowRef = { group_id: string; row_number: number };
/** A planting's row; pull_out_date is the row's own (partial pull-out), if it ends before the planting. */
export type PlantingRowRef = RowRef & { pull_out_date?: string | null };

export type SelectionTotals = {
  rows: number;
  m2: Measure;
  plants: Measure;
  heads: Measure;
  /** Selected rows Greenhouse Setup doesn't have. */
  notInSetup: RowRef[];
  /** Selected rows that aren't in the greenhouse yet on the date (added for a later season). */
  notYetBuilt: RowRef[];
};

/**
 * What a set of rows adds up to for a planting on a date: m² from the
 * measured size in effect that day, plants from slabs × plants per slab,
 * heads from plants × stems per plant. A row missing an input is counted as
 * missing for that figure, never as zero. Each row counts once.
 */
export function selectionTotals(greenhouse: Pick<PlantsGreenhouse, "rows">, rows: RowRef[], date: string): SelectionTotals {
  const byKey = new Map(greenhouse.rows.map((r) => [`${r.group_id}:${r.row_number}`, r]));
  const totals: SelectionTotals = { rows: 0, m2: zero(), plants: zero(), heads: zero(), notInSetup: [], notYetBuilt: [] };
  const seen = new Set<string>();
  for (const ref of rows) {
    const k = `${ref.group_id}:${ref.row_number}`;
    if (seen.has(k)) continue;
    seen.add(k);
    totals.rows += 1;
    const row = byKey.get(k);
    if (!row) {
      totals.notInSetup.push(ref);
      add(totals.m2, null);
      add(totals.plants, null);
      add(totals.heads, null);
      continue;
    }
    const { area, notYet } = rowAreaOn(row, date);
    if (notYet) totals.notYetBuilt.push(ref);
    const plants = row.slab_count > 0 && row.plants_per_slab > 0 ? row.slab_count * row.plants_per_slab : null;
    const heads = plants !== null && row.stems_per_plant && row.stems_per_plant > 0 ? plants * row.stems_per_plant : null;
    add(totals.m2, area);
    add(totals.plants, plants);
    add(totals.heads, heads);
  }
  return totals;
}

/** A row's last day in the ground: the earlier of its own pull-out date and its planting's (null = open-ended). */
export function rowEnd(rowPullOut: string | null | undefined, plantingPullOut: string | null): string | null {
  if (rowPullOut && plantingPullOut) return rowPullOut < plantingPullOut ? rowPullOut : plantingPullOut;
  return rowPullOut ?? plantingPullOut;
}

/** One variety on a set of rows from its planting date to its optional pull-out date. */
export type PlantingInput = {
  id: string;
  variety_id: string;
  planting_date: string | null;
  pull_out_date: string | null;
  rows: PlantingRowRef[];
};

/** Stage 1: today's undated Greenhouse Setup assignments; the variety carries the dates. */
export type PlantingsData = PlantsGreenhouse & {
  assignments: Array<{
    id: string;
    group_id: string;
    variety_id: string;
    start_row: number;
    end_row: number;
    assignment_pattern: "all" | "every_other";
  }>;
};

/** The dated planting model (0162): each planting has its own dates and rows. */
export type DatedPlantingsData = PlantsGreenhouse & {
  plantings: Array<PlantingInput & { planting_date: string; notes: string | null }>;
};

/** A total over rows: the sum of the rows that have the input, and how many rows don't. */
export type Measure = { value: number; missingRows: number };

/**
 * What a planting's area can honestly say, from its linked rows and the row
 * sizes in effect on the planting date:
 *  - no rows linked: nothing to add up (never "0 m²");
 *  - no linked row has a size: unavailable, with how many rows are missing one;
 *  - some rows have one: the measured subtotal, and how many linked rows don't;
 *  - every row has one: the total.
 * A row counts as missing when it has no size that day (not measured, not
 * in the greenhouse yet, or not in Greenhouse Setup).
 */
export type AreaSummary =
  | { kind: "none" }
  | { kind: "unavailable"; rows: number; missingRows: number }
  | { kind: "partial"; m2: number; rows: number; missingRows: number }
  | { kind: "complete"; m2: number; rows: number };

export function areaSummary(m2: Measure, rows: number): AreaSummary {
  if (rows <= 0) return { kind: "none" };
  const missingRows = Math.min(m2.missingRows, rows);
  if (missingRows >= rows) return { kind: "unavailable", rows, missingRows };
  if (missingRows > 0) return { kind: "partial", m2: m2.value, rows, missingRows };
  return { kind: "complete", m2: m2.value, rows };
}

const fmtArea = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });

/** The area as words: the figure, and a note when rows are missing measurements. */
export function areaText(summary: AreaSummary, noRows = "No rows linked"): { figure: string; note: string | null } {
  switch (summary.kind) {
    case "none":
      return { figure: noRows, note: null };
    case "unavailable":
      return { figure: "Area unavailable", note: `${plural(summary.missingRows, "row")} missing measurements` };
    case "partial":
      return { figure: `${fmtArea(summary.m2)} m² measured`, note: `${summary.missingRows} of ${plural(summary.rows, "linked row")} missing measurements` };
    case "complete":
      return { figure: `${fmtArea(summary.m2)} m²`, note: null };
  }
}

export type PhaseLine = {
  groupId: string;
  groupName: string;
  rowNumbers: number[];
  rowsLabel: string;
  m2: Measure;
  plants: Measure;
  heads: Measure;
  /** Rows the assignment lists that Greenhouse Setup doesn't have. */
  rowsNotInSetup: number[];
  /** Rows added for a later season that aren't in the greenhouse yet on the planting date. */
  rowsNotYetBuilt: number[];
};

export type PlantingCard = {
  plantingId: string;
  varietyId: string;
  varietyName: string;
  color: string | null;
  cropName: string | null;
  plantingDate: string | null;
  pullOutDate: string | null;
  status: PlantingStatus;
  phases: PhaseLine[];
  rowCount: number;
  m2: Measure;
  plants: Measure;
  heads: Measure;
  issues: string[];
  /**
   * Linked rows in Greenhouse Setup with an input missing or zero, grouped by
   * phase and by what is missing: "Phase 1 rows 79, 81: slab count 0".
   * Display only; the totals already leave these rows out.
   */
  inputGaps: InputGap[];
  /** Linked rows missing any input on the planting date (size, slabs, plants per slab, stems; or not in Setup / not built yet). Display only. */
  missingInputRows: number;
  /** Rows pulled out before the planting's own pull-out date, by date: "Phase 1 rows 1–4". */
  endedEarly: Array<{ date: string; rows: string }>;
};

export type PlantingBoard = Record<PlantingStatus, PlantingCard[]>;

export type InputGap = {
  groupId: string;
  groupName: string;
  rowNumbers: number[];
  /** What is missing or zero on these rows, with the stored value: "slab count 0", "no plants per slab". */
  fields: string[];
  /** The totals that leave these rows out. */
  notCountedIn: Array<"m²" | "plants" | "heads">;
};

const fieldValue = (label: string, value: number | null | undefined) => (value === null || value === undefined ? `no ${label}` : `${label} ${value}`);

/** What a Setup row is missing for a planting on a date, and which totals that leaves it out of. */
function rowGaps(
  row: { slab_count: number; plants_per_slab: number; stems_per_plant: number | null },
  area: number | null,
  notYet: boolean
): { fields: string[]; notCountedIn: InputGap["notCountedIn"] } {
  const fields: string[] = [];
  const notCountedIn = new Set<InputGap["notCountedIn"][number]>();
  if (area === null && !notYet) {
    fields.push("no width or length");
    notCountedIn.add("m²");
  }
  const slabsOk = row.slab_count > 0;
  const ppsOk = row.plants_per_slab > 0;
  if (!slabsOk) fields.push(fieldValue("slab count", row.slab_count));
  if (!ppsOk) fields.push(fieldValue("plants per slab", row.plants_per_slab));
  if (!slabsOk || !ppsOk) {
    notCountedIn.add("plants");
    notCountedIn.add("heads");
  } else if (!(row.stems_per_plant && row.stems_per_plant > 0)) {
    fields.push(fieldValue("stems per plant", row.stems_per_plant));
    notCountedIn.add("heads");
  }
  const order: InputGap["notCountedIn"] = ["m²", "plants", "heads"];
  return { fields, notCountedIn: order.filter((k) => notCountedIn.has(k)) };
}

const joinAnd = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`);

export function statusOn(today: string, plantingDate: string | null, pullOutDate: string | null): PlantingStatus {
  // ISO dates compare correctly as strings. A planting is still Active on its
  // pull-out date and becomes Past the day after.
  if (pullOutDate && pullOutDate < today) return "past";
  if (plantingDate && plantingDate > today) return "upcoming";
  return "active";
}

/** Rows an assignment covers: every row from start to end, or every other row. */
export function assignmentRows(a: { start_row: number; end_row: number; assignment_pattern: string }): number[] {
  const step = a.assignment_pattern === "every_other" ? 2 : 1;
  const rows: number[] = [];
  for (let r = a.start_row; r <= a.end_row; r += step) rows.push(r);
  return rows;
}

/** 1, 2, 3, 5, 7 → "1–3, 5, 7" */
export function compressRows(rowNumbers: number[]): string {
  const sorted = [...new Set(rowNumbers)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(i === j ? String(sorted[i]) : `${sorted[i]}–${sorted[j]}`);
    i = j + 1;
  }
  return parts.join(", ");
}

const add = (into: Measure, value: number | null) => {
  if (value === null) into.missingRows += 1;
  else into.value += value;
};
const zero = (): Measure => ({ value: 0, missingRows: 0 });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Stage 1: one planting per variety, from its live assignments and the variety's dates. */
/**
 * One short line per phase for a card: "Phase 1 · 7 linked rows · spanning 218–230".
 * The count is the rows actually linked (alternating rows count once each),
 * never worked out from the span; the span is the lowest and highest row.
 */
export function phaseSummaryText(line: Pick<PhaseLine, "groupName" | "rowNumbers">): string {
  const n = line.rowNumbers.length;
  if (n === 0) return `${line.groupName} · no linked rows`;
  const lo = Math.min(...line.rowNumbers);
  const hi = Math.max(...line.rowNumbers);
  const span = lo === hi ? `row ${lo}` : `spanning ${lo}–${hi}`;
  return `${line.groupName} · ${plural(n, "linked row")} · ${span}`;
}

export function buildPlantingBoard(data: PlantingsData): PlantingBoard {
  const byVariety = new Map<string, RowRef[]>();
  for (const a of data.assignments) {
    const list = byVariety.get(a.variety_id) ?? [];
    byVariety.set(a.variety_id, list);
    for (const r of assignmentRows(a)) list.push({ group_id: a.group_id, row_number: r });
  }
  const varieties = new Map(data.varieties.map((v) => [v.id, v]));
  const plantings: PlantingInput[] = [...byVariety].map(([varietyId, rows]) => ({
    id: varietyId,
    variety_id: varietyId,
    planting_date: varieties.get(varietyId)?.planting_date ?? null,
    pull_out_date: varieties.get(varietyId)?.pull_out_date ?? null,
    rows
  }));
  return buildBoard(data, plantings);
}

/** One card per planting, sorted into Active, Upcoming and Past by the organization's today. */
export function buildBoard(data: PlantsGreenhouse, plantings: PlantingInput[]): PlantingBoard {
  const rowsByKey = new Map(data.rows.map((r) => [`${r.group_id}:${r.row_number}`, r]));
  const groupsById = new Map(data.groups.map((g) => [g.id, g]));
  const groupOrder = new Map(data.groups.map((g, i) => [g.id, i]));
  const varietiesById = new Map(data.varieties.map((v) => [v.id, v]));
  const productNames = new Map(data.products.map((p) => [p.code, p.name]));

  const board: PlantingBoard = { active: [], upcoming: [], past: [] };
  const cards: PlantingCard[] = [];

  for (const planting of plantings) {
    const varietyId = planting.variety_id;
    // group → row numbers (a row listed twice counts once)
    const groups = new Map<string, Set<number>>();
    for (const r of planting.rows) {
      const set = groups.get(r.group_id) ?? new Set<number>();
      groups.set(r.group_id, set);
      set.add(r.row_number);
    }
    const variety = varietiesById.get(varietyId);
    const plantingDate = planting.planting_date;
    const pullOutDate = planting.pull_out_date;
    const card: PlantingCard = {
      plantingId: planting.id,
      varietyId,
      varietyName: variety?.name ?? "Unknown variety",
      color: variety?.color ?? null,
      cropName: variety?.product_code ? productNames.get(variety.product_code) ?? null : null,
      plantingDate,
      pullOutDate,
      status: statusOn(data.today, plantingDate, pullOutDate),
      phases: [],
      rowCount: 0,
      m2: zero(),
      plants: zero(),
      heads: zero(),
      issues: [],
      inputGaps: [],
      missingInputRows: 0,
      endedEarly: []
    };

    const gapsByKey = new Map<string, InputGap>();
    const orderedGroups = [...groups.entries()].sort(
      ([a], [b]) => (groupOrder.get(a) ?? Number.MAX_SAFE_INTEGER) - (groupOrder.get(b) ?? Number.MAX_SAFE_INTEGER)
    );
    for (const [groupId, rowSet] of orderedGroups) {
      const rowNumbers = [...rowSet].sort((a, b) => a - b);
      const line: PhaseLine = {
        groupId,
        groupName: groupsById.get(groupId)?.name ?? "Unknown phase",
        rowNumbers,
        rowsLabel: compressRows(rowNumbers),
        m2: zero(),
        plants: zero(),
        heads: zero(),
        rowsNotInSetup: [],
        rowsNotYetBuilt: []
      };
      for (const n of rowNumbers) {
        const row = rowsByKey.get(`${groupId}:${n}`);
        if (!row) {
          line.rowsNotInSetup.push(n);
          add(line.m2, null);
          add(line.plants, null);
          add(line.heads, null);
          card.missingInputRows += 1;
          continue;
        }
        // m² comes from the size that applied on the planting date; plants and heads from the row's inputs.
        const { area, notYet } = rowAreaOn(row, plantingDate ?? data.today);
        if (notYet) line.rowsNotYetBuilt.push(n);
        const plants = row.slab_count > 0 && row.plants_per_slab > 0 ? row.slab_count * row.plants_per_slab : null;
        const heads = plants !== null && row.stems_per_plant && row.stems_per_plant > 0 ? plants * row.stems_per_plant : null;
        add(line.m2, area);
        add(line.plants, plants);
        add(line.heads, heads);
        if (area === null || plants === null || heads === null) card.missingInputRows += 1;
        const gaps = rowGaps(row, area, notYet);
        if (gaps.fields.length) {
          const key = `${groupId}|${gaps.fields.join(",")}|${gaps.notCountedIn.join(",")}`;
          const gap = gapsByKey.get(key) ?? { groupId, groupName: line.groupName, rowNumbers: [], fields: gaps.fields, notCountedIn: gaps.notCountedIn };
          gapsByKey.set(key, gap);
          gap.rowNumbers.push(n);
        }
      }
      card.phases.push(line);
      card.rowCount += rowNumbers.length;
      for (const key of ["m2", "plants", "heads"] as const) {
        card[key].value += line[key].value;
        card[key].missingRows += line[key].missingRows;
      }
    }

    // Rows pulled out early, grouped by date and phase.
    const early = new Map<string, Map<string, number[]>>();
    for (const r of planting.rows) {
      if (!r.pull_out_date || (pullOutDate && r.pull_out_date >= pullOutDate)) continue;
      const byGroup = early.get(r.pull_out_date) ?? new Map<string, number[]>();
      early.set(r.pull_out_date, byGroup);
      byGroup.set(r.group_id, [...(byGroup.get(r.group_id) ?? []), r.row_number]);
    }
    card.endedEarly = [...early.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([date, byGroup]) => ({
        date,
        rows: [...byGroup].map(([g, nums]) => `${groupsById.get(g)?.name ?? "Phase"} row${nums.length === 1 ? "" : "s"} ${compressRows(nums)}`).join("; ")
      }));

    // Flags, never zeros.
    if (!variety) card.issues.push("This variety no longer exists in Varieties.");
    if (!plantingDate) card.issues.push("No planting date. Set one on this planting.");
    if (planting.rows.length === 0) card.issues.push("No rows linked yet.");
    if (plantingDate && pullOutDate && pullOutDate < plantingDate) card.issues.push("The pull-out date is before the planting date.");
    for (const line of card.phases) {
      if (line.rowsNotInSetup.length) {
        card.issues.push(`${line.groupName}: ${plural(line.rowsNotInSetup.length, "row")} not in Greenhouse Setup (${compressRows(line.rowsNotInSetup)}).`);
      }
    }
    for (const line of card.phases) {
      if (line.rowsNotYetBuilt.length) {
        card.issues.push(`${line.groupName}: ${plural(line.rowsNotYetBuilt.length, "row")} not in the greenhouse yet on the planting date (${compressRows(line.rowsNotYetBuilt)}).`);
      }
    }
    // Each group of rows with the same gap, by row number and field: "Phase 1 rows 79, 81: slab count 0. Not counted in plants or heads."
    card.inputGaps = [...gapsByKey.values()];
    for (const gap of card.inputGaps) {
      card.issues.push(
        `${gap.groupName} row${gap.rowNumbers.length === 1 ? "" : "s"} ${compressRows(gap.rowNumbers)}: ${gap.fields.join(", ")}. Not counted in ${joinAnd(gap.notCountedIn)}.`
      );
    }
    cards.push(card);
  }

  // A row assigned to two varieties that are both in the ground today.
  const activeOwners = new Map<string, string[]>();
  const rowEnds = new Map<string, string | null>();
  for (const p of plantings) for (const r of p.rows) rowEnds.set(`${p.id}|${r.group_id}:${r.row_number}`, rowEnd(r.pull_out_date, p.pull_out_date));
  for (const card of cards.filter((c) => c.status === "active")) {
    for (const line of card.phases) {
      for (const n of line.rowNumbers) {
        const key = `${line.groupId}:${n}`;
        const end = rowEnds.get(`${card.plantingId}|${key}`);
        if (end && end < data.today) continue; // pulled out early: not in the ground today
        activeOwners.set(key, [...(activeOwners.get(key) ?? []), card.plantingId]);
      }
    }
  }
  for (const card of cards.filter((c) => c.status === "active")) {
    for (const line of card.phases) {
      const shared = line.rowNumbers.filter((n) => {
        const owners = activeOwners.get(`${line.groupId}:${n}`) ?? [];
        return owners.length > 1 && owners.includes(card.plantingId);
      });
      if (shared.length) {
        const nameOf = new Map(cards.map((c) => [c.plantingId, c.varietyName]));
        const others = new Set(
          shared.flatMap((n) => activeOwners.get(`${line.groupId}:${n}`)!).filter((id) => id !== card.plantingId).map((id) => nameOf.get(id) ?? "another variety")
        );
        card.issues.push(`${line.groupName} rows ${compressRows(shared)} are also assigned to ${[...others].join(", ")} today.`);
      }
    }
  }

  for (const card of cards) board[card.status].push(card);
  const byDate = (key: "plantingDate" | "pullOutDate", dir: 1 | -1) => (a: PlantingCard, b: PlantingCard) =>
    ((a[key] ?? "") < (b[key] ?? "") ? -dir : (a[key] ?? "") > (b[key] ?? "") ? dir : 0) || a.varietyName.localeCompare(b.varietyName);
  board.active.sort(byDate("plantingDate", 1));
  board.upcoming.sort(byDate("plantingDate", 1));
  board.past.sort(byDate("pullOutDate", -1));
  return board;
}
