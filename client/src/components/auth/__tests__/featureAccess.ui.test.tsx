import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MembershipState } from "../../../contexts/MembershipContext";
import type { FeatureKey } from "../../../lib/features";

// A customer reaches Food Safety only when GrowLink has enabled it for their
// organization — owners and admins included. Without it the feature is gone
// from menus and mobile Home, and an old link explains why.
let membership: MembershipState;
const setMembership = (role: string, permissions: Record<string, boolean>, features: FeatureKey[]) => {
  membership = {
    loading: false,
    role,
    permissions,
    displayName: null,
    position: null,
    organizationId: "org-1",
    availableFeatures: new Set(features),
    accessCheck: "ok",
    refresh: async () => undefined
  };
};

vi.mock("../../../contexts/MembershipContext", () => ({
  useMembership: () => membership,
  MembershipProvider: ({ children }: { children: unknown }) => children
}));
vi.mock("../../../lib/supabase", () => ({
  supabase: {
    auth: {
      signOut: async () => ({ error: null }),
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: async () => ({ data: { user: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } })
    }
  }
}));
vi.mock("../../../hooks/usePlatformAdmin", () => ({ usePlatformAdmin: () => ({ loading: false, isPlatformAdmin: false }) }));

import { RequirePermission } from "../RequirePermission";
import { MobileHomePage } from "../../../pages/MobileHomePage";
import { Sidebar } from "../../layout/Sidebar";
import { getDefaultRoute } from "../../../utils/getDefaultRoute";

const MESSAGE = "This feature isn't enabled for your organization. Contact GrowLink.";

function guarded(permission: string | string[]) {
  return render(
    <MemoryRouter>
      <RequirePermission permission={permission}>
        <p>Food Safety page</p>
      </RequirePermission>
    </MemoryRouter>
  );
}

afterEach(() => setMembership("member", {}, []));

describe("Food Safety pages and old links", () => {
  it("an owner of an organization without Food Safety sees the not-enabled message, not the page", () => {
    setMembership("owner", {}, []);
    guarded("food_safety:view");
    expect(screen.queryByText("Food Safety page")).toBeNull();
    expect(screen.getByText(MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Home" })).toHaveAttribute("href", "/");
  });

  it("a member holding Food Safety keys sees the message on desktop and mobile links while it's off", () => {
    setMembership("member", { "food_safety:view": true, "mobile:food_safety": true, "yield:view": true }, []);
    guarded("food_safety:view");
    expect(screen.getByText(MESSAGE)).toBeInTheDocument();
  });

  it("with Food Safety enabled, permissions decide as before", () => {
    setMembership("member", { "food_safety:view": true }, ["food_safety"]);
    guarded("food_safety:view");
    expect(screen.getByText("Food Safety page")).toBeInTheDocument();
  });

  it("enabled but without permission: the usual no-access page, not the feature message", () => {
    setMembership("member", { "yield:view": true }, ["food_safety"]);
    guarded("mobile:food_safety");
    expect(screen.queryByText(MESSAGE)).toBeNull();
    expect(screen.getByText("You don't have access to this page.")).toBeInTheDocument();
  });

  it("other modules are unaffected", () => {
    setMembership("member", { "yield:view": true }, []);
    render(
      <MemoryRouter>
        <RequirePermission permission="yield:view">
          <p>Yield page</p>
        </RequirePermission>
      </MemoryRouter>
    );
    expect(screen.getByText("Yield page")).toBeInTheDocument();
  });
});

describe("menus", () => {
  it("mobile Home hides the Food Safety card when the organization doesn't have it", () => {
    setMembership("owner", {}, []);
    render(<MemoryRouter><MobileHomePage /></MemoryRouter>);
    expect(screen.queryByRole("link", { name: /Food Safety/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Daily Yield/ })).toBeInTheDocument();
  });

  it("mobile Home shows it when enabled", () => {
    setMembership("member", { "mobile:food_safety": true }, ["food_safety"]);
    render(<MemoryRouter><MobileHomePage /></MemoryRouter>);
    expect(screen.getByRole("link", { name: /Food Safety/ })).toBeInTheDocument();
  });

  it("the desktop sidebar drops Food Safety and Food Safety Setup for an owner without it", () => {
    setMembership("owner", {}, []);
    render(<MemoryRouter><Sidebar mobileOpen={false} onCloseMobile={() => {}} /></MemoryRouter>);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).queryByText("Food Safety")).toBeNull();
    expect(within(nav).queryByText("Food Safety Setup")).toBeNull();
  });

  it("the desktop sidebar shows Food Safety when enabled", () => {
    setMembership("owner", {}, ["food_safety"]);
    render(<MemoryRouter><Sidebar mobileOpen={false} onCloseMobile={() => {}} /></MemoryRouter>);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).getByRole("button", { name: /^Food Safety/ })).toBeInTheDocument();
  });
});

describe("landing page", () => {
  it("Food Safety keys don't count while the feature is off", () => {
    expect(getDefaultRoute("member", { "food_safety:view": true }, new Set())).toBe("/no-access");
    expect(getDefaultRoute("member", { "mobile:food_safety": true }, new Set())).toBe("/no-access");
    expect(getDefaultRoute("member", { "food_safety:view": true }, new Set(["food_safety"]))).toBe("/");
    expect(getDefaultRoute("member", { "mobile:food_safety": true }, new Set(["food_safety"]))).toBe("/mobile");
    expect(getDefaultRoute("member", { "mobile:food_safety": true, "mobile:daily_yield": true }, new Set())).toBe("/mobile");
  });
});
