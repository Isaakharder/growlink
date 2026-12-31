import { apiFetch } from "../../lib/api";
import { ApiError } from "../ownerDashboard/api";

// GrowLink's central Product Libraries (/api/platform/library). Platform staff
// only; the server checks the permission (and MFA) on every request.

export type Option = { value: string; label: string };
export type Authority = { countryCode: string; authorityCode: string; name: string; numberLabel: string; numberPattern: string };
export type LibraryOptions = Record<
  | "libraries" | "categories" | "classifications" | "concentrationUnits" | "resistanceSchemes" | "registrationStatuses"
  | "documentKinds" | "environments" | "rateUnits" | "rateBases" | "applicationPeriods" | "cumulativeUnits" | "cumulativeBases"
  | "organismTypes" | "situations" | "releaseUnits" | "releaseBases" | "sizeUnits" | "contentUnits" | "nameTypes",
  Option[]
> & { authorities: Authority[] };

export type Library = "crop_protection" | "biological";
export type ProductStatus = "draft" | "published" | "archived";

export type Overview = {
  counts: { library: Library; status: ProductStatus; count: number }[];
  draftsToReview: number;
  missingDocumentation: number;
  possibleDuplicates: number;
  manufacturers: { active: number; archived: number };
  suppliers: { active: number; archived: number };
};

export type ProductRow = {
  id: string; library: Library; status: ProductStatus; version: number; tradeName: string; manufacturerName: string | null;
  category: string | null; classification: string | null; hasDraft: boolean; publishedVersionNumber: number | null;
  registrationNumbers: string[]; actives: string[]; organisms: string[]; missingDocumentation: boolean; updatedAt: string;
};

export type Use = {
  labelDocumentId: string | null; registrationNumber: string | null; crop: string | null; cropGroup: string | null; environment: string | null;
  targets: string[]; applicationMethods: string[]; rateMin: number | null; rateMax: number | null; rateUnit: string | null; rateBasis: string | null;
  reiHours: number | null; reiNote: string | null; phiDays: number | null; phiNote: string | null; maxApplications: number | null;
  maxApplicationsPeriod: string | null; minIntervalDays: number | null; maxCumulativeQuantity: number | null; maxCumulativeUnit: string | null;
  maxCumulativeBasis: string | null; restrictions: string | null; specialInstructions: string | null; labelPageReference: string | null;
};
export type Active = {
  ingredientName: string; strain: string | null; concentrationValue: number | null; concentrationUnit: string | null;
  resistanceScheme: string | null; resistanceGroup: string | null;
};
export type Registration = {
  registrationId?: string; countryCode: string; authorityCode: string; registrationNumber: string; registrant: string | null;
  registrationStatus: string | null; labelDocumentId: string | null;
};
export type Organism = { key: string; scientificName: string; commonName: string | null; organismType: string | null; strain: string | null; lifeStage: string | null };
export type Recommendation = {
  sourceDocumentId: string | null; organismKey: string | null; targetName: string | null; situation: string | null; rateMin: number | null;
  rateMax: number | null; rateQuantityUnit: string | null; rateBasis: string | null; intervalDays: number | null; frequencyNote: string | null; notes: string | null;
};
export type Package = {
  packageKey: string | null; sizeValue: number | null; sizeUnit: string | null; canonicalQuantity?: number | null; canonicalUnit?: string | null;
  containerType: string | null; gtin: string | null; manufacturerSku: string | null; notes: string | null;
  contents: { organismKey: string | null; quantity: number | null; unit: string | null }[];
};
export type Version = {
  id: string; productId: string; state: "draft" | "published" | "superseded" | "discarded"; versionNumber: number | null;
  basedOnVersionId: string | null; tradeName: string; manufacturerId: string | null; manufacturerName: string | null; manufacturerStatus: string | null;
  category: string | null; classification: string | null; formulation: string | null; carrierMaterial: string | null;
  storageTempMinC: number | null; storageTempMaxC: number | null; shelfLifeDays: number | null; releaseMethods: string[];
  description: string | null; notes: string | null; createdAt: string; updatedAt: string; publishedBy: string | null; publishedAt: string | null;
  publishReason: string | null; names: { name: string; nameType: string; note: string | null }[]; actives: Active[];
  registrations: Registration[]; documents: { documentId: string; role: string }[]; uses: Use[]; organisms: Organism[];
  targets: { targetName: string; notes: string | null }[]; recommendations: Recommendation[]; packages: Package[];
};
export type DocumentRow = {
  id: string; kind: string; title: string | null; originalFilename: string; mimeType: string; sizeBytes: number; sha256: string;
  sourceUrl: string | null; documentDate: string | null; verifiedAt: string | null; verifiedBy: string | null; verificationNote: string | null;
  createdAt: string; usedByPublished: boolean;
};
export type Candidate = { id: string; name: string; status: string; library?: Library; reasons: string[]; decision: string | null };
export type Problem = { code: string; message: string };
export type ProductDetail = {
  id: string; library: Library; status: ProductStatus; version: number; publishedVersionId: string | null; draftVersionId: string | null;
  createdAt: string; updatedAt: string; updatedBy: string | null; archivedAt: string | null; draft: Version | null; published: Version | null;
  versions: { id: string; state: Version["state"]; versionNumber: number | null; tradeName: string; createdAt: string; publishedAt: string | null; publishedBy: string | null; publishReason: string | null }[];
  documents: DocumentRow[];
  suppliers: { supplierId: string; supplierName: string; supplierStatus: string; packageKey: string | null; supplierSku: string | null; status: string; notes: string | null }[];
  readiness: Problem[]; duplicates: Candidate[]; emails: Record<string, string | null>;
};
export type DirectoryKind = "manufacturer" | "supplier";
export type DirectoryEntry = {
  id: string; name: string; countryCode: string | null; regions: string[]; website: string | null; contactEmail: string | null;
  contactPhone: string | null; notes: string | null; status: "active" | "archived"; version: number; updatedAt: string;
  productCount: number; publishedProductCount: number;
};
export type LibraryEvent = {
  id: string; entityType: string; entityId: string; productId: string | null; recordName: string | null; action: string; actorEmail: string | null; actorMfa: boolean;
  reason: string | null; details: Record<string, unknown> | null; createdAt: string;
};
export type Review = { otherId: string; decision: "not_duplicate" | "duplicate"; note: string };

/** An API error that may carry readiness problems or duplicates to review. */
export class LibraryError extends ApiError {
  constructor(
    message: string, status: number, code: string | undefined, readonly problems: Problem[] = [], readonly duplicates: Candidate[] = [],
    readonly body: Record<string, unknown> = {}
  ) {
    super(message, status, code);
  }
}

// ── CSV import (A3b-2) ───────────────────────────────────────────────────────

export type ImportKind = "chemicals" | "biologicals" | "manufacturers" | "suppliers";
export type ImportColumn = { name: string; level: "product" | "item" | "record"; type: string; required: boolean; description: string; options: string[] | null };
export type ImportGuide = { limits: { maxBytes: number; maxRows: number }; kinds: { kind: ImportKind; permission: string; columns: ImportColumn[] }[] };
export type ImportSummary = { rows: number; records: number; valid: number; errors: number; exactDuplicates: number; possibleDuplicates: number };
export type ImportRecord = {
  id: string; kind: ImportKind; status: "previewed" | "committed" | "cancelled"; fileName: string; fileSha256: string; fileSizeBytes: number;
  rowCount: number; summary: ImportSummary; result: { imported: number; notSelected: number } | null; createdBy: string | null; createdAt: string;
  committedBy: string | null; committedAt: string | null; cancelledBy: string | null; cancelledAt: string | null; expiresAt: string;
};
export type ImportMessage = { row: number | null; column: string | null; message: string };
export type ImportDuplicate = { id?: string; key?: string; name: string; status?: string; reason: string };
export type ImportGroup = {
  key: string; rows: number[]; name: string | null; status: "valid" | "error" | "exact_duplicate" | "possible_duplicate";
  messages: ImportMessage[]; duplicates: ImportDuplicate[]; payload: Record<string, any> | null;
  outcome: "pending" | "imported" | "not_selected"; entityType: "product" | "manufacturer" | "supplier" | null; entityId: string | null; entityStatus: string | null;
  duplicateNote: string | null;
};
export type ImportDetail = ImportRecord & { previousImports: { id: string; committedAt: string; committedBy: string | null }[]; groups: ImportGroup[] };

export const IMPORT_KIND_LABELS: Record<ImportKind, string> = {
  chemicals: "Chemicals", biologicals: "Biologicals", manufacturers: "Manufacturers", suppliers: "Suppliers"
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(`/api/platform/library${path}`, init);
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new LibraryError(
      typeof body.message === "string" ? body.message : `Request failed (${res.status}).`,
      res.status,
      typeof body.code === "string" ? body.code : undefined,
      Array.isArray(body.problems) ? (body.problems as Problem[]) : [],
      Array.isArray(body.duplicates) ? (body.duplicates as Candidate[]) : [],
      body
    );
  }
  return body as T;
}
const send = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const qs = (params: Record<string, string | number | boolean | null | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "" && v !== false) s.set(k, String(v));
  const out = s.toString();
  return out ? `?${out}` : "";
};

type Saved = { result: { productId: string; version: number; versionId?: string }; duplicates?: Candidate[] };
type Changed = { result: { version: number; versionId?: string; versionNumber?: number; status?: string } };

export const libraryApi = {
  options: () => request<LibraryOptions>("/options"),
  overview: () => request<Overview>("/overview"),
  products: (p: { library: Library; status?: string; q?: string; manufacturerId?: string; supplierId?: string; category?: string; classification?: string; resistanceGroup?: string; missingDocumentation?: boolean; limit?: number; offset?: number }) =>
    request<{ total: number; items: ProductRow[] }>(`/products${qs(p)}`),
  product: (id: string) => request<ProductDetail>(`/products/${encodeURIComponent(id)}`),
  version: (productId: string, versionId: string) => request<Version>(`/products/${encodeURIComponent(productId)}/versions/${encodeURIComponent(versionId)}`),
  create: (library: Library, data: Record<string, unknown>, reason: string) => request<Saved>("/products", send("POST", { library, data, reason })),
  saveDraft: (id: string, data: Record<string, unknown>, reason: string, expectedVersion: number) =>
    request<Saved>(`/products/${encodeURIComponent(id)}/draft`, send("PUT", { data, reason, expectedVersion })),
  discard: (id: string, reason: string, expectedVersion: number) => request<Changed>(`/products/${encodeURIComponent(id)}/discard`, send("POST", { reason, expectedVersion })),
  reviewDuplicates: (id: string, reviews: Review[]) => request<{ duplicates: Candidate[] }>(`/products/${encodeURIComponent(id)}/duplicates`, send("POST", { reviews })),
  publish: (id: string, reason: string, expectedVersion: number) => request<Changed>(`/products/${encodeURIComponent(id)}/publish`, send("POST", { reason, expectedVersion })),
  archive: (id: string, reason: string, expectedVersion: number, archiveKind: "commercial" | "regulatory") =>
    request<Changed>(`/products/${encodeURIComponent(id)}/archive`, send("POST", { reason, expectedVersion, archiveKind })),
  restore: (id: string, reason: string, expectedVersion: number) => request<Changed>(`/products/${encodeURIComponent(id)}/restore`, send("POST", { reason, expectedVersion })),
  setSuppliers: (id: string, links: { supplierId: string; packageKey: string | null; supplierSku: string | null; notes: string | null }[], reason: string, expectedVersion: number) =>
    request<Changed>(`/products/${encodeURIComponent(id)}/suppliers`, send("PUT", { links, reason, expectedVersion })),
  uploadDocument: (id: string, fields: Record<string, string>, file: File) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) if (v) form.append(k, v);
    form.append("file", file);
    return request<{ result: { documentId: string; existing: boolean } }>(`/products/${encodeURIComponent(id)}/documents`, { method: "POST", body: form });
  },
  verifyDocument: (id: string, body: { note: string; sourceUrl: string; documentDate: string }) =>
    request<unknown>(`/documents/${encodeURIComponent(id)}/verify`, send("POST", body)),
  documentLink: (id: string) => request<{ url: string }>(`/documents/${encodeURIComponent(id)}/file`),
  directory: (kind: DirectoryKind, q = "", status = "all") => request<{ items: DirectoryEntry[] }>(`/${kind}s${qs({ q, status })}`),
  saveDirectory: (kind: DirectoryKind, id: string | null, body: { data: Record<string, unknown>; reason: string; expectedVersion?: number; reviews?: Review[] }) =>
    request<{ result: { id: string; version: number } }>(id ? `/${kind}s/${encodeURIComponent(id)}` : `/${kind}s`, send(id ? "PUT" : "POST", body)),
  setDirectoryStatus: (kind: DirectoryKind, id: string, action: "archive" | "restore", reason: string, expectedVersion: number) =>
    request<unknown>(`/${kind}s/${encodeURIComponent(id)}/${action}`, send("POST", { reason, expectedVersion })),
  history: (p: { productId?: string; entityId?: string; entityType?: string; limit?: number; offset?: number } = {}) =>
    request<{ total: number; events: LibraryEvent[] }>(`/history${qs(p)}`),
  importGuide: () => request<ImportGuide>("/imports/guide"),
  imports: (p: { limit?: number; offset?: number } = {}) => request<{ total: number; imports: ImportRecord[] }>(`/imports${qs(p)}`),
  importDetail: (id: string) => request<ImportDetail>(`/imports/${encodeURIComponent(id)}`),
  previewImport: (kind: ImportKind, file: File) => {
    const form = new FormData();
    form.append("kind", kind);
    form.append("file", file);
    return request<ImportDetail>("/imports", { method: "POST", body: form });
  },
  commitImport: (id: string, body: { keys: string[]; duplicateNotes: Record<string, string>; confirmRepeat: boolean }) =>
    request<ImportDetail>(`/imports/${encodeURIComponent(id)}/commit`, send("POST", body)),
  importFileLink: (id: string) => request<{ url: string }>(`/imports/${encodeURIComponent(id)}/file`),
  cancelImport: (id: string) => request<ImportDetail>(`/imports/${encodeURIComponent(id)}/cancel`, send("POST", {}))
};

export const LIBRARY_LABELS: Record<Library, { title: string; path: string }> = {
  crop_protection: { title: "Chemicals", path: "/admin/libraries/chemicals" },
  biological: { title: "Biologicals", path: "/admin/libraries/biologicals" }
};

export function labelFor(options: Option[] | undefined, value: string | null | undefined): string {
  if (!value) return "—";
  return options?.find((o) => o.value === value)?.label ?? value;
}

/** A number the label states, or "Not stated" — never a guessed zero. */
export function stated(value: number | null | undefined, unit = ""): string {
  if (value === null || value === undefined) return "Not stated";
  return `${value}${unit ? ` ${unit}` : ""}`;
}

export const REASON_LABELS: Record<string, string> = {
  same_name: "Same name",
  similar_name: "Similar name",
  same_gtin: "Same GTIN/UPC",
  same_manufacturer_and_actives: "Same manufacturer and active ingredients",
  same_manufacturer_and_organisms: "Same manufacturer and organisms",
  same_registration: "Same registration number",
  same_name_and_manufacturer: "Same name and manufacturer",
  same_name_in_file: "Same name earlier in this file",
  similar_name_in_file: "Similar name earlier in this file"
};
