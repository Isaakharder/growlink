// The signed-in user's access, from GET /api/me/access, plus the last copy
// kept on this device per user so an offline launch still knows which
// organization and features the user had (and which organization queued
// offline entries belong to).
import { apiFetch } from "./api";
import { supabase } from "./supabase";
import { type FeatureKey, FEATURE_ACCESS_CHANGED_EVENT, isFeatureKey, LEGACY_AVAILABLE_FEATURES, featureForPermissionKey } from "./features";

export type AccessSnapshot = {
  userId: string;
  organizationId: string | null;
  organizationName: string | null;
  role: string | null;
  position: string | null;
  permissions: Record<string, boolean>;
  availableFeatures: FeatureKey[];
  // "server": fresh from /me/access. "cached": last copy on this device.
  // "legacy": the server couldn't say (older server); every live feature.
  source: "server" | "cached" | "legacy";
  loadedAt: string;
};

const STORAGE_PREFIX = "growlink:access:";
const ACCESS_SNAPSHOT_EVENT = "growlink:access-snapshot";

let current: AccessSnapshot | null = null;

function toPermissions(raw: unknown): Record<string, boolean> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, v === true]));
}

function readStored(userId: string): AccessSnapshot | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + userId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AccessSnapshot;
    if (parsed?.userId !== userId) return null;
    return { ...parsed, availableFeatures: (parsed.availableFeatures ?? []).filter(isFeatureKey), source: "cached" };
  } catch {
    return null;
  }
}

function store(snapshot: AccessSnapshot) {
  current = snapshot;
  if (snapshot.source === "server") {
    try {
      localStorage.setItem(STORAGE_PREFIX + snapshot.userId, JSON.stringify(snapshot));
    } catch {
      // storage full or unavailable: the in-memory copy still works
    }
  }
  window.dispatchEvent(new CustomEvent(ACCESS_SNAPSHOT_EVENT));
}

/** The most recent access for this user: in memory, else the copy on this device. */
export function getAccessSnapshot(userId: string | null): AccessSnapshot | null {
  if (!userId) return null;
  if (current?.userId === userId) return current;
  return readStored(userId);
}

export function onAccessSnapshot(handler: () => void): () => void {
  window.addEventListener(ACCESS_SNAPSHOT_EVENT, handler);
  return () => window.removeEventListener(ACCESS_SNAPSHOT_EVENT, handler);
}

export function onFeatureAccessChanged(handler: () => void): () => void {
  window.addEventListener(FEATURE_ACCESS_CHANGED_EVENT, handler);
  return () => window.removeEventListener(FEATURE_ACCESS_CHANGED_EVENT, handler);
}

/** Owner/admin, or holds a key; keys of unavailable features never count. */
export function snapshotCan(snapshot: AccessSnapshot, permissionKeys: readonly string[]): boolean {
  const available = new Set(snapshot.availableFeatures);
  const usable = permissionKeys.filter((key) => {
    const feature = featureForPermissionKey(key);
    return !feature || available.has(feature);
  });
  if (usable.length === 0) return false;
  if (snapshot.role === "owner" || snapshot.role === "admin") return true;
  return usable.some((key) => snapshot.permissions[key] === true);
}

async function legacyLoad(userId: string): Promise<AccessSnapshot | null> {
  const { data, error } = await supabase
    .from("memberships")
    .select("organization_id, role, position, permissions")
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as { organization_id: string; role: string; position?: string | null; permissions?: unknown };
  return {
    userId,
    organizationId: row.organization_id,
    organizationName: null,
    role: row.role,
    position: row.position ?? null,
    permissions: toPermissions(row.permissions),
    availableFeatures: [...LEGACY_AVAILABLE_FEATURES],
    source: "legacy",
    loadedAt: new Date().toISOString()
  };
}

/**
 * Loads the user's access from the server. Falls back to the copy on this
 * device when offline, and to the old direct membership read when the
 * server has no /me/access (all live features, as before). Returns null when
 * nobody is signed in or nothing can be determined.
 */
export async function loadAccess(): Promise<AccessSnapshot | null> {
  const {
    data: { session }
  } = await supabase.auth.getSession();
  const userId = session?.user?.id ?? null;
  if (!userId) {
    current = null;
    return null;
  }

  let res: Response | null = null;
  try {
    res = await apiFetch("/api/me/access");
  } catch {
    res = null; // offline
  }

  // Anything that isn't an access response (e.g. an older server's catch-all)
  // is treated like a server without /me/access.
  let notAnAccessResponse = false;
  if (res?.ok) {
    const raw = (await res.json().catch(() => null)) as unknown;
    const body =
      raw && typeof raw === "object" && !Array.isArray(raw) && typeof (raw as { role?: unknown }).role === "string"
        ? (raw as Record<string, unknown>)
        : null;
    notAnAccessResponse = body === null;
    if (body) {
      const snapshot: AccessSnapshot = {
        userId,
        organizationId: typeof body.organizationId === "string" ? body.organizationId : null,
        organizationName: typeof body.organizationName === "string" ? body.organizationName : null,
        role: typeof body.role === "string" ? body.role : null,
        position: typeof body.position === "string" ? body.position : null,
        permissions: toPermissions(body.permissions),
        availableFeatures: Array.isArray(body.availableFeatures) ? body.availableFeatures.filter(isFeatureKey) : [],
        source: "server",
        loadedAt: new Date().toISOString()
      };
      store(snapshot);
      return snapshot;
    }
  }

  if (res && (res.status === 404 || notAnAccessResponse)) {
    // Server without /me/access: behave as before feature access existed.
    const legacy = await legacyLoad(userId).catch(() => null);
    if (legacy) store(legacy);
    return legacy;
  }

  if (res && (res.status === 401 || res.status === 403)) {
    // Signed out, or not in an organization: nothing to show.
    current = null;
    return null;
  }

  // Offline, or the server couldn't check (5xx): last known access on this
  // device, so features the organization doesn't have stay hidden.
  const cached = readStored(userId);
  if (cached) {
    current = cached;
    return cached;
  }
  const legacy = await legacyLoad(userId).catch(() => null);
  if (!legacy) return null;
  // Offline with no saved copy: as before feature access existed (the server
  // still refuses what the organization doesn't have). Server error: keep
  // role and permissions but hide every gated feature until it answers.
  const fallback = res ? { ...legacy, availableFeatures: [] } : legacy;
  current = fallback;
  window.dispatchEvent(new CustomEvent(ACCESS_SNAPSHOT_EVENT));
  return fallback;
}
