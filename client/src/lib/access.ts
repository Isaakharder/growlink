// The signed-in user's access, from GET /api/me/access, plus the last copy
// kept on this device per user so an offline launch still knows which
// organization and features the user had (and which organization queued
// offline entries belong to).
import { apiFetch } from "./api";
import { supabase } from "./supabase";
import { type FeatureKey, FEATURE_ACCESS_CHANGED_EVENT, isFeatureKey, LEGACY_AVAILABLE_FEATURES, featureForPermissionKey } from "./features";

export type EnforcementMode = "log" | "enforce";

export type AccessSnapshot = {
  userId: string;
  organizationId: string | null;
  organizationName: string | null;
  role: string | null;
  position: string | null;
  permissions: Record<string, boolean>;
  availableFeatures: FeatureKey[];
  // The server's FEATURE_ACCESS_ENFORCEMENT when it answered; null if unknown.
  enforcement: EnforcementMode | null;
  // "server": fresh from /me/access. "cached": last copy on this device.
  // "legacy": as before feature access existed (every live feature): an older
  //   server, offline with no saved copy, or a server error in known log-only
  //   mode.
  // "unverified": a server error with the mode not known to be log-only and
  //   no saved result for this account and organization. Role and permissions
  //   come from the membership; feature pages show a retry state rather than
  //   "not enabled", because an error is not a revocation. Menus still list
  //   live features, and the server still decides every request.
  source: "server" | "cached" | "legacy" | "unverified";
  loadedAt: string;
};

// Whether a load produced nothing usable because the server failed, as
// opposed to nobody being signed in (null snapshot either way).
export type AccessState = { snapshot: AccessSnapshot | null; unavailable: boolean };

const STORAGE_PREFIX = "growlink:access:";
// The enforcement mode the server last reported to this device (any account).
const MODE_KEY = "growlink:access-mode";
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
    return {
      ...parsed,
      availableFeatures: (parsed.availableFeatures ?? []).filter(isFeatureKey),
      enforcement: parseMode(parsed.enforcement),
      source: "cached"
    };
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

function parseMode(value: unknown): EnforcementMode | null {
  return value === "log" || value === "enforce" ? value : null;
}

function rememberMode(mode: EnforcementMode) {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    // storage unavailable: the mode just stays unknown
  }
}

/** The enforcement mode the server last reported on this device, if any. */
export function knownEnforcementMode(): EnforcementMode | null {
  try {
    return parseMode(localStorage.getItem(MODE_KEY));
  } catch {
    return null;
  }
}

function setCurrent(snapshot: AccessSnapshot | null) {
  current = snapshot;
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
    enforcement: null,
    source: "legacy",
    loadedAt: new Date().toISOString()
  };
}

/**
 * Loads the user's access from the server. Offline, it uses the copy saved on
 * this device; with a server that has no /me/access, the old direct
 * membership read (all live features, as before). A server error is never
 * treated as a revocation; see AccessSnapshot.source.
 */
export async function loadAccessState(): Promise<AccessState> {
  const {
    data: { session }
  } = await supabase.auth.getSession();
  const userId = session?.user?.id ?? null;
  if (!userId) {
    current = null;
    return { snapshot: null, unavailable: false };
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
      const enforcement = parseMode(body.enforcement);
      if (enforcement) rememberMode(enforcement);
      const snapshot: AccessSnapshot = {
        userId,
        organizationId: typeof body.organizationId === "string" ? body.organizationId : null,
        organizationName: typeof body.organizationName === "string" ? body.organizationName : null,
        role: typeof body.role === "string" ? body.role : null,
        position: typeof body.position === "string" ? body.position : null,
        permissions: toPermissions(body.permissions),
        availableFeatures: Array.isArray(body.availableFeatures) ? body.availableFeatures.filter(isFeatureKey) : [],
        enforcement,
        source: "server",
        loadedAt: new Date().toISOString()
      };
      store(snapshot);
      return { snapshot, unavailable: false };
    }
  }

  if (res && (res.status === 404 || notAnAccessResponse)) {
    // Server without /me/access: behave as before feature access existed.
    const legacy = await legacyLoad(userId).catch(() => null);
    if (legacy) store(legacy);
    return { snapshot: legacy, unavailable: false };
  }

  if (res && (res.status === 401 || res.status === 403)) {
    // Signed out, or not in an organization: nothing to show.
    current = null;
    return { snapshot: null, unavailable: false };
  }

  if (!res) {
    // Offline: the last copy on this device, else as before feature access
    // existed (the server still refuses what the organization doesn't have).
    const cached = readStored(userId);
    if (cached) {
      setCurrent(cached);
      return { snapshot: cached, unavailable: false };
    }
    const legacy = await legacyLoad(userId).catch(() => null);
    setCurrent(legacy);
    return { snapshot: legacy, unavailable: false };
  }

  // The server failed (5xx). Only enforce mode answers FEATURE_CHECK_FAILED.
  const errorBody = (await res.json().catch(() => null)) as { code?: unknown } | null;
  if (errorBody && errorBody.code === "FEATURE_CHECK_FAILED") rememberMode("enforce");

  const legacy = await legacyLoad(userId).catch(() => null);
  // A saved result counts only for the same account and organization.
  const cached = readStored(userId);
  if (cached && (!legacy || cached.organizationId === legacy.organizationId)) {
    setCurrent(cached);
    return { snapshot: cached, unavailable: false };
  }
  if (!legacy) {
    setCurrent(null);
    return { snapshot: null, unavailable: true };
  }
  if (knownEnforcementMode() === "log") {
    // Nothing is blocked in log-only mode: keep navigation as it is today.
    const snapshot: AccessSnapshot = { ...legacy, enforcement: "log" };
    setCurrent(snapshot);
    return { snapshot, unavailable: false };
  }
  const snapshot: AccessSnapshot = { ...legacy, enforcement: knownEnforcementMode(), source: "unverified" };
  setCurrent(snapshot);
  return { snapshot, unavailable: false };
}

/** loadAccessState() for callers that only need the snapshot (e.g. the landing route). */
export async function loadAccess(): Promise<AccessSnapshot | null> {
  return (await loadAccessState()).snapshot;
}
