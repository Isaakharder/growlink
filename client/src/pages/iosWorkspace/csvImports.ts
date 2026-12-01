// Recent CSV imports as the read-only iOS CSV Imports page shows them:
// GET /api/csv-templates/source-files, the same list desktop's CSV Templates
// page reads. Read-only: nothing here uploads, previews or imports.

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

export function formatUploadedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
