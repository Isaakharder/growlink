import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation, useRoutes, type RouteObject } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlantStagesApi } from "./plantStagesTestApi";
import { fixture } from "./plantStagesFixture";

// Plant Stages permissions and routes. View: plant_stages:view,
// plant_stages:edit or mobile:plant_stages; log: plant_stages:edit or
// mobile:plant_stages; owners and admins hold every key. The same mobile
// route and tile serve the mobile website and the native iOS and Android
// apps. Drives the real route configs, RequireAuth → MembershipProvider →
// usePermissions chain and pages; only supabase, the platform and the API
// are mocked.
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
const api = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import("./plantStagesTestApi").createPlantStagesApi> }));
vi.mock("../../lib/api", async () => ({
  ...(await vi.importActual<typeof import("../../lib/api")>("../../lib/api")),
  apiFetch: (path: string, options?: RequestInit) => api.current!.apiFetch(path, options)
}));

import { appRouteConfig } from "../../router/routes";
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
const stageCalls = () => api.current!.calls.filter((c) => c.path.startsWith("/api/plant-stages"));

beforeEach(() => {
  Object.assign(platform, { native: false, name: "web" });
  api.current = createPlantStagesApi(fixture());
});
afterEach(() => vi.clearAllMocks());

const PLATFORMS = [
  ["the mobile website", false, "web", appRouteConfig],
  ["the native iOS app", true, "ios", nativeRouteConfig],
  ["the native Android app", true, "android", nativeRouteConfig]
] as const;

describe.each(PLATFORMS)("Plant Stages on %s", (_name, native, name, config) => {
  beforeEach(() => Object.assign(platform, { native, name }));

  it.each([
    ["an owner", "owner", {}],
    ["a mobile stage logger", "member", { "mobile:access": true, "mobile:plant_stages": true }],
    ["a desktop stage logger with no mobile keys", "member", { "plant_stages:edit": true }]
  ])("%s sees the tile, opens it and can log", async (_l, role, permissions) => {
    as(role, permissions);
    renderAt("/mobile", config);
    const tile = await within(await tasks()).findByRole("link", { name: "Plant Stages" });
    expect(tile).toHaveAttribute("href", "/mobile/plant-stages");

    renderAt("/mobile/plant-stages", config);
    expect(await screen.findByRole("heading", { level: 2, name: "Plant Stages" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Log Transplanted for Red Bell A Batch 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Start batch" })).toBeInTheDocument();
  });

  it("a viewer (plant_stages:view) sees batches but no logging buttons", async () => {
    as("member", { "plant_stages:view": true });
    renderAt("/mobile/plant-stages", config);
    expect(await screen.findByRole("heading", { level: 3, name: "Red Bell A Batch 1" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Log / })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ Start batch" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Correct dates/ })).not.toBeInTheDocument();
  });

  it.each([
    ["Daily Yield only", { "mobile:access": true, "mobile:daily_yield": true }],
    ["Greenhouse Setup editing only", { "mobile:access": true, "greenhouse_setup:edit": true }]
  ])("%s: no tile, and a direct visit is refused without loading anything", async (_l, permissions) => {
    as("member", permissions);
    renderAt("/mobile", config);
    expect(within(await tasks()).queryByRole("link", { name: "Plant Stages" })).not.toBeInTheDocument();
    renderAt("/mobile/plant-stages", config);
    expect(await screen.findByText(DENIED)).toBeInTheDocument();
    expect(stageCalls()).toEqual([]);
  });

  it("mobile:plant_stages alone opens the mobile shell", async () => {
    as("member", { "mobile:plant_stages": true });
    renderAt("/mobile", config);
    expect(await within(await tasks()).findByRole("link", { name: "Plant Stages" })).toBeInTheDocument();
  });
});

describe("Desktop Crop Planner → Plant Stages", () => {
  it.each([
    ["an owner", "owner", {}],
    ["a viewer", "member", { "plant_stages:view": true }],
    ["a stage logger", "member", { "plant_stages:edit": true }]
  ])("%s opens /crop-planner/stages", async (_l, role, permissions) => {
    as(role, permissions);
    renderAt("/crop-planner/stages");
    expect(await screen.findByRole("heading", { level: 1, name: "Plant Stages" })).toBeInTheDocument();
    expect(currentPath).toBe("/crop-planner/stages");
  });

  it.each([
    ["Greenhouse Setup editing only", { "greenhouse_setup:edit": true }],
    ["yield editing only", { "yield:edit": true }]
  ])("%s: a direct visit is refused without loading anything", async (_l, permissions) => {
    as("member", permissions);
    renderAt("/crop-planner/stages");
    expect(await screen.findByText(DENIED)).toBeInTheDocument();
    expect(stageCalls()).toEqual([]);
  });

  it("the sidebar shows Plant Stages under Crop Planner only to those who can view it", async () => {
    as("member", { "plant_stages:view": true, "greenhouse_setup:view": true });
    renderAt("/crop-planner/stages");
    expect(await screen.findByRole("link", { name: "Plant Stages" })).toHaveAttribute("href", "/crop-planner/stages");
  });

  it("the sidebar hides it from a Greenhouse Setup viewer", async () => {
    as("member", { "greenhouse_setup:view": true });
    renderAt("/crop-planner/plants");
    expect(await screen.findByRole("link", { name: "Plants" })).toBeInTheDocument();
    // While membership loads every item shows; once it has, Plant Stages is gone.
    await waitFor(() => expect(screen.queryByRole("link", { name: "Plant Stages" })).not.toBeInTheDocument());
    expect(screen.getByRole("link", { name: "Plants" })).toBeInTheDocument();
  });
});
