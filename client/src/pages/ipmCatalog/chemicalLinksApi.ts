import { apiFetch } from "../../lib/api";
import { CatalogError, type CatalogVersion } from "./catalogApi";
import type { RequestStatus } from "./requestsApi";

// Linking existing Pest Control chemicals to the published catalog
// (/api/pest/catalog-links, A3d). The server checks IPM access, Pest Control
// and IPM permissions, and takes the organization from the session. Linking
// never changes the chemical, its stock, jobs or spray records.

export type LegacyChemical = {
  id: string; name: string; active: boolean; chemicalType: string | null; chemicalGroup: string | null;
  activeIngredients: string | null; registrationNumber: string | null; inventoryQty: number; inventoryUnit: string;
  phi: string | null; rei: string | null; hasLabel: boolean;
};

export type LinkInfo = {
  productId: string; productStatus: "published" | "archived"; tradeName: string; linkedVersionId: string; linkedVersionNumber: number;
  currentVersionId: string; currentVersionNumber: number; newerVersion: boolean; registered: boolean; packageKey: string | null;
  package: { sizeValue: number | null; sizeUnit: string | null; containerType: string | null } | null;
  packageInCurrentVersion: boolean; organizationProductStatus: "enabled" | "disabled" | null; linkedAt: string;
};

export type RegistrationMatch = "match" | "conflict" | "legacy_missing" | "catalog_missing";
export type Signal = "registration" | "requested" | "name" | "name_partial" | "active";

export type Candidate = {
  productId: string; status: "published" | "archived"; library: string; score: number | null; signals: Signal[];
  registrationMatch: RegistrationMatch; registered: boolean; version: CatalogVersion;
  mine: null | { status: "enabled" | "disabled"; version: number; acknowledgedVersionId: string | null; acknowledgedVersionNumber: number | null };
  linkedChemicals: number;
};

export type OpenRequest = { id: string; status: RequestStatus; subject: string; createdAt: string; madeForChemical: boolean };
export type LinkStatus = "linked" | "suggested" | "requested" | "not_in_catalog";

/** Whether the organization may use a product, in its regulatory country (0185). */
export type Eligibility = {
  status: "eligible" | "commercially_discontinued" | "ineligible" | "unknown" | "unlinked";
  allowed: boolean;
  reason: string | null;
  country?: string | null;
  registrationNumber?: string | null;
  registrationStatus?: string | null;
  /** number: the chemical's own number; only_registration: it has none and the product has one registration there. */
  registrationBasis?: "number" | "only_registration" | null;
  /** Blocked only because the chemical's own number is wrong or missing: an owner or admin can correct it. */
  correctable?: boolean;
};

export const ELIGIBILITY_TEXT: Record<Eligibility["status"], string> = {
  eligible: "Can be used",
  commercially_discontinued: "No longer sold: stock can be used",
  ineligible: "Can't be used",
  unknown: "Can't be used until confirmed",
  unlinked: "Not linked"
};

export type OverviewItem = {
  chemical: LegacyChemical; status: LinkStatus; linkVersion: number | null; link: LinkInfo | null; suggestionCount: number;
  topSuggestion: { productId: string; tradeName: string; signals: Signal[]; registrationMatch: RegistrationMatch } | null;
  openRequest: OpenRequest | null;
  eligibility?: Eligibility | null;
};
export type Overview = {
  progress: { total: number; linked: number; suggested: number; requested: number; notInCatalog: number };
  items: OverviewItem[];
  regulatoryCountry?: string | null;
};

export type LinkSettings = { regulatoryCountry: string | null; countries: { code: string; authority: string; name: string }[] };

export type HistoryEvent = {
  action: "linked" | "relinked" | "updated" | "unlinked" | "requested" | "registration_corrected"; productId: string | null; tradeName: string | null;
  versionNumber: number | null; packageKey: string | null; previousTradeName: string | null; previousVersionNumber: number | null;
  previousPackageKey: string | null; registrationMatch: RegistrationMatch | null; reason: string | null;
  details: { enabled?: "created" | "re_enabled" | "already"; acknowledged?: boolean; requestId?: string; previousNumber?: string | null; number?: string };
  actorName: string; createdAt: string;
};

export type Detail = {
  chemical: LegacyChemical; linkVersion: number | null; link: LinkInfo | null; linked: Candidate | null; suggestions: Candidate[];
  candidate: Candidate | null; openRequest: OpenRequest | null;
  requests: { id: string; status: RequestStatus; subject: string; createdAt: string; linkedProductId: string | null }[];
  history: HistoryEvent[];
  eligibility?: Eligibility;
  productEligibility?: Record<string, Eligibility>;
  regulatoryCountry?: string | null;
};

export type LinkBody = {
  productId: string; versionId: string; packageKey: string | null; expectedVersion: number | null;
  enable: boolean; acknowledge: boolean; reason: string;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(`/api/pest/catalog-links${path}`, init);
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
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const chemicalLinksApi = {
  overview: () => request<Overview>(""),
  settings: () => request<LinkSettings>("/settings"),
  saveCountry: (regulatoryCountry: string) =>
    request<LinkSettings>("/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ regulatoryCountry }) }),
  detail: (chemicalId: string, productId?: string | null) =>
    request<Detail>(`/${chemicalId}${productId ? `?productId=${encodeURIComponent(productId)}` : ""}`),
  link: (chemicalId: string, body: LinkBody) =>
    request<{ action: string; linkVersion: number; registrationMatch: RegistrationMatch }>(`/${chemicalId}/link`, post(body)),
  unlink: (chemicalId: string, expectedVersion: number, reason: string) =>
    request<{ linkVersion: number }>(`/${chemicalId}/unlink`, post({ expectedVersion, reason })),
  correctRegistration: (chemicalId: string, expectedVersion: number, registrationNumber: string, reason: string) =>
    request<{ linkVersion: number; onLinkedProduct: boolean; eligibility: Eligibility }>(`/${chemicalId}/registration-correction`, post({ expectedVersion, registrationNumber, reason })),
  requestProduct: (chemicalId: string, body: { subject: string; registrationNumber: string; manufacturerName: string; details: string }) =>
    request<{ requestId: string }>(`/${chemicalId}/request`, post(body))
};

export const STATUS_TEXT: Record<LinkStatus, string> = {
  linked: "Linked",
  suggested: "Suggested match",
  requested: "Requested",
  not_in_catalog: "Not in the catalog yet"
};

export const SIGNAL_TEXT: Record<Signal, string> = {
  registration: "Same registration number",
  requested: "Added for your request",
  name: "Same name",
  name_partial: "Similar name",
  active: "Shares an active ingredient (hint only)"
};

// ── comparison ───────────────────────────────────────────────────────────────

export type CompareState = "same" | "different" | "missing" | "info";
export type CompareRow = { label: string; legacy: string; catalog: string; state: CompareState; note?: string };

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "");
const NOT_RECORDED = "Not recorded in Pest Control";

function formatQty(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString("en-US", { maximumFractionDigits: 3 }) : String(value);
}

/**
 * The legacy chemical against a catalog version, field by field. Nothing is
 * inferred: a value missing from the legacy record is shown as missing, not
 * matched or mismatched.
 */
export function compareRows(chemical: LegacyChemical, candidate: Candidate): CompareRow[] {
  const v = candidate.version;
  const names = [v.tradeName, ...v.names.map((n) => n.name)];
  const regs = v.registrations.map((r) => `${r.authorityCode} ${r.registrationNumber}${r.registrationStatus ? ` (${r.registrationStatus})` : ""}`);
  const actives = v.actives.map((a) =>
    `${a.ingredientName}${a.concentrationValue != null ? ` ${a.concentrationValue} ${a.concentrationUnit ?? ""}`.trimEnd() : ""}`);
  const groups = v.actives.filter((a) => a.resistanceGroup).map((a) => `${a.resistanceScheme} ${a.resistanceGroup}`);
  const legacyActives = norm(chemical.activeIngredients);
  const hasLabel = v.documents.some((d) => d.role === "label");

  const regState: CompareState = candidate.registrationMatch === "match" ? "same"
    : candidate.registrationMatch === "conflict" ? "different"
    : candidate.registrationMatch === "legacy_missing" ? "missing" : "info";

  return [
    {
      label: "Name",
      legacy: chemical.name,
      catalog: names.join(" · "),
      state: names.some((n) => norm(n) === norm(chemical.name)) ? "same" : "different"
    },
    {
      label: "Registration",
      legacy: chemical.registrationNumber ?? NOT_RECORDED,
      catalog: regs.length ? regs.join(" · ") : "None listed",
      state: regState,
      note: candidate.registrationMatch === "conflict" ? "The numbers differ: a reason is required to link." : undefined
    },
    { label: "Manufacturer", legacy: NOT_RECORDED, catalog: v.manufacturerName ?? "—", state: "missing" },
    {
      label: "Active ingredients",
      legacy: chemical.activeIngredients ?? NOT_RECORDED,
      catalog: actives.length ? actives.join(" · ") : "—",
      state: !chemical.activeIngredients ? "missing"
        : v.actives.length > 0 && v.actives.every((a) => legacyActives.includes(norm(a.ingredientName))) ? "same" : "different"
    },
    {
      label: "Category",
      legacy: chemical.chemicalType ?? NOT_RECORDED,
      catalog: v.category ?? "—",
      state: !chemical.chemicalType ? "missing" : norm(chemical.chemicalType) === norm(v.category) ? "same" : "different"
    },
    {
      label: "Resistance group",
      legacy: chemical.chemicalGroup ?? NOT_RECORDED,
      catalog: groups.length ? groups.join(" · ") : "—",
      state: !chemical.chemicalGroup ? "missing"
        : v.actives.some((a) => norm(a.resistanceGroup) === norm(chemical.chemicalGroup)) ? "same" : "different",
      note: chemical.chemicalGroup ? "Pest Control doesn't record whether a group is FRAC, IRAC or HRAC." : undefined
    },
    { label: "Formulation", legacy: NOT_RECORDED, catalog: v.formulation ?? "—", state: "missing" },
    {
      label: "Label",
      legacy: chemical.hasLabel ? "Label PDF on file (not verified)" : "No label PDF",
      catalog: hasLabel ? "Verified label" : "No verified label",
      state: "info"
    },
    {
      label: "In stock",
      legacy: `${formatQty(Number(chemical.inventoryQty))} ${chemical.inventoryUnit}`,
      catalog: "—",
      state: "info",
      note: "Stock stays with this chemical. It isn't changed by linking and isn't a package size."
    }
  ];
}

export function packageText(p: { sizeValue: number | null; sizeUnit: string | null; containerType: string | null } | null | undefined): string {
  if (!p) return "No package";
  const size = p.sizeValue != null && p.sizeUnit ? `${p.sizeValue} ${p.sizeUnit}` : "Size not stated";
  return p.containerType ? `${size} ${p.containerType}` : size;
}
