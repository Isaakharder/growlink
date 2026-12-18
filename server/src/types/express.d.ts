import type { OrganizationFeatures } from "../lib/featureAccess";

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
      displayKeyId?: string;
      integrationName?: string;
      integrationScopes?: string[];
      // Set once per request by lib/featureAccess.getRequestFeatures.
      featureAccess?: Promise<OrganizationFeatures>;
    }
  }
}