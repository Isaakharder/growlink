import type { OrganizationFeatures } from "../lib/featureAccess";
import type { PlatformAccess } from "../config/platformAccess";

export {};

declare global {
  namespace Express {
    interface Request {
      userId?: string;
      organizationId: string;
      uploadKeyLabel?: string;
      uploadKeyId?: string;
      dataSourceType?: string;
      integrationKeyId?: string;
      integrationName?: string;
      integrationScopes?: string[];
      // Set once per request by lib/featureAccess.getRequestFeatures.
      featureAccess?: Promise<OrganizationFeatures>;
      // Set by middleware/requirePlatformAccess on /api/platform routes only.
      platform?: PlatformAccess;
    }
  }
}