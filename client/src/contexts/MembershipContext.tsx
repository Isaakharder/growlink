import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { supabase } from "../lib/supabase";
import { loadAccessState, onFeatureAccessChanged } from "../lib/access";
import type { FeatureKey } from "../lib/features";

// "ok": access is known (from the server, or a saved copy for this account).
// "unverified": the server failed and access to features couldn't be
//   confirmed; feature pages offer a retry (never "not enabled").
// "unavailable": the server failed and nothing about the membership could be
//   read; pages offer a retry instead of "no access".
export type AccessCheck = "ok" | "unverified" | "unavailable";

export type MembershipState = {
  loading: boolean;
  role: string | null;
  permissions: Record<string, boolean>;
  displayName: string | null;
  position: string | null;
  organizationId: string | null;
  // Features GrowLink has enabled for the organization (server-enforced; see
  // lib/features.ts). Empty while loading.
  availableFeatures: ReadonlySet<FeatureKey>;
  accessCheck: AccessCheck;
  // Re-read access now (e.g. after the server refused a feature).
  refresh: () => Promise<void>;
};

const NO_FEATURES: ReadonlySet<FeatureKey> = new Set();

const defaultState: MembershipState = {
  loading: true,
  role: null,
  permissions: {},
  displayName: null,
  position: null,
  organizationId: null,
  availableFeatures: NO_FEATURES,
  accessCheck: "ok",
  refresh: async () => undefined,
};

const MembershipContext = createContext<MembershipState>(defaultState);

// Access is re-read when the server refuses a feature, when the window or app
// comes back to the foreground, and every few minutes while visible, so a
// revoke from the GrowLink owner dashboard reaches open screens quickly. The
// server blocks the very next request regardless.
const PERIODIC_REFRESH_MS = 5 * 60 * 1000;
const MIN_REFRESH_GAP_MS = 5 * 1000;

export function MembershipProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Omit<MembershipState, "refresh">>(defaultState);
  const lastLoadRef = useRef(0);
  const inFlightRef = useRef<Promise<void> | null>(null);

  const load = useCallback(async (force = false) => {
    if (inFlightRef.current) return inFlightRef.current;
    if (!force && Date.now() - lastLoadRef.current < MIN_REFRESH_GAP_MS) return;
    const run = (async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        const user = session?.user ?? null;
        // Prefer full_name from user_metadata (set on invite acceptance), fall back to email.
        const displayName: string | null =
          typeof user?.user_metadata?.full_name === "string" && user.user_metadata.full_name.trim().length > 0
            ? user.user_metadata.full_name.trim()
            : (user?.email ?? null);

        const { snapshot: access, unavailable } = await loadAccessState();
        if (!access) {
          setState({ ...defaultState, loading: false, displayName, accessCheck: unavailable ? "unavailable" : "ok" });
          return;
        }
        setState({
          loading: false,
          role: access.role,
          permissions: access.permissions,
          displayName,
          position: access.position,
          organizationId: access.organizationId,
          availableFeatures: new Set(access.availableFeatures),
          accessCheck: access.source === "unverified" ? "unverified" : "ok",
        });
      } catch {
        setState({ ...defaultState, loading: false, accessCheck: "unavailable" });
      } finally {
        lastLoadRef.current = Date.now();
        inFlightRef.current = null;
      }
    })();
    inFlightRef.current = run;
    return run;
  }, []);

  useEffect(() => {
    void load(true);

    const refreshNow = () => void load(true);
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    const offChanged = onFeatureAccessChanged(refreshNow);
    window.addEventListener("focus", refreshIfVisible);
    document.addEventListener("visibilitychange", refreshIfVisible);
    const timer = window.setInterval(refreshIfVisible, PERIODIC_REFRESH_MS);

    return () => {
      offChanged();
      window.removeEventListener("focus", refreshIfVisible);
      document.removeEventListener("visibilitychange", refreshIfVisible);
      window.clearInterval(timer);
    };
  }, [load]);

  const refresh = useCallback(() => load(true), [load]);

  return (
    <MembershipContext.Provider value={{ ...state, refresh }}>
      {children}
    </MembershipContext.Provider>
  );
}

export function useMembership(): MembershipState {
  return useContext(MembershipContext);
}
