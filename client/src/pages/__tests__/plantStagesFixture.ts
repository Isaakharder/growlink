// Generic test data for Plant Stages page tests (no real organization data).
import { STAGE_KEYS, datesProblem as rules, type StageDates, type StageKey } from "../../lib/plantStages";

export const TODAY = "2026-03-10";

export type Fixture = {
  today: string;
  varieties: { id: string; name: string; product_code: string; crop_name: string; status: string; track_stages: boolean }[];
  plantings: { id: string; variety_id: string; planting_date: string; pull_out_date: string | null }[];
  batches: (StageDates & {
    id: string;
    variety_id: string;
    planting_id: string | null;
    season: number;
    label: string;
    status: "active" | "finished";
    notes: string | null;
  })[];
};

export const datesProblem = rules;

export function nextStageFor(d: StageDates): StageKey | null {
  let last = -1;
  STAGE_KEYS.forEach((k, i) => {
    if (d[k]) last = i;
  });
  return STAGE_KEYS[last + 1] ?? null;
}

const blank = { first_emerged_on: null, transplanted_on: null, placed_in_greenhouse_on: null };

/**
 * Red Bell A tracks stages and has two 2026 batches (one before any planting)
 * and one from 2025; Mini Cuke tracks stages with none yet; Old Yellow had
 * tracking turned off after one batch was logged.
 */
export function fixture(): Fixture {
  return {
    today: TODAY,
    varieties: [
      { id: "v-red", name: "Red Bell A", product_code: "bell_pepper", crop_name: "Bell Peppers", status: "active", track_stages: true },
      { id: "v-cuke", name: "Mini Cuke", product_code: "cucumber", crop_name: "Cucumbers", status: "active", track_stages: true },
      { id: "v-old", name: "Old Yellow", product_code: "bell_pepper", crop_name: "Bell Peppers", status: "active", track_stages: false },
      { id: "v-off", name: "Untracked", product_code: "bell_pepper", crop_name: "Bell Peppers", status: "active", track_stages: false }
    ],
    plantings: [{ id: "p-red", variety_id: "v-red", planting_date: "2026-04-01", pull_out_date: null }],
    batches: [
      { id: "b1", variety_id: "v-red", planting_id: null, season: 2026, label: "Batch 1", status: "active", notes: null, ...blank, seeded_on: "2026-02-01", first_emerged_on: "2026-02-08" },
      { id: "b2", variety_id: "v-red", planting_id: null, season: 2026, label: "Batch 2", status: "active", notes: null, ...blank, seeded_on: "2026-02-15" },
      { id: "b-old", variety_id: "v-old", planting_id: null, season: 2026, label: "Batch 1", status: "active", notes: null, ...blank, seeded_on: "2026-01-20", first_emerged_on: "2026-01-29" },
      { id: "b2025", variety_id: "v-red", planting_id: null, season: 2025, label: "Batch 1", status: "finished", notes: null, seeded_on: "2025-02-01", first_emerged_on: null, transplanted_on: null, placed_in_greenhouse_on: "2025-03-15" }
    ]
  };
}
