import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

// Team Members only offers what the server allows (migration 0169 /
// lib/membershipPolicy.ts): only the owner grants admin or Invite Users or
// transfers ownership; admins manage members only; nobody is made owner by
// editing.
const OWNER = "u-owner";
const ADMIN = "u-admin";
const MEMBER = "u-member";
let currentUser = ADMIN;
const calls: { path: string; init?: RequestInit }[] = [];

const users = [
  { membershipId: "m-owner", userId: OWNER, email: "owner@example.com", displayName: "Olive Owner", role: "owner", position: null, permissions: {}, createdAt: "2026-01-01" },
  { membershipId: "m-admin", userId: ADMIN, email: "admin@example.com", displayName: "Ada Admin", role: "admin", position: null, permissions: {}, createdAt: "2026-01-02" },
  { membershipId: "m-member", userId: MEMBER, email: "member@example.com", displayName: "Max Member", role: "member", position: null, permissions: { "yield:view": true }, createdAt: "2026-01-03" }
];

vi.mock("../../lib/supabase", () => ({
  supabase: { auth: { getUser: async () => ({ data: { user: { id: currentUser } } }) } }
}));
vi.mock("../../lib/api", () => ({
  apiFetch: async (path: string, init?: RequestInit) => {
    calls.push({ path, init });
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (path === "/api/invites") return json({ invites: [] });
    if (path === "/api/users") return json({ users });
    if (path === "/api/settings/import-runs") return json({ runs: [] });
    return json({});
  }
}));

import { SettingsPage } from "../SettingsPage";

const row = async (name: string) => (await screen.findByText(name)).closest("tr") as HTMLElement;

afterEach(() => {
  currentUser = ADMIN;
  calls.length = 0;
});

describe("Settings → Team Members roles", () => {
  it("an admin manages members only: no edit for the owner or admins, no role select, Invite Users locked", async () => {
    currentUser = ADMIN;
    render(<SettingsPage />);
    expect(within(await row("Olive Owner")).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(await row("Ada Admin")).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Transfer ownership" })).toBeNull();

    await userEvent.click(within(await row("Max Member")).getByRole("button", { name: "Edit" }));
    const editPanel = screen.getByText(/Editing:/).parentElement as HTMLElement;
    expect(within(editPanel).queryByRole("combobox")).toBeNull();
    expect(within(editPanel).getByText(/Only the organization owner can grant admin access/)).toBeInTheDocument();
    expect(within(editPanel).getByRole("checkbox", { name: "Invite Users" })).toBeDisabled();
    expect(within(editPanel).getByRole("checkbox", { name: "Yield — View" })).toBeEnabled();

    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const patch = calls.find((c) => c.init?.method === "PATCH");
    expect(patch?.path).toBe("/api/users/m-member");
    expect(JSON.parse(String(patch?.init?.body))).not.toHaveProperty("role");
  });

  it("the owner can grant admin but never owner by editing, and transfers ownership explicitly", async () => {
    currentUser = OWNER;
    render(<SettingsPage />);
    await userEvent.click(within(await row("Max Member")).getByRole("button", { name: "Edit" }));
    const editPanel = screen.getByText(/Editing:/).parentElement as HTMLElement;
    const select = within(editPanel).getByRole("combobox");
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["Member", "Admin"]);
    expect(within(editPanel).getByRole("checkbox", { name: "Invite Users" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    const adminRow = await row("Ada Admin");
    await userEvent.click(within(adminRow).getByRole("button", { name: "Transfer ownership" }));
    expect(within(adminRow).getByText(/You will become an admin/)).toBeInTheDocument();
    await userEvent.click(within(adminRow).getByRole("button", { name: "Transfer ownership" }));
    const transfer = calls.find((c) => c.path === "/api/users/m-admin/transfer-ownership");
    expect(transfer?.init?.method).toBe("POST");
    expect(JSON.parse(String(transfer?.init?.body))).toEqual({ confirm: true });
  });
});
