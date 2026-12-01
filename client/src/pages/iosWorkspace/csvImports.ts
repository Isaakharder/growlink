import { apiFetch } from "../../lib/api";

// Compact CSV Imports: a thin client over the SAME endpoints desktop's CSV
// Templates tab uses for its pending queue. Nothing here parses, maps or
// validates a CSV — the server's template engine does, and the import
// re-parses the stored file itself, refusing it unless the result still
// matches the group shown here. There is no upload: files arrive from
// desktop or the GrowLink Agent.
//
//   GET    /api/csv-templates/pending              pending lots, each with the server's preview   (yield:view)
//   POST   /api/csv-templates/preview              re-run a lot's template on its stored file    (yield:view)
//   POST   /api/csv-templates/import                import one group, re-validated                (yield:edit)
//   DELETE /api/agent-pending-imports/:id          remove a lot from the queue only               (yield:edit)
//   GET    /api/csv-templates/source-files         recent files and their status                 (yield:view)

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

export type GroupImportOutcome =
  | { groupKey: string; ok: true; mode: "create" | "append"; group: CsvGroup }
  | { groupKey: string; ok: false; message: string; group: CsvGroup };

// ---------------------------------------------------------------------------
// Recent Imports
// ---------------------------------------------------------------------------

export type RecentSourceStatus = "imported" | "pending" | "needs_template" | "not_queued";

export type RecentSourceFile = {
  id: string;
  filename: string;
  uploadedAt: string;
  rowCount: number | null;
  status: RecentSourceStatus;
  templateName: string | null;
};

/** The server's default (desktop's source list shows the same 25). */
export const RECENT_LIMIT = 25;
export const RECENT_IMPORTS_URL = `/api/csv-templates/source-files?limit=${RECENT_LIMIT}`;

export const STATUS_LABELS: Record<RecentSourceStatus, string> = {
  imported: "Imported",
  pending: "Awaiting review",
  needs_template: "Needs template",
  not_queued: "Not imported"
};

// ---------------------------------------------------------------------------
// Pending Imports
// ---------------------------------------------------------------------------

export const PENDING_URL = "/api/csv-templates/pending";
export const pendingLotUrl = (id: string) => `/api/agent-pending-imports/${encodeURIComponent(id)}`;

/** One pending lot (an agent_pending_imports row), as GET /api/csv-templates/pending returns it. */
export type PendingLot = {
  id: string;
  sourceFilename: string;
  sourceFileId: string | null;
  uploadedAt: string;
  needsTemplate: boolean;
  templateId: string | null;
  templateName: string | null;
  templateVersion: number | null;
  preview: CsvPreview | null;
  error: string | null;
};

export type PendingLotStatus = "ready" | "issues" | "already_imported" | "needs_template" | "unchecked";

export const PENDING_STATUS_LABELS: Record<PendingLotStatus, string> = {
  ready: "Ready to import",
  issues: "Has issues",
  already_imported: "Already imported",
  needs_template: "Needs template",
  unchecked: "Couldn't check"
};

/**
 * The server's own "Lot … has already been imported" check: the preview's
 * blocking duplicate_raw_kg issue, raised only when a group's lot number
 * already has a yield_import_runs claim.
 */
export function isAlreadyImported(preview: CsvPreview | null): boolean {
  return !!preview && preview.validationIssues.some((i) => i.code === "duplicate_raw_kg");
}

export function pendingLotStatus(lot: Pick<PendingLot, "needsTemplate" | "preview" | "error">): PendingLotStatus {
  if (lot.needsTemplate) return "needs_template";
  if (!lot.preview || lot.error) return "unchecked";
  if (isAlreadyImported(lot.preview)) return "already_imported";
  return canImportPreview(lot.preview) ? "ready" : "issues";
}

/** The lot numbers in a pending file, from the server's preview; empty when it has none (e.g. no template yet). */
export function lotNumbers(preview: CsvPreview | null): string[] {
  return preview ? Array.from(new Set(preview.groups.map((g) => g.lotNumber).filter((n): n is string => !!n))) : [];
}

/** Delete is offered for a pending lot unless the server's preview says it has already been imported. */
export function canDeletePendingLot(lot: Pick<PendingLot, "preview">): boolean {
  return !isAlreadyImported(lot.preview);
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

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

export async function previewCsv(sourceFileId: string, templateId: string): Promise<CsvPreview> {
  const result = await send<{ preview: CsvPreview }>(
    "/api/csv-templates/preview",
    { method: "POST", body: JSON.stringify({ sourceFileId, templateId }) },
    "GrowLink couldn't check this lot right now. Try again."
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

/** Removes the lot from the pending queue (desktop's Remove). Never touches yield entries or import runs. */
export async function deletePendingLot(id: string): Promise<void> {
  await send<{ success: boolean }>(pendingLotUrl(id), { method: "DELETE" }, "This pending lot couldn't be deleted right now. Try again.");
}

// ---------------------------------------------------------------------------
// Display: every figure is read straight from the server's preview.
// ---------------------------------------------------------------------------

export type PreviewSummary = {
  rowCount: number;
  includedRows: number;
  ignoredRows: number;
  mappedKg: number;
  ignoredKg: number;
  firstPackDate: string | null;
  lastPackDate: string | null;
  groupCount: number;
  lots: string[];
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
  return {
    rowCount: groups.reduce((n, g) => n + g.rows.length, 0),
    includedRows: countRows(groups, "included"),
    ignoredRows: countRows(groups, "ignored"),
    mappedKg: sumKg(groups),
    ignoredKg: groups.reduce((kg, g) => kg + g.reconciliation.ignoredKg, 0),
    firstPackDate: dates[0] ?? null,
    lastPackDate: dates[dates.length - 1] ?? null,
    groupCount: groups.length,
    lots: lotNumbers(preview)
  };
}

/** True only when the server said so AND there is something to import. */
export function canImportPreview(preview: CsvPreview): boolean {
  return preview.canImport && preview.validationIssues.length === 0 && preview.groups.length > 0;
}

/** The engine's own messages are written for people; this one is reworded for a phone, where template setup isn't available. */
export function issueMessage(issue: CsvIssue): string {
  if (issue.code === "layout_mismatch") {
    return "This file's layout doesn't match its template. Review it in CSV Templates in GrowLink on desktop.";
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
