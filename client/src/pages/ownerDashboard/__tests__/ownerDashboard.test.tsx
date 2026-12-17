import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// GrowLink Owner dashboard: searchable customers with their features, a
// customer page with grant/revoke and history, "Who has Food Safety / IPM?",
// and the change history. Grant/revoke stay locked until server enforcement
// is on; IPM can't be granted before launch; revokes need a reason and, with
// saved data, the customer's name.
const FL = "11111111-1111-4111-8111-111111111111";
const VALLEY = "33333333-3333-4333-8333-333333333333";

let platformAdmin = true;
let enforcement: "log" | "enforce" = "log";
let wouldBlock: unknown[] = [];
const puts: { url: string; body: unknown }[] = [];

const requested: string[] = [];
// The customer's own role in their organization; it never opens the dashboard.
let customerRole: "owner" | "admin" | "member" = "member";

vi.mock("../../../contexts/MembershipContext", () => ({
  useMembership: () => ({
    loading: false,
    role: customerRole,
    permissions: {},
    displayName: null,
    position: null,
    organizationId: "org-x",
    availableFeatures: new Set(["food_safety"]),
    accessCheck: "ok",
    refresh: async () => undefined
  }),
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

const features = [
  { key: "food_safety", name: "Food Safety", description: "", status: "live" },
  { key: "ipm", name: "IPM", description: "", status: "coming_soon" }
];
const seedEvent = {
  id: "e1", organizationId: FL, organizationName: "Northfield Farms", feature: "food_safety", previousEnabled: false, enabled: true,
  reason: "Kept on at launch: this organization already uses Food Safety.", actorUserId: null, actorEmail: null, source: "rollout_seed", createdAt: "2026-12-18T09:00:00Z"
};
const grantEvent = {
  id: "e2", organizationId: VALLEY, organizationName: "Valley Growers", feature: "food_safety", previousEnabled: false, enabled: true,
  reason: "Trial for packhouse", actorUserId: "p1", actorEmail: "owner@growlink.example", source: "owner_dashboard", createdAt: "2026-12-19T10:00:00Z"
};

function respond(path: string, init?: RequestInit): unknown {
  const changesAllowed = enforcement === "enforce";
  if (init?.method === "PUT") {
    puts.push({ url: path, body: JSON.parse(String(init.body)) });
    return { result: { changed: true, enabled: true } };
  }
  if (path === "/api/admin/feature-access/status") {
    return { enforcement, changesAllowed, features, rollout: { trackingSince: "2026-12-18T08:00:00Z", lookupErrors: { count: 0, lastAt: null }, wouldBlock } };
  }
  if (path === "/api/admin/feature-access/customers") {
    return {
      enforcement, changesAllowed, features,
      customers: [
        { id: VALLEY, name: "Valley Growers", createdAt: "2026-06-02", memberCount: 1, ownerEmails: ["boss@valley.example"], features: { food_safety: { enabled: false, updatedAt: null }, ipm: { enabled: false, updatedAt: null } }, lastChangedAt: null },
        { id: FL, name: "Northfield Farms", createdAt: "2026-05-12", memberCount: 8, ownerEmails: ["owner@northfield.example"], features: { food_safety: { enabled: true, updatedAt: "2026-12-18" }, ipm: { enabled: false, updatedAt: null } }, lastChangedAt: "2026-12-18T09:00:00Z" }
      ]
    };
  }
  if (path === `/api/admin/feature-access/customers/${FL}` || path === `/api/admin/feature-access/customers/${VALLEY}`) {
    const isFl = path.endsWith(FL);
    return {
      enforcement, changesAllowed,
      organization: { id: isFl ? FL : VALLEY, name: isFl ? "Northfield Farms" : "Valley Growers", createdAt: "2026-05-12", memberCount: isFl ? 8 : 1, ownerEmails: [] },
      features: [
        { ...features[0], enabled: isFl, updatedAt: "2026-12-18", updatedByEmail: null, usersWithAccess: isFl ? 8 : 0, usersWithStoredPermissions: isFl ? 7 : 0,
          usage: { records: {}, totalRecords: isFl ? 1250 : 0, hasSavedData: isFl, lastActivityAt: isFl ? "2026-10-20T00:00:00Z" : null } },
        { ...features[1], enabled: false, updatedAt: null, updatedByEmail: null, usersWithAccess: 0, usersWithStoredPermissions: 0,
          usage: { records: {}, totalRecords: 0, hasSavedData: false, lastActivityAt: null } }
      ],
      history: isFl ? [seedEvent] : []
    };
  }
  if (path === "/api/admin/feature-access/features/food_safety") {
    return { enforcement, changesAllowed, feature: features[0], totalOrganizations: 2,
      organizations: [{ id: FL, name: "Northfield Farms", enabledSince: "2026-12-18", enabledByEmail: null, usersWithAccess: 8, lastActivityAt: "2026-10-20", hasSavedData: true }] };
  }
  if (path === "/api/admin/feature-access/features/ipm") {
    return { enforcement, changesAllowed, feature: features[1], totalOrganizations: 2, organizations: [] };
  }
  if (path.startsWith("/api/admin/feature-access/events")) return { events: [grantEvent, seedEvent] };
  throw new Error(`unexpected ${path}`);
}

// The real usePlatformAdmin asks /api/admin/check, which only accepts
// ADMIN_USER_IDS; the admin API refuses everyone else the same way.
vi.mock("../../../lib/api", () => ({
  apiFetch: async (path: string, init?: RequestInit) => {
    requested.push(`${init?.method ?? "GET"} ${path}`);
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (!platformAdmin) return json(403, { message: "Forbidden" });
    if (path === "/api/admin/check") return json(200, { isPlatformAdmin: true });
    return json(200, respond(path, init));
  }
}));

import { OwnerCustomersPage } from "../OwnerCustomersPage";
import { OwnerCustomerDetailPage } from "../OwnerCustomerDetailPage";
import { OwnerFeaturePage } from "../OwnerFeaturePage";
import { OwnerHistoryPage } from "../OwnerHistoryPage";
import { Sidebar } from "../../../components/layout/Sidebar";

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/access" element={<OwnerCustomersPage />} />
        <Route path="/admin/access/customers/:organizationId" element={<OwnerCustomerDetailPage />} />
        <Route path="/admin/access/features/:featureKey" element={<OwnerFeaturePage />} />
        <Route path="/admin/access/history" element={<OwnerHistoryPage />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  platformAdmin = true;
  enforcement = "log";
  wouldBlock = [];
  puts.length = 0;
  requested.length = 0;
  customerRole = "member";
});
afterEach(() => vi.clearAllMocks());

describe("Owner dashboard", () => {
  it("GrowLink platform admins see the dashboard and the Feature Access link", async () => {
    renderAt("/admin/access");
    expect(await screen.findByRole("heading", { name: "Customers" })).toBeInTheDocument();
    render(
      <MemoryRouter>
        <Sidebar mobileOpen={false} onCloseMobile={() => {}} />
      </MemoryRouter>
    );
    expect(await screen.findByRole("link", { name: "Feature Access" })).toHaveAttribute("href", "/admin/access");
  });

  it.each(["owner", "admin"] as const)("a customer %s can't open any dashboard page, and nothing is requested from the admin API", async (role) => {
    platformAdmin = false;
    customerRole = role;
    for (const path of ["/admin/access", `/admin/access/customers/${FL}`, "/admin/access/features/food_safety", "/admin/access/features/ipm", "/admin/access/history"]) {
      const view = renderAt(path);
      expect(await screen.findByText("This page is only available to GrowLink platform admins.")).toBeInTheDocument();
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
      view.unmount();
    }
    expect(requested.filter((r) => r.includes("/api/admin/feature-access"))).toEqual([]);
    expect(puts).toEqual([]);
  });

  it.each(["owner", "admin"] as const)("a customer %s gets no Feature Access link in the sidebar", async (role) => {
    platformAdmin = false;
    customerRole = role;
    render(
      <MemoryRouter>
        <Sidebar mobileOpen={false} onCloseMobile={() => {}} />
      </MemoryRouter>
    );
    await waitFor(() => expect(requested).toContain("GET /api/admin/check"));
    expect(screen.queryByRole("link", { name: "Feature Access" })).toBeNull();
  });

  it("lists every customer with their features, and search narrows by name or owner email", async () => {
    renderAt("/admin/access");
    const fl = (await screen.findByRole("link", { name: "Northfield Farms" })).closest("tr")!;
    expect(within(fl).getByText("● On")).toBeInTheDocument();
    expect(within(fl).getByText("Coming soon")).toBeInTheDocument();
    const valley = screen.getByRole("link", { name: "Valley Growers" }).closest("tr")!;
    expect(within(valley).getByText("○ Off")).toBeInTheDocument();

    await userEvent.type(screen.getByRole("searchbox", { name: "Search customers" }), "northfield.example");
    expect(screen.queryByRole("link", { name: "Valley Growers" })).toBeNull();
    expect(screen.getByRole("link", { name: "Northfield Farms" })).toBeInTheDocument();
  });

  it("log-only mode says nothing is blocked yet and reports would-be blocks by customer name", async () => {
    wouldBlock = [{ organizationId: VALLEY, feature: "food_safety", count: 3, firstAt: "2026-12-18T09:00:00Z", lastAt: "2026-12-18T10:00:00Z", lastPath: "/api/food-safety/reports", lastMethod: "GET", roles: ["owner"] }];
    renderAt("/admin/access");
    const banner = await screen.findByText(/Log-only mode\./);
    await waitFor(() => expect(banner.parentElement!.textContent).toMatch(/Valley Growers, food_safety: 3/));
  });

  it("with no would-be blocks, says so plainly", async () => {
    renderAt("/admin/access");
    expect(await screen.findByText("no requests would have been blocked.")).toBeInTheDocument();
  });

  it("customer page: grant/revoke locked until enforcement is on; IPM shows Coming soon", async () => {
    renderAt(`/admin/access/customers/${FL}`);
    const revoke = await screen.findByRole("button", { name: "Revoke…" });
    expect(revoke).toBeDisabled();
    expect(revoke).toHaveAttribute("title", expect.stringContaining("FEATURE_ACCESS_ENFORCEMENT=enforce"));
    expect(screen.getByRole("button", { name: "Coming soon" })).toBeDisabled();
    expect(screen.getByText("1,250 records")).toBeInTheDocument();
    expect(screen.getByText("Launch (kept existing use)")).toBeInTheDocument();
  });

  it("log-only mode: every grant/revoke control on the dashboard is disabled and does nothing", async () => {
    const pages: [string, string][] = [
      [`/admin/access/customers/${FL}`, "Revoke…"],
      [`/admin/access/customers/${VALLEY}`, "Grant…"],
      ["/admin/access/features/food_safety", "Grant…"]
    ];
    for (const [path, label] of pages) {
      const view = renderAt(path);
      const button = await screen.findByRole("button", { name: label });
      expect(button).toBeDisabled();
      await userEvent.click(button);
      expect(screen.queryByRole("dialog")).toBeNull();
      view.unmount();
    }
    expect(puts).toEqual([]);
  });

  it("IPM shows Coming soon on a customer's page and can't be granted, even with enforcement on", async () => {
    enforcement = "enforce";
    renderAt(`/admin/access/customers/${VALLEY}`);
    expect(await screen.findByRole("button", { name: "Grant…" })).toBeEnabled(); // Food Safety: changes allowed
    const ipm = screen.getByRole("button", { name: "Coming soon" });
    expect(ipm).toBeDisabled();
    await userEvent.click(ipm);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(puts).toEqual([]);
  });

  it("revoking a customer with saved data needs a reason and their typed name; nothing else is sent", async () => {
    enforcement = "enforce";
    renderAt(`/admin/access/customers/${FL}`);
    await userEvent.click(await screen.findByRole("button", { name: "Revoke…" }));
    const dialog = screen.getByRole("dialog", { name: "Revoke Food Safety for Northfield Farms" });
    expect(within(dialog).getByText(/8 user\(s\) lose access on their next request\. No records, settings or user permissions are deleted/)).toBeInTheDocument();
    const submit = within(dialog).getByRole("button", { name: "Revoke access" });
    expect(submit).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText("Reason (required)"), "Contract ended");
    expect(submit).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText(/Type "Northfield Farms" to confirm/), "northfield farms");
    expect(submit).toBeEnabled();
    await userEvent.click(submit);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({
      url: `/api/admin/feature-access/customers/${FL}/features/food_safety`,
      body: { enabled: false, reason: "Contract ended", confirmOrganizationName: "northfield farms" }
    });
  });

  it("granting needs a reason only", async () => {
    enforcement = "enforce";
    renderAt(`/admin/access/customers/${VALLEY}`);
    await userEvent.click(await screen.findByRole("button", { name: "Grant…" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByLabelText(/to confirm/)).toBeNull();
    await userEvent.type(within(dialog).getByLabelText("Reason (required)"), "Trial for packhouse");
    await userEvent.click(within(dialog).getByRole("button", { name: "Grant access" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body).toEqual({ enabled: true, reason: "Trial for packhouse" });
  });

  it("Who has Food Safety? lists the customers; granting from here is locked in log-only mode", async () => {
    renderAt("/admin/access/features/food_safety");
    expect(await screen.findByRole("heading", { name: "Who has Food Safety?" })).toBeInTheDocument();
    expect(screen.getByText("1 of 2 customers")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Northfield Farms" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Customer" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Grant…" })).toBeDisabled();
  });

  it("Who has IPM? says it hasn't launched and can't be granted, even with enforcement on", async () => {
    enforcement = "enforce";
    renderAt("/admin/access/features/ipm");
    expect(await screen.findByRole("heading", { name: "Who has IPM?" })).toBeInTheDocument();
    expect(screen.getByText(/IPM hasn't launched/)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Customer" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Grant…" })).toBeDisabled();
  });

  it("change history shows who changed access, when and why", async () => {
    renderAt("/admin/access/history");
    const row = (await screen.findByText("Trial for packhouse")).closest("tr")!;
    expect(within(row).getByText("owner@growlink.example")).toBeInTheDocument();
    expect(within(row).getByText("Granted")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Valley Growers" })).toBeInTheDocument();
    expect(screen.getByText("Launch (kept existing use)")).toBeInTheDocument();
  });
});
