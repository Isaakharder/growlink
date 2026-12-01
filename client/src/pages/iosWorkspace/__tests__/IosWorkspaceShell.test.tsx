import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useRoutes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The native iOS compact workspace shell: the header "Desktop" button,
// the right-edge navigation drawer, returning to Mobile, and the in-memory remembered page.
const platform = vi.hoisted(() => ({ native: true, name: "ios" }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => platform.native, getPlatform: () => platform.name }
}));
const perms = vi.hoisted(() => ({ granted: new Set<string>(["mobile:access", "yield:view"]) }));
vi.mock("../../../hooks/usePermissions", () => ({
  usePermissions: () => ({
    loading: false,
    isOwnerOrAdmin: false,
    can: (p: string) => perms.granted.has(p),
    canAny: (ps: string[]) => ps.some((p) => perms.granted.has(p))
  })
}));
vi.mock("../../../lib/supabase", () => ({ supabase: { auth: { signOut: vi.fn() } } }));
vi.mock("../../../hooks/useOfflineQueue", () => ({
  useOfflineQueue: () => ({ queuePending: 0, queueFailed: 0, failureReasons: [], syncStatus: "idle", clearFailed: vi.fn() })
}));
vi.mock("../../../contexts/MembershipContext", () => ({
  MembershipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useMembership: () => ({ role: "member", permissions: {} })
}));
vi.mock("../../../components/mobile/OfflineBanner", () => ({ OfflineBanner: () => null }));

import { MobileLayout } from "../../../components/layout/MobileLayout";
import { workspaceRoute } from "../workspaceRoutes";
import { resetWorkspaceMemory, WORKSPACE_SECTIONS } from "../workspaceNav";

let path = "";
function Where() {
  path = useLocation().pathname;
  return null;
}
function App() {
  return useRoutes([
    { path: "/mobile", element: <MobileLayout />, children: [{ index: true, element: <p>Mobile home page</p> }] },
    workspaceRoute
  ].map((r) => (r === workspaceRoute ? { ...r, path: "/workspace" } : r)));
}
function renderAt(start: string) {
  return render(
    <MemoryRouter initialEntries={[start]}>
      <Where />
      <App />
    </MemoryRouter>
  );
}
const setPlatform = (native: boolean, name: string) => Object.assign(platform, { native, name });
const drawer = () => screen.getByRole("navigation", { name: "Workspace pages" });
const handle = () => screen.getByRole("button", { name: "Open navigation" });
const linkName = (l: HTMLElement) => l.getAttribute("aria-label") ?? l.textContent;
const isOpen = () => drawer().getAttribute("data-open") === "true";
async function openNav(user: ReturnType<typeof userEvent.setup>) {
  await user.click(handle());
  expect(isOpen()).toBe(true);
}
const LABELS = WORKSPACE_SECTIONS.map((s) => s.label);

beforeEach(() => {
  setPlatform(true, "ios");
  perms.granted = new Set(["mobile:access", "yield:view", "pest:view"]);
  resetWorkspaceMemory();
});
afterEach(() => vi.clearAllMocks());

describe("the Mobile header's Desktop button", () => {
  it("appears at the top of the signed-in native iOS app as an in-app link, not a Safari/new-tab link", () => {
    renderAt("/mobile");
    const button = screen.getByRole("link", { name: "Open Desktop workspace" });
    expect(button.closest("header")).toHaveClass("mobile-header", "mobile-header-with-action");
    expect(button).toHaveTextContent("Desktop");
    expect(button).toHaveAttribute("href", "/workspace");
    expect(button).not.toHaveAttribute("target");
    // The bottom bar keeps its native single-button layout.
    expect(screen.getByRole("navigation", { name: "Mobile navigation" }).className).toBe("mobile-bottom-nav mobile-bottom-nav-single");
  });

  it.each([
    ["the desktop web / mobile website / PWA", false, "web"],
    ["native Android", true, "android"]
  ])("is not rendered on %s", (_label, native, name) => {
    setPlatform(native, name);
    renderAt("/mobile");
    expect(screen.queryByRole("link", { name: "Open Desktop workspace" })).toBeNull();
    expect(document.querySelector(".mobile-header-workspace")).toBeNull();
    expect(document.querySelector("header")!.className).toBe("mobile-header");
  });

  it("opens the workspace in the app on its first page (Overview)", async () => {
    const user = userEvent.setup();
    renderAt("/mobile");
    await user.click(screen.getByRole("link", { name: "Open Desktop workspace" }));
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(path).toBe("/workspace/overview");
  });
});

describe("the workspace route off native iOS", () => {
  it.each([
    ["web", false, "web"],
    ["Android", true, "android"]
  ])("redirects /workspace to Mobile Home on %s, rendering nothing of the workspace", async (_l, native, name) => {
    setPlatform(native, name);
    renderAt("/workspace/cases");
    expect(await screen.findByText("Mobile home page")).toBeInTheDocument();
    expect(path).toBe("/mobile");
    expect(screen.queryByRole("navigation", { name: "Workspace pages" })).toBeNull();
  });
});

describe("the right-edge navigation drawer", () => {
  it("starts closed: only the edge tab, which says it is collapsed and controls the drawer", async () => {
    renderAt("/workspace/overview");
    await screen.findByRole("heading", { name: "Overview" });
    expect(handle()).toHaveAttribute("aria-expanded", "false");
    expect(handle()).toHaveAttribute("aria-controls", drawer().id);
    expect(handle().querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(isOpen()).toBe(false);
    expect(drawer()).toHaveAttribute("inert");
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
  });

  it("opens from the tab, moves focus into it, and makes the page behind it inert", async () => {
    const user = userEvent.setup();
    renderAt("/workspace/overview");
    await screen.findByRole("heading", { name: "Overview" });
    await openNav(user);
    expect(handle()).toHaveAttribute("aria-expanded", "true");
    expect(drawer()).not.toHaveAttribute("inert");
    expect(document.querySelector("main")).toHaveAttribute("inert");
    expect(within(drawer()).getByRole("button", { name: "Close navigation" })).toHaveFocus();
  });

  it("lists every page in order, each with an icon and a visible name, and marks only the current one selected", async () => {
    renderAt("/workspace/yield-by-color");
    await screen.findByRole("heading", { name: "Yield by Color" });
    const links = within(within(drawer()).getByRole("list")).getAllByRole("link");
    expect(links.map(linkName)).toEqual(LABELS);
    expect(links.filter((l) => l.getAttribute("aria-current") === "page").map(linkName)).toEqual(["Yield by Color"]);
    for (const l of links) expect(l.querySelector("svg path")).not.toBeNull();
  });

  it("navigates and closes itself after each pick, so the page gets the full screen, with focus back on the tab", async () => {
    const user = userEvent.setup();
    renderAt("/workspace/overview");
    for (const label of LABELS) {
      await openNav(user);
      await user.click(within(drawer()).getByRole("link", { name: label }));
      expect(await screen.findByRole("heading", { name: label })).toBeInTheDocument();
      expect(isOpen()).toBe(false);
      expect(handle()).toHaveAttribute("aria-expanded", "false");
      expect(handle()).toHaveFocus();
      expect(document.querySelector("main")).not.toHaveAttribute("inert");
      expect(within(drawer()).getByRole("link", { name: label })).toHaveAttribute("aria-current", "page");
    }
    expect(path).toBe("/workspace/pest-planner");
  });

  it("keeps the tab reachable while the menu is hidden, on every page", async () => {
    const user = userEvent.setup();
    renderAt("/workspace/overview");
    await screen.findByRole("heading", { name: "Overview" });
    for (const label of LABELS) {
      await openNav(user);
      await user.click(within(drawer()).getByRole("link", { name: label }));
      await screen.findByRole("heading", { name: label });
      expect(handle()).toBeVisible();
      expect(handle()).not.toHaveAttribute("inert");
      expect(handle()).toBeEnabled();
    }
  });

  it("opens Yield, CSV Imports and Pest Planner from the menu, closing it each time", async () => {
    const user = userEvent.setup();
    renderAt("/workspace/overview");
    await screen.findByRole("heading", { name: "Overview" });
    for (const [label, to] of [["Yield", "/workspace/yield"], ["CSV Imports", "/workspace/csv-imports"], ["Pest Planner", "/workspace/pest-planner"]]) {
      await openNav(user);
      await user.click(within(drawer()).getByRole("link", { name: label }));
      expect(await screen.findByRole("heading", { name: label })).toBeInTheDocument();
      expect(path).toBe(to);
      expect(isOpen()).toBe(false);
      expect(handle()).toBeVisible();
      expect(screen.queryByText("Coming soon to the compact workspace.")).toBeNull();
    }
  });

  it("closes when the current page is picked again", async () => {
    const user = userEvent.setup();
    renderAt("/workspace/overview");
    await screen.findByRole("heading", { name: "Overview" });
    await openNav(user);
    await user.click(within(drawer()).getByRole("link", { name: "Overview" }));
    expect(isOpen()).toBe(false);
    expect(path).toBe("/workspace/overview");
  });

  it.each([
    ["tapping outside it", async (user: ReturnType<typeof userEvent.setup>) => user.click(document.querySelector(".iosws-nav-backdrop")!)],
    ["its close button", async (user: ReturnType<typeof userEvent.setup>) => user.click(within(drawer()).getByRole("button", { name: "Close navigation" }))],
    ["Escape", async (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}")]
  ])("closes by %s without navigating", async (_how, close) => {
    const user = userEvent.setup();
    renderAt("/workspace/cases");
    await screen.findByRole("heading", { name: "Cases" });
    await openNav(user);
    await close(user);
    expect(isOpen()).toBe(false);
    expect(handle()).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector("main")).not.toHaveAttribute("inert");
    expect(path).toBe("/workspace/cases");
  });

  it("hides the Yield, Cases and CSV pages from a member without yield:view, the same gate as desktop Yield Data Entry", async () => {
    perms.granted = new Set(["mobile:access"]);
    renderAt("/workspace/overview");
    await screen.findByRole("heading", { name: "Overview" });
    const names = within(drawer()).getAllByRole("link").map(linkName);
    expect(names).toEqual(["Return to GrowLink Mobile", "Overview", "Yield by Color"]);
  });

  it("shows Pest Planner only to a member with pest:view, the same gate as the desktop planner", async () => {
    perms.granted = new Set(["mobile:access", "yield:view"]);
    renderAt("/workspace/overview");
    await screen.findByRole("heading", { name: "Overview" });
    expect(within(drawer()).queryByRole("link", { name: "Pest Planner" })).toBeNull();
  });

  it("blocks a direct link to a gated page for a member without yield:view", async () => {
    perms.granted = new Set(["mobile:access"]);
    renderAt("/workspace/csv-imports");
    await waitFor(() => expect(screen.queryByRole("heading", { name: "CSV Imports" })).toBeNull());
    expect(await screen.findByText("You don't have access to this page.")).toBeInTheDocument();
  });
});

describe("returning to Mobile, and the remembered page", () => {
  it("the drawer's Mobile link returns to Mobile Home, and Desktop reopens the last page", async () => {
    const user = userEvent.setup();
    renderAt("/workspace/overview");
    await screen.findByRole("heading", { name: "Overview" });
    await openNav(user);
    await user.click(within(drawer()).getByRole("link", { name: "Cases" }));
    await screen.findByRole("heading", { name: "Cases" });
    await openNav(user);
    await user.click(within(drawer()).getByRole("link", { name: "Return to GrowLink Mobile" }));
    expect(await screen.findByText("Mobile home page")).toBeInTheDocument();
    expect(path).toBe("/mobile");
    await user.click(screen.getByRole("link", { name: "Open Desktop workspace" }));
    expect(await screen.findByRole("heading", { name: "Cases" })).toBeInTheDocument();
    expect(path).toBe("/workspace/cases");
  });

  it("a fresh launch forgets it (memory only, nothing in localStorage)", async () => {
    localStorage.clear();
    const user = userEvent.setup();
    const first = renderAt("/workspace/yield");
    await screen.findByRole("heading", { name: "Yield" });
    expect(localStorage.length).toBe(0);
    first.unmount();
    resetWorkspaceMemory(); // a new app process
    renderAt("/mobile");
    await user.click(screen.getByRole("link", { name: "Open Desktop workspace" }));
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
  });

  it("an unknown workspace path goes to the remembered page", async () => {
    renderAt("/workspace/nope");
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
  });
});

describe("workspace styles", () => {
  const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return css.match(new RegExp(`\\n${escaped}\\s*\\{([^}]*)\\}`))![1];
  };
  it("gives the tab, every drawer target and the header button at least 44pt", () => {
    for (const sel of [".iosws-nav-handle", ".iosws-nav-close", ".iosws-nav-link", ".mobile-header-workspace"]) {
      expect(rule(sel)).toMatch(/min-height:\s*(44|48|64)px/);
      expect(rule(sel)).toMatch(/min-width:\s*44px/);
    }
  });
  it("gives the page the full width (no rail column), with every safe-area edge respected and no sideways scroll", () => {
    expect(rule(".iosws")).toMatch(/font:\s*-apple-system-body/);
    expect(rule(".iosws")).not.toMatch(/grid-template-columns/);
    expect(rule(".iosws-main")).toMatch(/safe-area-inset-top[\s\S]*safe-area-inset-right[\s\S]*safe-area-inset-bottom[\s\S]*safe-area-inset-left/);
    expect(rule(".iosws-main")).toMatch(/overflow-x:\s*hidden/);
    expect(rule(".iosws-main")).toMatch(/min-width:\s*0/);
    expect(css).not.toMatch(/\.iosws-rail/);
  });
  it("pins the tab to the right screen edge, square on the right and rounded on the left, fixed while the page scrolls", () => {
    const tab = rule(".iosws-nav-handle");
    expect(tab).toMatch(/position:\s*fixed/);
    expect(tab).toMatch(/right:\s*0;/);
    expect(tab).toMatch(/border-radius:\s*16px 0 0 16px/);
    expect(tab).toMatch(/safe-area-inset-right/);
  });
  it("slides the drawer in from the right and keeps it out of reach while closed", () => {
    const closed = rule(".iosws-nav-drawer");
    expect(closed).toMatch(/right:\s*0;/);
    expect(closed).toMatch(/transform:\s*translateX\(100%\)/);
    expect(closed).toMatch(/visibility:\s*hidden/);
    expect(closed).toMatch(/safe-area-inset-top[\s\S]*safe-area-inset-right[\s\S]*safe-area-inset-bottom/);
    const open = rule('.iosws-nav-drawer[data-open="true"]');
    expect(open).toMatch(/transform:\s*translateX\(0\)/);
    expect(open).toMatch(/visibility:\s*visible/);
  });
});
