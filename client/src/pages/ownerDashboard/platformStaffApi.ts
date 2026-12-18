// GrowLink Owner: platform staff and delegation.
// Server: server/src/routes/platform.ts (Owner with MFA only).
import { apiFetch } from "../../lib/api";
import { ApiError } from "./api";

export type PlatformPermission = {
  key: string;
  name: string;
  description: string;
  requires: string[];
  requiresMfa: boolean;
};

export type StaffMember = {
  userId: string;
  email: string | null;
  status: "active" | "revoked";
  effective: boolean;
  expired: boolean;
  permissions: string[];
  expiresAt: string | null;
  version: number;
  grantedByEmail: string | null;
  updatedByEmail: string | null;
  createdAt: string;
  updatedAt: string;
};

export type StaffEvent = {
  id: string;
  staffUserId: string;
  staffEmail: string | null;
  actorEmail: string | null;
  actorMfa: boolean;
  action: "grant" | "update" | "revoke";
  previousPermissions: string[];
  newPermissions: string[];
  previousExpiresAt: string | null;
  newExpiresAt: string | null;
  version: number;
  reason: string;
  createdAt: string;
};

export type ChangeResult = { result: { changed: boolean; action?: string; version: number } };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(path, init);
  const body = (await res.json().catch(() => ({}))) as { message?: string; code?: string };
  if (!res.ok) {
    throw new ApiError(typeof body.message === "string" ? body.message : `Request failed (${res.status}).`, res.status, body.code);
  }
  return body as T;
}

const send = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body)
});

export const platformStaffApi = {
  staff: () => request<{ permissions: PlatformPermission[]; staff: StaffMember[] }>("/api/platform/staff"),
  events: () => request<{ events: StaffEvent[] }>("/api/platform/staff/events"),
  grant: (body: { email: string; permissions: string[]; expiresAt: string | null; reason: string }) =>
    request<ChangeResult>("/api/platform/staff", send("POST", body)),
  update: (userId: string, body: { permissions: string[]; expiresAt: string | null; reason: string; expectedVersion: number }) =>
    request<ChangeResult>(`/api/platform/staff/${encodeURIComponent(userId)}`, send("PUT", body)),
  revoke: (userId: string, body: { reason: string; expectedVersion: number }) =>
    request<ChangeResult>(`/api/platform/staff/${encodeURIComponent(userId)}/revoke`, send("POST", body))
};

/** Adds what each chosen permission requires. */
export function withRequirements(keys: string[], catalog: PlatformPermission[]): string[] {
  const out = new Set(keys);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of catalog) {
      if (!out.has(p.key)) continue;
      for (const r of p.requires) {
        if (!out.has(r)) {
          out.add(r);
          grew = true;
        }
      }
    }
  }
  return catalog.map((p) => p.key).filter((k) => out.has(k));
}

/** Removes a permission and everything that requires it. */
export function withoutDependents(keys: string[], removed: string, catalog: PlatformPermission[]): string[] {
  const out = new Set(keys);
  const queue = [removed];
  while (queue.length) {
    const key = queue.pop() as string;
    if (!out.delete(key)) continue;
    for (const p of catalog) if (p.requires.includes(key)) queue.push(p.key);
  }
  return catalog.map((p) => p.key).filter((k) => out.has(k));
}
