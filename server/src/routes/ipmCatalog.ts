// Customer access to the published Product Libraries (A3c-1, migration 0181).
//
// Access, in order:
//   1. requireOrganizationContext (app.ts): a signed-in member of the org.
//   2. requireIpmEnabled: IPM must be enabled for the organization (it is
//      "coming soon", so every customer is refused until GrowLink enables it).
//   3. ipm:view to browse, open documents and read the organization's
//      settings; ipm:edit to enable/disable products, change settings and
//      supplier/package combinations, and acknowledge a version.
//
// The organization always comes from the request, never from the body, and
// every database function takes it and checks the person is a member. The
// database returns only published (or, for the organization's own archived
// products, previously published) versions and only verified labels, product
// sheets and safety data sheets; a document link is issued only after the
// database confirms the organization may open it. Nothing here writes
// GrowLink's global records.
import { Router, type Request, type Response } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requirePermission } from "../middleware/requirePermission";
import { LIBRARY_OPTIONS } from "../config/productLibrary";
import { requireIpmEnabled } from "./ipm";
import { LIBRARY_BUCKET, emailsFor } from "./productLibraries";

export const ipmCatalogRouter = Router();
ipmCatalogRouter.use("/ipm/catalog", requireIpmEnabled);

const canView = requirePermission("ipm:view");
const canEdit = requirePermission("ipm:edit");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIBRARIES = new Set(LIBRARY_OPTIONS.libraries.map((o) => o.value));
const CATEGORIES = new Set(LIBRARY_OPTIONS.categories.map((o) => o.value));
export const MAX_OPTIONS = 50;

class BadInput extends Error {
  constructor(message: string, public code = "invalid_input") {
    super(message);
  }
}

const body = (req: Request) => (req.body !== null && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;

function uuidOrNull(v: unknown, field: string): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !UUID.test(v)) throw new BadInput(`${field} isn't valid.`);
  return v.toLowerCase();
}

function text(v: unknown, max: number, field: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new BadInput(`${field} must be text.`);
  const t = v.trim();
  if (t.length > max) throw new BadInput(`Keep ${field.toLowerCase()} under ${max} characters.`);
  return t === "" ? null : t;
}

function expectedVersion(raw: Record<string, unknown>, required = true): number | null {
  const v = raw.expectedVersion;
  if (v === undefined || v === null) {
    if (required) throw new BadInput("Reload and try again.", "version_required");
    return null;
  }
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new BadInput("Reload and try again.", "version_required");
  return v;
}

/** The {productId} route parameter; an invalid id is simply not found. */
function productParam(req: Request, res: Response): string | null {
  const v = req.params.productId;
  if (typeof v !== "string" || !UUID.test(v)) {
    res.status(404).json({ code: "not_found", message: "Product not found." });
    return null;
  }
  return v.toLowerCase();
}

export type OptionInput = {
  supplierId: string | null;
  packageKey: string | null;
  supplierProductCode: string | null;
  notes: string | null;
  preferred: boolean;
};

export function readOptions(raw: unknown): OptionInput[] {
  if (!Array.isArray(raw)) throw new BadInput("Send the list of supplier and package combinations.");
  if (raw.length > MAX_OPTIONS) throw new BadInput(`List at most ${MAX_OPTIONS} supplier and package combinations.`);
  const seen = new Set<string>();
  const out = raw.map((item, i) => {
    const o = (item !== null && typeof item === "object" && !Array.isArray(item) ? item : {}) as Record<string, unknown>;
    const n = i + 1;
    const supplierId = uuidOrNull(o.supplierId, `Supplier ${n}`);
    const packageKey = uuidOrNull(o.packageKey, `Package ${n}`);
    if (!supplierId && !packageKey) throw new BadInput(`Combination ${n}: choose a supplier, a package or both.`);
    const key = `${supplierId}|${packageKey}`;
    if (seen.has(key)) throw new BadInput("Each supplier and package combination can be listed once.");
    seen.add(key);
    if (o.preferred !== undefined && typeof o.preferred !== "boolean") throw new BadInput(`Combination ${n}: preferred must be true or false.`);
    return {
      supplierId,
      packageKey,
      supplierProductCode: text(o.supplierProductCode, 80, "Supplier product code"),
      notes: text(o.notes, 1000, "Notes"),
      preferred: o.preferred === true
    };
  });
  if (out.filter((o) => o.preferred).length > 1) throw new BadInput("Choose one preferred combination.");
  return out;
}

// ── database errors → responses ──────────────────────────────────────────────

const RPC_ERRORS: [RegExp, number, string][] = [
  [/changed since you loaded them/, 409, "version_conflict"],
  [/newer version was published/, 409, "newer_version"],
  [/is archived/, 409, "archived"],
  [/^Not found/, 404, "not_found"],
  [/^Not a member/, 403, "forbidden"]
];

function sendRpcError(res: Response, error: { message: string; code?: string }, context: string) {
  const message = error.message ?? "";
  for (const [pattern, status, code] of RPC_ERRORS) {
    if (pattern.test(message)) return res.status(status).json({ code, message: message.replace(/^Not found: /, "") });
  }
  if (error.code === "P0001") return res.status(400).json({ code: "rejected", message });
  if (error.code && /^(22|23)/.test(error.code)) {
    return res.status(400).json({ code: "invalid_value", message: "Some values aren't valid. Check them and try again." });
  }
  return sendSafeError(res, 500, "Your products couldn't be saved. Please try again.", context, error);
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
      return sendSafeError(res, 500, "The product catalog couldn't complete this request.", context, error);
    }
  };
}

const who = (req: Request) => ({ p_org: req.organizationId, p_actor: req.userId });

// ── reads ────────────────────────────────────────────────────────────────────

const CUSTOMER_OPTION_KEYS = [
  "libraries", "categories", "classifications", "concentrationUnits", "resistanceSchemes", "registrationStatuses",
  "documentKinds", "environments", "rateUnits", "rateBases", "applicationPeriods", "cumulativeUnits", "cumulativeBases",
  "organismTypes", "situations", "releaseUnits", "releaseBases", "sizeUnits", "contentUnits", "nameTypes", "authorities"
] as const;

ipmCatalogRouter.get("/ipm/catalog/options", canView, (_req, res) => {
  const out: Record<string, unknown> = {};
  for (const key of CUSTOMER_OPTION_KEYS) out[key] = LIBRARY_OPTIONS[key];
  return res.json(out);
});

ipmCatalogRouter.get("/ipm/catalog/filters", canView, handle("Catalog filters error:", async (req, res) => {
  const { data, error } = await rpc<Record<string, unknown>>("input_catalog_filters", { p_org: req.organizationId });
  if (error) throw error;
  return res.json(data);
}));

ipmCatalogRouter.get("/ipm/catalog/products", canView, handle("Catalog search error:", async (req, res) => {
  const q = req.query;
  const str = (v: unknown, max = 200) => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : null);
  const library = str(q.library);
  if (library && !LIBRARIES.has(library)) throw new BadInput("Choose a library.");
  const category = str(q.category);
  if (category && !CATEGORIES.has(category)) throw new BadInput("Choose a category.");
  const scope = str(q.scope) ?? "catalog";
  if (scope !== "catalog" && scope !== "mine") throw new BadInput("Choose the catalog or your products.");
  const status = str(q.status) ?? "all";
  if (!["all", "enabled", "disabled"].includes(status)) throw new BadInput("Choose enabled, disabled or all.");
  const int = (v: unknown, fallback: number, min: number, max: number) => {
    const s = str(v);
    if (s === null) return fallback;
    const n = Number(s);
    if (!Number.isInteger(n) || n < min) throw new BadInput("Paging values aren't valid.");
    return Math.min(n, max);
  };
  const filters = {
    library,
    scope,
    status,
    q: str(q.q),
    manufacturerId: uuidOrNull(str(q.manufacturerId), "Manufacturer"),
    supplierId: uuidOrNull(str(q.supplierId), "Supplier"),
    category,
    updates: q.updates === "true",
    limit: int(q.limit, 50, 1, 200),
    offset: int(q.offset, 0, 0, 100000)
  };
  const { data, error } = await rpc<Record<string, unknown>>("input_catalog_search", { p_org: req.organizationId, p: filters });
  if (error) throw error;
  return res.json(data);
}));

ipmCatalogRouter.get("/ipm/catalog/products/:productId", canView, handle("Catalog product error:", async (req, res) => {
  const productId = productParam(req, res);
  if (!productId) return;
  const versionId = typeof req.query.version === "string" && UUID.test(req.query.version) ? req.query.version : null;
  const { data, error } = await rpc<Record<string, any> | null>("input_catalog_product", {
    p_org: req.organizationId, p_product_id: productId, p_version_id: versionId
  });
  if (error) throw error;
  if (!data) return res.status(404).json({ code: "not_found", message: "Product not found." });
  // Names for the organization's own history (its members only).
  const history = (data.history ?? []) as { actorUserId: string }[];
  const emails = history.length ? await emailsFor(history.map((h) => h.actorUserId)) : {};
  return res.json({ ...data, emails });
}));

ipmCatalogRouter.get("/ipm/catalog/documents/:documentId/file", canView, handle("Catalog file error:", async (req, res) => {
  const documentId = req.params.documentId;
  if (typeof documentId !== "string" || !UUID.test(documentId)) return res.status(404).json({ code: "not_found", message: "Document not found." });
  const { data, error } = await rpc<{ storagePath: string; filename: string } | null>("input_catalog_document", {
    p_org: req.organizationId, p_document_id: documentId
  });
  if (error) throw error;
  if (!data) return res.status(404).json({ code: "not_found", message: "Document not found." });
  const { data: signed, error: signError } = await supabase.storage.from(LIBRARY_BUCKET).createSignedUrl(data.storagePath, 60);
  if (signError || !signed?.signedUrl) return sendSafeError(res, 500, "The file isn't available right now.", "Catalog file sign error:", signError);
  return res.json({ url: signed.signedUrl, expiresInSeconds: 60 });
}));

// ── writes (the organization's own settings only) ────────────────────────────

ipmCatalogRouter.post("/ipm/catalog/products/:productId/enable", canEdit, handle("Catalog enable error:", async (req, res) => {
  const productId = productParam(req, res);
  if (!productId) return;
  const { data, error } = await rpc("input_catalog_enable", { ...who(req), p_product_id: productId });
  if (error) return sendRpcError(res, error, "Catalog enable error:");
  return res.json(data);
}));

ipmCatalogRouter.post("/ipm/catalog/products/:productId/disable", canEdit, handle("Catalog disable error:", async (req, res) => {
  const productId = productParam(req, res);
  if (!productId) return;
  const { data, error } = await rpc("input_catalog_disable", {
    ...who(req), p_product_id: productId, p_expected_version: expectedVersion(body(req))
  });
  if (error) return sendRpcError(res, error, "Catalog disable error:");
  return res.json(data);
}));

ipmCatalogRouter.put("/ipm/catalog/products/:productId/settings", canEdit, handle("Catalog settings error:", async (req, res) => {
  const productId = productParam(req, res);
  if (!productId) return;
  const raw = body(req);
  const { data, error } = await rpc("input_catalog_save_settings", {
    ...who(req), p_product_id: productId, p_expected_version: expectedVersion(raw),
    p_display_name: text(raw.displayName, 200, "Your name for it"), p_notes: text(raw.notes, 4000, "Notes")
  });
  if (error) return sendRpcError(res, error, "Catalog settings error:");
  return res.json(data);
}));

ipmCatalogRouter.put("/ipm/catalog/products/:productId/options", canEdit, handle("Catalog options error:", async (req, res) => {
  const productId = productParam(req, res);
  if (!productId) return;
  const raw = body(req);
  const options = readOptions(raw.options);
  const { data, error } = await rpc("input_catalog_set_options", {
    ...who(req), p_product_id: productId, p_expected_version: expectedVersion(raw), p_options: options
  });
  if (error) return sendRpcError(res, error, "Catalog options error:");
  return res.json(data);
}));

ipmCatalogRouter.post("/ipm/catalog/products/:productId/acknowledge", canEdit, handle("Catalog acknowledge error:", async (req, res) => {
  const productId = productParam(req, res);
  if (!productId) return;
  const versionId = uuidOrNull(body(req).versionId, "Version");
  if (!versionId) throw new BadInput("Reload and try again.", "version_required");
  const { data, error } = await rpc("input_catalog_acknowledge", { ...who(req), p_product_id: productId, p_version_id: versionId });
  if (error) return sendRpcError(res, error, "Catalog acknowledge error:");
  return res.json(data);
}));

ipmCatalogRouter.put("/ipm/catalog/supplier-accounts/:supplierId", canEdit, handle("Catalog supplier account error:", async (req, res) => {
  const supplierId = req.params.supplierId;
  if (typeof supplierId !== "string" || !UUID.test(supplierId)) return res.status(404).json({ code: "not_found", message: "Supplier not found." });
  const raw = body(req);
  const { data, error } = await rpc("input_catalog_save_supplier_account", {
    ...who(req), p_supplier_id: supplierId.toLowerCase(), p_expected_version: expectedVersion(raw, false),
    p_account_reference: text(raw.accountReference, 80, "Account reference"), p_notes: text(raw.notes, 2000, "Notes")
  });
  if (error) return sendRpcError(res, error, "Catalog supplier account error:");
  return res.json(data);
}));
