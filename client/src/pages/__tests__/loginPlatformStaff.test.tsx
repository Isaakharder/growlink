import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// GrowLink platform staff who belong to no customer organization land on
// Product Libraries after signing in, without any customer membership.
// Customers without an organization are not sent there.

let access: { role: string; permissions: Record<string, boolean>; availableFeatures: string[] } | null = null;
let platform: { status: number; body: unknown } = { status: 403, body: {} };

vi.mock("../../lib/supabase", () => ({
  supabase: { auth: { signInWithPassword: async () => ({ data: { session: {} }, error: null }) } }
}));
vi.mock("../../lib/access", () => ({ loadAccess: async () => access }));
vi.mock("../../lib/api", () => ({
  apiFetch: async (path: string) => {
    if (path === "/api/platform/me") return new Response(JSON.stringify(platform.body), { status: platform.status });
    return new Response("{}", { status: 404 });
  }
}));

import { LoginPage } from "../LoginPage";

async function signIn() {
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={["/login"]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/admin/libraries" element={<p>Libraries page</p>} />
        <Route path="/" element={<p>Dashboard page</p>} />
      </Routes>
    </MemoryRouter>
  );
  await user.type(screen.getByLabelText("Email"), "someone@example.test");
  await user.type(screen.getByLabelText("Password"), "not-a-real-password");
  await user.click(screen.getByRole("button", { name: "Log in" }));
}

beforeEach(() => {
  access = null;
  platform = { status: 403, body: {} };
});

describe("signing in as GrowLink platform staff", () => {
  it("a delegate with no customer organization lands on Product Libraries", async () => {
    platform = { status: 200, body: { isOwner: false, permissions: ["catalog:view_drafts", "catalog:edit_drafts"], mfa: { aal: "aal1", verified: false } } };
    await signIn();
    expect(await screen.findByText("Libraries page")).toBeTruthy();
  });

  it("someone with no organization and no platform access does not", async () => {
    await signIn();
    expect(await screen.findByText("Dashboard page")).toBeTruthy();
  });

  it("a customer member keeps their normal landing page even if also a delegate", async () => {
    access = { role: "owner", permissions: {}, availableFeatures: [] };
    platform = { status: 200, body: { isOwner: false, permissions: ["catalog:view_drafts"], mfa: { aal: "aal1", verified: false } } };
    await signIn();
    expect(await screen.findByText("Dashboard page")).toBeTruthy();
  });
});
