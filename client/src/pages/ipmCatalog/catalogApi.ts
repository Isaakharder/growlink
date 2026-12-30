import { apiFetch } from "../../lib/api";
import { ApiError } from "../ownerDashboard/api";
import type { Library, LibraryOptions, Version } from "../productLibraries/libraryApi";

// The customer catalog (/api/ipm/catalog, A3c-1): GrowLink's published
// chemicals and biologicals, and the organization's own private settings for
// the products it uses. The server checks IPM access and ipm:view / ipm:edit
// on every request, and takes the organization from the session.

export type ChangeKind = "label" | "documents" | "information";
export type AckState = ChangeKind | "not_acknowledged" | null;

export type CatalogItem = {
  id: string; library: Library; status: "published" | "archived"; tradeName: string; manufacturerName: string | null;
  category: string | null; classification: string | null; versionNumber: number; publishedAt: string;
  registrationNumbers: string[]; actives: string[]; organisms: string[]; hasLabel: boolean;
  mine: null | {
    status: "enabled" | "disabled"; displayName: string | null; version: number; changeSinceAcknowledged: AckState;
    optionCount: number; preferredSupplierName: string | null;
  };
};

export type CatalogDocument = {
  documentId: string; role: "label" | "product_sheet" | "safety_data_sheet"; title: string | null; mimeType: string;
  sizeBytes: number; documentDate: string | null; sourceUrl: string | null; verifiedAt: string;
};

/** A published (or earlier published) version, without platform details. */
export type CatalogVersion = Omit<Version, "state" | "basedOnVersionId" | "notes" | "createdAt" | "updatedAt" | "publishedBy" | "publishReason" | "documents" | "manufacturerStatus"> & {
  current: boolean; documents: CatalogDocument[];
};

export type CatalogOption = {
  id: string; supplierId: string | null; supplierName: string | null; supplierActive: boolean | null; accountReference: string | null;
  packageKey: string | null; packageListed: boolean; supplierProductCode: string | null; notes: string | null; preferred: boolean;
};

export type MySettings = {
  id: string; status: "enabled" | "disabled"; displayName: string | null; notes: string | null; version: number;
  enabledAt: string; updatedAt: string; enabledVersionNumber: number; acknowledgedVersionId: string | null;
  acknowledgedVersionNumber: number | null; acknowledgedAt: string | null; changeSinceAcknowledged: AckState; options: CatalogOption[];
};

export type CatalogProduct = {
  id: string; library: Library; status: "published" | "archived"; archivedAt: string | null;
  current: CatalogVersion; viewing: CatalogVersion | null;
  versions: { id: string; versionNumber: number; publishedAt: string; current: boolean; changeFromPrevious: ChangeKind | null }[];
  suppliers: { supplierId: string; supplierName: string; packageKey: string | null; supplierSku: string | null; website: string | null; countryCode: string | null; regions: string[] }[];
  mine: MySettings | null;
  history: { action: string; actorUserId: string; details: Record<string, any>; createdAt: string }[];
  emails: Record<string, string | null>;
};

export type CatalogSupplier = {
  id: string; name: string; countryCode: string | null; regions: string[]; website: string | null;
  accountReference: string | null; accountNotes: string | null; accountVersion: number | null;
};
export type CatalogFilters = { manufacturers: { id: string; name: string }[]; suppliers: CatalogSupplier[] };

export type OptionInput = { supplierId: string | null; packageKey: string | null; supplierProductCode: string | null; notes: string | null; preferred: boolean };

export type SearchParams = {
  library?: Library | ""; scope?: "catalog" | "mine"; status?: "all" | "enabled" | "disabled"; q?: string; manufacturerId?: string;
  supplierId?: string; category?: string; updates?: boolean; limit?: number; offset?: number;
};

export class CatalogError extends ApiError {}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(`/api/ipm/catalog${path}`, init);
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
const send = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const qs = (params: Record<string, string | number | boolean | null | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "" && v !== false) s.set(k, String(v));
  const out = s.toString();
  return out ? `?${out}` : "";
};

type Changed = { productId: string; version: number; status?: string; created?: boolean };

export const catalogApi = {
  options: () => request<LibraryOptions>("/options"),
  filters: () => request<CatalogFilters>("/filters"),
  search: (p: SearchParams) => request<{ total: number; items: CatalogItem[] }>(`/products${qs(p)}`),
  product: (productId: string, versionId?: string | null) => request<CatalogProduct>(`/products/${productId}${qs({ version: versionId })}`),
  documentLink: (documentId: string) => request<{ url: string; expiresInSeconds: number }>(`/documents/${documentId}/file`),
  enable: (productId: string) => request<Changed>(`/products/${productId}/enable`, send("POST", {})),
  disable: (productId: string, expectedVersion: number) => request<Changed>(`/products/${productId}/disable`, send("POST", { expectedVersion })),
  saveSettings: (productId: string, expectedVersion: number, displayName: string, notes: string) =>
    request<Changed>(`/products/${productId}/settings`, send("PUT", { expectedVersion, displayName, notes })),
  saveOptions: (productId: string, expectedVersion: number, options: OptionInput[]) =>
    request<Changed>(`/products/${productId}/options`, send("PUT", { expectedVersion, options })),
  acknowledge: (productId: string, versionId: string) => request<Changed>(`/products/${productId}/acknowledge`, send("POST", { versionId })),
  saveSupplierAccount: (supplierId: string, expectedVersion: number | null, accountReference: string, notes: string) =>
    request<{ supplierId: string; version: number }>(`/supplier-accounts/${supplierId}`, send("PUT", { expectedVersion, accountReference, notes }))
};

export const CHANGE_LABELS: Record<Exclude<AckState, null>, string> = {
  label: "New label",
  documents: "Documents updated",
  information: "Product information updated",
  not_acknowledged: "Label not yet reviewed"
};

export const DOCUMENT_ROLE_LABELS: Record<CatalogDocument["role"], string> = {
  label: "Label",
  product_sheet: "Product sheet",
  safety_data_sheet: "Safety data sheet"
};
