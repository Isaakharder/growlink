// Linking existing Pest Control chemicals to the published catalog (A3d,
// migration 0184).
//
// Access, in order:
//   1. requireOrganizationContext (app.ts): a signed-in member of the org.
//   2. requireIpmEnabled: IPM must be enabled for the organization.
//   3. Reading needs Pest Control access (pest:view or pest:edit) and
//      ipm:view; linking, changing or removing a link and requesting a
//      missing product need both pest:edit and ipm:edit.
//
// Nothing here writes pest_chemicals, jobs, spray records, mixes or stock.
// Every link is confirmed by a person: the database refuses a product that
// isn't published crop protection, a version other than the current one, a
// package that isn't in it, an unexplained registration conflict and a stale
// edit. Enabling the product and acknowledging its version are separate
// choices sent explicitly with each link; neither happens otherwise.
//
// Regulatory eligibility (0185): every read carries each linked chemical's
// eligibility in the organization's regulatory country; the database refuses
// jobs and new tanks for chemicals that aren't allowed, and refuses unlinking
// or relinking them to get around it. Owners and admins set the country here.
import { Router, type Request, type Response } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requireAnyPermission, requirePermission } from "../middleware/requirePermission";
import { requireIpmEnabled, requireOrgAdmin } from "./ipm";
import { createRequestWriteLimiter } from "./ipmCatalogRequests";
import { resolveActor } from "./foodSafety/services/actorIdentity";

export const pestChemicalCatalogRouter = Router();
pestChemicalCatalogRouter.use("/pest/catalog-links", requireIpmEnabled);

const canView = [requireAnyPermission(["pest:view", "pest:edit"]), requirePermission("ipm:view")];
const canEdit = [requirePermission("pest:edit"), requirePermission("ipm:edit")];
const requestLimiter = createRequestWriteLimiter();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class BadInput extends Error {
  constructor(message: string, public code = "invalid_input") {
    super(message);
  }
}

const body = (req: Request) => (req.body !== null && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;

function uuid(v: unknown, field: string, required: boolean): string | null {
  if (v === undefined || v === null || v === "") {
    if (required) throw new BadInput(`Choose ${field}.`);
    return null;
  }
  if (typeof v !== "string" || !UUID.test(v)) throw new BadInput(`${field[0].toUpperCase()}${field.slice(1)} isn't valid.`);
  return v.toLowerCase();
}

function text(v: unknown, max: number, field: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new BadInput(`${field} must be text.`);
  const t = v.trim();
  if (t.length > max) throw new BadInput(`Keep ${field.toLowerCase()} under ${max} characters.`);
  return t === "" ? null : t;
}

function flag(v: unknown, field: string): boolean {
  if (typeof v !== "boolean") throw new BadInput(`Say whether to ${field}.`);
  return v;
}

/** The link version the change is based on; null only for a chemical that was never linked. */
function expectedVersion(raw: Record<string, unknown>): number | null {
  const v = raw.expectedVersion;
  if (v === null) return null;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new BadInput("Reload and try again.", "version_required");
  return v;
}

function chemicalParam(req: Request, res: Response): string | null {
  const v = req.params.chemicalId;
  if (typeof v !== "string" || !UUID.test(v)) {
    res.status(404).json({ code: "not_found", message: "Chemical not found." });
    return null;
  }
  return v.toLowerCase();
}

const RPC_ERRORS: [RegExp, number, string][] = [
  [/changed since you loaded it/, 409, "version_conflict"],
  [/newer version was published/, 409, "newer_version"],
  [/is archived/, 409, "archived"],
  [/already linked|already open/, 409, "conflict"],
  [/^Limit: /, 429, "limit"],
  [/^Not found/, 404, "not_found"],
  [/^Not a member/, 403, "forbidden"],
  [/^Forbidden: /, 403, "forbidden"],
  [/can't be unlinked|can only be relinked|can't be corrected here/, 409, "ineligible"]
];

function sendRpcError(res: Response, error: { message: string; code?: string }, context: string) {
  const message = error.message ?? "";
  for (const [pattern, status, code] of RPC_ERRORS) {
    if (pattern.test(message)) {
      const plain = message.replace(/^(Not found|Limit|Forbidden): /, "");
      return res.status(status).json({ code, message: plain.charAt(0).toUpperCase() + plain.slice(1) });
    }
  }
  if (error.code === "P0001") return res.status(400).json({ code: "rejected", message });
  if (error.code && /^(22|23)/.test(error.code)) {
    return res.status(400).json({ code: "invalid_value", message: "Some values aren't valid. Check them and try again." });
  }
  return sendSafeError(res, 500, "The chemical link couldn't be saved. Please try again.", context, error);
}

async function rpc<T>(fn: string, args: Record<string, unknown>) {
  const { data, error } = await supabase.rpc(fn, args);
  return { data: data as T, error: error as { message: string; code?: string } | null };
}

function handle(context: string, fn: (req: Request, res: Response) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof BadInput) return res.status(400).json({ code: error.code, message: error.message });
      return sendSafeError(res, 500, "Linked chemicals couldn't be loaded. Please try again.", context, error);
    }
  };
}

async function actor(req: Request) {
  let name = "Unknown";
  try {
    name = (await resolveActor(req.userId as string)).name;
  } catch {
    // The history keeps the user id; the name is only for display.
  }
  return { p_org: req.organizationId, p_actor: req.userId, p_actor_name: name };
}

type Eligibility = { status: string; allowed: boolean; reason: string | null; country: string | null } & Record<string, unknown>;

async function regulatoryCountry(organizationId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("organization_settings")
    .select("regulatory_country")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) throw error;
  return ((data as { regulatory_country?: string | null } | null)?.regulatory_country) ?? null;
}

async function countryOptions(): Promise<{ code: string; authority: string; name: string }[]> {
  const { data, error } = await supabase
    .from("input_regulatory_authorities")
    .select("country_code, authority_code, name")
    .order("country_code");
  if (error) throw error;
  return ((data ?? []) as { country_code: string; authority_code: string; name: string }[])
    .map((a) => ({ code: a.country_code, authority: a.authority_code, name: a.name }));
}

// ── reads ────────────────────────────────────────────────────────────────────

pestChemicalCatalogRouter.get("/pest/catalog-links", ...canView, handle("Chemical links overview error:", async (req, res) => {
  const [{ data, error }, eligibility, country] = await Promise.all([
    rpc<{ items?: Record<string, any>[] } & Record<string, unknown>>("pest_chemical_links_overview", { p_org: req.organizationId }),
    rpc<Record<string, Eligibility>>("pest_chemicals_eligibility", { p_org: req.organizationId }),
    regulatoryCountry(req.organizationId)
  ]);
  if (error) throw error;
  if (eligibility.error) throw eligibility.error;
  const byChemical = eligibility.data ?? {};
  const items = (data?.items ?? []).map((item) => ({ ...item, eligibility: byChemical[item.chemical?.id] ?? null }));
  return res.json({ ...data, items, regulatoryCountry: country });
}));

pestChemicalCatalogRouter.get("/pest/catalog-links/settings", ...canView, handle("Chemical link settings error:", async (req, res) => {
  const [country, countries] = await Promise.all([regulatoryCountry(req.organizationId), countryOptions()]);
  return res.json({ regulatoryCountry: country, countries });
}));

// The country whose registrations decide eligibility. Owners and admins only;
// recorded in organization_settings_events. It can be changed, not cleared.
pestChemicalCatalogRouter.put("/pest/catalog-links/settings", ...canEdit, requireOrgAdmin,
  handle("Chemical link settings save error:", async (req, res) => {
    const code = body(req).regulatoryCountry;
    const countries = await countryOptions();
    if (typeof code !== "string" || !countries.some((c) => c.code === code)) {
      throw new BadInput(`Choose a country GrowLink checks registrations for: ${countries.map((c) => c.code).join(", ")}.`);
    }
    const { error } = await supabase.from("organization_settings").upsert(
      { organization_id: req.organizationId, regulatory_country: code, updated_by: req.userId, updated_at: new Date().toISOString() },
      { onConflict: "organization_id" }
    );
    if (error) throw error;
    return res.json({ regulatoryCountry: code, countries });
  }));

pestChemicalCatalogRouter.get("/pest/catalog-links/:chemicalId", ...canView, handle("Chemical link detail error:", async (req, res) => {
  const chemicalId = chemicalParam(req, res);
  if (!chemicalId) return;
  const candidate = typeof req.query.productId === "string" && UUID.test(req.query.productId) ? req.query.productId.toLowerCase() : null;
  const { data, error } = await rpc<Record<string, unknown> | null>("pest_chemical_link_detail", {
    p_org: req.organizationId, p_chemical: chemicalId, p_candidate: candidate
  });
  if (error) throw error;
  if (!data) return res.status(404).json({ code: "not_found", message: "Chemical not found." });
  const detail = data as Record<string, any>;
  const productIds = [
    ...((detail.suggestions ?? []) as { productId?: string }[]).map((s) => s.productId),
    detail.candidate?.productId, detail.linked?.productId, detail.link?.productId
  ].filter((id): id is string => typeof id === "string");
  const [current, candidates, country] = await Promise.all([
    rpc<Eligibility>("pest_chemical_eligibility", { p_org: req.organizationId, p_chemical: chemicalId, p_lock: false }),
    rpc<Record<string, Eligibility>>("pest_products_eligibility", { p_org: req.organizationId, p_chemical: chemicalId, p_products: [...new Set(productIds)] }),
    regulatoryCountry(req.organizationId)
  ]);
  if (current.error) throw current.error;
  if (candidates.error) throw candidates.error;
  return res.json({ ...detail, eligibility: current.data, productEligibility: candidates.data ?? {}, regulatoryCountry: country });
}));

// ── writes ───────────────────────────────────────────────────────────────────

pestChemicalCatalogRouter.post("/pest/catalog-links/:chemicalId/link", ...canEdit, handle("Chemical link error:", async (req, res) => {
  const chemicalId = chemicalParam(req, res);
  if (!chemicalId) return;
  const raw = body(req);
  const args = {
    ...(await actor(req)),
    p_chemical: chemicalId,
    p_expected_version: expectedVersion(raw),
    p_product_id: uuid(raw.productId, "a product", true),
    p_version_id: uuid(raw.versionId, "the version you compared", true),
    p_package_key: uuid(raw.packageKey, "the package", false),
    p_enable: flag(raw.enable, "enable the product"),
    p_acknowledge: flag(raw.acknowledge, "acknowledge the version"),
    p_reason: text(raw.reason, 1000, "Reason")
  };
  const { data, error } = await rpc("pest_chemical_link", args);
  if (error) return sendRpcError(res, error, "Chemical link error:");
  return res.json(data);
}));

pestChemicalCatalogRouter.post("/pest/catalog-links/:chemicalId/unlink", ...canEdit, handle("Chemical unlink error:", async (req, res) => {
  const chemicalId = chemicalParam(req, res);
  if (!chemicalId) return;
  const raw = body(req);
  const version = expectedVersion(raw);
  if (version === null) throw new BadInput("Reload and try again.", "version_required");
  const { data, error } = await rpc("pest_chemical_unlink", {
    ...(await actor(req)), p_chemical: chemicalId, p_expected_version: version, p_reason: text(raw.reason, 1000, "Reason")
  });
  if (error) return sendRpcError(res, error, "Chemical unlink error:");
  return res.json(data);
}));

// A linked chemical blocked only because its own registration number is wrong
// or missing: an owner or admin sets it to one of the linked product's
// registrations in the organization's country, with a reason (recorded in the
// link history). Not an override: that registration's status then applies.
pestChemicalCatalogRouter.post("/pest/catalog-links/:chemicalId/registration-correction", ...canEdit, requireOrgAdmin,
  handle("Chemical registration correction error:", async (req, res) => {
    const chemicalId = chemicalParam(req, res);
    if (!chemicalId) return;
    const raw = body(req);
    const version = expectedVersion(raw);
    if (version === null) throw new BadInput("Reload and try again.", "version_required");
    const { data, error } = await rpc("pest_chemical_correct_registration", {
      ...(await actor(req)), p_chemical: chemicalId, p_expected_version: version,
      p_number: text(raw.registrationNumber, 100, "Registration number"), p_reason: text(raw.reason, 1000, "Reason")
    });
    if (error) return sendRpcError(res, error, "Chemical registration correction error:");
    return res.json(data);
  }));

pestChemicalCatalogRouter.post("/pest/catalog-links/:chemicalId/request", ...canEdit, requestLimiter,
  handle("Chemical product request error:", async (req, res) => {
    const chemicalId = chemicalParam(req, res);
    if (!chemicalId) return;
    const raw = body(req);
    const subject = text(raw.subject, 200, "Product name");
    if (!subject || subject.length < 2) throw new BadInput("Give the product's name.");
    const { data, error } = await rpc<{ requestId: string }>("pest_chemical_request_product", {
      ...(await actor(req)), p_chemical: chemicalId, p_subject: subject,
      p_registration_number: text(raw.registrationNumber, 40, "Registration number"),
      p_manufacturer_name: text(raw.manufacturerName, 200, "Manufacturer"),
      p_details: text(raw.details, 4000, "Details")
    });
    if (error) return sendRpcError(res, error, "Chemical product request error:");
    return res.status(201).json(data);
  }));
