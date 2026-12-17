import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Unsent Food Safety entries after GrowLink turns Food Safety off: they are
// kept on the device as "blocked" (not failed, not dismissable), and sent
// again only when the same user in the same organization has the feature
// and permission back, confirmed by the server.

const USER = "user-a";
const ORG = "org-1";
let sessionUser: string | null = USER;
let snapshot: Record<string, unknown> | null = null;
let respond: (url: string) => Response = () => new Response("{}", { status: 200 });
const sent: string[] = [];

vi.mock("../../lib/supabase", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: sessionUser ? { user: { id: sessionUser } } : null } }) } }
}));
vi.mock("../../lib/api", () => ({
  apiFetch: async (url: string) => {
    sent.push(url);
    return respond(url);
  }
}));
vi.mock("../../lib/access", async () => {
  const actual = await vi.importActual<typeof import("../../lib/access")>("../../lib/access");
  return { ...actual, getAccessSnapshot: (userId: string | null) => (snapshot && snapshot.userId === userId ? snapshot : null) };
});

// Minimal in-memory IndexedDB: one database, one store keyed by id.
function installFakeIndexedDB() {
  const rows = new Map<string, unknown>();
  const request = (fn: () => unknown) => {
    const r: { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
    queueMicrotask(() => {
      try {
        r.result = fn();
        r.onsuccess?.();
      } catch (e) {
        r.error = e;
        r.onerror?.();
      }
    });
    return r;
  };
  const store = {
    getAll: () => request(() => [...rows.values()].map((v) => structuredClone(v))),
    add: (v: { id: string }) => request(() => {
      if (rows.has(v.id)) throw new Error("duplicate");
      rows.set(v.id, structuredClone(v));
    }),
    put: (v: { id: string }) => request(() => void rows.set(v.id, structuredClone(v))),
    delete: (id: string) => request(() => void rows.delete(id)),
    createIndex: () => undefined
  };
  const db = { objectStoreNames: { contains: () => true }, transaction: () => ({ objectStore: () => store }), createObjectStore: () => store };
  vi.stubGlobal("indexedDB", {
    open: () => {
      const r: { result?: unknown; onsuccess?: () => void } = {};
      queueMicrotask(() => {
        r.result = db;
        r.onsuccess?.();
      });
      return r;
    }
  });
  return rows;
}

const featureOff = () =>
  new Response(JSON.stringify({ code: "FEATURE_NOT_ENABLED", feature: "food_safety", message: "This feature isn't enabled for your organization. Contact GrowLink." }), {
    status: 403,
    headers: { "content-type": "application/json" }
  });

const access = (over: Record<string, unknown> = {}) => ({
  userId: USER,
  organizationId: ORG,
  organizationName: "Northfield",
  role: "member",
  position: null,
  permissions: { "mobile:access": true, "mobile:food_safety": true },
  availableFeatures: ["food_safety"],
  source: "server",
  loadedAt: new Date().toISOString(),
  ...over
});

let rows: Map<string, unknown>;

beforeEach(() => {
  rows = installFakeIndexedDB();
  sessionUser = USER;
  snapshot = access();
  sent.length = 0;
  respond = () => new Response("{}", { status: 200 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function queueFoodSafetyEntry() {
  const q = await import("../offlineQueue");
  return q.enqueue({ module: "food_safety", url: "/api/food-safety/mobile/cleaning-checklist/items/i1/check", method: "POST", body: "{}" });
}

async function blockOne() {
  const q = await import("../offlineQueue");
  const item = await queueFoodSafetyEntry();
  respond = featureOff;
  snapshot = access({ availableFeatures: [] });
  await q.syncQueue();
  return item;
}

function ageBlocked(ms = 60_000) {
  for (const [id, row] of rows) {
    const r = row as { blockedAt?: string };
    if (r.blockedAt) rows.set(id, { ...r, blockedAt: new Date(Date.now() - ms).toISOString() });
  }
}

describe("offline queue and feature access", () => {
  it("records the organization the entry was queued in", async () => {
    const item = await queueFoodSafetyEntry();
    expect(item.organizationId).toBe(ORG);
  });

  it("an entry refused because Food Safety is off is kept as blocked, not failed, and not dismissed", async () => {
    const q = await import("../offlineQueue");
    const item = await blockOne();
    const stored = rows.get(item.id) as { status: string; blockedFeature: string; body: string };
    expect(stored.status).toBe("blocked");
    expect(stored.blockedFeature).toBe("food_safety");
    expect(stored.body).toBe("{}");
    expect(await q.getQueueCounts()).toEqual({ pending: 0, failed: 0, blocked: 1 });
    await q.clearFailed();
    expect(rows.has(item.id)).toBe(true);
  });

  it("is sent again once the same user in the same organization has Food Safety and permission back", async () => {
    const q = await import("../offlineQueue");
    const item = await blockOne();
    ageBlocked();
    respond = () => new Response("{}", { status: 200 });
    snapshot = access();
    sent.length = 0;
    await q.syncQueue();
    expect(sent).toEqual([item.url]);
    expect(rows.has(item.id)).toBe(false);
  });

  it("stays blocked while the feature is off, for another user or organization, without permission, or on unconfirmed access", async () => {
    const q = await import("../offlineQueue");
    const item = await blockOne();
    ageBlocked();
    respond = () => new Response("{}", { status: 200 });
    const cases: [string, Record<string, unknown> | null, string | null][] = [
      ["feature still off", access({ availableFeatures: [] }), USER],
      ["other organization", access({ organizationId: "org-2" }), USER],
      ["no permission", access({ permissions: { "mobile:access": true } }), USER],
      ["device copy only", access({ source: "cached" }), USER],
      ["older server", access({ source: "legacy" }), USER],
      ["no access known", null, USER]
    ];
    for (const [label, snap, user] of cases) {
      snapshot = snap;
      sessionUser = user;
      sent.length = 0;
      await q.syncQueue();
      expect(sent, label).toEqual([]);
      expect((rows.get(item.id) as { status: string }).status, label).toBe("blocked");
    }
    // Another person signed in on the same device: not theirs, never sent.
    sessionUser = "user-b";
    snapshot = access({ userId: "user-b" });
    sent.length = 0;
    await q.syncQueue();
    expect(sent).toEqual([]);
  });

  it("an owner or admin needs no Food Safety key, but still needs the feature", async () => {
    const q = await import("../offlineQueue");
    const item = await blockOne();
    ageBlocked();
    const blocked = rows.get(item.id) as Parameters<typeof q.canReleaseBlocked>[0];
    expect(q.canReleaseBlocked(blocked, access({ role: "admin", permissions: {} }) as never, USER)).toBe(true);
    expect(q.canReleaseBlocked(blocked, access({ role: "owner", permissions: {}, availableFeatures: [] }) as never, USER)).toBe(false);
  });

  it("waits a moment after being blocked before it can be released", async () => {
    const q = await import("../offlineQueue");
    const item = await blockOne();
    const blocked = rows.get(item.id) as Parameters<typeof q.canReleaseBlocked>[0];
    expect(q.canReleaseBlocked(blocked, access() as never, USER)).toBe(false);
    expect(q.canReleaseBlocked(blocked, access() as never, USER, Date.now() + q.BLOCKED_RELEASE_DELAY_MS + 1)).toBe(true);
  });

  it("other refusals still fail as before", async () => {
    const q = await import("../offlineQueue");
    const item = await queueFoodSafetyEntry();
    respond = () => new Response(JSON.stringify({ message: "You do not have permission to access this resource." }), { status: 403, headers: { "content-type": "application/json" } });
    await q.syncQueue();
    expect((rows.get(item.id) as { status: string }).status).toBe("failed");
  });
});

describe("signing out with unsent work", () => {
  it("says the entries are kept on this device, not deleted, and why blocked ones wait", async () => {
    const { unsentWorkMessage } = await import("../../lib/signOut");
    expect(unsentWorkMessage({ pending: 0, failed: 0, blocked: 0 })).toBeNull();
    const message = unsentWorkMessage({ pending: 1, failed: 0, blocked: 2 })!;
    expect(message).toContain("You have 3 entries on this device that haven't been sent.");
    expect(message).toContain("2 entries are waiting because Food Safety isn't enabled for your organization.");
    expect(message).toContain("Signing out won't delete them.");
    expect(message).toContain("blocked entries only after GrowLink restores access");
    expect(message).toContain("They won't appear on any other device.");
  });

  it("asks only when there is unsent work, and respects the answer", async () => {
    const { confirmSignOut } = await import("../../lib/signOut");
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    expect(await confirmSignOut()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    await blockOne();
    expect(await confirmSignOut()).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

// Two accounts on one device: each sees and sends only their own entries.
describe("shared device", () => {
  const B = "user-b";
  const accessB = () => access({ userId: B });
  const yieldEntry = (url: string) => ({ module: "daily_yield" as const, url, method: "POST" as const, body: "{}" });

  it("B can't see A's pending or blocked entries in counts, lists or the sign-out summary", async () => {
    const q = await import("../offlineQueue");
    await queueFoodSafetyEntry();
    await blockOne();
    sessionUser = B;
    snapshot = accessB();
    expect(await q.getVisibleItems()).toEqual([]);
    expect(await q.getQueueCounts()).toEqual({ pending: 0, failed: 0, blocked: 0 });
    expect(await q.getUnsentSummary()).toMatchObject({ pending: 0, failed: 0, blocked: 0 });
    expect((await q.getAllItems()).length).toBe(2); // still on the device, for A
  });

  it("B's sync sends only B's entries and doesn't release A's blocked one; A's are sent when A is back", async () => {
    const q = await import("../offlineQueue");
    await blockOne();
    respond = () => new Response("{}", { status: 503 }); // A's yield entry stays queued
    snapshot = access();
    await q.enqueue(yieldEntry("/api/yield/from-a"));
    await q.syncQueue();

    sessionUser = B;
    snapshot = accessB();
    ageBlocked();
    respond = () => new Response("{}", { status: 200 });
    await q.enqueue(yieldEntry("/api/yield/from-b"));
    sent.length = 0;
    await q.syncQueue();
    expect(sent).toEqual(["/api/yield/from-b"]);
    expect((await q.getAllItems()).map((i) => i.status).sort()).toEqual(["blocked", "pending"]);

    sessionUser = USER;
    snapshot = access();
    sent.length = 0;
    await q.syncQueue(); // releases A's blocked entry, sends A's yield entry
    await q.syncQueue(); // sends the released one
    expect(sent.sort()).toEqual(["/api/food-safety/mobile/cleaning-checklist/items/i1/check", "/api/yield/from-a"]);
  });

  it("B clearing failed entries leaves A's", async () => {
    const q = await import("../offlineQueue");
    await queueFoodSafetyEntry();
    respond = () => new Response("{}", { status: 400 });
    await q.syncQueue();
    sessionUser = B;
    await q.clearFailed();
    expect((await q.getAllItems()).map((i) => i.status)).toEqual(["failed"]);
  });
});

// Entries queued before entries were tagged with their account have no owner.
// Nobody can tell whose they are, so they are kept but belong to no one.
describe("entries without an owner", () => {
  const unowned = (id: string, status: "pending" | "failed" | "blocked") =>
    rows.set(id, {
      id,
      module: "food_safety",
      url: `/api/food-safety/legacy/${id}`,
      method: "POST",
      body: "{}",
      createdAt: "2026-07-01T08:00:00.000Z",
      status,
      attempts: status === "pending" ? 0 : 1,
      ...(status === "blocked" ? { blockedFeature: "food_safety", blockedAt: "2026-07-01T09:00:00.000Z" } : {})
    });

  it("aren't shown, counted, cleared, released or sent for whoever signs in", async () => {
    const q = await import("../offlineQueue");
    unowned("old-pending", "pending");
    unowned("old-failed", "failed");
    unowned("old-blocked", "blocked");
    for (const who of [USER, "user-b"]) {
      sessionUser = who;
      snapshot = access({ userId: who });
      expect(await q.getVisibleItems()).toEqual([]);
      expect(await q.getQueueCounts()).toEqual({ pending: 0, failed: 0, blocked: 0 });
      expect(await q.getUnsentSummary()).toMatchObject({ pending: 0, failed: 0, blocked: 0 });
      await q.clearFailed();
      await q.syncQueue();
    }
    expect(sent).toEqual([]);
    expect((await q.getAllItems()).map((i) => [i.id, i.status]).sort()).toEqual([
      ["old-blocked", "blocked"],
      ["old-failed", "failed"],
      ["old-pending", "pending"]
    ]);
  });

  it("stay on the device and can be listed for recovery", async () => {
    const q = await import("../offlineQueue");
    unowned("old-pending", "pending");
    await queueFoodSafetyEntry();
    expect((await q.getUnownedItems()).map((i) => i.id)).toEqual(["old-pending"]);
  });

  it("can't be created: queueing while signed out is refused instead of saved where nobody would see it", async () => {
    const q = await import("../offlineQueue");
    sessionUser = null;
    await expect(queueFoodSafetyEntry()).rejects.toThrow("Sign in again to save this entry");
    expect(await q.getAllItems()).toEqual([]);
  });
});
