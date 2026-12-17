import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The invite page never sends a password to the server, accepts only while
// signed in as the invited email address, and otherwise asks the person to
// prove that address (emailed sign-in link) or sign in.

type FakeSession = { access_token: string; user: { id: string; email: string; user_metadata: Record<string, unknown> } } | null;
let session: FakeSession;
const apiCalls: { path: string; body: unknown }[] = [];
let acceptReply: { status: number; body: unknown };
const otpCalls: unknown[] = [];
const updateUserCalls: unknown[] = [];
const signOut = vi.fn(async () => {
  session = null;
  return { error: null };
});

vi.mock("../../lib/api", () => ({
  apiUrl: (path: string) => `http://api.test${path}`,
  apiFetch: async (path: string, options: RequestInit = {}) => {
    apiCalls.push({ path, body: options.body ? JSON.parse(String(options.body)) : undefined });
    return new Response(JSON.stringify(acceptReply.body), { status: acceptReply.status, headers: { "content-type": "application/json" } });
  }
}));
vi.mock("../../lib/supabase", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session }, error: null }),
      exchangeCodeForSession: async () => ({ error: null }),
      setSession: async () => ({ error: null }),
      signInWithOtp: async (args: unknown) => {
        otpCalls.push(args);
        return { error: null };
      },
      updateUser: async (args: unknown) => {
        updateUserCalls.push(args);
        return { data: {}, error: null };
      },
      signOut: () => signOut()
    }
  }
}));
vi.mock("../../lib/access", () => ({ loadAccess: async () => null }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => false } }));

import { AcceptInvitePage } from "../AcceptInvitePage";

const INVITE = { email: "newbie@example.com", position: "Grower", organizationName: "Northfield" };

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/invite/accept?token=tok-1"]}>
      <Routes>
        <Route path="/invite/accept" element={<AcceptInvitePage />} />
        <Route path="/login" element={<p>login page</p>} />
        <Route path="/set-password" element={<p>set password page</p>} />
        <Route path="/" element={<p>home</p>} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  session = null;
  apiCalls.length = 0;
  otpCalls.length = 0;
  updateUserCalls.length = 0;
  acceptReply = { status: 201, body: { success: true } };
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(INVITE), { status: 200, headers: { "content-type": "application/json" } }));
});

describe("AcceptInvitePage", () => {
  it("without a session, asks the person to prove the invited email and never offers to set a password", async () => {
    renderPage();
    expect(await screen.findByText(/confirm that this is your email address/)).toBeTruthy();
    expect(screen.queryByLabelText("Password")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Email me a secure sign-in link" }));
    expect(otpCalls).toEqual([
      {
        email: "newbie@example.com",
        options: { shouldCreateUser: false, emailRedirectTo: `${window.location.origin}/invite/accept?token=tok-1` }
      }
    ]);
    expect(await screen.findByText(/We sent a sign-in link/)).toBeTruthy();
    expect(apiCalls).toEqual([]);
  });

  it("offers a password sign-in that comes back to the invite", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: /already have a GrowLink password/ }));
    expect(await screen.findByText("login page")).toBeTruthy();
  });

  it("signed in as a different account: no accept call, offers to sign out", async () => {
    session = { access_token: "t", user: { id: "u2", email: "someone@example.com", user_metadata: {} } };
    renderPage();
    expect(await screen.findByText(/but this invite is for/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /join/i })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Sign out and continue/ }));
    expect(signOut).toHaveBeenCalled();
    expect(await screen.findByText(/confirm that this is your email address/)).toBeTruthy();
    expect(apiCalls).toEqual([]);
  });

  it("invited account without a password: accepts with only the token, then sets its own password", async () => {
    session = { access_token: "t", user: { id: "u1", email: "NewBie@example.com", user_metadata: { mustSetPassword: true } } };
    renderPage();
    await userEvent.type(await screen.findByLabelText("Full name"), "New Bie");
    await userEvent.type(screen.getByLabelText("Password"), "correct-horse-1");
    await userEvent.type(screen.getByLabelText("Confirm password"), "correct-horse-1");
    await userEvent.click(screen.getByRole("button", { name: "Create password and join" }));

    await waitFor(() => expect(apiCalls).toEqual([{ path: "/api/invites/accept", body: { token: "tok-1" } }]));
    await waitFor(() =>
      expect(updateUserCalls).toEqual([{ password: "correct-horse-1", data: { full_name: "New Bie", mustSetPassword: false } }])
    );
    expect(await screen.findByText(/You've joined Northfield/)).toBeTruthy();
  });

  it("existing account with a password: just joins, password untouched", async () => {
    session = { access_token: "t", user: { id: "u1", email: "newbie@example.com", user_metadata: {} } };
    renderPage();
    expect(await screen.findByRole("button", { name: "Join organization" })).toBeTruthy();
    expect(screen.queryByLabelText("Password")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Join organization" }));
    await waitFor(() => expect(apiCalls).toHaveLength(1));
    expect(updateUserCalls).toEqual([]);
  });

  it("shows the server's refusal and changes nothing locally", async () => {
    session = { access_token: "t", user: { id: "u1", email: "newbie@example.com", user_metadata: { mustSetPassword: true } } };
    acceptReply = { status: 409, body: { code: "already_member", message: "This account already belongs to an organization on GrowLink." } };
    renderPage();
    await userEvent.type(await screen.findByLabelText("Password"), "correct-horse-1");
    await userEvent.type(screen.getByLabelText("Confirm password"), "correct-horse-1");
    await userEvent.click(screen.getByRole("button", { name: "Create password and join" }));
    expect(await screen.findByText("This account already belongs to an organization on GrowLink.")).toBeTruthy();
    expect(updateUserCalls).toEqual([]);
  });
});
