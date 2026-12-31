import cors from "cors";
import express from "express";
import { createApiLimiter, createStrictLimiter, createPreviewLimiter } from "./middleware/rateLimiters";
import { requireOrganizationContext } from "./middleware/requireOrganizationContext";
import { adminCustomersRouter } from "./routes/adminCustomers";
import { adminFeatureAccessRouter } from "./routes/adminFeatureAccess";
import { accessRouter } from "./routes/access";
import { requireFeature } from "./middleware/requireFeature";
import { FEATURES, FEATURE_KEYS } from "./config/features";
import { adminDocklinkIntegrationsRouter } from "./routes/adminDocklinkIntegrations";
import { adminOrganizationsRouter } from "./routes/adminOrganizations";
import { adminFlowMasterImportRunsRouter } from "./routes/adminFlowMasterImportRuns";
import { adminUploadKeysRouter } from "./routes/adminUploadKeys";
import { adminIntegrationKeysRouter } from "./routes/adminIntegrationKeys";
import { croplinkIntegrationRouter } from "./routes/croplinkIntegration";
import { importSourceTemplatesRouter } from "./routes/importSourceTemplates";
import { adminClimateImportsRouter } from "./routes/adminClimateImports";
import { agentPendingImportsRouter } from "./routes/agentPendingImports";
import { invitesPublicRouter, invitesRouter } from "./routes/invites";
import { usersRouter } from "./routes/users";
import { agentRouter } from "./routes/agentRoutes";
import { climateImportRouter } from "./routes/climateImportRoutes";
import { greenhouseSetupRouter } from "./routes/greenhouseSetup";
import { cropPlannerRouter } from "./routes/cropPlanner";
import { greenhouseMapRouter } from "./routes/greenhouseMap";
import { plantingsRouter } from "./routes/plantings";
import { datedPlantingsRouter } from "./routes/datedPlantings";
import { plantStagesRouter } from "./routes/plantStages";
import { rowMeasurementsRouter } from "./routes/rowMeasurements";
import { pestControlRouter } from "./routes/pestControl";
import { pestCalibrationRouter } from "./routes/pestCalibration";
import { foodSafetyRouter } from "./routes/foodSafety";
import { ipmRouter } from "./routes/ipm";
import { ipmCatalogRouter } from "./routes/ipmCatalog";
import { ipmCatalogRequestsRouter } from "./routes/ipmCatalogRequests";
import { ipmPricingRouter } from "./routes/ipmPricing";
import { pestChemicalCatalogRouter } from "./routes/pestChemicalCatalog";
import { platformRouter } from "./routes/platform";
import { qualityRouter } from "./routes/quality";
import { qualityBonusesRouter } from "./routes/qualityBonuses";
import { qualityBonusPdfImportRouter } from "./routes/qualityBonusPdfImport";
import { qualityBonusAdjustmentRouter } from "./routes/qualityBonusAdjustment";
import { healthRouter } from "./routes/health";
import { integrationsRouter } from "./routes/integrations";
import { wasteImportsRouter } from "./routes/wasteImports";
import { irrigationSetupRouter } from "./routes/irrigationSetup";
import { mobileDailyYieldRouter } from "./routes/mobileDailyYield";
import { dailyYieldSamplesRouter } from "./routes/dailyYieldSamples";
import { mobileIrrigationLogRouter } from "./routes/mobileIrrigationLog";
import { dailyLightRouter } from "./routes/dailyLight";
import { climateReadingsRouter } from "./routes/climateReadings";
import { importHistorySettingsRouter } from "./routes/importHistorySettings";
import { pdfImportRouter } from "./routes/pdfImport";
import { varietiesRouter } from "./routes/varieties";
import { productsRouter } from "./routes/products";
import { yieldEntriesRouter } from "./routes/yieldEntries";
import { packShipmentsRouter } from "./routes/packShipments";
import { manualPackEntriesRouter } from "./routes/manualPackEntries";
import { yieldSizesRouter } from "./routes/yieldSizes";
import { flowMasterSizeRulesRouter } from "./routes/flowMasterSizeRules";
import { csvMappingTemplatesRouter } from "./routes/csvMappingTemplates";
import { isAllowedOrigin, parseAllowedOrigins } from "./config/corsOrigins";
import { maintenanceRouter } from "./routes/maintenance";

// Allowed browser origins: DEV_ORIGINS (local dev and the native iOS app's
// capacitor://localhost) plus the CORS_ORIGINS env var — each web address
// the app is served from, e.g. both the Railway URL and the custom domain.
// See config/corsOrigins.ts for how entries are normalised.
const { origins: allowedOrigins, invalid: invalidCorsOrigins } = parseAllowedOrigins(process.env.CORS_ORIGINS);
if (invalidCorsOrigins.length > 0) {
  console.warn("CORS_ORIGINS: ignoring entries that are not origins (scheme://host[:port]):", invalidCorsOrigins);
}

// See ./middleware/rateLimiters.ts for the limiter configurations and why
// preview/save use separate buckets. Factories (not shared singletons) so
// tests can construct fresh, isolated instances.
const apiLimiter = createApiLimiter();
const strictLimiter = createStrictLimiter();
const previewLimiter = createPreviewLimiter();

const app = express();

// Railway (and most cloud providers) sit behind a reverse proxy.
// This must be set before any middleware that reads req.ip (rate limiter, etc.).
app.set("trust proxy", 1);

app.use(
  cors({
    origin(requestOrigin, callback) {
      // No Origin header means the request is from a non-browser client
      // (curl, health check, server-to-server). Allow it — there is no
      // ambient credential risk without a browser context.
      if (!requestOrigin) {
        callback(null, true);
        return;
      }

      if (isAllowedOrigin(allowedOrigins, requestOrigin)) {
        callback(null, true);
      } else {
        // Return false rather than an Error so Express error handling is not
        // triggered. The browser will see no CORS headers and block the request.
        callback(null, false);
      }
    },
    allowedHeaders: ["Authorization", "Content-Type", "X-Upload-Key", "X-Integration-Key"],
    // Custom response headers aren't readable by browser JS unless listed
    // here — exposes rate-limit info for callers that prefer headers over
    // the JSON body (the body always carries the same info regardless).
    exposedHeaders: ["RateLimit", "RateLimit-Policy", "Retry-After"],
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    credentials: true,
  })
);

app.use(express.json({ limit: "1mb" }));

// Rate limiting — applied before any route logic runs.
app.use("/api", apiLimiter);
app.use("/api/agent/pdf-import", strictLimiter);
app.use("/api/integrations/docklink/sync-color-cases", strictLimiter);
app.use("/api/integrations/docklink/sync-waste", strictLimiter);
app.use("/api/integrations/docklink/sync-packs", strictLimiter);
// Only manifest creation (which pages every yield entry id) is strictly limited;
// v2 list paging stays on the general apiLimiter so a full sync is never throttled.
app.use("/api/integrations/croplink/v2/yield-week-manifests", strictLimiter);
app.use("/api/pdf-import", strictLimiter);
app.use("/api/csv-templates/preview", previewLimiter);
app.use("/api/csv-templates", strictLimiter);

app.use("/api", healthRouter);
app.use("/api", adminCustomersRouter);
app.use("/api", adminFeatureAccessRouter);
app.use("/api", adminDocklinkIntegrationsRouter);
app.use("/api", adminOrganizationsRouter);
app.use("/api", adminFlowMasterImportRunsRouter);
app.use("/api", adminUploadKeysRouter);
app.use("/api", adminIntegrationKeysRouter);
app.use("/api", croplinkIntegrationRouter);
app.use("/api", importSourceTemplatesRouter);
app.use("/api", adminClimateImportsRouter);
app.use("/api", agentRouter);
app.use("/api", climateImportRouter);
app.use("/api", invitesPublicRouter);
// GrowLink Owner and platform staff. Before requireOrganizationContext on purpose:
// platform access never comes from (or needs) an organization membership.
app.use("/api", platformRouter);
app.use("/api", requireOrganizationContext);
// Feature access (config/features.ts): every API path of a feature GrowLink
// hasn't enabled for the organization is refused, for every role, before any
// route below runs. Log-only until FEATURE_ACCESS_ENFORCEMENT=enforce.
for (const key of FEATURE_KEYS) {
  for (const prefix of FEATURES[key].apiPrefixes) {
    app.use(`/api${prefix}`, requireFeature(key));
  }
}
app.use("/api", accessRouter);
app.use("/api", agentPendingImportsRouter);
app.use("/api", invitesRouter);
app.use("/api", usersRouter);
app.use("/api", pdfImportRouter);
app.use("/api", greenhouseSetupRouter);
app.use("/api", cropPlannerRouter);
app.use("/api", greenhouseMapRouter);
app.use("/api", plantingsRouter);
app.use("/api", datedPlantingsRouter);
app.use("/api", plantStagesRouter);
app.use("/api", rowMeasurementsRouter);
app.use("/api", pestControlRouter);
app.use("/api", pestCalibrationRouter);
app.use("/api", qualityRouter);
app.use("/api", qualityBonusesRouter);
app.use("/api", qualityBonusPdfImportRouter);
app.use("/api", qualityBonusAdjustmentRouter);
app.use("/api", integrationsRouter);
app.use("/api", wasteImportsRouter);
app.use("/api", irrigationSetupRouter);
app.use("/api", maintenanceRouter);
app.use("/api", varietiesRouter);
app.use("/api", productsRouter);
app.use("/api", yieldEntriesRouter);
app.use("/api", packShipmentsRouter);
app.use("/api", manualPackEntriesRouter);
app.use("/api", yieldSizesRouter);
app.use("/api", flowMasterSizeRulesRouter);
app.use("/api", csvMappingTemplatesRouter);
app.use("/api", mobileDailyYieldRouter);
app.use("/api", dailyYieldSamplesRouter);
app.use("/api", mobileIrrigationLogRouter);
app.use("/api", dailyLightRouter);
app.use("/api", climateReadingsRouter);
app.use("/api", importHistorySettingsRouter);
app.use("/api", foodSafetyRouter);
// IPM (coming soon): refused unless IPM is enabled for the organization, in log mode too.
app.use("/api", ipmRouter);
// Customer catalog (A3c-1): published Product Libraries and the organization's own product settings; IPM-gated.
app.use("/api", ipmCatalogRouter);
app.use("/api", ipmCatalogRequestsRouter);
// Negotiated prices (A4a): IPM-gated, ipm:view + pricing:view to read, pricing:edit to change.
app.use("/api", ipmPricingRouter);
// Linking Pest Control chemicals to the catalog (A3d); IPM-gated, pest:* and ipm:* permissions.
app.use("/api", pestChemicalCatalogRouter);

export { app };
