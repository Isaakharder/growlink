// Walkway / non-growing rows (migration 0165, greenhouse_rows.non_growing).
//
// A non-growing row stays in Greenhouse Setup and on the map as a gap, but it
// is never newly linked to a planting and is left out of planted area, plants,
// heads, missing-input warnings and farm kg/m² footprints. Before 0165 is
// applied there is no column: every row counts as growing, as it always has.
import { supabase } from "../config/supabase";

const PAGE = 1000;
/** Undefined column (Postgres) or not in PostgREST's schema cache: 0165 isn't applied yet. */
export const MISSING_COLUMN = new Set(["42703", "PGRST204"]);

export function isMissingNonGrowingColumn(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  if (!e) return false;
  return MISSING_COLUMN.has(String(e.code)) && String(e.message ?? "").includes("non_growing");
}

/** Ids of the organization's walkway / non-growing rows; empty before 0165. */
export async function loadNonGrowingRowIds(organizationId: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("greenhouse_rows")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("non_growing", true)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) {
      if (isMissingNonGrowingColumn(error)) return new Set();
      throw error;
    }
    const page = (data ?? []) as Array<{ id: string }>;
    for (const r of page) out.add(String(r.id));
    if (page.length < PAGE) return out;
  }
}
