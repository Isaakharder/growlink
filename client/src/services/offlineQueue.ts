import { apiFetch } from "../lib/api";
import { supabase } from "../lib/supabase";
import { getAccessSnapshot, snapshotCan, type AccessSnapshot } from "../lib/access";
import { type FeatureKey, FEATURE_NAMES, isFeatureNotEnabledBody, isFeatureKey } from "../lib/features";

const DB_NAME = "growlink_offline";
const DB_VERSION = 1;
const STORE = "queue";

export type QueueModule = "daily_yield" | "irrigation" | "pest" | "quality" | "food_safety";

export type QueueItem = {
  id: string;
  createdAt: string;
  module: QueueModule;
  url: string;
  method: string;
  body: string;
  // blocked: the server refused it because GrowLink turned the module's
  // feature off for the organization. Kept on the device, never dismissed by
  // "clear failed", and sent again only when the same user in the same
  // organization has the feature and permission back (see releaseBlocked).
  status: "pending" | "failed" | "blocked";
  failureReason?: string;
  blockedFeature?: FeatureKey;
  blockedAt?: string;
  // Organization the user was in when this was queued (from their last
  // known access). Optional: rows queued before this field existed.
  organizationId?: string;
  attempts: number;
  // Who was actually signed in when this action was queued -- captured so a
  // later sync can refuse to submit it under a DIFFERENT identity. Two
  // workers can share one device; without this, an action queued by Worker A
  // could be silently synced under Worker B's session the next time the app
  // comes online after B logs in. Optional only so old queue rows written
  // before this field existed don't hard-fail to read -- see
  // belongsToIdentity below.
  ownerUserId?: string;
};

// Dispatched whenever the queue changes so subscribers can refresh counts.
const QUEUE_CHANGE_EVENT = "growlink:queue-change";

function notifyChange() {
  window.dispatchEvent(new CustomEvent(QUEUE_CHANGE_EVENT));
}

export function onQueueChange(handler: () => void): () => void {
  window.addEventListener(QUEUE_CHANGE_EVENT, handler);
  return () => window.removeEventListener(QUEUE_CHANGE_EVENT, handler);
}

// ── Identity ─────────────────────────────────────────────────────────────────

// Deliberately reads the LOCAL session (no network round-trip), the same
// way apiFetch() resolves its auth header — unlike supabase.auth.getUser(),
// which revalidates against the server and therefore fails while offline.
// Identity tagging has to work precisely while offline, since that's the
// only time an item sits in the queue at all.
async function getCurrentUserId(): Promise<string | null> {
  const {
    data: { session }
  } = await supabase.auth.getSession();
  return session?.user?.id ?? null;
}

// Entries queued before ownerUserId existed (before 2026-07-25) have no owner.
// Nobody can tell whose they are, so they belong to no one: they stay on the
// device (never deleted), but are not shown to, counted for, cleared by or
// sent as whoever signs in next. getUnownedItems() lists them for recovery.
function belongsToCurrentUser(item: QueueItem, currentUserId: string | null): boolean {
  return !!currentUserId && !!item.ownerUserId && item.ownerUserId === currentUserId;
}

// ── IndexedDB helpers ────────────────────────────────────────────────────────

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = (e.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("status", "status", { unique: false });
        store.createIndex("createdAt", "createdAt", { unique: false });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// ── Public API ───────────────────────────────────────────────────────────────

export async function enqueue(
  item: Pick<QueueItem, "module" | "url" | "method" | "body">
): Promise<QueueItem> {
  const userId = await getCurrentUserId();
  // An entry without an owner could never be sent (see belongsToCurrentUser),
  // so refuse it now, while the person can still act, rather than keep it
  // where nobody will see it.
  if (!userId) throw new Error("You're signed out. Sign in again to save this entry.");
  const organizationId = getAccessSnapshot(userId)?.organizationId ?? undefined;
  const db = await openDB();
  const full: QueueItem = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    status: "pending",
    attempts: 0,
    ownerUserId: userId,
    organizationId,
    ...item,
  };
  await tx(db, "readwrite", (store) => store.add(full));
  notifyChange();
  return full;
}

// Every item in IndexedDB, regardless of who queued it -- for diagnostics
// only. UI-facing code should use getVisibleItems()/getQueueCounts() instead
// so a shared device never shows or counts another identity's queue.
export async function getAllItems(): Promise<QueueItem[]> {
  const db = await openDB();
  const items = await tx<QueueItem[]>(db, "readonly", (store) => store.getAll());
  return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

// Items belonging to whoever is currently signed in -- what the UI (badges,
// counts, failure messages) should always read from.
export async function getVisibleItems(): Promise<QueueItem[]> {
  const userId = await getCurrentUserId();
  const items = await getAllItems();
  return items.filter((item) => belongsToCurrentUser(item, userId));
}

/**
 * Entries with no owner (queued before entries were tagged with their
 * account). Not shown to anyone in the app; for support to export and review
 * with the organization. Never sent automatically.
 */
export async function getUnownedItems(): Promise<QueueItem[]> {
  return (await getAllItems()).filter((item) => !item.ownerUserId);
}

export async function getQueueCounts(): Promise<{ pending: number; failed: number; blocked: number }> {
  const items = await getVisibleItems();
  return {
    pending: items.filter((i) => i.status === "pending").length,
    failed: items.filter((i) => i.status === "failed").length,
    blocked: items.filter((i) => i.status === "blocked").length,
  };
}

// Modules that belong to a feature GrowLink grants per organization, and the
// permission keys that allow submitting them (owners/admins always can).
const MODULE_FEATURE: Partial<Record<QueueModule, { feature: FeatureKey; submitPermissions: string[] }>> = {
  food_safety: { feature: "food_safety", submitPermissions: ["mobile:food_safety"] },
};

/**
 * May this blocked item be sent again? Only with access confirmed by the
 * server just now (not the copy on the device), for the same user and the
 * same organization, with the feature enabled and permission to submit.
 */
// A just-blocked item waits this long before it can be released, so a server
// that briefly disagrees with itself can't cause a send/refuse loop.
export const BLOCKED_RELEASE_DELAY_MS = 30 * 1000;

export function canReleaseBlocked(
  item: QueueItem,
  access: AccessSnapshot | null,
  currentUserId: string | null,
  now: number = Date.now()
): boolean {
  if (item.status !== "blocked" || !access || access.source !== "server") return false;
  if (item.blockedAt && now - new Date(item.blockedAt).getTime() < BLOCKED_RELEASE_DELAY_MS) return false;
  if (!currentUserId || access.userId !== currentUserId) return false;
  if (!item.ownerUserId || item.ownerUserId !== currentUserId) return false;
  if (item.organizationId && item.organizationId !== access.organizationId) return false;
  const rule = MODULE_FEATURE[item.module];
  if (!rule) return true;
  if (!access.availableFeatures.includes(rule.feature)) return false;
  return snapshotCan(access, rule.submitPermissions);
}

async function releaseBlocked(db: IDBDatabase, items: QueueItem[], userId: string | null): Promise<number> {
  const access = getAccessSnapshot(userId);
  let released = 0;
  for (const item of items) {
    if (!canReleaseBlocked(item, access, userId)) continue;
    const updated: QueueItem = { ...item, status: "pending", failureReason: undefined, blockedFeature: undefined, blockedAt: undefined };
    await tx(db, "readwrite", (store) => store.put(updated));
    item.status = "pending";
    released++;
  }
  return released;
}

/** The current user's unsent work on this device, e.g. to warn before signing out. */
export async function getUnsentSummary(): Promise<{ pending: number; failed: number; blocked: number; blockedFeatures: string[] }> {
  const items = await getVisibleItems();
  const blocked = items.filter((i) => i.status === "blocked");
  return {
    pending: items.filter((i) => i.status === "pending").length,
    failed: items.filter((i) => i.status === "failed").length,
    blocked: blocked.length,
    blockedFeatures: Array.from(new Set(blocked.map((i) => (i.blockedFeature ? FEATURE_NAMES[i.blockedFeature] : "a feature")))),
  };
}

// HTTP status codes that indicate a permanent failure — no point retrying.
const PERMANENT_FAILURE_CODES = new Set([400, 403, 404, 409, 422]);

export async function syncQueue(): Promise<{ succeeded: number; failed: number; blocked: number }> {
  let succeeded = 0;
  let failed = 0;
  let blocked = 0;

  const userId = await getCurrentUserId();
  const db = await openDB();
  const all = await tx<QueueItem[]>(db, "readonly", (store) => store.getAll());
  const released = await releaseBlocked(db, all, userId);
  const pending = all
    .filter((i) => i.status === "pending")
    // Never submit another user's queued action under the current session --
    // it stays untouched in IndexedDB until that original user is signed in
    // again on this device.
    .filter((i) => belongsToCurrentUser(i, userId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  for (const item of pending) {
    try {
      const res = await apiFetch(item.url, {
        method: item.method,
        body: item.body,
      });

      if (res.ok) {
        await tx(db, "readwrite", (store) => store.delete(item.id));
        succeeded++;
      } else if (PERMANENT_FAILURE_CODES.has(res.status)) {
        const errBody = await res.json().catch(() => null) as { message?: string } | null;
        if (res.status === 403 && isFeatureNotEnabledBody(errBody)) {
          const feature = isFeatureKey(errBody.feature) ? errBody.feature : MODULE_FEATURE[item.module]?.feature;
          const updated: QueueItem = {
            ...item,
            status: "blocked",
            blockedFeature: feature,
            blockedAt: new Date().toISOString(),
            failureReason: errBody.message,
            attempts: item.attempts + 1,
          };
          await tx(db, "readwrite", (store) => store.put(updated));
          blocked++;
          continue;
        }
        const updated: QueueItem = {
          ...item,
          status: "failed",
          failureReason: errBody?.message ?? `HTTP ${res.status}`,
          attempts: item.attempts + 1,
        };
        await tx(db, "readwrite", (store) => store.put(updated));
        failed++;
      }
      // 401 / 5xx / network error — leave as pending, retry next time
    } catch {
      // Network error — item stays pending
    }
  }

  if (succeeded > 0 || failed > 0 || blocked > 0 || released > 0) notifyChange();
  return { succeeded, failed, blocked };
}

export async function clearFailed(): Promise<void> {
  const userId = await getCurrentUserId();
  const db = await openDB();
  const items = await tx<QueueItem[]>(db, "readonly", (store) => store.getAll());
  const failedIds = items
    .filter((i) => i.status === "failed" && belongsToCurrentUser(i, userId))
    .map((i) => i.id);
  for (const id of failedIds) {
    await tx(db, "readwrite", (store) => store.delete(id));
  }
  if (failedIds.length > 0) notifyChange();
}
