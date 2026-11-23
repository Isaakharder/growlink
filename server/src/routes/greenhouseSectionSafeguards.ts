// Helpers for the protected Greenhouse Setup section/row saves
// (supabase/migrations/0156_greenhouse_row_overrides.sql). The database
// functions do the work in one transaction; these helpers only shape the
// request, the confirmation and the errors. Pure, so they are unit-tested.

export type SectionPlan = {
  rows_to_create: number[];
  rows_to_update: number[];
  rows_unchanged: number[];
  corrected_rows: { row_number: number; fields: string[]; values: Record<string, number | null> }[];
  rows_to_remove: number[];
  rows_blocked_by_yield: number[];
  valve_links_removed: number;
  conflicts: { row_number: number; section_id: string; section: string }[];
};

export type SectionDeletePlan = {
  rows_to_remove: number[];
  rows_blocked_by_yield: number[];
  corrected_rows_removed: number[];
  valve_links_removed: number;
};

export type SectionConfirmation = {
  rows_to_remove: number;
  valve_links_removed: number;
  corrected_rows_overwritten: number;
};

// The rpc payload for a section save (row_pattern as the UI sends it).
export function toSectionRpcPayload(payload: {
  group_id: string;
  start_row: number;
  end_row: number;
  row_pattern: "all" | "every_other";
  slab_count: number;
  plants_per_slab: number;
  stems_per_plant: number;
  width_meters: number | null;
  length_meters: number | null;
}) {
  return {
    group_id: payload.group_id,
    start_row: payload.start_row,
    end_row: payload.end_row,
    row_pattern: payload.row_pattern,
    slab_count: payload.slab_count,
    plants_per_slab: payload.plants_per_slab,
    stems_per_plant: payload.stems_per_plant,
    width_meters: payload.width_meters,
    length_meters: payload.length_meters
  };
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

// The confirmation the client repeats from the plan. Missing or malformed
// counts become -1, which never matches, so the database refuses.
export function parseConfirmation(body: unknown): SectionConfirmation {
  const c = (body && typeof body === "object" ? (body as { confirm?: unknown }).confirm : null) as Record<string, unknown> | null;
  return {
    rows_to_remove: nonNegativeInteger(c?.rows_to_remove) ?? -1,
    valve_links_removed: nonNegativeInteger(c?.valve_links_removed) ?? -1,
    corrected_rows_overwritten: nonNegativeInteger(c?.corrected_rows_overwritten) ?? -1
  };
}

export function parseOverwriteCorrections(body: unknown): boolean {
  return Boolean(body && typeof body === "object" && (body as { overwrite_corrections?: unknown }).overwrite_corrections === true);
}

// The plan without internal row ids (the client only needs row numbers).
export function publicPlan<T extends Record<string, unknown>>(plan: T): Omit<T, "row_ids_to_remove"> {
  const { row_ids_to_remove: _ignored, ...rest } = plan as T & { row_ids_to_remove?: unknown };
  return rest;
}

function parseJson(text: string | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// Database exceptions raised by the 0156 functions -> HTTP responses the
// Greenhouse Setup page can act on. Anything else is a server error.
export function mapSafeguardError(error: { message?: string; details?: string } | null | undefined):
  | { status: number; body: { code: string; message: string; [key: string]: unknown } }
  | null {
  const message = error?.message ?? "";
  const details = parseJson(error?.details);
  if (message.startsWith("GREENHOUSE_SECTION_CONFIRMATION_REQUIRED")) {
    return {
      status: 409,
      body: {
        code: "confirmation_required",
        message: "This change removes rows or overwrites corrected rows. Review it and confirm the exact counts.",
        plan: details && typeof details === "object" ? publicPlan(details as Record<string, unknown>) : null
      }
    };
  }
  if (message.startsWith("GREENHOUSE_SECTION_OVERLAP")) {
    return {
      status: 409,
      body: {
        code: "section_overlap",
        message: "These rows already belong to another section. Sections can't overlap; change the other section first.",
        conflicts: Array.isArray(details) ? details : []
      }
    };
  }
  if (message.startsWith("GREENHOUSE_ROWS_HAVE_YIELD")) {
    return {
      status: 409,
      body: {
        code: "rows_have_yield",
        message: "Some rows have yield samples and can't be removed.",
        rows: Array.isArray(details) ? details : []
      }
    };
  }
  if (message.startsWith("GREENHOUSE_SECTION_NOT_FOUND")) return { status: 404, body: { code: "not_found", message: "Row section not found." } };
  if (message.startsWith("GREENHOUSE_ROW_NOT_FOUND")) return { status: 404, body: { code: "not_found", message: "Row not found." } };
  if (message.startsWith("GREENHOUSE_GROUP_NOT_FOUND")) return { status: 400, body: { code: "group_not_found", message: "Selected group was not found" } };
  if (message.startsWith("GREENHOUSE_SECTION_INVALID")) return { status: 400, body: { code: "invalid", message: "Invalid row section." } };
  return null;
}
