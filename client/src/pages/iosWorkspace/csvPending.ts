import { apiFetch } from "../../lib/api";
import { getWorkspaceJson } from "./workspaceData";
import { reprocessPlanUrl, REPROCESS_URL, type ReprocessResult } from "../csvReprocess";
import { CsvImportError, errorMessageFor, type CsvIssue } from "./csvImports";

// The Agent's pending CSV imports — the SAME queue the desktop CSV Templates
// tab shows under Pending CSV Imports: agent_pending_imports rows with
// data_source_type = 'csv_template', which the Agent creates for files sent
// with a CSV-template upload key (agentRoutes.ts processCsvTemplateKeyCsvFile).
// The server rebuilds every figure live from the retained raw CSV with the
// saved template; nothing here computes or stores anything.
//
//   GET  /api/csv-templates/pending/weekly-cards     matched files, grouped by variety + week,
//                                                    and files that still need a template
//   POST /api/csv-templates/pending/import-week      import one card (server re-parses + re-validates)
//   GET  /api/csv-templates/pending/reprocess-plan   dry run: what re-matching would change
//   POST /api/csv-templates/pending/reprocess        re-point pending rows at current templates (imports nothing)
//
// The organization is never sent: the server scopes every query to the
// signed-in member's organization, and a card key is only ever looked up
// among that organization's own cards.

export const WEEKLY_CARDS_URL = "/api/csv-templates/pending/weekly-cards";
export const IMPORT_WEEK_URL = "/api/csv-templates/pending/import-week";

export type PendingSource = {
  pendingImportId: string;
  sourceFileId: string;
  sourceFilename: string;
  uploadedAt: string;
  templateName: string | null;
  templateVersion: number | null;
  matchStatus: "exact" | "layout_mismatch";
  lotNumber: string | null;
  packedDate: string | null;
  mappedKg: number;
};

export type WeeklyCard = {
  cardKey: string;
  varietyId: string | null;
  varietyName: string;
  isoYear: number | null;
  isoWeek: number | null;
  mappedKg: number;
  lotCount: number;
  sourceFileCount: number;
  templateNames: string[];
  matchStatus: "exact" | "mixed" | "layout_mismatch";
  combinedAverageFruitWeightG: number | null;
  ignoredKg: number;
  unresolvedKg: number;
  kgPerM2: number | null;
  lots: Array<{ lotNumber: string | null; packedDate: string | null }>;
  sizeKg: Record<string, number>;
  unresolvedLabelGroups: Array<{ rawValue: string; kg: number }>;
  canImport: boolean;
  blockingIssues: Array<CsvIssue & { sourceFilename?: string }>;
  warnings: Array<CsvIssue & { sourceFilename?: string }>;
  sources: PendingSource[];
};

export type UnmatchedPending = {
  id: string;
  sourceFilename: string;
  sourceFileId: string | null;
  uploadedAt: string;
  matchKind: "close" | "none" | null;
  error: string | null;
};

export type PendingQueue = { cards: WeeklyCard[]; unmatched: UnmatchedPending[] };

export type ImportWeekResult = {
  varietyName: string;
  isoYear: number | null;
  isoWeek: number | null;
  totalKgImported: number;
  results: Array<{ sourceFilename: string; lotNumber: string | null; status: "imported" | "failed"; mode?: "create" | "append"; error?: string }>;
};

export type { ReprocessResult };

async function request<T>(path: string, init: RequestInit, fallback: string): Promise<T> {
  let response: Response;
  try {
    response = await apiFetch(path, init);
  } catch {
    throw new CsvImportError("Couldn't reach GrowLink. Check your connection and try again.");
  }
  if (!response.ok) throw new CsvImportError(await errorMessageFor(response, fallback));
  return (await response.json()) as T;
}

/** Through getWorkspaceJson, so the page can tell "no access" apart from a failed load. */
export async function loadPendingQueue(): Promise<PendingQueue> {
  const body = await getWorkspaceJson<Partial<PendingQueue>>(WEEKLY_CARDS_URL);
  return { cards: Array.isArray(body.cards) ? body.cards : [], unmatched: Array.isArray(body.unmatched) ? body.unmatched : [] };
}

export function importWeek(cardKey: string): Promise<ImportWeekResult> {
  return request<ImportWeekResult>(
    IMPORT_WEEK_URL,
    { method: "POST", body: JSON.stringify({ cardKey }) },
    "This week couldn't be imported right now. Nothing was saved — try again."
  );
}

export function planReprocess(pendingImportIds: string[]): Promise<ReprocessResult> {
  return request<ReprocessResult>(reprocessPlanUrl(pendingImportIds), {}, "Couldn't check these files against the current templates.");
}

export function runReprocess(pendingImportIds: string[]): Promise<ReprocessResult> {
  return request<ReprocessResult>(
    REPROCESS_URL,
    { method: "POST", body: JSON.stringify({ pendingImportIds }) },
    "Couldn't recheck these files right now. Try again."
  );
}

/** A card is importable exactly when the server says so and it resolved to a variety (import-week refuses otherwise). */
export function canImportCard(card: WeeklyCard): boolean {
  return card.canImport && card.varietyId !== null && card.blockingIssues.length === 0;
}

export function weekLabel(card: Pick<WeeklyCard, "isoYear" | "isoWeek">): string {
  if (card.isoWeek === null) return "Week not recorded";
  return `Week ${card.isoWeek}${card.isoYear !== null ? `, ${card.isoYear}` : ""}`;
}

/** Most recent upload among a card's files — the "received" time of the card. */
export function latestUpload(card: WeeklyCard): string | null {
  const times = card.sources.map((s) => s.uploadedAt).filter(Boolean).sort();
  return times[times.length - 1] ?? null;
}
