import { lazy } from "react";
import { createBrowserRouter, Navigate, useLocation, type RouteObject } from "react-router-dom";
import { AppLayout } from "../components/layout/AppLayout";
import { MobileLayout } from "../components/layout/MobileLayout";
import { LazyRoute } from "../components/LazyRoute";
import { RequireAuth } from "../components/auth/RequireAuth";
import { RequirePermission } from "../components/auth/RequirePermission";
import { DashboardPage } from "../pages/DashboardPage";
import { GreenhouseSetupPage } from "../pages/GreenhouseSetupPage";
import { IrrigationPage } from "../pages/IrrigationPage";
import { IrrigationSetupPage } from "../pages/IrrigationSetupPage";
import { MobileDailyYieldPage } from "../pages/MobileDailyYieldPage";
import { MobileHomePage } from "../pages/MobileHomePage";
import { MobileIrrigationLogPage } from "../pages/MobileIrrigationLogPage";
import { MobilePestLogPage } from "../pages/MobilePestLogPage";
import { YieldAnalyticsPage } from "../pages/YieldAnalyticsPage";
import { YieldDataEntryPage } from "../pages/YieldDataEntryPage";
import { DailyYieldPage } from "../pages/DailyYieldPage";
import { PestControlSetupPage } from "../pages/PestControlSetupPage";
import { PestInventoryPage } from "../pages/PestInventoryPage";
import { PestControlRecordsPage } from "../pages/PestControlRecordsPage";
import { PestControlCalibrationPage } from "../pages/PestControlCalibrationPage";
import { PestPlannerPage } from "../pages/PestPlannerPage";
import { CatalogPage } from "../pages/ipmCatalog/CatalogPage";
import { CatalogProductPage } from "../pages/ipmCatalog/CatalogProductPage";
import { CatalogRequestPage, CatalogRequestsPage, NewCatalogRequestPage } from "../pages/ipmCatalog/RequestsPages";
import { ChemicalLinkPage, ChemicalLinksPage } from "../pages/ipmCatalog/ChemicalLinksPages";
import { PricingPage } from "../pages/ipmCatalog/PricingPage";
import { QualityCheckPage } from "../pages/QualityCheckPage";
import { MobileQualityCheckPage } from "../pages/MobileQualityCheckPage";
import { VarietiesSetupPage } from "../pages/VarietiesSetupPage";
import { FoodSafetySetupPage } from "../pages/FoodSafetySetupPage";
import { AdminDocklinkIntegrationsPage } from "../pages/AdminDocklinkIntegrationsPage";
import { AdminGrowlinkAgentPage } from "../pages/AdminGrowlinkAgentPage";
import { AdminIntegrationsPage } from "../pages/AdminIntegrationsPage";
import { ImportTemplateMappingPage } from "../pages/ImportTemplateMappingPage";
import { AdminOrganizationsPage } from "../pages/AdminOrganizationsPage";
import { PlatformCustomersPage } from "../pages/PlatformCustomersPage";
import { OwnerCustomersPage } from "../pages/ownerDashboard/OwnerCustomersPage";
import { OwnerCustomerDetailPage } from "../pages/ownerDashboard/OwnerCustomerDetailPage";
import { OwnerFeaturePage } from "../pages/ownerDashboard/OwnerFeaturePage";
import { OwnerHistoryPage } from "../pages/ownerDashboard/OwnerHistoryPage";
import { PlatformStaffPage } from "../pages/ownerDashboard/PlatformStaffPage";
import { LibraryOverviewPage } from "../pages/productLibraries/LibraryOverviewPage";
import { LibraryProductsPage } from "../pages/productLibraries/LibraryProductsPage";
import { LibraryProductPage } from "../pages/productLibraries/LibraryProductPage";
import { LibraryDirectoryPage } from "../pages/productLibraries/LibraryDirectoryPage";
import { LibraryHistoryPage } from "../pages/productLibraries/LibraryHistoryPage";
import { LibraryRequestPage, LibraryRequestsPage } from "../pages/productLibraries/LibraryRequestsPage";
import { LibraryImportPage, LibraryImportsPage } from "../pages/productLibraries/LibraryImportsPage";
import { AcceptInvitePage } from "../pages/AcceptInvitePage";
import { NoAccessPage } from "../pages/NoAccessPage";
import { SettingsPage } from "../pages/SettingsPage";
import { LoginPage } from "../pages/LoginPage";
import { SupportPage } from "../pages/SupportPage";
import { SetPasswordPage } from "../pages/SetPasswordPage";
import { FoodSafetyPage } from "../pages/FoodSafetyPage";
import { FoodSafetyLocationsPage } from "../pages/FoodSafetyLocationsPage";
import { FoodSafetyReportsPage } from "../pages/FoodSafetyReportsPage";
import { FoodSafetyLocationReportPage } from "../pages/foodSafetyReports/FoodSafetyLocationReportPage";
import { MobileFoodSafetyPage } from "../pages/MobileFoodSafetyPage";
import { MobileFoodSafetyLocationPage } from "../pages/MobileFoodSafetyLocationPage";
import { MobilePestCalibrationPage } from "../pages/MobilePestCalibrationPage";
import { MobilePestCalibrationDeviceCompletePage } from "../pages/MobilePestCalibrationDeviceCompletePage";
import { MAINTENANCE_ACCESS_PERMISSIONS } from "../pages/maintenance/access";
import { PLANT_STAGES_VIEW_PERMISSIONS } from "../lib/plantStages";
import { PrivacyPolicyPage } from "../pages/PrivacyPolicyPage";

/** A moved page: keep any ?query and #hash so old bookmarks still open the same view. */
function RedirectKeepingQuery({ to }: { to: string }) {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: to, search, hash }} replace />;
}

// Maintenance (Equipment/Inventory/Reports/Setup tabs and their sheets) is
// the single largest module in the app and is only ever reached by users
// with Maintenance access — lazy-loading it here, rather than the eager
// static import every other page uses, is what keeps its ~400KB of code
// out of the bundle every user downloads on first load. See LazyRoute for
// the loading/error UI this pairs with.
const MobileMaintenancePage = lazy(() =>
  import("../pages/MobileMaintenancePage").then((m) => ({ default: m.MobileMaintenancePage }))
);
// Setup → Products is a small, rarely opened page; lazy so it stays out of
// the first-load bundle like the pages above.
const ProductsSetupPage = lazy(() =>
  import("../pages/ProductsSetupPage").then((m) => ({ default: m.ProductsSetupPage }))
);
// Crop Planner: lazy, like the other pages opened a few times a season.
const CropPlannerPage = lazy(() =>
  import("../pages/CropPlannerPage").then((m) => ({ default: m.CropPlannerPage }))
);
// Crop Planner → Greenhouse map builder (and LabourLink import).
// Crop Planner → Plants: cards of what is planted where.
const PlantsPage = lazy(() =>
  import("../pages/PlantsPage").then((m) => ({ default: m.PlantsPage }))
);
// Crop Planner → Plant Stages, and its mobile screen (web and native apps).
const PlantStagesPage = lazy(() =>
  import("../pages/PlantStagesPage").then((m) => ({ default: m.PlantStagesPage }))
);
const MobilePlantStagesPage = lazy(() =>
  import("../pages/MobilePlantStagesPage").then((m) => ({ default: m.MobilePlantStagesPage }))
);
const GreenhouseMapBuilderPage = lazy(() =>
  import("../pages/GreenhouseMapBuilderPage").then((m) => ({ default: m.GreenhouseMapBuilderPage }))
);
const MobileMaintenanceEquipmentDetailPage = lazy(() =>
  import("../pages/MobileMaintenanceEquipmentDetailPage").then((m) => ({ default: m.MobileMaintenanceEquipmentDetailPage }))
);

// The mobile app's route children (Mobile Home + every mobile feature
// page), shared verbatim between the web router (mounted under "/mobile",
// alongside the desktop app in the same bundle) and the native iOS
// router (also mounted at "/mobile" — see router/nativeRoutes.tsx and
// main.native.tsx). Both routers mount this array at the identical path,
// so an absolute "/mobile/..." link built anywhere — via
// config/platform.ts's mobilePath() helper or a plain template literal —
// resolves correctly under either one; this array itself never needs to
// know which build it's running under.
export const mobileRouteChildren = [
  {
    index: true,
    element: <MobileHomePage />
  },
  {
    path: "food-safety",
    element: (
      <RequirePermission permission="mobile:food_safety">
        <MobileFoodSafetyPage />
      </RequirePermission>
    )
  },
  {
    path: "food-safety/:locationId",
    element: (
      <RequirePermission permission="mobile:food_safety">
        <MobileFoodSafetyLocationPage />
      </RequirePermission>
    )
  },
  {
    path: "daily-yield",
    element: (
      <RequirePermission permission="mobile:daily_yield">
        <MobileDailyYieldPage />
      </RequirePermission>
    )
  },
  {
    path: "irrigation-log",
    element: (
      <RequirePermission permission={["mobile:irrigation", "irrigation:view", "irrigation:edit"]}>
        <MobileIrrigationLogPage />
      </RequirePermission>
    )
  },
  {
    path: "pest-log",
    element: (
      <RequirePermission permission="mobile:pest">
        <MobilePestLogPage />
      </RequirePermission>
    )
  },
  {
    path: "quality-check",
    element: (
      <RequirePermission permission="mobile:quality">
        <MobileQualityCheckPage />
      </RequirePermission>
    )
  },
  {
    path: "calibration",
    element: (
      <RequirePermission permission="mobile:calibration">
        <MobilePestCalibrationPage />
      </RequirePermission>
    )
  },
  {
    path: "calibration/:deviceId",
    element: (
      <RequirePermission permission="mobile:calibration">
        <MobilePestCalibrationDeviceCompletePage />
      </RequirePermission>
    )
  },
  {
    path: "maintenance",
    element: (
      <RequirePermission permission={MAINTENANCE_ACCESS_PERMISSIONS}>
        <LazyRoute>
          <MobileMaintenancePage />
        </LazyRoute>
      </RequirePermission>
    )
  },
  {
    path: "plant-stages",
    element: (
      <RequirePermission permission={PLANT_STAGES_VIEW_PERMISSIONS}>
        <LazyRoute>
          <MobilePlantStagesPage />
        </LazyRoute>
      </RequirePermission>
    )
  },
  {
    path: "maintenance/equipment/:equipmentId",
    element: (
      <RequirePermission permission={MAINTENANCE_ACCESS_PERMISSIONS}>
        <LazyRoute>
          <MobileMaintenanceEquipmentDetailPage />
        </LazyRoute>
      </RequirePermission>
    )
  }
];

// Kept as a plain array (rather than only as the createBrowserRouter(...) call below) so tests can
// feed the identical config into createMemoryRouter — same pattern as nativeRoutes.tsx.
export const appRouteConfig: RouteObject[] = [
  {
    path: "/privacy",
    element: <PrivacyPolicyPage />
  },
  {
    path: "/login",
    element: <LoginPage />
  },
  {
    path: "/set-password",
    element: <SetPasswordPage />
  },
  {
    path: "/invite/accept",
    element: <AcceptInvitePage />
  },
  {
    // Public (no sign-in): the App Store "Support URL". Deliberately a top-level route, outside the
    // RequireAuth tree below, exactly like /login.
    path: "/support",
    element: <SupportPage />
  },
  {
    path: "/",
    element: <RequireAuth />,
    children: [
      // No-access page: auth-protected but rendered without any layout shell.
      {
        path: "no-access",
        element: <NoAccessPage />
      },
      {
        element: <AppLayout />,
        children: [
          // Dashboard — accessible to all authenticated org members
          {
            index: true,
            element: <DashboardPage />
          },

          // Yield — requires yield:view
          {
            path: "yield/data-entry",
            element: (
              <RequirePermission permission="yield:view">
                <YieldDataEntryPage />
              </RequirePermission>
            )
          },
          {
            path: "yield/analytics",
            element: (
              <RequirePermission permission="yield:view">
                <YieldAnalyticsPage />
              </RequirePermission>
            )
          },
          {
            path: "yield/daily-yield",
            element: (
              <RequirePermission permission="yield:view">
                <DailyYieldPage />
              </RequirePermission>
            )
          },
          {
            // Renamed from Daily Yield Samples; old bookmarks open the new page.
            path: "yield/daily-yield-samples",
            element: <RedirectKeepingQuery to="/yield/daily-yield" />
          },
          {
            path: "yield",
            element: <Navigate to="/yield/data-entry" replace />
          },

          // Irrigation — requires irrigation:view
          {
            path: "irrigation",
            element: (
              <RequirePermission permission="irrigation:view">
                <IrrigationPage />
              </RequirePermission>
            )
          },

          // Pest Control — requires pest:view
          {
            path: "pest-control/planner",
            element: (
              <RequirePermission permission="pest:view">
                <PestPlannerPage />
              </RequirePermission>
            )
          },
          {
            path: "pest-control/operate",
            element: <Navigate to="/pest-control/planner" replace />
          },
          {
            path: "pest-control/inventory",
            element: (
              <RequirePermission permission="pest:view">
                <PestInventoryPage />
              </RequirePermission>
            )
          },
          {
            path: "pest-control/records",
            element: (
              <RequirePermission permission="pest:view">
                <PestControlRecordsPage />
              </RequirePermission>
            )
          },
          {
            path: "pest-control/calibration",
            element: (
              <RequirePermission permission="calibration:view">
                <PestControlCalibrationPage />
              </RequirePermission>
            )
          },
          // Products (customer catalog, A3c-1) — IPM feature; requires ipm:view
          {
            path: "pest-control/products",
            element: (
              <RequirePermission permission="ipm:view">
                <CatalogPage scope="catalog" />
              </RequirePermission>
            )
          },
          {
            path: "pest-control/products/mine",
            element: (
              <RequirePermission permission="ipm:view">
                <CatalogPage scope="mine" />
              </RequirePermission>
            )
          },
          // Requests (A3c-2): static paths rank above :productId.
          {
            path: "pest-control/products/requests",
            element: (
              <RequirePermission permission="ipm:view">
                <CatalogRequestsPage />
              </RequirePermission>
            )
          },
          {
            path: "pest-control/products/requests/new",
            element: (
              <RequirePermission permission="ipm:edit">
                <NewCatalogRequestPage />
              </RequirePermission>
            )
          },
          {
            path: "pest-control/products/requests/:requestId",
            element: (
              <RequirePermission permission="ipm:view">
                <CatalogRequestPage />
              </RequirePermission>
            )
          },
          // Linking Pest Control chemicals to the catalog (A3d); the pages also check Pest Control access.
          {
            path: "pest-control/products/links",
            element: (
              <RequirePermission permission="ipm:view">
                <ChemicalLinksPage />
              </RequirePermission>
            )
          },
          {
            path: "pest-control/products/links/:chemicalId",
            element: (
              <RequirePermission permission="ipm:view">
                <ChemicalLinkPage />
              </RequirePermission>
            )
          },
          // Negotiated prices (A4a): only people who may see prices.
          {
            path: "pest-control/products/prices",
            element: (
              <RequirePermission permission="pricing:view">
                <PricingPage />
              </RequirePermission>
            )
          },
          {
            path: "pest-control/products/:productId",
            element: (
              <RequirePermission permission="ipm:view">
                <CatalogProductPage />
              </RequirePermission>
            )
          },
          {
            path: "pest-control",
            element: <Navigate to="/pest-control/planner" replace />
          },

          // Quality Check — requires quality:view
          {
            path: "quality-check",
            element: (
              <RequirePermission permission="quality:view">
                <QualityCheckPage />
              </RequirePermission>
            )
          },

          // Setup — each sub-route has its own permission requirement
          {
            path: "setup/pest-control",
            element: (
              <RequirePermission permission="pest:view">
                <PestControlSetupPage />
              </RequirePermission>
            )
          },
          {
            path: "setup/greenhouse",
            element: (
              <RequirePermission permission="greenhouse_setup:view">
                <GreenhouseSetupPage />
              </RequirePermission>
            )
          },
          {
            path: "setup/map",
            element: (
              <RequirePermission permission="greenhouse_setup:edit">
                <LazyRoute>
                  <GreenhouseMapBuilderPage />
                </LazyRoute>
              </RequirePermission>
            )
          },
          {
            path: "setup/irrigation",
            element: (
              <RequirePermission permission="irrigation:view">
                <IrrigationSetupPage />
              </RequirePermission>
            )
          },
          {
            path: "crop-planner",
            element: (
              <RequirePermission permission="greenhouse_setup:view">
                <LazyRoute>
                  <CropPlannerPage />
                </LazyRoute>
              </RequirePermission>
            )
          },
          // The map builder moved to Setup → Map; old links and bookmarks follow it.
          {
            path: "crop-planner/map",
            element: <RedirectKeepingQuery to="/setup/map" />
          },
          {
            path: "crop-planner/plants",
            element: (
              <RequirePermission permission="greenhouse_setup:view">
                <LazyRoute>
                  <PlantsPage />
                </LazyRoute>
              </RequirePermission>
            )
          },
          {
            path: "crop-planner/stages",
            element: (
              <RequirePermission permission={PLANT_STAGES_VIEW_PERMISSIONS}>
                <LazyRoute>
                  <PlantStagesPage />
                </LazyRoute>
              </RequirePermission>
            )
          },
          // Varieties moved to Setup → Varieties; old links and bookmarks follow it.
          {
            path: "crop-planner/varieties",
            element: <RedirectKeepingQuery to="/setup/varieties" />
          },
          {
            path: "setup/products",
            element: (
              <RequirePermission permission="greenhouse_setup:view">
                <LazyRoute>
                  <ProductsSetupPage />
                </LazyRoute>
              </RequirePermission>
            )
          },
          {
            path: "setup/varieties",
            element: (
              <RequirePermission permission="greenhouse_setup:view">
                <VarietiesSetupPage />
              </RequirePermission>
            )
          },
          {
            path: "setup/food-safety",
            element: (
              <RequirePermission permission="food_safety:edit">
                <FoodSafetySetupPage />
              </RequirePermission>
            )
          },
          // Settings — visible to all org members; invite section self-guards via API
          {
            path: "setup/settings",
            element: <SettingsPage />
          },
          {
            path: "setup",
            element: <Navigate to="/setup/pest-control" replace />
          },

          // Admin — backend enforces admin-only; routes stay accessible for the links to work
          {
            path: "admin/organizations",
            element: <AdminOrganizationsPage />
          },
          {
            path: "admin/customers",
            element: <PlatformCustomersPage />
          },
          // GrowLink Owner dashboard: feature access per customer. Platform
          // admins only (OwnerShell + every /api/admin/feature-access route).
          {
            path: "admin/access",
            element: <OwnerCustomersPage />
          },
          {
            path: "admin/access/customers/:organizationId",
            element: <OwnerCustomerDetailPage />
          },
          {
            path: "admin/access/features/:featureKey",
            element: <OwnerFeaturePage />
          },
          {
            path: "admin/access/history",
            element: <OwnerHistoryPage />
          },
          // GrowLink Owner only (PLATFORM_OWNER_USER_IDS), with MFA: platform staff
          // and their catalog permissions. Every /api/platform/staff route checks both.
          {
            path: "admin/staff",
            element: <PlatformStaffPage />
          },
          // GrowLink Owner and delegated platform staff (catalog:view_drafts from
          // /api/platform/me). Every /api/platform/library route checks the
          // permission, and MFA where needed, on each request.
          { path: "admin/libraries", element: <LibraryOverviewPage /> },
          { path: "admin/libraries/chemicals", element: <LibraryProductsPage key="crop_protection" library="crop_protection" /> },
          { path: "admin/libraries/biologicals", element: <LibraryProductsPage key="biological" library="biological" /> },
          { path: "admin/libraries/products/:productId", element: <LibraryProductPage /> },
          { path: "admin/libraries/products/:productId/:tab", element: <LibraryProductPage /> },
          { path: "admin/libraries/manufacturers", element: <LibraryDirectoryPage key="manufacturer" kind="manufacturer" /> },
          { path: "admin/libraries/suppliers", element: <LibraryDirectoryPage key="supplier" kind="supplier" /> },
          { path: "admin/libraries/imports", element: <LibraryImportsPage /> },
          { path: "admin/libraries/imports/:importId", element: <LibraryImportPage /> },
          { path: "admin/libraries/history", element: <LibraryHistoryPage /> },
          { path: "admin/libraries/requests", element: <LibraryRequestsPage /> },
          { path: "admin/libraries/requests/:requestId", element: <LibraryRequestPage /> },
          {
            path: "admin/docklink",
            element: <AdminDocklinkIntegrationsPage />
          },
          {
            path: "admin/growlink-agent",
            element: <AdminGrowlinkAgentPage />
          },
          {
            path: "admin/integrations",
            element: <AdminIntegrationsPage />
          },
          {
            path: "admin/import-templates/:uploadKeyId",
            element: <ImportTemplateMappingPage />
          },

          // Food Safety — requires food_safety:view
          {
            path: "food-safety",
            element: (
              <RequirePermission permission="food_safety:view">
                <FoodSafetyPage />
              </RequirePermission>
            )
          },
          {
            path: "food-safety/locations",
            element: (
              <RequirePermission permission="food_safety:view">
                <FoodSafetyLocationsPage />
              </RequirePermission>
            )
          },
          {
            path: "food-safety/reports",
            element: (
              <RequirePermission permission="food_safety:view">
                <FoodSafetyReportsPage />
              </RequirePermission>
            )
          },
          {
            path: "food-safety/reports/:locationId",
            element: (
              <RequirePermission permission="food_safety:view">
                <FoodSafetyLocationReportPage />
              </RequirePermission>
            )
          }
        ]
      }
    ]
  },
  {
    path: "/mobile",
    element: <RequireAuth />,
    children: [
      {
        // MobileLayout provides MembershipProvider and guards mobile:access
        // for every child route. Individual pages add finer-grained guards.
        element: <MobileLayout />,
        children: mobileRouteChildren
      }
    ]
  }
];

export const appRouter = createBrowserRouter(appRouteConfig);
