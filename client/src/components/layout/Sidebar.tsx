import { useEffect, useMemo, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import { confirmSignOut } from "../../lib/signOut";
import { usePermissions } from "../../hooks/usePermissions";
import { usePlatformAdmin } from "../../hooks/usePlatformAdmin";
import { usePlatformAccess } from "../../hooks/usePlatformAccess";
import { PLANT_STAGES_VIEW_PERMISSIONS } from "../../lib/plantStages";

type SidebarProps = {
  mobileOpen: boolean;
  onCloseMobile: () => void;
};

type NavLinkItem = {
  type: "link";
  label: string;
  to: string;
  permission?: string;
};

type NavGroupChild = {
  label: string;
  to: string;
  /** One key, or a list where holding any one of them shows the item. */
  permission?: string | string[];
};

type NavGroupItem = {
  type: "group";
  label: string;
  base: string;
  children: NavGroupChild[];
};

type NavItem = NavLinkItem | NavGroupItem;

// permission fields control sidebar visibility only — actual page access is
// enforced by RequirePermission in routes.tsx.
const navItems: NavItem[] = [
  { type: "link", label: "Dashboard", to: "/" },
  {
    type: "group",
    label: "Yield",
    base: "/yield",
    children: [
      { label: "Data Entry", to: "/yield/data-entry", permission: "yield:view" },
      { label: "Yield Analytics", to: "/yield/analytics", permission: "yield:view" },
      { label: "Daily Yield", to: "/yield/daily-yield", permission: "yield:view" },
    ],
  },
  { type: "link", label: "Environment", to: "/irrigation", permission: "irrigation:view" },
  {
    type: "group",
    label: "Pest Control",
    base: "/pest-control",
    children: [
      { label: "Planner",     to: "/pest-control/planner",     permission: "pest:view" },
      { label: "Inventory",   to: "/pest-control/inventory",   permission: "pest:view" },
      { label: "Records",     to: "/pest-control/records",     permission: "pest:view" },
      { label: "Calibration", to: "/pest-control/calibration", permission: "calibration:view" },
      { label: "Products",    to: "/pest-control/products",    permission: "ipm:view" },
    ],
  },
  { type: "link", label: "Quality Check", to: "/quality-check", permission: "quality:view" },
  {
    type: "group",
    label: "Food Safety",
    base: "/food-safety",
    children: [
      { label: "Dashboard", to: "/food-safety", permission: "food_safety:view" },
      { label: "Locations", to: "/food-safety/locations", permission: "food_safety:view" },
      { label: "Reports", to: "/food-safety/reports", permission: "food_safety:view" },
    ],
  },
  {
    type: "group",
    label: "Crop Planner",
    base: "/crop-planner",
    children: [
      { label: "Plants",    to: "/crop-planner/plants",    permission: "greenhouse_setup:view" },
      // Draft Plans: try layouts and work out seed and slab orders. Drafts don't
      // change Plants (what is actually planted, with its dates and rows).
      { label: "Draft Plans", to: "/crop-planner",        permission: "greenhouse_setup:view" },
      // Actual propagation dates per batch, for varieties with Track plant stages on.
      { label: "Plant Stages", to: "/crop-planner/stages", permission: PLANT_STAGES_VIEW_PERMISSIONS },
    ],
  },
  {
    type: "group",
    label: "Setup",
    base: "/setup",
    children: [
      { label: "Pest Control Setup", to: "/setup/pest-control",  permission: "pest:view" },
      { label: "Greenhouse Setup",   to: "/setup/greenhouse",    permission: "greenhouse_setup:view" },
      { label: "Map",                to: "/setup/map",           permission: "greenhouse_setup:edit" },
      { label: "Irrigation Setup",   to: "/setup/irrigation",    permission: "irrigation:view" },
      { label: "Products Setup",     to: "/setup/products",      permission: "greenhouse_setup:view" },
      { label: "Varieties",          to: "/setup/varieties",     permission: "greenhouse_setup:view" },
      { label: "Food Safety Setup",  to: "/setup/food-safety",   permission: "food_safety:edit" },
      { label: "Settings",           to: "/setup/settings" }, // visible to everyone
    ],
  },
];

export function Sidebar({ mobileOpen, onCloseMobile }: SidebarProps) {
  const location = useLocation();
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const { can, canAny } = usePermissions();
  const { isPlatformAdmin } = usePlatformAdmin();
  // GrowLink platform access (/api/platform/me): Owner, or the catalog
  // permissions Owner delegated. Organization roles never count. This only
  // decides what's shown; the server checks every request, so a revoked
  // delegate is refused on their next request whatever this last loaded.
  const { isOwner: isPlatformOwner, permissions: platformPermissions } = usePlatformAccess();
  const canSeeLibraries = platformPermissions.includes("catalog:view_drafts");

  // All groups (used to initialise expandedGroups — runs over full navItems, not
  // filtered, so expansion state is preserved even for temporarily-hidden groups).
  const groups = useMemo(
    () => navItems.filter((item): item is NavGroupItem => item.type === "group"),
    []
  );

  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    () => {
      const defaults: Record<string, boolean> = {};
      for (const group of groups) {
        defaults[group.label] = location.pathname.startsWith(group.base);
      }
      return defaults;
    }
  );

  useEffect(() => {
    setExpandedGroups((prev) => {
      const next = { ...prev };
      for (const group of groups) {
        if (location.pathname.startsWith(group.base)) {
          next[group.label] = true;
        }
      }
      return next;
    });
  }, [groups, location.pathname]);

  // Recompute whenever can() changes (i.e. when membership finishes loading).
  // During loading can() returns true for everything, so all items are visible
  // briefly — no layout jump for owners/admins, and restricted items disappear
  // smoothly once membership resolves.
  const visibleNavItems = useMemo(() => {
    return navItems.flatMap<NavItem>((item) => {
      if (item.type === "link") {
        if (item.permission && !can(item.permission)) return [];
        return [item];
      }
      // Group: filter children; hide the whole group if none remain visible.
      const visibleChildren = item.children.filter((child) => {
        if (Array.isArray(child.permission)) return canAny(child.permission);
        if (child.permission) return can(child.permission);
        return true;
      });
      if (visibleChildren.length === 0) return [];
      return [{ ...item, children: visibleChildren }];
    });
  }, [can, canAny]);

  async function handleLogout() {
    if (!(await confirmSignOut())) return;
    setIsLoggingOut(true);
    await supabase.auth.signOut();
    setIsLoggingOut(false);
    onCloseMobile();
  }

  return (
    <>
      <aside className={`sidebar ${mobileOpen ? "open" : ""}`}>
        <div className="sidebar-brand">
          <span className="brand-mark" aria-hidden="true">
            GL
          </span>
          <div>
            <p className="brand-name">GrowLink</p>
            <p className="brand-subtitle">Farm Data Platform</p>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="Main navigation">
          {visibleNavItems.map((item) => {
            if (item.type === "link") {
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === "/"}
                  onClick={onCloseMobile}
                  className={({ isActive }) =>
                    `nav-link ${isActive ? "active" : ""}`
                  }
                >
                  {item.label}
                </NavLink>
              );
            }

            const isGroupActive = location.pathname.startsWith(item.base);
            const isExpanded = expandedGroups[item.label] ?? false;

            return (
              <div key={item.label} className="nav-group">
                <button
                  type="button"
                  className={`nav-group-trigger ${isGroupActive ? "active" : ""}`}
                  onClick={() =>
                    setExpandedGroups((prev) => ({
                      ...prev,
                      [item.label]: !isExpanded,
                    }))
                  }
                  aria-expanded={isExpanded}
                >
                  <span>{item.label}</span>
                  <span className={`arrow ${isExpanded ? "expanded" : ""}`}>
                    &gt;
                  </span>
                </button>

                {isExpanded && (
                  <div className="nav-submenu">
                    {item.children.map((child) => (
                      <NavLink
                        key={child.to}
                        to={child.to}
                        end={child.to === item.base}
                        onClick={onCloseMobile}
                        className={({ isActive }) =>
                          `nav-sublink ${isActive ? "active" : ""}`
                        }
                      >
                        {child.label}
                      </NavLink>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {canSeeLibraries && !isPlatformAdmin && (
          <div className="sidebar-admin-section">
            <p className="sidebar-admin-label">GrowLink</p>
            <NavLink
              to="/admin/libraries"
              onClick={onCloseMobile}
              className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
            >
              Product Libraries
            </NavLink>
          </div>
        )}

        {isPlatformAdmin && (
          <div className="sidebar-admin-section">
            <p className="sidebar-admin-label">Admin</p>
            <NavLink
              to="/admin/access"
              onClick={onCloseMobile}
              className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
            >
              Feature Access
            </NavLink>
            <NavLink
              to="/admin/customers"
              onClick={onCloseMobile}
              className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
            >
              Customers
            </NavLink>
            <NavLink
              to="/admin/organizations"
              onClick={onCloseMobile}
              className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
            >
              Organizations
            </NavLink>
            <NavLink
              to="/admin/docklink"
              onClick={onCloseMobile}
              className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
            >
              DockLink
            </NavLink>
            <NavLink
              to="/admin/growlink-agent"
              onClick={onCloseMobile}
              className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
            >
              GrowLink Agent
            </NavLink>
            <NavLink
              to="/admin/integrations"
              onClick={onCloseMobile}
              className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
            >
              Integrations
            </NavLink>
            {canSeeLibraries && (
              <NavLink
                to="/admin/libraries"
                onClick={onCloseMobile}
                className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
              >
                Product Libraries
              </NavLink>
            )}
            {isPlatformOwner && (
              <NavLink
                to="/admin/staff"
                onClick={onCloseMobile}
                className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
              >
                Staff &amp; Delegation
              </NavLink>
            )}
          </div>
        )}

        <div className="sidebar-footer">
          <button
            type="button"
            className="sidebar-logout"
            onClick={handleLogout}
            disabled={isLoggingOut}
          >
            {isLoggingOut ? "Logging out..." : "Log out"}
          </button>
          {/* In-app navigation: same tab, same session, and Back returns here.
              /mobile is part of this router (routes.tsx), so no reload. */}
          <Link to="/mobile" className="sidebar-mobile-link" aria-label="Open GrowLink Mobile" onClick={onCloseMobile}>
            <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false">
              <rect x="5.5" y="2.5" width="9" height="15" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <path d="M8.5 14.5h3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            Mobile
          </Link>
        </div>
      </aside>

      <button
        type="button"
        className={`sidebar-backdrop ${mobileOpen ? "visible" : ""}`}
        aria-hidden={!mobileOpen}
        onClick={onCloseMobile}
      />
    </>
  );
}
