import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation } from "react-router-dom";
import { MembershipProvider } from "../../contexts/MembershipContext";
import { usePermissions } from "../../hooks/usePermissions";
import { MOBILE_HOME } from "../../config/platform";
import { isNativeIos } from "../../native/platformIos";
import { WorkspaceDataProvider } from "./workspaceData";
import { rememberWorkspacePath, WORKSPACE_SECTIONS, type WorkspaceSectionId } from "./workspaceNav";

// The compact management workspace of the native iOS app: one page at a
// time across the full phone width, with page navigation in a drawer that
// slides in from the right, opened from a tab on the right edge. Registered only in the native
// router (router/nativeRoutes.tsx), and it redirects to Mobile Home anywhere
// but native iOS, so the web app, the mobile website / PWA and Android never
// show it.

// Keyed by section id; Pest Planner's is here for when that section is added.
const ICONS: Partial<Record<WorkspaceSectionId | "pest-planner", ReactNode>> = {
  overview: <path d="M3.5 3.5h5.5v5.5H3.5zM11 3.5h5.5v5.5H11zM3.5 11h5.5v5.5H3.5zM11 11h5.5v5.5H11z" />,
  "yield-by-color": (
    <>
      <path d="M10 3a7 7 0 1 0 7 7h-7z" />
      <path d="M12.5 1.5A6.5 6.5 0 0 1 18.5 7.5h-6z" />
    </>
  ),
  yield: <path d="M3.5 16.5h13M5.5 13.5v-4M10 13.5V5M14.5 13.5V8" />,
  cases: (
    <>
      <path d="M3 7l7-3.5L17 7v7.5L10 18l-7-3.5z" />
      <path d="M3 7l7 3.5L17 7M10 10.5V18" />
    </>
  ),
  "csv-imports": (
    <>
      <path d="M5 2.5h6.5L15 6v11.5H5z" />
      <path d="M11.5 2.5V6H15M10 9v6M7.5 12.5 10 15l2.5-2.5" />
    </>
  ),
  "pest-planner": (
    <>
      <path d="M10 7.5c-2.1 0-3.5 1.9-3.5 4.6S7.9 17 10 17s3.5-2.3 3.5-4.9-1.4-4.6-3.5-4.6ZM10 9.6V17" />
      <path d="M8.2 7.9a1.8 1.8 0 0 1 3.6 0M8.7 6.2 7.3 4.2M11.3 6.2l1.4-2M6.5 10.6H4.2M6.6 13.6l-2.2 1.2M13.5 10.6h2.3M13.4 13.6l2.2 1.2" />
    </>
  )
};

function NavIcon({ id }: { id: WorkspaceSectionId }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width="22"
      height="22"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ICONS[id]}
    </svg>
  );
}

function IosWorkspaceInner() {
  const { pathname } = useLocation();
  const { loading, can } = usePermissions();
  const [navOpen, setNavOpen] = useState(false);
  const handleRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => rememberWorkspacePath(pathname), [pathname]);

  // Any navigation closes the drawer, so picking a page leaves just the tab.
  useEffect(() => setNavOpen(false), [pathname]);

  const closeNav = useCallback(() => setNavOpen(false), []);

  // While open, the page and the tab behind the backdrop are inert, so
  // VoiceOver and the keyboard stay in the drawer; while closed the drawer is
  // (it is also visibility:hidden then). Focus moves into the drawer on open
  // and back to the tab on close, unless it had already left the drawer.
  useEffect(() => {
    mainRef.current?.toggleAttribute("inert", navOpen);
    handleRef.current?.toggleAttribute("inert", navOpen);
    drawerRef.current?.toggleAttribute("inert", !navOpen);
    if (navOpen) closeRef.current?.focus();
    else if (wasOpen.current && drawerRef.current?.contains(document.activeElement)) handleRef.current?.focus();
    wasOpen.current = navOpen;
  }, [navOpen]);

  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setNavOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [navOpen]);

  const sections = WORKSPACE_SECTIONS.filter((s) => !s.permission || can(s.permission));

  return (
    <div className="iosws">
      <main ref={mainRef} className="iosws-main">
        {loading ? null : <Outlet />}
      </main>
      <button
        ref={handleRef}
        type="button"
        className="iosws-nav-handle"
        aria-label="Open navigation"
        aria-expanded={navOpen}
        aria-controls="iosws-nav-drawer"
        onClick={() => setNavOpen(true)}
      >
        <svg viewBox="0 0 20 20" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12.5 4.5 7 10l5.5 5.5" />
        </svg>
      </button>
      <div className="iosws-nav-backdrop" data-open={navOpen} aria-hidden="true" onClick={closeNav} />
      <nav ref={drawerRef} id="iosws-nav-drawer" className="iosws-nav-drawer" data-open={navOpen} aria-label="Workspace pages">
        <div className="iosws-nav-drawer-header">
          <span className="iosws-nav-drawer-title">Workspace</span>
          <button ref={closeRef} type="button" className="iosws-nav-close" aria-label="Close navigation" onClick={closeNav}>
            <svg viewBox="0 0 20 20" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M5 5l10 10M15 5 5 15" />
            </svg>
          </button>
        </div>
        <Link to={MOBILE_HOME} className="iosws-nav-link iosws-nav-mobile" aria-label="Return to GrowLink Mobile" onClick={closeNav}>
          <svg viewBox="0 0 20 20" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <rect x="6" y="2.5" width="8" height="15" rx="1.8" />
            <path d="M9 15h2" />
          </svg>
          <span aria-hidden="true">GrowLink Mobile</span>
        </Link>
        <ul className="iosws-nav-list">
          {loading
            ? null
            : sections.map((s) => (
                <li key={s.id}>
                  {/* NavLink sets aria-current="page" on the selected page.
                      Tapping the current page still closes the drawer. */}
                  <NavLink to={s.path} className="iosws-nav-link" onClick={closeNav}>
                    <NavIcon id={s.id} />
                    <span>{s.label}</span>
                  </NavLink>
                </li>
              ))}
        </ul>
      </nav>
    </div>
  );
}

export default function IosWorkspaceLayout() {
  if (!isNativeIos()) return <Navigate to={MOBILE_HOME} replace />;
  return (
    <MembershipProvider>
      <WorkspaceDataProvider>
        <IosWorkspaceInner />
      </WorkspaceDataProvider>
    </MembershipProvider>
  );
}
