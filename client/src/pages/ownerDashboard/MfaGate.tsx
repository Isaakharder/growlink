import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { supabase } from "../../lib/supabase";
import { cardStyle, descriptionStyle, errorBannerStyle, inputStyle, mutedTextStyle, primaryButtonStyle, secondaryButtonStyle } from "./styles";

// Multi-factor step-up for sensitive GrowLink Owner pages, with Supabase Auth's
// own TOTP factors (an authenticator app). Only the people who open these
// pages are asked; nobody else is enrolled. The server checks the session's
// assurance level (aal2) on every sensitive request regardless of this gate.
type Step =
  | { kind: "loading" }
  | { kind: "verified" }
  | { kind: "verify"; factorId: string }
  | { kind: "enroll" }
  | { kind: "scan"; factorId: string; qrCode: string; secret: string };

export function MfaGate({
  children,
  onVerified,
  purpose = "Managing GrowLink staff"
}: {
  children: ReactNode;
  onVerified?: () => void;
  /** What needs the step-up, e.g. "Publishing a product". */
  purpose?: string;
}) {
  const [step, setStep] = useState<Step>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    setError(null);
    const level = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (level.error) {
      setError("Couldn't check your sign-in. Reload the page to try again.");
      return;
    }
    if (level.data.currentLevel === "aal2") {
      setStep({ kind: "verified" });
      return;
    }
    const factors = await supabase.auth.mfa.listFactors();
    if (factors.error) {
      setError("Couldn't load your authenticator. Reload the page to try again.");
      return;
    }
    const verified = factors.data.totp.find((f) => f.status === "verified");
    setStep(verified ? { kind: "verify", factorId: verified.id } : { kind: "enroll" });
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  async function startEnrollment() {
    setBusy(true);
    setError(null);
    try {
      // Clear an earlier set-up that was never finished.
      const factors = await supabase.auth.mfa.listFactors();
      for (const f of factors.data?.all ?? []) {
        if (f.factor_type === "totp" && f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
      }
      const { data, error: enrollError } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: "GrowLink Owner" });
      if (enrollError || !data) throw enrollError ?? new Error("enroll failed");
      setStep({ kind: "scan", factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret });
    } catch {
      setError("Couldn't start the authenticator set-up. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function verify(event: FormEvent, factorId: string) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
    setBusy(false);
    if (verifyError) {
      setError("That code didn't work. Check the time on your phone and try the newest code.");
      return;
    }
    setCode("");
    await check();
    onVerified?.();
  }

  if (step.kind === "verified") return <>{children}</>;

  const codeForm = (factorId: string, label: string) => (
    <form onSubmit={(e) => void verify(e, factorId)} style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap", marginTop: "0.75rem" }}>
      <input
        aria-label={label}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
        style={{ ...inputStyle, maxWidth: 140, letterSpacing: "0.2em" }}
      />
      <button type="submit" disabled={busy || code.length !== 6} style={primaryButtonStyle}>
        {busy ? "Checking…" : "Verify"}
      </button>
    </form>
  );

  return (
    <div style={cardStyle}>
      <h2 style={{ fontSize: "1rem", margin: 0 }}>Verify it's you</h2>
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      {step.kind === "loading" && !error ? <p style={mutedTextStyle}>Checking your sign-in…</p> : null}
      {step.kind === "verify" ? (
        <>
          <p style={descriptionStyle}>{purpose} needs a code from your authenticator app.</p>
          {codeForm(step.factorId, "Authenticator code")}
        </>
      ) : null}
      {step.kind === "enroll" ? (
        <>
          <p style={descriptionStyle}>
            {purpose} needs multi-factor authentication. Set up an authenticator app (for example 1Password, Google
            Authenticator or Microsoft Authenticator) for your account. Only sensitive GrowLink Owner actions ask for it.
          </p>
          <button type="button" onClick={() => void startEnrollment()} disabled={busy} style={{ ...primaryButtonStyle, marginTop: "0.75rem" }}>
            {busy ? "Starting…" : "Set up authenticator app"}
          </button>
        </>
      ) : null}
      {step.kind === "scan" ? (
        <>
          <p style={descriptionStyle}>Scan this code with your authenticator app, then enter the 6-digit code it shows.</p>
          <img src={step.qrCode} alt="Authenticator set-up code" width={180} height={180} style={{ display: "block", margin: "0.75rem 0", background: "#fff" }} />
          <p style={mutedTextStyle}>
            Can't scan it? Enter this key instead: <code style={{ userSelect: "all" }}>{step.secret}</code>
          </p>
          {codeForm(step.factorId, "Authenticator code")}
          <button type="button" onClick={() => void check()} style={{ ...secondaryButtonStyle, marginTop: "0.5rem" }}>
            Cancel
          </button>
        </>
      ) : null}
    </div>
  );
}
