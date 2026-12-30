import { apiFetch } from "../../lib/api";
import { CatalogError } from "./catalogApi";

// Product requests (A3c-2, migration 0182).
//   Customers: /api/ipm/catalog/requests: their own organization's requests only
//              (IPM, ipm:view to read, ipm:edit to send or answer).
//   GrowLink:  /api/platform/library/requests: the queue for every
//              organization (catalog:review_requests).
// Uploaded files are private and unverified: GrowLink staff check the source
// before anything reaches the catalog, through the normal publishing flow.

export type RequestKind = "chemical" | "biological" | "manufacturer" | "supplier" | "package_size" | "correction";
export type RequestStatus = "submitted" | "in_review" | "needs_info" | "added" | "already_available" | "declined";

export const KIND_LABELS: Record<RequestKind, string> = {
  chemical: "Missing chemical",
  biological: "Missing biological",
  manufacturer: "Missing manufacturer",
  supplier: "Missing supplier",
  package_size: "Additional package size",
  correction: "Correction to product information"
};

export const STATUS_LABELS: Record<RequestStatus, string> = {
  submitted: "Submitted",
  in_review: "In review",
  needs_info: "More information required",
  added: "Approved and added",
  already_available: "Already available",
  declined: "Declined"
};

export const STATUS_PILL: Record<RequestStatus, string> = {
  submitted: "draft", in_review: "draft", needs_info: "warning", added: "active", already_available: "active", declined: "archived"
};

export const OPEN_STATUSES: RequestStatus[] = ["submitted", "in_review", "needs_info"];
export const MAX_FILES = 3;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const FILE_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";

export type RequestSummary = {
  id: string; kind: RequestKind; status: RequestStatus; subject: string; registrationNumber: string | null;
  manufacturerName: string | null; supplierName: string | null; website: string | null; details: string | null;
  createdAt: string; statusChangedAt: string; unread: boolean;
  product: { id: string; tradeName: string } | null;
  availableProduct: { id: string; tradeName: string; library: string; enabled: boolean } | null;
  availableDirectoryName: string | null;
  availablePackage?: { sizeValue: number | string | null; sizeUnit: string | null; containerType: string | null } | null;
};
export type RequestFile = { id: string; filename: string; mimeType: string; sizeBytes: number; createdAt: string; sha256?: string };
export type RequestEvent = {
  id?: string; action: "submitted" | "file_added" | "customer_reply" | "staff_reply" | "status_changed" | "linked" | "internal_note";
  side: "customer" | "staff"; fromStatus: RequestStatus | null; toStatus: RequestStatus | null; message: string | null;
  filename?: string | null; createdAt: string; visibleToCustomer?: boolean; actorEmail?: string | null; details?: Record<string, unknown>;
};
export type RequestDetail = RequestSummary & { events: RequestEvent[]; files: RequestFile[] };

export type QueueItem = {
  id: string; kind: RequestKind; status: RequestStatus; subject: string; registrationNumber: string | null;
  organizationId: string; organizationName: string; createdAt: string; statusChangedAt: string; version: number;
  linkedProductId: string | null; fileCount: number; awaitingStaff: boolean;
};
export type StaffPackage = { packageKey: string; sizeValue: number | string | null; sizeUnit: string | null; containerType: string | null; newSinceRequest: boolean };
export type StaffRequest = Omit<RequestDetail, "unread" | "availableProduct" | "availableDirectoryName" | "availablePackage" | "product"> & {
  version: number; organizationId: string; organizationName: string; createdByEmail: string | null;
  product: { id: string; status: string; tradeName: string } | null;
  linkedProduct: { id: string; status: string; library: string; tradeName: string } | null;
  linkedManufacturer: { id: string; name: string; status: string } | null;
  linkedSupplier: { id: string; name: string; status: string } | null;
  linkedPackageKey?: string | null;
  /** Package size and correction requests: a newer version was published since the customer asked. */
  productUpdatedSinceRequest?: boolean | null;
  /** Package size requests: the packages of the product's published version. */
  packages?: StaffPackage[] | null;
  related: { id: string; status: RequestStatus; subject: string; kind: RequestKind; organizationName: string; createdAt: string }[];
};
export type StaffChange = {
  expectedVersion: number; status?: RequestStatus | null; message?: string | null; internalNote?: string | null;
  link?: { productId: string | null } | { manufacturerId: string | null } | { supplierId: string | null } | { packageKey: string | null } | null;
};

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(`/api${path}`, init);
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new CatalogError(
      typeof body.message === "string" ? body.message : `Request failed (${res.status}).`,
      res.status,
      typeof body.code === "string" ? body.code : undefined
    );
  }
  return body as T;
}

function form(fields: Record<string, string | null | undefined>, files: File[]): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== null && v !== undefined && v.trim() !== "") f.append(k, v.trim());
  for (const file of files) f.append("files", file);
  return f;
}
const qs = (params: Record<string, string | null | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) s.set(k, v);
  const out = s.toString();
  return out ? `?${out}` : "";
};

export type NewRequest = {
  kind: RequestKind; subject: string; registrationNumber?: string; manufacturerName?: string; supplierName?: string;
  website?: string; details?: string; productId?: string | null;
};

export const requestsApi = {
  list: (status = "all") => call<{ total: number; unread: number; items: RequestSummary[] }>(`/ipm/catalog/requests${qs({ status })}`),
  detail: (id: string) => call<RequestDetail>(`/ipm/catalog/requests/${encodeURIComponent(id)}`),
  create: (r: NewRequest, files: File[]) =>
    call<{ requestId: string }>("/ipm/catalog/requests", { method: "POST", body: form({ ...r, productId: r.productId ?? null }, files) }),
  reply: (id: string, message: string, files: File[]) =>
    call<{ requestId: string }>(`/ipm/catalog/requests/${encodeURIComponent(id)}/reply`, { method: "POST", body: form({ message }, files) }),
  fileLink: (fileId: string) => call<{ url: string }>(`/ipm/catalog/request-files/${encodeURIComponent(fileId)}/file`)
};

export const staffRequestsApi = {
  queue: (p: { status?: string; kind?: string; q?: string; linkedProductId?: string; offset?: number }) =>
    call<{ total: number; counts: Partial<Record<RequestStatus, number>>; items: QueueItem[] }>(
      `/platform/library/requests${qs({ ...p, offset: p.offset ? String(p.offset) : null })}`
    ),
  detail: (id: string) => call<StaffRequest>(`/platform/library/requests/${encodeURIComponent(id)}`),
  update: (id: string, change: StaffChange) =>
    call<{ version: number; status: RequestStatus }>(`/platform/library/requests/${encodeURIComponent(id)}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change)
    }),
  fileLink: (fileId: string) => call<{ url: string }>(`/platform/library/request-files/${encodeURIComponent(fileId)}/file`)
};

/** "20 L drum" */
export function packageLabel(p: { sizeValue: number | string | null; sizeUnit: string | null; containerType: string | null }): string {
  const size = p.sizeValue !== null && p.sizeValue !== undefined ? `${Number(p.sizeValue)} ${p.sizeUnit === "US_gal" ? "US gal" : p.sizeUnit ?? ""}`.trim() : "";
  return [size, p.containerType ? p.containerType.toLowerCase() : ""].filter(Boolean).join(" ") || "Package";
}

/** Check files before sending: the server checks again, by content. */
export function checkFiles(files: File[]): string | null {
  if (files.length > MAX_FILES) return `Attach up to ${MAX_FILES} files at a time.`;
  for (const f of files) {
    if (!FILE_ACCEPT.split(",").includes(f.type)) return `"${f.name}" isn't a PDF, JPEG, PNG or WebP file.`;
    if (f.size > MAX_FILE_BYTES) return `"${f.name}" is larger than 10 MB.`;
  }
  return null;
}

export function eventLabel(e: RequestEvent, audience: "customer" | "staff"): string {
  switch (e.action) {
    case "submitted": return "Request sent";
    case "file_added": return `File added: ${e.filename ?? (e.details?.filename as string | undefined) ?? "file"}`;
    case "customer_reply": return audience === "customer" ? "Your organization replied" : "Customer replied";
    case "staff_reply": return audience === "customer" ? "GrowLink replied" : "Reply sent to customer";
    case "status_changed": return `Status: ${e.toStatus ? STATUS_LABELS[e.toStatus] : "changed"}`;
    case "linked": return "Linked to a catalog record";
    case "internal_note": return "Internal note (GrowLink only)";
  }
}
