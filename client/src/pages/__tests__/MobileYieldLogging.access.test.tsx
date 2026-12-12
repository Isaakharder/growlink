import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation, useRoutes, type RouteObject } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Yield Logging is on the mobile WEBSITE only, for whoever can enter yield on
// desktop (yield:edit; owners and admins hold every key). Drives the real
// route configs (web and native), RequireAuth → MembershipProvider →
// usePermissions chain and Mobile Home; only supabase, the platform and the
// API are mocked.
const platform = vi.hoisted(() => ({ native: false, name: "web" }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => platform.native, getPlatform: () => platform.name }
}));
const membership = vi.hoisted(() => ({ role: "member", permissions: {} as Record<string, boolean> }));
vi.mock("../../lib/supabase", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "u1", user_metadata: {} } } }, error: null }),
      getUser: async () => ({ data: { user: { id: "u1", email: "t@example.com", user_metadata: {} } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
      signOut: vi.fn()
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { role: membership.role, position: null, permissions: membership.permissions }, error: null })
        })
      })
    })
  }
}));
vi.mock("../../hooks/useOfflineQueue", () => ({
  useOfflineQueue: () => ({ queuePending: 0, queueFailed: 0, failureReasons: [], syncStatus: "idle", clearFailed: vi.fn() })
}));
vi.mock("../../components/mobile/OfflineBanner", () => ({ OfflineBanner: () => null }));
const apiCalls = vi.hoisted(() => [] as string[]);
vi.mock("../../lib/api", async () => ({
  ...(await vi.importActual<typeof import("../../lib/api")>("../../lib/api")),
  apiFetch: async (path: string) => {
    apiCalls.push(path);
    const body = path.startsWith("/api/yield-entry-options")
      ? { varieties: [], yieldSizes: [], sizes: [], products: [] }
      : path.startsWith("/api/yield-entries/recent")
        ? { entries: [], nextCursor: null, hasMore: false }
        : [];
    return new Response(JSON.stringify(body), { status: 200 });
  }
}));

import { appRouteConfig, mobileRouteChildren, mobileWebOnlyRouteChildren } from "../../router/routes";
import { nativeRouteConfig } from "../../router/nativeRoutes";

let currentPath = "";
function Routed({ config }: { config: RouteObject[] }) {
  currentPath = useLocation().pathname;
  return useRoutes(config);
}
function renderAt(path: string, config: RouteObject[] = appRouteConfig) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routed config={config} />
    </MemoryRouter>
  );
}
function as(role: string, permissions: Record<string, boolean> = {}) {
  membership.role = role;
  membership.permissions = permissions;
}
const DENIED = "You don't have access to this page.";
const tasks = async () => screen.findByRole("navigation", { name: "Tasks" });

/** Every path in a route config, joined from its parents. */
function allPaths(routes: RouteObject[], prefix = ""): string[] {
  return routes.flatMap((route) => {
    const path = route.path ? `${prefix}/${route.path}`.replace(/\/+/g, "/") : prefix;
    return [path, ...allPaths(route.children ?? [], path)];
  });
}

beforeEach(() => {
  Object.assign(platform, { native: false, name: "web" });
  apiCalls.length = 0;
});
afterEach(() => vi.clearAllMocks());

describe("Yield Logging on the mobile website", () => {
  it.each([
    ["an owner", "owner", {}],
    ["an admin", "admin", {}],
    ["a member who can enter yield on desktop (yield:edit), with no mobile keys", "member", { "yield:edit": true }],
    ["a member with yield:edit and mobile keys", "member", { "yield:edit": true, "mobile:access": true, "mobile:daily_yield": true }]
  ])("%s sees the tile on Mobile Home and can open it", async (_l, role, permissions) => {
    as(role, permissions);
    renderAt("/mobile");
    const tile = await within(await tasks()).findByRole("link", { name: "Yield Logging" });
    expect(tile).toHaveAttribute("href", "/mobile/yield-logging");
    // Right after Daily Yield, which stays its own task.
    const labels = within(await tasks()).getAllByRole("link").map((link) => link.textContent);
    expect(labels.slice(0, 2)).toEqual(["Daily Yield", "Yield Logging"]);
  });

  it("a direct visit by a yield editor opens the page and loads the desktop's entry options", async () => {
    as("member", { "yield:edit": true });
    renderAt("/mobile/yield-logging");
    expect(await screen.findByRole("heading", { level: 2, name: "Yield Logging" })).toBeInTheDocument();
    expect(currentPath).toBe("/mobile/yield-logging");
    expect(apiCalls).toContain("/api/yield-entry-options");
  });

  it.each([
    ["Daily Yield sampling only (mobile:daily_yield)", { "mobile:access": true, "mobile:daily_yield": true }],
    ["view-only yield (yield:view)", { "mobile:access": true, "yield:view": true }],
    ["no yield keys at all", { "mobile:access": true, "mobile:quality": true }]
  ])("%s: no tile, and a direct visit is refused without loading anything", async (_l, permissions) => {
    as("member", permissions);
    renderAt("/mobile");
    expect(within(await tasks()).queryByRole("link", { name: "Yield Logging" })).not.toBeInTheDocument();
    expect(within(await tasks()).getByRole("link", { name: "Daily Yield" })).toBeInTheDocument();
  });

  it.each([
    ["Daily Yield sampling only", { "mobile:access": true, "mobile:daily_yield": true }],
    ["view-only yield", { "mobile:access": true, "yield:view": true }]
  ])("%s: /mobile/yield-logging shows no access", async (_l, permissions) => {
    as("member", permissions);
    renderAt("/mobile/yield-logging");
    expect(await screen.findByText(DENIED)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Yield Logging" })).not.toBeInTheDocument();
    expect(apiCalls).not.toContain("/api/yield-entry-options");
  });

  it("yield:view alone doesn't open the mobile shell (only yield:edit was added to it)", async () => {
    as("member", { "yield:view": true });
    renderAt("/mobile");
    expect(await screen.findByText(DENIED)).toBeInTheDocument();
  });
});

describe.each([
  ["iOS", "ios"],
  ["Android", "android"]
])("the native %s app is unchanged", (_label, name) => {
  beforeEach(() => Object.assign(platform, { native: true, name }));

  it("the native router has no Yield Logging route at all", () => {
    expect(allPaths(nativeRouteConfig as RouteObject[]).some((path) => path.includes("yield-logging"))).toBe(false);
    expect(allPaths(mobileRouteChildren as RouteObject[]).some((path) => path.includes("yield-logging"))).toBe(false);
    // …while the web router mounts it under /mobile.
    expect(mobileWebOnlyRouteChildren.map((route) => route.path)).toEqual(["yield-logging"]);
    expect(allPaths(appRouteConfig)).toContain("/mobile/yield-logging");
  });

  it("an owner sees no Yield Logging tile; the other tasks are as before", async () => {
    as("owner");
    renderAt("/mobile", nativeRouteConfig as RouteObject[]);
    const labels = within(await tasks()).getAllByRole("link").map((link) => link.textContent);
    expect(labels).toEqual(["Daily Yield", "Quality Check", "Irrigation Log", "Pest Log", "Food Safety", "Calibration", "Maintenance"]);
  });

  it("a deep link to /mobile/yield-logging lands on Mobile Home without opening the page", async () => {
    as("owner");
    renderAt("/mobile/yield-logging", nativeRouteConfig as RouteObject[]);
    await tasks();
    expect(currentPath).toBe("/mobile");
    expect(screen.queryByRole("heading", { name: "Yield Logging" })).not.toBeInTheDocument();
    expect(apiCalls).not.toContain("/api/yield-entry-options");
  });

  it("even the web routes send a native app home (WebOnly guard)", async () => {
    as("owner");
    renderAt("/mobile/yield-logging");
    await tasks();
    expect(currentPath).toBe("/mobile");
    expect(apiCalls).not.toContain("/api/yield-entry-options");
  });

  it("a yield:edit-only member still can't open the native mobile shell, as before", async () => {
    as("member", { "yield:edit": true });
    renderAt("/mobile", nativeRouteConfig as RouteObject[]);
    expect(await screen.findByText(DENIED)).toBeInTheDocument();
  });
});
