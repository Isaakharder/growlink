// GrowLink Owner dashboard: feature access per customer organization.
// Server: server/src/routes/adminFeatureAccess.ts (platform admins only).
import { apiFetch } from "../../lib/api";

export type FeatureStatus = "live" | "coming_soon";
export type CatalogFeature = { key: string; name: string; description: string; status: FeatureStatus };
export type Enforcement = "log" | "enforce";

export type CustomerRow = {
  id: string;
  name: string;
  createdAt: string;
  memberCount: number;
  ownerEmails: string[];
  features: Record<string, { enabled: boolean; updatedAt: string | null }>;
  lastChangedAt: string | null;
};

export type CustomersResponse = {
  enforcement: Enforcement;
  changesAllowed: boolean;
  features: CatalogFeature[];
  customers: CustomerRow[];
};

export type AccessEvent = {
  id: string;
  organizationId: string;
  organizationName: string;
  feature: string;
  previousEnabled: boolean;
  enabled: boolean;
  reason: string;
  actorUserId: string | null;
  actorEmail: string | null;
  source: "owner_dashboard" | "rollout_seed";
  createdAt: string;
};

export type CustomerFeature = CatalogFeature & {
  enabled: boolean;
  updatedAt: string | null;
  updatedByEmail: string | null;
  usersWithAccess: number;
  usersWithStoredPermissions: number;
  usage: { records: Record<string, number>; totalRecords: number; hasSavedData: boolean; lastActivityAt: string | null };
};

export type CustomerDetailResponse = {
  enforcement: Enforcement;
  changesAllowed: boolean;
  organization: { id: string; name: string; createdAt: string; memberCount: number; ownerEmails: string[] };
  features: CustomerFeature[];
  history: AccessEvent[];
};

export type FeatureCustomersResponse = {
  enforcement: Enforcement;
  changesAllowed: boolean;
  feature: CatalogFeature;
  totalOrganizations: number;
  organizations: {
    id: string;
    name: string;
    enabledSince: string;
    enabledByEmail: string | null;
    usersWithAccess: number;
    lastActivityAt: string | null;
    hasSavedData: boolean;
  }[];
};

export type StatusResponse = {
  enforcement: Enforcement;
  changesAllowed: boolean;
  features: CatalogFeature[];
  rollout: {
    trackingSince: string;
    lookupErrors: { count: number; lastAt: string | null };
    wouldBlock: { organizationId: string; feature: string; count: number; firstAt: string; lastAt: string; lastPath: string; lastMethod: string; roles: string[] }[];
  };
};

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(path, init);
  const body = (await res.json().catch(() => ({}))) as { message?: string; code?: string };
  if (!res.ok) {
    throw new ApiError(typeof body.message === "string" ? body.message : `Request failed (${res.status}).`, res.status, body.code);
  }
  return body as T;
}

export const ownerApi = {
  status: () => request<StatusResponse>("/api/admin/feature-access/status"),
  customers: () => request<CustomersResponse>("/api/admin/feature-access/customers"),
  customer: (organizationId: string) =>
    request<CustomerDetailResponse>(`/api/admin/feature-access/customers/${encodeURIComponent(organizationId)}`),
  feature: (featureKey: string) =>
    request<FeatureCustomersResponse>(`/api/admin/feature-access/features/${encodeURIComponent(featureKey)}`),
  events: (filter: { organizationId?: string; feature?: string } = {}) => {
    const q = new URLSearchParams();
    if (filter.organizationId) q.set("organizationId", filter.organizationId);
    if (filter.feature) q.set("feature", filter.feature);
    const qs = q.toString();
    return request<{ events: AccessEvent[] }>(`/api/admin/feature-access/events${qs ? `?${qs}` : ""}`);
  },
  setAccess: (organizationId: string, featureKey: string, body: { enabled: boolean; reason: string; confirmOrganizationName?: string }) =>
    request<{ result: { changed: boolean; enabled: boolean } }>(
      `/api/admin/feature-access/customers/${encodeURIComponent(organizationId)}/features/${encodeURIComponent(featureKey)}`,
      { method: "PUT", body: JSON.stringify(body) }
    )
};

export function formatDate(value: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString();
}

export function formatDateTime(value: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

export const CHANGES_DISABLED_REASON =
  "Grant and revoke unlock once server enforcement is on (FEATURE_ACCESS_ENFORCEMENT=enforce), so a revoke can't look done while requests are still allowed.";
