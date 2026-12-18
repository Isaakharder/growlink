import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "../lib/api";

// The caller's GrowLink platform access (/api/platform/me): GrowLink Owner,
// or the catalog permissions Owner delegated to them. Organization roles
// never count. Anything but a 200 reads as no access.
export type PlatformAccessState = {
  loading: boolean;
  isOwner: boolean;
  permissions: string[];
  mfaVerified: boolean;
  refresh: () => void;
};

/** Pass enabled = false to skip the request (and read as no access). */
export function usePlatformAccess(enabled = true): PlatformAccessState {
  const [state, setState] = useState({ loading: enabled, isOwner: false, permissions: [] as string[], mfaVerified: false });
  const [nonce, setNonce] = useState(0);
  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!enabled) {
      setState({ loading: false, isOwner: false, permissions: [], mfaVerified: false });
      return;
    }
    let cancelled = false;
    apiFetch("/api/platform/me")
      .then(async (res) => {
        const body = res.ok ? ((await res.json().catch(() => ({}))) as Record<string, unknown>) : {};
        if (cancelled) return;
        setState({
          loading: false,
          isOwner: body.isOwner === true,
          permissions: Array.isArray(body.permissions) ? (body.permissions as string[]) : [],
          mfaVerified: (body.mfa as { verified?: unknown } | undefined)?.verified === true
        });
      })
      .catch(() => {
        if (!cancelled) setState({ loading: false, isOwner: false, permissions: [], mfaVerified: false });
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, nonce]);

  return { ...state, refresh };
}
