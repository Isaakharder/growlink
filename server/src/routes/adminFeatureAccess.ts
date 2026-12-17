// GrowLink Owner dashboard API: which customer organizations have which
// features, and the history of every change. Platform admins only
// (ADMIN_USER_IDS via requireAdminUser) — customer owners/admins get 403.
// Mounted before requireOrganizationContext: a platform admin acts across
// organizations, not inside one.
//
//   GET  /admin/feature-access/status
//   GET  /admin/feature-access/customers
//   GET  /admin/feature-access/customers/:organizationId
//   GET  /admin/feature-access/features/:featureKey
//   GET  /admin/feature-access/events?organizationId=&feature=&limit=
//   PUT  /admin/feature-access/customers/:organizationId/features/:featureKey
//        { enabled, reason, confirmOrganizationName? }
//
// Changes are refused until FEATURE_ACCESS_ENFORCEMENT=enforce, so a revoke
// can never look done while requests are still allowed. Coming-soon features
// can't be granted. Every change needs a reason; revoking a feature the
// customer has saved data in also needs the organization's name typed.
// Nothing here deletes records or user permissions.
import { Router, type Request, type Response } from "express";
import { supabase } from "../config/supabase";
import { requireAdminUser } from "../middleware/requireAdminUser";
import { sendSafeError } from "../utils/safeError";
import { FEATURES, getEnforcementMode, isFeatureKey, type FeatureKey } from "../config/features";
import { getRolloutReport } from "../lib/featureAccess";

const adminFeatureAccessRouter = Router();

type CatalogRow = { key: string; name: string; description: string; status: "live" | "coming_soon"; sort_order: number };
type OrgRow = { id: string; name: string; created_at: string };
type MembershipRow = { organization_id: string; user_id: string; role: string; permissions: unknown };
type OrgFeatureRow = {
  organization_id: string;
  feature_key: string;
  enabled: boolean;
  updated_at: string;
  updated_by_email: string | null;
};
type EventRow = {
  id: string;
  organization_id: string;
  organization_name: string;
  feature_key: string;
  previous_enabled: boolean;
  new_enabled: boolean;
  reason: string;
  actor_user_id: string | null;
  actor_email: string | null;
  source: string;
  created_at: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function changesAllowed() {
  return getEnforcementMode() === "enforce";
}

async function loadCatalog(): Promise<CatalogRow[]> {
  const { data, error } = await supabase
    .from("platform_features")
    .select("key, name, description, status, sort_order")
    .order("sort_order");
  if (error) throw error;
  return ((data ?? []) as CatalogRow[]).filter((row) => isFeatureKey(row.key));
}

function hasPermissionObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Owners/admins plus members holding any of the feature's keys. */
function usersWithAccess(memberships: MembershipRow[], feature: FeatureKey): number {
  const keys = FEATURES[feature].permissionKeys;
  return memberships.filter(
    (m) =>
      m.role === "owner" ||
      m.role === "admin" ||
      (hasPermissionObject(m.permissions) && keys.some((k) => (m.permissions as Record<string, unknown>)[k] === true))
  ).length;
}

async function featureUsage(organizationId: string, feature: FeatureKey) {
  const def = FEATURES[feature];
  const records: Record<string, number> = {};
  for (const table of def.dataTables) {
    const { count, error } = await supabase
      .from(table)
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId);
    if (error) throw error;
    records[table] = count ?? 0;
  }
  let lastActivityAt: string | null = null;
  for (const { table, column } of def.activityColumns) {
    const { data, error } = await supabase
      .from(table)
      .select(column)
      .eq("organization_id", organizationId)
      .order(column, { ascending: false })
      .limit(1);
    if (error) throw error;
    const value = ((data ?? []) as unknown as Record<string, unknown>[])[0]?.[column];
    const iso = value ? new Date(String(value)).toISOString() : null;
    if (iso && (!lastActivityAt || iso > lastActivityAt)) lastActivityAt = iso;
  }
  const totalRecords = Object.values(records).reduce((a, b) => a + b, 0);
  return { records, totalRecords, hasSavedData: totalRecords > 0, lastActivityAt };
}

async function ownerEmails(memberships: MembershipRow[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const m of memberships.filter((row) => row.role === "owner")) {
    const { data } = await supabase.auth.admin.getUserById(m.user_id);
    const email = data?.user?.email;
    if (!email) continue;
    out.set(m.organization_id, [...(out.get(m.organization_id) ?? []), email]);
  }
  return out;
}

function toEvent(row: EventRow) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    feature: row.feature_key,
    previousEnabled: row.previous_enabled,
    enabled: row.new_enabled,
    reason: row.reason,
    actorUserId: row.actor_user_id,
    actorEmail: row.actor_email,
    source: row.source,
    createdAt: row.created_at
  };
}

function catalogOut(catalog: CatalogRow[]) {
  return catalog.map((f) => ({ key: f.key, name: f.name, description: f.description, status: f.status }));
}

// ── status ───────────────────────────────────────────────────────────────────

adminFeatureAccessRouter.get("/admin/feature-access/status", requireAdminUser, async (_req: Request, res: Response) => {
  try {
    const catalog = await loadCatalog();
    return res.json({
      enforcement: getEnforcementMode(),
      changesAllowed: changesAllowed(),
      features: catalogOut(catalog),
      rollout: getRolloutReport()
    });
  } catch (error) {
    return sendSafeError(res, 500, "Failed to load feature access status.", "Feature access status error:", error);
  }
});

// ── customers ────────────────────────────────────────────────────────────────

adminFeatureAccessRouter.get("/admin/feature-access/customers", requireAdminUser, async (_req: Request, res: Response) => {
  try {
    const catalog = await loadCatalog();
    const [orgs, memberships, orgFeatures] = await Promise.all([
      supabase.from("organizations").select("id, name, created_at").order("name"),
      supabase.from("memberships").select("organization_id, user_id, role, permissions"),
      supabase.from("organization_features").select("organization_id, feature_key, enabled, updated_at, updated_by_email")
    ]);
    if (orgs.error) throw orgs.error;
    if (memberships.error) throw memberships.error;
    if (orgFeatures.error) throw orgFeatures.error;

    const allMemberships = (memberships.data ?? []) as MembershipRow[];
    const owners = await ownerEmails(allMemberships);
    const featureRows = (orgFeatures.data ?? []) as OrgFeatureRow[];

    const customers = ((orgs.data ?? []) as OrgRow[]).map((org) => {
      const members = allMemberships.filter((m) => m.organization_id === org.id);
      const features: Record<string, { enabled: boolean; updatedAt: string | null }> = {};
      for (const f of catalog) {
        const row = featureRows.find((r) => r.organization_id === org.id && r.feature_key === f.key);
        features[f.key] = { enabled: row?.enabled === true, updatedAt: row?.updated_at ?? null };
      }
      const lastChangedAt = featureRows
        .filter((r) => r.organization_id === org.id)
        .map((r) => r.updated_at)
        .sort()
        .pop() ?? null;
      return {
        id: org.id,
        name: org.name,
        createdAt: org.created_at,
        memberCount: members.length,
        ownerEmails: owners.get(org.id) ?? [],
        features,
        lastChangedAt
      };
    });

    return res.json({
      enforcement: getEnforcementMode(),
      changesAllowed: changesAllowed(),
      features: catalogOut(catalog),
      customers
    });
  } catch (error) {
    return sendSafeError(res, 500, "Failed to load customers.", "Feature access customers error:", error);
  }
});

adminFeatureAccessRouter.get(
  "/admin/feature-access/customers/:organizationId",
  requireAdminUser,
  async (req: Request, res: Response) => {
    const organizationId = String(req.params.organizationId);
    if (!UUID.test(organizationId)) return res.status(404).json({ message: "Organization not found." });
    try {
      const { data: org, error: orgError } = await supabase
        .from("organizations")
        .select("id, name, created_at")
        .eq("id", organizationId)
        .maybeSingle();
      if (orgError) throw orgError;
      if (!org) return res.status(404).json({ message: "Organization not found." });

      const catalog = await loadCatalog();
      const [memberships, orgFeatures, events] = await Promise.all([
        supabase.from("memberships").select("organization_id, user_id, role, permissions").eq("organization_id", organizationId),
        supabase
          .from("organization_features")
          .select("organization_id, feature_key, enabled, updated_at, updated_by_email")
          .eq("organization_id", organizationId),
        supabase
          .from("organization_feature_events")
          .select("*")
          .eq("organization_id", organizationId)
          .order("created_at", { ascending: false })
          .limit(200)
      ]);
      if (memberships.error) throw memberships.error;
      if (orgFeatures.error) throw orgFeatures.error;
      if (events.error) throw events.error;

      const members = (memberships.data ?? []) as MembershipRow[];
      const owners = await ownerEmails(members);
      const featureRows = (orgFeatures.data ?? []) as OrgFeatureRow[];

      const features = [];
      for (const f of catalog) {
        const key = f.key as FeatureKey;
        const row = featureRows.find((r) => r.feature_key === key);
        features.push({
          key,
          name: f.name,
          description: f.description,
          status: f.status,
          enabled: row?.enabled === true,
          updatedAt: row?.updated_at ?? null,
          updatedByEmail: row?.updated_by_email ?? null,
          usersWithAccess: row?.enabled === true ? usersWithAccess(members, key) : 0,
          usersWithStoredPermissions: usersWithAccess(members.filter((m) => m.role === "member"), key),
          usage: await featureUsage(organizationId, key)
        });
      }

      const o = org as OrgRow;
      return res.json({
        enforcement: getEnforcementMode(),
        changesAllowed: changesAllowed(),
        organization: {
          id: o.id,
          name: o.name,
          createdAt: o.created_at,
          memberCount: members.length,
          ownerEmails: owners.get(o.id) ?? []
        },
        features,
        history: ((events.data ?? []) as EventRow[]).map(toEvent)
      });
    } catch (error) {
      return sendSafeError(res, 500, "Failed to load customer.", "Feature access customer error:", error);
    }
  }
);

// ── feature-first ────────────────────────────────────────────────────────────

adminFeatureAccessRouter.get("/admin/feature-access/features/:featureKey", requireAdminUser, async (req: Request, res: Response) => {
  const featureKey = String(req.params.featureKey);
  if (!isFeatureKey(featureKey)) return res.status(404).json({ message: "Unknown feature." });
  try {
    const catalog = await loadCatalog();
    const feature = catalog.find((f) => f.key === featureKey);
    if (!feature) return res.status(404).json({ message: "Unknown feature." });

    const [orgs, rows] = await Promise.all([
      supabase.from("organizations").select("id, name, created_at").order("name"),
      supabase
        .from("organization_features")
        .select("organization_id, feature_key, enabled, updated_at, updated_by_email")
        .eq("feature_key", featureKey)
        .eq("enabled", true)
    ]);
    if (orgs.error) throw orgs.error;
    if (rows.error) throw rows.error;

    const allOrgs = (orgs.data ?? []) as OrgRow[];
    const enabledRows = (rows.data ?? []) as OrgFeatureRow[];
    const organizations = [];
    for (const row of enabledRows) {
      const org = allOrgs.find((o) => o.id === row.organization_id);
      if (!org) continue;
      const { data: members, error } = await supabase
        .from("memberships")
        .select("organization_id, user_id, role, permissions")
        .eq("organization_id", org.id);
      if (error) throw error;
      const usage = await featureUsage(org.id, featureKey);
      organizations.push({
        id: org.id,
        name: org.name,
        enabledSince: row.updated_at,
        enabledByEmail: row.updated_by_email,
        usersWithAccess: usersWithAccess((members ?? []) as MembershipRow[], featureKey),
        lastActivityAt: usage.lastActivityAt,
        hasSavedData: usage.hasSavedData
      });
    }
    organizations.sort((a, b) => a.name.localeCompare(b.name));

    return res.json({
      enforcement: getEnforcementMode(),
      changesAllowed: changesAllowed(),
      feature: { key: feature.key, name: feature.name, description: feature.description, status: feature.status },
      totalOrganizations: allOrgs.length,
      organizations
    });
  } catch (error) {
    return sendSafeError(res, 500, "Failed to load feature.", "Feature access feature error:", error);
  }
});

// ── history ──────────────────────────────────────────────────────────────────

adminFeatureAccessRouter.get("/admin/feature-access/events", requireAdminUser, async (req: Request, res: Response) => {
  const organizationId = typeof req.query.organizationId === "string" ? req.query.organizationId : "";
  const feature = typeof req.query.feature === "string" ? req.query.feature : "";
  const limitRaw = Number(req.query.limit);
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 200;
  if (organizationId && !UUID.test(organizationId)) return res.status(400).json({ message: "Invalid organization." });
  if (feature && !isFeatureKey(feature)) return res.status(400).json({ message: "Unknown feature." });
  try {
    let query = supabase.from("organization_feature_events").select("*");
    if (organizationId) query = query.eq("organization_id", organizationId);
    if (feature) query = query.eq("feature_key", feature);
    const { data, error } = await query.order("created_at", { ascending: false }).limit(limit);
    if (error) throw error;
    return res.json({ events: ((data ?? []) as EventRow[]).map(toEvent) });
  } catch (error) {
    return sendSafeError(res, 500, "Failed to load access history.", "Feature access events error:", error);
  }
});

// ── grant / revoke ───────────────────────────────────────────────────────────

const RPC_ERRORS: Record<string, { status: number; code: string }> = {
  "Unknown feature.": { status: 404, code: "unknown_feature" },
  "This feature has not launched yet.": { status: 409, code: "feature_coming_soon" },
  "Organization not found.": { status: 404, code: "organization_not_found" },
  "A reason is required.": { status: 400, code: "reason_required" },
  "Keep the reason under 500 characters.": { status: 400, code: "reason_too_long" }
};

adminFeatureAccessRouter.put(
  "/admin/feature-access/customers/:organizationId/features/:featureKey",
  requireAdminUser,
  async (req: Request, res: Response) => {
    const organizationId = String(req.params.organizationId);
    const featureKey = String(req.params.featureKey);
    const body = (req.body !== null && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;

    if (!changesAllowed()) {
      return res.status(409).json({
        code: "enforcement_not_active",
        message: "Server enforcement isn't active yet, so access can't be changed. Set FEATURE_ACCESS_ENFORCEMENT=enforce first."
      });
    }
    if (!UUID.test(organizationId)) return res.status(404).json({ message: "Organization not found." });
    if (!isFeatureKey(featureKey)) return res.status(404).json({ code: "unknown_feature", message: "Unknown feature." });
    if (typeof body.enabled !== "boolean") {
      return res.status(400).json({ message: "enabled must be true or false." });
    }
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 3) return res.status(400).json({ code: "reason_required", message: "A reason is required." });
    if (reason.length > 500) return res.status(400).json({ code: "reason_too_long", message: "Keep the reason under 500 characters." });

    try {
      const { data: org, error: orgError } = await supabase
        .from("organizations")
        .select("id, name")
        .eq("id", organizationId)
        .maybeSingle();
      if (orgError) throw orgError;
      if (!org) return res.status(404).json({ code: "organization_not_found", message: "Organization not found." });
      const orgName = (org as { name: string }).name;

      if (body.enabled === false) {
        const { data: current, error: currentError } = await supabase
          .from("organization_features")
          .select("enabled")
          .eq("organization_id", organizationId)
          .eq("feature_key", featureKey)
          .maybeSingle();
        if (currentError) throw currentError;
        if ((current as { enabled?: boolean } | null)?.enabled === true) {
          const usage = await featureUsage(organizationId, featureKey);
          if (usage.hasSavedData) {
            const typed = typeof body.confirmOrganizationName === "string" ? body.confirmOrganizationName.trim() : "";
            if (typed.toLocaleLowerCase() !== orgName.trim().toLocaleLowerCase()) {
              return res.status(400).json({
                code: "confirmation_required",
                message: `This customer has saved ${FEATURES[featureKey].name} data. Type the organization's name to confirm.`
              });
            }
          }
        }
      }

      const { data: actor } = await supabase.auth.admin.getUserById(req.userId as string);
      const actorEmail = actor?.user?.email ?? null;

      const { data, error } = await supabase.rpc("platform_set_organization_feature", {
        p_organization_id: organizationId,
        p_feature_key: featureKey,
        p_enabled: body.enabled,
        p_reason: reason,
        p_actor_user_id: req.userId,
        p_actor_email: actorEmail
      });
      if (error) {
        const known = RPC_ERRORS[error.message];
        if (known) return res.status(known.status).json({ code: known.code, message: error.message });
        throw error;
      }

      const result = data as { changed: boolean; enabled: boolean; previousEnabled?: boolean; eventId?: string };
      console.log(
        "[admin:feature-access] org=%s feature=%s enabled=%s changed=%s by=%s",
        organizationId,
        featureKey,
        body.enabled,
        result?.changed,
        req.userId
      );
      return res.json({ result });
    } catch (error) {
      return sendSafeError(res, 500, "Failed to change feature access.", "Feature access change error:", error);
    }
  }
);

export { adminFeatureAccessRouter };
