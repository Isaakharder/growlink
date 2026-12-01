import { apiFetch } from "../../lib/api";

// Compact CSV Imports: a thin client over the SAME endpoints the desktop
// CSV Templates tab and Kg Entries use. Nothing here parses, maps or
// validates a CSV — the server's template engine does all of that, and the
// import re-parses the stored file itself, refusing it unless the result
// still matches the group shown here (groupsMatch, to 0.01 kg).
//
//   GET  /api/csv-templates                 saved templates (current versions)
//   POST /api/csv-templates/parse-grid      store the file (deduped by hash)
//   POST /api/csv-templates/preview         run the saved template on it
//   POST /api/csv-templates/import          import one group, re-validated
//   GET  /api/csv-templates/source-files    recent files and their status

/** The subset of the server's NormalizedGroup this page reads. Groups are always sent back to /import exactly as received. */
export type CsvGroup = {
  groupKey: string;
  varietyRaw: string | null;
  packedDate: string | null;
  isoYear: number | null;
  isoWeek: number | null;
  lotNumber: string | null;
  reconciliation: { recognizedSizeKg: number; ignoredKg: number };
  rows: Array<{ action: "included" | "ignored" | "subtotal" | "unresolved" }>;
  [key: string]: unknown;
};

export type CsvIssue = { code: string; message: string; groupKey?: string };

export type CsvPreview = {
  groups: CsvGroup[];
  validationIssues: CsvIssue[];
  warnings?: CsvIssue[];
  canImport: boolean;
};

export type CsvTemplateOption = { id: string; name: string; version: number; isActive: boolean; isCurrent: boolean };

export type RecentSourceStatus = "imported" | "pending" | "needs_template" | "not_queued";

export type RecentSourceFile = {
  id: string;
  filename: string;
  uploadedAt: string;
  rowCount: number | null;
  status: RecentSourceStatus;
  templateName: string | null;
};

export type ParseGridResult = {
  sourceFileId: string;
  match: { kind: "exact" | "close" | "none"; templateId: string | null; templateName: string | null };
};

export type GroupImportOutcome =
  | { groupKey: string; ok: true; mode: "create" | "append"; group: CsvGroup }
  | { groupKey: string; ok: false; message: string; group: CsvGroup };

export const MAX_CSV_BYTES = 15 * 1024 * 1024; // the server's multer limit
export const CSV_ACCEPT = ".csv,text/csv,text/comma-separated-values,application/csv";
export const RECENT_LIMIT = 5;

export const STATUS_LABELS: Record<RecentSourceStatus, string> = {
  imported: "Imported",
  pending: "Awaiting review",
  needs_template: "Needs template",
  not_queued: "Not imported"
};

/** A request that failed with a message already safe to show. */
export class CsvImportError extends Error {}

const NETWORK_MESSAGE = "Couldn't reach GrowLink. Check your connection and try again.";

/**
 * The server's own message for the errors it phrases for users (400/404/409
 * are TemplateValidation/NotFound/Conflict errors; 429 is the rate limiter's
 * text); a fixed sentence for everything else, so a 500's internals never
 * reach the screen.
 */
export async function errorMessageFor(response: Response, fallback: string): Promise<string> {
  if (response.status === 401 || response.status === 403) return "You don't have permission to do this in GrowLink.";
  if (response.status === 413) return "This file is too large. CSV files can be up to 15 MB.";
  if ([400, 404, 409, 429].includes(response.status)) {
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    if (body && typeof body.message === "string" && body.message.trim()) return body.message;
  }
  return fallback;
}

async function send<T>(path: string, init: RequestInit, fallback: string): Promise<T> {
  let response: Response;
  try {
    response = await apiFetch(path, init);
  } catch {
    throw new CsvImportError(NETWORK_MESSAGE);
  }
  if (!response.ok) throw new CsvImportError(await errorMessageFor(response, fallback));
  return (await response.json()) as T;
}

/** Client-side guard only — the server checks type and size again. */
export function checkCsvFile(file: File): string | null {
  if (!/\.csv$/i.test(file.name)) return "Choose a .csv file.";
  if (file.size === 0) return "This file is empty.";
  if (file.size > MAX_CSV_BYTES) return "This file is too large. CSV files can be up to 15 MB.";
  return null;
}

export function uploadCsv(file: File): Promise<ParseGridResult> {
  const body = new FormData();
  body.append("file", file);
  return send<ParseGridResult>(
    "/api/csv-templates/parse-grid",
    { method: "POST", body },
    "GrowLink couldn't read this file. Check it's a CSV export and try again."
  );
}

export async function previewCsv(sourceFileId: string, templateId: string): Promise<CsvPreview> {
  const result = await send<{ preview: CsvPreview }>(
    "/api/csv-templates/preview",
    { method: "POST", body: JSON.stringify({ sourceFileId, templateId }) },
    "GrowLink couldn't check this file right now. Try again."
  );
  return result.preview;
}

export function importGroup(sourceFileId: string, templateId: string, group: CsvGroup): Promise<{ mode: "create" | "append" }> {
  return send<{ mode: "create" | "append" }>(
    "/api/csv-templates/import",
    { method: "POST", body: JSON.stringify({ sourceFileId, templateId, groupKey: group.groupKey, approvedGroup: group }) },
    "This data couldn't be imported right now. Nothing was saved for it — try again."
  );
}

/** One group at a time, in order, like desktop's per-group Import buttons; a failed group doesn't stop the rest. */
export async function importAllGroups(
  sourceFileId: string,
  templateId: string,
  groups: CsvGroup[],
  onProgress: (done: number) => void
): Promise<GroupImportOutcome[]> {
  const outcomes: GroupImportOutcome[] = [];
  for (const group of groups) {
    try {
      const { mode } = await importGroup(sourceFileId, templateId, group);
      outcomes.push({ groupKey: group.groupKey, ok: true, mode, group });
    } catch (error) {
      outcomes.push({
        groupKey: group.groupKey,
        ok: false,
        message: error instanceof CsvImportError ? error.message : "This data couldn't be imported.",
        group
      });
    }
    onProgress(outcomes.length);
  }
  return outcomes;
}

// ---------------------------------------------------------------------------
// Display: every figure is read straight from the server's preview.
// ---------------------------------------------------------------------------

export type PreviewSummary = {
  rowCount: number;
  includedRows: number;
  ignoredRows: number;
  unresolvedRows: number;
  mappedKg: number;
  ignoredKg: number;
  firstPackDate: string | null;
  lastPackDate: string | null;
  groupCount: number;
  lots: string[];
  varieties: string[];
};

export function countRows(groups: CsvGroup[], action: CsvGroup["rows"][number]["action"]): number {
  return groups.reduce((n, g) => n + g.rows.filter((r) => r.action === action).length, 0);
}

export function sumKg(groups: CsvGroup[]): number {
  return groups.reduce((kg, g) => kg + g.reconciliation.recognizedSizeKg, 0);
}

export function summarizePreview(preview: CsvPreview): PreviewSummary {
  const { groups } = preview;
  const dates = groups.map((g) => g.packedDate).filter((d): d is string => !!d).sort();
  const unique = (values: Array<string | null>) => Array.from(new Set(values.filter((v): v is string => !!v)));
  return {
    rowCount: groups.reduce((n, g) => n + g.rows.length, 0),
    includedRows: countRows(groups, "included"),
    ignoredRows: countRows(groups, "ignored"),
    unresolvedRows: countRows(groups, "unresolved"),
    mappedKg: sumKg(groups),
    ignoredKg: groups.reduce((kg, g) => kg + g.reconciliation.ignoredKg, 0),
    firstPackDate: dates[0] ?? null,
    lastPackDate: dates[dates.length - 1] ?? null,
    groupCount: groups.length,
    lots: unique(groups.map((g) => g.lotNumber)),
    varieties: unique(groups.map((g) => g.varietyRaw))
  };
}

/** True only when the server said so AND there is something to import. */
export function canImportPreview(preview: CsvPreview): boolean {
  return preview.canImport && preview.validationIssues.length === 0 && preview.groups.length > 0;
}

/** The engine's own messages are written for people; this one is reworded for a phone, where template setup isn't available. */
export function issueMessage(issue: CsvIssue): string {
  if (issue.code === "layout_mismatch") {
    return "This file's layout doesn't match the selected template. Pick the matching template, or set one up in GrowLink on desktop.";
  }
  return issue.message;
}

const kgFormat = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const formatKg = (kg: number) => `${kgFormat.format(kg)} kg`;

const toLocalDate = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
};

/** "Oct 5 – Oct 6, 2026", or one date, from the engine's YYYY-MM-DD packed dates. */
export function formatPackDates(first: string | null, last: string | null): string {
  if (!first || !last) return "Not recorded";
  const a = toLocalDate(first);
  const b = toLocalDate(last);
  const md = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const year = (d: Date) => d.getFullYear();
  if (first.slice(0, 10) === last.slice(0, 10)) return `${md(a)}, ${year(a)}`;
  return year(a) === year(b) ? `${md(a)} – ${md(b)}, ${year(b)}` : `${md(a)}, ${year(a)} – ${md(b)}, ${year(b)}`;
}

export function formatUploadedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
