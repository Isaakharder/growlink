import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// GrowLink Owner's Staff & delegation page: only Owner sees it, staff data
// loads only after Supabase MFA (aal2), permission requirements are checked
// together, and an out-of-date edit explains the conflict.
const DELEGATE = "aaaaaaaa-0000-4000-8000-000000000006";

let me: { isOwner: boolean; permissions: string[]; mfa: { aal: string; verified: boolean } } | null = null;
let aal: "aal1" | "aal2" = "aal1";
let verifiedFactor = false;
let conflictOnPut = false;
const requested: { method: string; path: string; body?: unknown }[] = [];
const mfaCalls: string[] = [];

const catalog = [
  { key: "catalog:view_drafts", name: "View drafts", description: "See drafts.", requires: [], requiresMfa: false },
  { key: "catalog:edit_drafts", name: "Edit drafts", description: "Edit drafts.", requires: ["catalog:view_drafts"], requiresMfa: false },
  { key: "catalog:publish", name: "Publish", description: "Publish.", requires: ["catalog:view_drafts"], requiresMfa: true },
  { key: "catalog:archive", name: "Archive", description: "Archive.", requires: ["catalog:view_drafts"], requiresMfa: true },
  { key: "catalog:review_requests", name: "Review product requests", description: "Review.", requires: ["catalog:view_drafts"], requiresMfa: false },
  { key: "catalog:manage_directory", name: "Manage directory", description: "Directory.", requires: ["catalog:view_drafts"], requiresMfa: false }
];
const delegate = {
  userId: DELEGATE, email: "delegate@example.test", status: "active", effective: true, expired: false,
  permissions: ["catalog:view_drafts"], expiresAt: null, version: 4, grantedByEmail: "owner@example.test",
  updatedByEmail: "owner@example.test", createdAt: "2026-12-18T10:00:00Z", updatedAt: "2026-12-18T10:00:00Z"
};

vi.mock("../../../lib/supabase", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => {
          mfaCalls.push("aal");
          return { data: { currentLevel: aal, nextLevel: verifiedFactor ? "aal2" : "aal1" }, error: null };
        },
        listFactors: async () => {
          mfaCalls.push("list");
          const totp = verifiedFactor ? [{ id: "f1", factor_type: "totp", status: "verified" }] : [];
          return { data: { totp, all: totp }, error: null };
        },
        enroll: async () => {
          mfaCalls.push("enroll");
          return { data: { id: "f-new", totp: { qr_code: "data:image/svg+xml;utf8,<svg/>", secret: "SECRETKEY" } }, error: null };
        },
        unenroll: async () => ({ data: {}, error: null }),
        challengeAndVerify: async ({ factorId, code }: { factorId: string; code: string }) => {
          mfaCalls.push(`verify ${factorId} ${code}`);
          if (code !== "123456") return { data: null, error: { message: "invalid" } };
          aal = "aal2";
          verifiedFactor = true;
          return { data: {}, error: null };
        }
      }
    }
  }
}));

vi.mock("../../../lib/api", () => ({
  apiFetch: async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    requested.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (path === "/api/platform/me") return me ? json(200, me) : json(503, { message: "not configured" });
    if (path.startsWith("/api/platform/staff")) {
      if (aal !== "aal2") return json(403, { code: "mfa_required", message: "Verify with your authenticator app to continue." });
      if (method === "PUT" && conflictOnPut) {
        return json(409, { code: "version_conflict", message: "This person's permissions changed since you loaded them." });
      }
      if (method !== "GET") return json(200, { result: { changed: true, version: 1 } });
      if (path === "/api/platform/staff") return json(200, { permissions: catalog, staff: [delegate] });
      if (path === "/api/platform/staff/events") return json(200, { events: [] });
    }
    return json(404, {});
  }
}));

import { PlatformStaffPage } from "../PlatformStaffPage";

function renderPage() {
  return render(
    <MemoryRouter>
      <PlatformStaffPage />
    </MemoryRouter>
  );
}

const staffRequests = () => requested.filter((r) => r.path.startsWith("/api/platform/staff"));

beforeEach(() => {
  me = { isOwner: true, permissions: catalog.map((p) => p.key), mfa: { aal: "aal1", verified: false } };
  aal = "aal1";
  verifiedFactor = false;
  conflictOnPut = false;
  requested.length = 0;
  mfaCalls.length = 0;
});

describe("Staff & delegation", () => {
  it("is not shown to anyone but GrowLink Owner, and asks for nothing else", async () => {
    for (const value of [
      { isOwner: false, permissions: [], mfa: { aal: "aal2", verified: true } },
      { isOwner: false, permissions: ["catalog:view_drafts", "catalog:publish"], mfa: { aal: "aal2", verified: true } },
      null
    ]) {
      me = value;
      aal = "aal2";
      const view = renderPage();
      expect(await screen.findByText("This page is only available to GrowLink Owner.")).toBeTruthy();
      view.unmount();
    }
    expect(staffRequests()).toEqual([]);
    expect(mfaCalls).toEqual([]);
  });

  it("sets up an authenticator app with Supabase MFA before loading any staff data", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Set up authenticator app" }));
    expect(await screen.findByAltText("Authenticator set-up code")).toBeTruthy();
    expect(screen.getByText("SECRETKEY")).toBeTruthy();
    expect(staffRequests()).toEqual([]);

    await user.type(screen.getByLabelText("Authenticator code"), "000000");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByText(/That code didn't work/)).toBeTruthy();
    expect(staffRequests()).toEqual([]);

    await user.clear(screen.getByLabelText("Authenticator code"));
    await user.type(screen.getByLabelText("Authenticator code"), "123456");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByText("delegate@example.test")).toBeTruthy();
    expect(mfaCalls).toContain("enroll");
    expect(mfaCalls).toContain("verify f-new 123456");
  });

  it("asks an enrolled Owner for a code, not a new set-up", async () => {
    verifiedFactor = true;
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByLabelText("Authenticator code"), "123456");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByText("delegate@example.test")).toBeTruthy();
    expect(mfaCalls).not.toContain("enroll");
  });

  it("grants with requirements included and a reason", async () => {
    aal = "aal2";
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Grant permissions" }));
    const form = screen.getByRole("form", { name: "Grant platform permissions" });
    const box = (name: string) => within(form).getByRole("checkbox", { name: new RegExp(`^${name}`) }) as HTMLInputElement;

    await user.click(box("Publish"));
    expect(box("Publish").checked).toBe(true);
    expect(box("View drafts").checked).toBe(true);
    await user.click(box("View drafts"));
    expect(box("Publish").checked).toBe(false);
    await user.click(box("Edit drafts"));
    await user.click(box("Publish"));

    await user.type(within(form).getByRole("textbox", { name: /Email/ }), "new@example.test");
    const save = within(form).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.type(within(form).getByRole("textbox", { name: /Reason/ }), "Spring catalog");
    await user.click(save);

    await waitFor(() => expect(requested.some((r) => r.method === "POST")).toBe(true));
    expect(requested.find((r) => r.method === "POST")).toEqual({
      method: "POST",
      path: "/api/platform/staff",
      body: {
        email: "new@example.test",
        permissions: ["catalog:view_drafts", "catalog:edit_drafts", "catalog:publish"],
        expiresAt: null,
        reason: "Spring catalog"
      }
    });
    expect(await screen.findByText("Granted to new@example.test.")).toBeTruthy();
  });

  it("sends the version it loaded, and explains a conflict instead of overwriting", async () => {
    aal = "aal2";
    conflictOnPut = true;
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Change" }));
    const form = screen.getByRole("form", { name: /Change delegate@example.test/ });
    await user.type(within(form).getByRole("textbox", { name: /Reason/ }), "Adding edit");
    await user.click(within(form).getByRole("checkbox", { name: /^Edit drafts/ }));
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Someone changed this person's permissions/)).toBeTruthy();
    expect(requested.find((r) => r.method === "PUT")?.body).toMatchObject({ expectedVersion: 4 });
  });
});
