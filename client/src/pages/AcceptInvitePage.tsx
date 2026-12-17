import { FormEvent, useCallback, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import type { Session } from "@supabase/supabase-js";
import { Capacitor } from "@capacitor/core";
import { apiFetch, apiUrl } from "../lib/api";
import { supabase } from "../lib/supabase";
import { loadAccess } from "../lib/access";
import { getDefaultRoute } from "../utils/getDefaultRoute";

// Accepting an invite requires being signed in as the invited email address:
// through the invite email's link, an emailed sign-in link sent from this page,
// or a password sign-in for an existing account. The server checks that the
// signed-in account's confirmed email matches the invite before adding them.

type PageState =
  | "loading"
  | "invalid"
  | "already-accepted"
  | "verify"
  | "link-sent"
  | "wrong-account"
  | "ready"
  | "accepted";

type InviteInfo = {
  email: string;
  position: string | null;
  organizationName: string | null;
};

type ValidateResponse = {
  email?: string;
  position?: string | null;
  organizationName?: string | null;
  message?: string;
};

const sameEmail = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase() && (a ?? "").trim() !== "";

/** Pick up a session delivered in the URL by an emailed link, then remove its one-time values. */
async function sessionFromUrl(): Promise<Session | null> {
  const url = new URL(window.location.href);
  const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
  const code = url.searchParams.get("code");
  try {
    if (code) {
      await supabase.auth.exchangeCodeForSession(code);
    } else if (hash.get("access_token") && hash.get("refresh_token")) {
      await supabase.auth.setSession({
        access_token: hash.get("access_token") as string,
        refresh_token: hash.get("refresh_token") as string
      });
    }
  } finally {
    if (code || url.hash) {
      url.searchParams.delete("code");
      url.hash = "";
      window.history.replaceState({}, document.title, url.pathname + url.search);
    }
  }
  const { data } = await supabase.auth.getSession();
  return data.session ?? null;
}

export function AcceptInvitePage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") ?? "";
  const invitePath = `/invite/accept?token=${encodeURIComponent(token)}`;

  const [pageState, setPageState] = useState<PageState>("loading");
  const [inviteInfo, setInviteInfo] = useState<InviteInfo | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Emailed sign-in links open in a web browser, so the app sends people there.
  const isNativeApp = Capacitor.isNativePlatform();

  // An account created by an invite email has no password yet.
  const needsPassword = session?.user.user_metadata?.mustSetPassword === true;

  const decideState = useCallback((info: InviteInfo, current: Session | null) => {
    if (!current) return "verify" as const;
    if (!sameEmail(current.user.email, info.email)) return "wrong-account" as const;
    return "ready" as const;
  }, []);

  useEffect(() => {
    if (!token) {
      setLoadError("No invite token found in the URL.");
      setPageState("invalid");
      return;
    }

    let cancelled = false;
    async function load() {
      try {
        const current = await sessionFromUrl().catch(() => null);
        const response = await fetch(apiUrl(`/api/invites/validate?token=${encodeURIComponent(token)}`));
        const data = (await response.json().catch(() => ({}))) as ValidateResponse;
        if (cancelled) return;

        if (!response.ok) {
          if (response.status === 409) {
            setPageState("already-accepted");
          } else {
            setLoadError(data.message ?? "This invite link is invalid or has expired.");
            setPageState("invalid");
          }
          return;
        }

        const info: InviteInfo = {
          email: data.email ?? "",
          position: data.position ?? null,
          organizationName: data.organizationName ?? null
        };
        setInviteInfo(info);
        setSession(current);
        const fullName = current?.user.user_metadata?.full_name;
        if (typeof fullName === "string") setName(fullName);
        setPageState(decideState(info, current));
      } catch {
        if (cancelled) return;
        setLoadError("Unable to validate invite link. Check your connection and try again.");
        setPageState("invalid");
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [token, decideState]);

  async function sendSignInLink() {
    if (!inviteInfo) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email: inviteInfo.email,
        options: {
          shouldCreateUser: false,
          emailRedirectTo: `${window.location.origin}${invitePath}`
        }
      });
      if (error) {
        setSubmitError("We couldn't send the email. Please try again in a minute, or ask your administrator to resend the invite.");
        return;
      }
      setPageState("link-sent");
    } catch {
      setSubmitError("Unable to send the email. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function signOutAndRetry() {
    await supabase.auth.signOut().catch(() => undefined);
    setSession(null);
    setPassword("");
    setConfirmPassword("");
    setSubmitError(null);
    setPageState("verify");
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (needsPassword) {
      if (password.length < 8) {
        setSubmitError("Password must be at least 8 characters.");
        return;
      }
      if (password !== confirmPassword) {
        setSubmitError("Passwords do not match.");
        return;
      }
    }

    setSubmitting(true);
    setSubmitError(null);

    try {
      const response = await apiFetch("/api/invites/accept", {
        method: "POST",
        body: JSON.stringify({ token })
      });
      const data = (await response.json().catch(() => ({}))) as { message?: string };
      if (!response.ok) {
        setSubmitError(data.message ?? "Something went wrong. Please try again.");
        return;
      }

      // Joined. Now finish the account: the person's own password and name.
      const trimmedName = name.trim();
      if (needsPassword || trimmedName) {
        const { error: updateError } = await supabase.auth.updateUser({
          ...(needsPassword ? { password } : {}),
          data: {
            ...(trimmedName ? { full_name: trimmedName } : {}),
            ...(needsPassword ? { mustSetPassword: false } : {})
          }
        });
        if (updateError && needsPassword) {
          // Still flagged, so the app asks for a password on the next screen.
          navigate("/set-password", { replace: true });
          return;
        }
      }

      setPageState("accepted");
      let route = "/";
      try {
        const access = await loadAccess();
        if (access) route = getDefaultRoute(access.role, access.permissions, new Set(access.availableFeatures));
      } catch {
        // fall back to the dashboard
      }
      window.setTimeout(() => navigate(route, { replace: true }), 1000);
    } catch {
      setSubmitError("Unable to accept the invite. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const subtitle = inviteInfo?.organizationName
    ? `You've been invited to join ${inviteInfo.organizationName} on GrowLink.`
    : "You've been invited to GrowLink.";
  const showSubtitle = pageState !== "loading" && pageState !== "invalid" && pageState !== "already-accepted";

  return (
    <div className="login-shell">
      <section className="login-card" aria-label="Accept GrowLink invite">
        <div className="login-brand">
          <span className="brand-mark" aria-hidden="true">
            GL
          </span>
          <div>
            <h1>Join GrowLink</h1>
            <p>{showSubtitle ? subtitle : "GrowLink — Farm Data Platform"}</p>
          </div>
        </div>

        {pageState === "loading" && (
          <p role="status" aria-live="polite">
            Validating invite link...
          </p>
        )}

        {pageState === "invalid" && (
          <>
            <p className="login-error" role="alert" aria-live="polite">
              {loadError ?? "This invite link is invalid or has expired."}
            </p>
            <button type="button" className="login-secondary-action" onClick={() => navigate("/login", { replace: true })}>
              Back to login
            </button>
          </>
        )}

        {pageState === "already-accepted" && (
          <>
            <p role="status" aria-live="polite">
              This invite has already been accepted. Sign in with the invited email address.
            </p>
            <button type="button" className="login-secondary-action" onClick={() => navigate("/login", { replace: true })}>
              Go to login
            </button>
          </>
        )}

        {pageState === "verify" && inviteInfo && (
          <div className="login-form">
            <p>
              This invite is for <strong>{inviteInfo.email}</strong>. To join, confirm that this is your email address.
            </p>
            {submitError && (
              <p className="login-error" role="alert" aria-live="polite">
                {submitError}
              </p>
            )}
            {isNativeApp ? (
              <p>Open the invite link from your email in a web browser to confirm your address.</p>
            ) : (
              <button type="button" onClick={() => void sendSignInLink()} disabled={submitting}>
                {submitting ? "Sending..." : "Email me a secure sign-in link"}
              </button>
            )}
            <button
              type="button"
              className="login-secondary-action"
              onClick={() => navigate("/login", { state: { from: invitePath } })}
            >
              I already have a GrowLink password — sign in
            </button>
          </div>
        )}

        {pageState === "link-sent" && inviteInfo && (
          <p role="status" aria-live="polite">
            We sent a sign-in link to <strong>{inviteInfo.email}</strong>. Open it on this device to finish joining.
          </p>
        )}

        {pageState === "wrong-account" && inviteInfo && (
          <div className="login-form">
            <p role="alert">
              You're signed in as <strong>{session?.user.email}</strong>, but this invite is for{" "}
              <strong>{inviteInfo.email}</strong>.
            </p>
            <button type="button" onClick={() => void signOutAndRetry()}>
              Sign out and continue as {inviteInfo.email}
            </button>
          </div>
        )}

        {pageState === "ready" && inviteInfo && (
          <form className="login-form" onSubmit={handleSubmit}>
            <label>
              Email
              <input type="email" value={inviteInfo.email} disabled aria-label="Email address from invite" />
            </label>

            {inviteInfo.position && (
              <label>
                Position
                <input type="text" value={inviteInfo.position} disabled />
              </label>
            )}

            <label>
              Full name
              <input
                type="text"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your full name"
              />
            </label>

            {needsPassword && (
              <>
                <label>
                  Password
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={8}
                  />
                </label>

                <label>
                  Confirm password
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required
                    minLength={8}
                  />
                </label>
              </>
            )}

            {submitError && (
              <p className="login-error" role="alert" aria-live="polite">
                {submitError}
              </p>
            )}

            <button type="submit" disabled={submitting}>
              {submitting ? "Joining..." : needsPassword ? "Create password and join" : "Join organization"}
            </button>
          </form>
        )}

        {pageState === "accepted" && (
          <p role="status" aria-live="polite">
            You've joined{inviteInfo?.organizationName ? ` ${inviteInfo.organizationName}` : ""}. Taking you to GrowLink...
          </p>
        )}
      </section>
    </div>
  );
}
