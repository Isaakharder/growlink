import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// From the server's answer to the screen, through the real MembershipProvider
// and loadAccessState():
// - log-only mode: Food Safety stays reachable, as before feature access;
// - enforce mode: an explicit "not enabled" still blocks it;
// - a server error is never treated as a revocation: known log-only mode or a
//   saved result for this account and organization keeps working; otherwise
//   feature pages show a retry state, and menus keep listing the feature.
const USER = "user-a";
const ORG = "org-1";

type Reply = { status: number; body: unknown } | "offline";
let reply: Reply;
let membershipRow: Record<string, unknown> | null;
let membershipFails = false;

vi.mock("../../../lib/api", () => ({
  apiFetch: async () => {
    if (reply === "offline") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  },
  getOrganizationName: async () => null
}));
vi.mock("../../../lib/supabase", () => {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => (membershipFails ? { data: null, error: { message: "unavailable" } } : { data: membershipRow, error: null })
  };
  return {
    supabase: {
      from: () => query,
      auth: {
        getSession: async () => ({ data: { session: { user: { id: USER, email: "a@example.com", user_metadata: {} } } }, error: null }),
        getUser: async () => ({ data: { user: { id: USER } }, error: null }),
        signOut: async () => ({ error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } })
      }
    }
  };
});
vi.mock("../../../hooks/usePlatformAdmin", () => ({ usePlatformAdmin: () => ({ loading: false, isPlatformAdmin: false }) }));

import { MembershipProvider } from "../../../contexts/MembershipContext";
import { RequirePermission } from "../RequirePermission";
import { Sidebar } from "../../layout/Sidebar";
import { MobileHomePage } from "../../../pages/MobileHomePage";
import { loadAccess } from "../../../lib/access";
import { getDefaultRoute } from "../../../utils/getDefaultRoute";

const NOT_ENABLED = "This feature isn't enabled for your organization. Contact GrowLink.";
const RETRY = "We couldn't check your access right now.";
const PERMS = { "food_safety:view": true, "mobile:food_safety": true, "mobile:access": true, "yield:view": true };

const accessBody = (over: Record<string, unknown> = {}) => ({
  userId: USER,
  organizationId: ORG,
  organizationName: "Northfield",
  role: "member",
  position: null,
  permissions: PERMS,
  enforcement: "log",
  features: [],
  availableFeatures: ["food_safety"],
  ...over
});
const saved = (over: Record<string, unknown> = {}) =>
  localStorage.setItem(
    `growlink:access:${USER}`,
    JSON.stringify({ ...accessBody(), source: "server", loadedAt: new Date().toISOString(), ...over })
  );
const serverError = { status: 500, body: { message: "Failed to load your access." } };

function renderApp() {
  return render(
    <MemoryRouter>
      <MembershipProvider>
        <Sidebar mobileOpen={false} onCloseMobile={() => {}} />
        <RequirePermission permission="food_safety:view">
          <p>Food Safety page</p>
        </RequirePermission>
        <RequirePermission permission="yield:view">
          <p>Yield page</p>
        </RequirePermission>
      </MembershipProvider>
    </MemoryRouter>
  );
}
const foodSafetyMenu = () =>
  within(screen.getByRole("navigation", { name: "Main navigation" })).queryByRole("button", { name: /^Food Safety/ });

beforeEach(() => {
  localStorage.clear();
  reply = { status: 200, body: accessBody() };
  membershipRow = { organization_id: ORG, role: "member", position: null, permissions: PERMS };
  membershipFails = false;
});

describe("log-only and enforce modes", () => {
  it("log-only: Food Safety pages, menu and landing route work as they do today", async () => {
    reply = { status: 200, body: accessBody({ enforcement: "log", availableFeatures: ["food_safety"] }) };
    renderApp();
    expect(await screen.findByText("Food Safety page")).toBeInTheDocument();
    expect(foodSafetyMenu()).toBeInTheDocument();
    const access = await loadAccess();
    expect(getDefaultRoute(access!.role, { "food_safety:view": true }, new Set(access!.availableFeatures))).toBe("/");
    expect(localStorage.getItem("growlink:access-mode")).toBe("log");
  });

  it("enforce: an explicit denial still blocks the page and hides the menu", async () => {
    reply = { status: 200, body: accessBody({ enforcement: "enforce", availableFeatures: [] }) };
    renderApp();
    expect(await screen.findByText(NOT_ENABLED)).toBeInTheDocument();
    expect(screen.queryByText("Food Safety page")).toBeNull();
    expect(screen.getByText("Yield page")).toBeInTheDocument();
    expect(foodSafetyMenu()).toBeNull();
  });
});

describe("first load fails with a server error (5xx)", () => {
  it("mode unknown and nothing saved: retry state on Food Safety pages, not 'not enabled'; other pages and the menu stay", async () => {
    reply = serverError;
    renderApp();
    expect(await screen.findByText(RETRY)).toBeInTheDocument();
    expect(screen.queryByText(NOT_ENABLED)).toBeNull();
    expect(screen.queryByText("Food Safety page")).toBeNull();
    expect(screen.getByText("Yield page")).toBeInTheDocument();
    expect(foodSafetyMenu()).toBeInTheDocument();
  });

  it("mobile Home keeps the Food Safety card (it leads to the retry state, not a dead end)", async () => {
    reply = serverError;
    render(
      <MemoryRouter>
        <MembershipProvider>
          <MobileHomePage />
        </MembershipProvider>
      </MemoryRouter>
    );
    expect(await screen.findByRole("link", { name: /Food Safety/ })).toBeInTheDocument();
  });

  it("known log-only mode (the server said so earlier on this device): navigation stays available", async () => {
    localStorage.setItem("growlink:access-mode", "log");
    reply = serverError;
    renderApp();
    expect(await screen.findByText("Food Safety page")).toBeInTheDocument();
    expect(screen.queryByText(RETRY)).toBeNull();
  });

  it("a saved result for this account and organization is used, whatever it says", async () => {
    saved({ enforcement: "enforce", availableFeatures: ["food_safety"] });
    reply = serverError;
    const first = renderApp();
    expect(await screen.findByText("Food Safety page")).toBeInTheDocument();
    first.unmount();

    saved({ enforcement: "enforce", availableFeatures: [] });
    renderApp();
    expect(await screen.findByText(NOT_ENABLED)).toBeInTheDocument();
  });

  it("a saved result from another organization doesn't count", async () => {
    saved({ organizationId: "org-old", availableFeatures: [] });
    reply = serverError;
    renderApp();
    expect(await screen.findByText(RETRY)).toBeInTheDocument();
    expect(screen.queryByText(NOT_ENABLED)).toBeNull();
  });

  it("an enforce-mode check failure (503) is a retry, even where log-only mode was known before", async () => {
    localStorage.setItem("growlink:access-mode", "log");
    reply = { status: 503, body: { code: "FEATURE_CHECK_FAILED", message: "Couldn't check feature access. Please try again." } };
    renderApp();
    expect(await screen.findByText(RETRY)).toBeInTheDocument();
    expect(localStorage.getItem("growlink:access-mode")).toBe("enforce");
  });

  it("membership can't be read either: retry everywhere, never 'no access'", async () => {
    reply = serverError;
    membershipFails = true;
    renderApp();
    expect(await screen.findAllByText(RETRY)).toHaveLength(2);
    expect(screen.queryByText("You don't have access to this page.")).toBeNull();
  });

  it("Try again re-reads access and shows the page once the server answers", async () => {
    reply = serverError;
    renderApp();
    await screen.findByText(RETRY);
    reply = { status: 200, body: accessBody() };
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByText("Food Safety page")).toBeInTheDocument());
    expect(screen.queryByText(RETRY)).toBeNull();
  });

  it("offline with nothing saved still behaves as before (the server decides when it's reached)", async () => {
    reply = "offline";
    renderApp();
    expect(await screen.findByText("Food Safety page")).toBeInTheDocument();
  });
});
