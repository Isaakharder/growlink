// /api/platform/library: GrowLink's central Product Libraries (A3b-1, 0179).
// Mounted inside platformRouter, after requirePlatformAccess, so only GrowLink
// Owner and the platform staff Owner delegated to reach it; organization roles
// never do, and nothing here reads or writes customers' records (no table here
// has an organization or a price).
//
// Permissions (config/platformAccess.ts):
//   catalog:view_drafts       every read
//   catalog:edit_drafts       create and edit drafts, documents, verification,
//                             duplicate decisions, product suppliers
//   catalog:publish + MFA     publish a draft, restore an archived product
//   catalog:archive + MFA     archive a product
//   catalog:manage_directory  manufacturers and suppliers (+ MFA to archive or restore)
//
// Every change goes through an input_* SECURITY DEFINER function (the server
// can only read the tables), which validates, refuses out-of-date versions
// (409) and records the change in input_library_events. Unknown values are
// sent as null, never as zero.
import { Router, Request, Response, NextFunction } from "express";
import crypto from "crypto";
import multer from "multer";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requirePlatformPermission } from "../middleware/requirePlatformAccess";
import { LIBRARY_OPTIONS, namesLookAlike, values } from "../config/productLibrary";

const productLibrariesRouter = Router();
export const LIBRARY_BUCKET = "input-library";

const canView = requirePlatformPermission("catalog:view_drafts");
const canEdit = requirePlatformPermission("catalog:edit_drafts");
const canPublish = requirePlatformPermission("catalog:publish");
const canArchive = requirePlatformPermission("catalog:archive");
const canManageDirectory = requirePlatformPermission("catalog:manage_directory");

function requireMfa(req: Request, res: Response, next: NextFunction) {
  if (req.platform?.aal !== "aal2") {
    return res.status(403).json({ code: "mfa_required", message: "Verify with your authenticator app to continue." });
  }
  return next();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class BadInput extends Error {
  constructor(message: string, readonly code = "invalid_input") {
    super(message);
  }
}

const body = (req: Request) => (req.body !== null && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;

// ── input cleaning: unknown stays null ───────────────────────────────────────

function text(v: unknown, max: number, field: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new BadInput(`${field} must be text.`);
  const t = v.trim();
  if (t === "") return null;
  if (t.length > max) throw new BadInput(`${field} is too long (at most ${max} characters).`);
  return t;
}
function num(v: unknown, field: string, opts: { min?: number; integer?: boolean } = {}): number | null {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return null;
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.trim()) : NaN;
  if (!Number.isFinite(n)) throw new BadInput(`${field} must be a number, or left empty when it isn't known.`);
  if (opts.integer && !Number.isInteger(n)) throw new BadInput(`${field} must be a whole number.`);
  if (opts.min !== undefined && n < opts.min) throw new BadInput(`${field} can't be below ${opts.min}.`);
  return n;
}
function pick(v: unknown, allowed: Set<string>, field: string): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !allowed.has(v)) throw new BadInput(`${field} isn't one of the allowed values.`);
  return v;
}
function id(v: unknown, field: string): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !UUID.test(v)) throw new BadInput(`${field} isn't valid.`);
  return v.toLowerCase();
}
function list(v: unknown, field: string, max = 200): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new BadInput(`${field} must be a list.`);
  if (v.length > max) throw new BadInput(`${field} has too many entries (at most ${max}).`);
  return v;
}
function words(v: unknown, field: string): string[] {
  return list(v, field, 50).map((x, i) => text(x, 200, `${field} ${i + 1}`)).filter((x): x is string => x !== null);
}
const obj = (v: unknown) => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const O = LIBRARY_OPTIONS;

/** The draft payload the database expects, from a client's draft. */
export function cleanDraft(raw: unknown, library: string): Record<string, unknown> {
  const d = obj(raw);
  const crop = library === "crop_protection";
  const out: Record<string, unknown> = {
    tradeName: text(d.tradeName, 200, "Trade name") ?? "",
    manufacturerId: id(d.manufacturerId, "Manufacturer"),
    description: text(d.description, 4000, "Description"),
    notes: text(d.notes, 4000, "Notes"),
    names: list(d.names, "Alternate names").map((x, i) => {
      const n = obj(x);
      const name = text(n.name, 200, `Alternate name ${i + 1}`);
      if (!name) throw new BadInput(`Alternate name ${i + 1} needs a name.`);
      return { name, nameType: pick(n.nameType, values(O.nameTypes), "Name type") ?? "alternate_trade_name", note: text(n.note, 500, "Name note") };
    }),
    documents: list(d.documents, "Documents").map((x) => {
      const n = obj(x);
      const documentId = id(n.documentId, "Document");
      if (!documentId) throw new BadInput("A document link needs a document.");
      return { documentId, role: pick(n.role, values(O.documentKinds), "Document role") ?? "other" };
    }),
    packages: list(d.packages, "Packages").map((x, i) => {
      const k = obj(x);
      const sizeValue = num(k.sizeValue, `Package ${i + 1} size`, { min: 0 });
      const sizeUnit = pick(k.sizeUnit, values(O.sizeUnits), `Package ${i + 1} unit`);
      if ((sizeValue === null) !== (sizeUnit === null)) throw new BadInput(`Package ${i + 1}: enter both the size and its unit, or neither.`);
      if (sizeValue === 0) throw new BadInput(`Package ${i + 1}: the size must be above zero.`);
      const gtin = text(k.gtin, 20, "GTIN");
      if (gtin && !/^(\d{8}|\d{12,14})$/.test(gtin.replace(/\s/g, ""))) throw new BadInput(`Package ${i + 1}: a GTIN/UPC has 8, 12, 13 or 14 digits.`);
      return {
        packageKey: id(k.packageKey, "Package key"),
        sizeValue,
        sizeUnit,
        containerType: text(k.containerType, 80, "Container"),
        gtin: gtin ? gtin.replace(/\s/g, "") : null,
        manufacturerSku: text(k.manufacturerSku, 80, "SKU"),
        notes: text(k.notes, 1000, "Package notes"),
        contents: crop
          ? []
          : list(k.contents, "Package contents").map((c) => {
              const v = obj(c);
              const quantity = num(v.quantity, "Organism quantity", { min: 0 });
              const unit = pick(v.unit, values(O.contentUnits), "Quantity unit");
              if (quantity !== null && unit === null) throw new BadInput("Give the unit of each organism quantity.");
              return { organismKey: text(v.organismKey, 100, "Organism"), quantity: quantity === 0 ? null : quantity, unit };
            })
      };
    })
  };
  if (crop) {
    Object.assign(out, {
      category: pick(d.category, values(O.categories), "Category"),
      classification: pick(d.classification, values(O.classifications), "Classification"),
      formulation: text(d.formulation, 80, "Formulation"),
      actives: list(d.actives, "Active ingredients").map((x, i) => {
        const a = obj(x);
        const ingredientName = text(a.ingredientName, 200, `Active ingredient ${i + 1}`);
        if (!ingredientName) throw new BadInput(`Active ingredient ${i + 1} needs a name.`);
        const scheme = pick(a.resistanceScheme, values(O.resistanceSchemes), "Resistance scheme");
        const group = text(a.resistanceGroup, 20, "Resistance group");
        if ((scheme === null) !== (group === null)) throw new BadInput(`Active ingredient ${i + 1}: give both the resistance scheme (IRAC/FRAC/HRAC) and the group, or neither.`);
        return {
          ingredientName,
          strain: text(a.strain, 120, "Strain"),
          concentrationValue: num(a.concentrationValue, "Concentration", { min: 0 }),
          concentrationUnit: pick(a.concentrationUnit, values(O.concentrationUnits), "Concentration unit"),
          resistanceScheme: scheme,
          resistanceGroup: group
        };
      }),
      registrations: list(d.registrations, "Registrations", 20).map((x) => {
        const r = obj(x);
        const number = text(r.registrationNumber, 40, "Registration number");
        const authority = O.authorities.find((a) => a.countryCode === (r.countryCode ?? "CA") && a.authorityCode === (r.authorityCode ?? "PMRA"));
        if (!authority) throw new BadInput("Unknown regulatory authority.");
        if (!number || !new RegExp(authority.numberPattern).test(number)) {
          throw new BadInput(`${authority.numberLabel} must be 1 to 6 digits.`);
        }
        return {
          countryCode: authority.countryCode,
          authorityCode: authority.authorityCode,
          registrationNumber: number,
          registrant: text(r.registrant, 200, "Registrant"),
          registrationStatus: pick(r.registrationStatus, values(O.registrationStatuses), "Registration status"),
          labelDocumentId: id(r.labelDocumentId, "Label")
        };
      }),
      uses: list(d.uses, "Approved uses").map((x, i) => {
        const u = obj(x);
        const label = id(u.labelDocumentId, "Label");
        if (!label) throw new BadInput(`Approved use ${i + 1}: choose the label it comes from.`);
        const crop = text(u.crop, 120, "Crop");
        if (!crop) throw new BadInput(`Approved use ${i + 1}: enter the crop.`);
        const rateMin = num(u.rateMin, "Minimum rate", { min: 0 });
        const rateMax = num(u.rateMax, "Maximum rate", { min: 0 });
        if (rateMin !== null && rateMax !== null && rateMin > rateMax) throw new BadInput(`Approved use ${i + 1}: the minimum rate is above the maximum.`);
        const rateUnit = pick(u.rateUnit, values(O.rateUnits), "Rate unit");
        if ((rateMin !== null || rateMax !== null) && rateUnit === null) throw new BadInput(`Approved use ${i + 1}: give the rate's unit.`);
        return {
          labelDocumentId: label,
          registrationNumber: text(u.registrationNumber, 40, "Registration number"),
          crop,
          cropGroup: text(u.cropGroup, 120, "Crop group"),
          environment: pick(u.environment, values(O.environments), "Environment"),
          targets: words(u.targets, "Targets"),
          applicationMethods: words(u.applicationMethods, "Application methods"),
          rateMin,
          rateMax,
          rateUnit,
          rateBasis: pick(u.rateBasis, values(O.rateBases), "Rate basis"),
          reiHours: num(u.reiHours, "REI", { min: 0 }),
          reiNote: text(u.reiNote, 300, "REI note"),
          phiDays: num(u.phiDays, "PHI", { min: 0 }),
          phiNote: text(u.phiNote, 300, "PHI note"),
          maxApplications: num(u.maxApplications, "Maximum applications", { min: 0, integer: true }),
          maxApplicationsPeriod: pick(u.maxApplicationsPeriod, values(O.applicationPeriods), "Applications period"),
          minIntervalDays: num(u.minIntervalDays, "Minimum interval", { min: 0 }),
          maxCumulativeQuantity: num(u.maxCumulativeQuantity, "Maximum cumulative quantity", { min: 0 }),
          maxCumulativeUnit: pick(u.maxCumulativeUnit, values(O.cumulativeUnits), "Cumulative unit"),
          maxCumulativeBasis: pick(u.maxCumulativeBasis, values(O.cumulativeBases), "Cumulative basis"),
          restrictions: text(u.restrictions, 4000, "Restrictions"),
          specialInstructions: text(u.specialInstructions, 4000, "Special instructions"),
          labelPageReference: text(u.labelPageReference, 120, "Label page")
        };
      })
    });
  } else {
    const tmin = num(d.storageTempMinC, "Minimum storage temperature");
    const tmax = num(d.storageTempMaxC, "Maximum storage temperature");
    if (tmin !== null && tmax !== null && tmin > tmax) throw new BadInput("The minimum storage temperature is above the maximum.");
    Object.assign(out, {
      carrierMaterial: text(d.carrierMaterial, 200, "Carrier material"),
      storageTempMinC: tmin,
      storageTempMaxC: tmax,
      shelfLifeDays: num(d.shelfLifeDays, "Shelf life", { min: 0, integer: true }),
      releaseMethods: words(d.releaseMethods, "Release methods"),
      organisms: list(d.organisms, "Organisms", 20).map((x, i) => {
        const g = obj(x);
        const scientificName = text(g.scientificName, 200, `Organism ${i + 1}`);
        if (!scientificName) throw new BadInput(`Organism ${i + 1} needs its scientific name.`);
        return {
          key: text(g.key, 100, "Organism key") ?? `o${i + 1}`,
          scientificName,
          commonName: text(g.commonName, 200, "Common name"),
          organismType: pick(g.organismType, values(O.organismTypes), "Organism type"),
          strain: text(g.strain, 120, "Strain"),
          lifeStage: text(g.lifeStage, 120, "Life stage")
        };
      }),
      targets: list(d.targets, "Targets").map((x, i) => {
        const t = obj(x);
        const targetName = text(t.targetName, 200, `Target ${i + 1}`);
        if (!targetName) throw new BadInput(`Target ${i + 1} needs a name.`);
        return { targetName, notes: text(t.notes, 500, "Target notes") };
      }),
      recommendations: list(d.recommendations, "Release recommendations").map((x, i) => {
        const r = obj(x);
        const source = id(r.sourceDocumentId, "Source document");
        if (!source) throw new BadInput(`Release recommendation ${i + 1}: choose the document it comes from.`);
        const rateMin = num(r.rateMin, "Minimum release rate", { min: 0 });
        const rateMax = num(r.rateMax, "Maximum release rate", { min: 0 });
        if (rateMin !== null && rateMax !== null && rateMin > rateMax) throw new BadInput(`Release recommendation ${i + 1}: the minimum rate is above the maximum.`);
        const unit = pick(r.rateQuantityUnit, values(O.releaseUnits), "Release unit");
        if ((rateMin !== null || rateMax !== null) && unit === null) throw new BadInput(`Release recommendation ${i + 1}: give the rate's unit.`);
        return {
          sourceDocumentId: source,
          organismKey: text(r.organismKey, 100, "Organism"),
          targetName: text(r.targetName, 200, "Target"),
          situation: pick(r.situation, values(O.situations), "Situation"),
          rateMin,
          rateMax,
          rateQuantityUnit: unit,
          rateBasis: pick(r.rateBasis, values(O.releaseBases), "Release basis"),
          intervalDays: num(r.intervalDays, "Interval", { min: 0 }),
          frequencyNote: text(r.frequencyNote, 300, "Frequency"),
          notes: text(r.notes, 2000, "Notes")
        };
      })
    });
  }
  return out;
}

function readReason(raw: Record<string, unknown>): string {
  const reason = typeof raw.reason === "string" ? raw.reason.trim() : "";
  if (reason.length < 3) throw new BadInput("A reason is required.", "reason_required");
  if (reason.length > 500) throw new BadInput("Keep the reason under 500 characters.", "reason_too_long");
  return reason;
}
function readVersion(raw: Record<string, unknown>): number {
  if (typeof raw.expectedVersion !== "number" || !Number.isInteger(raw.expectedVersion) || raw.expectedVersion < 1) {
    throw new BadInput("expectedVersion is required.", "version_required");
  }
  return raw.expectedVersion;
}

// ── database errors → responses ──────────────────────────────────────────────

const RPC_ERRORS: [RegExp, number, string][] = [
  [/changed since you loaded it/, 409, "version_conflict"],
  [/Possible duplicate needs review/, 409, "duplicate_review_required"],
  [/isn't ready to publish/, 409, "not_ready"],
  [/already recorded for another product/, 409, "registration_taken"],
  [/Multi-factor authentication is required/, 403, "mfa_required"],
  [/^(Product|Document|Manufacturer|Not) found|^Product not found|^Document not found|^Not found/, 404, "not_found"],
  [/can't be changed|can't be deleted|can't be replaced/, 409, "immutable"]
];

export function sendRpcError(res: Response, error: { message: string; code?: string } | null | undefined, context: string) {
  const message = error?.message ?? "";
  for (const [pattern, status, code] of RPC_ERRORS) {
    if (pattern.test(message)) return res.status(status).json({ code, message });
  }
  if (error?.code === "P0001") return res.status(400).json({ code: "rejected", message });
  if (error?.code && /^(22|23)/.test(error.code)) {
    return res.status(400).json({ code: "invalid_value", message: "Some values aren't valid. Check the highlighted entries and try again." });
  }
  return sendSafeError(res, 500, "The product library couldn't save this change.", context, error);
}

export async function rpc<T>(fn: string, args: Record<string, unknown>) {
  const { data, error } = await supabase.rpc(fn, args);
  return { data: data as T, error: error as { message: string; code?: string } | null };
}

export function handle(context: string, fn: (req: Request, res: Response) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof BadInput) return res.status(400).json({ code: error.code, message: error.message });
      return sendSafeError(res, 500, "The product library couldn't complete this request.", context, error);
    }
  };
}

export const actor = (req: Request) => ({ p_actor: req.platform!.userId, p_aal: req.platform!.aal });

/** Emails for user ids (history and "verified by"); missing ids read as null. */
export async function emailsFor(ids: (string | null | undefined)[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  await Promise.all(
    Array.from(new Set(ids.filter((x): x is string => typeof x === "string" && UUID.test(x)))).map(async (uid) => {
      const { data } = await supabase.auth.admin.getUserById(uid);
      out[uid] = data?.user?.email ?? null;
    })
  );
  return out;
}

// ── similar names (server-side suggestions) ──────────────────────────────────

type Review = { entity_low: string; entity_high: string; decision: string; created_at: string };

async function decisionsFor(entityType: string, entityId: string): Promise<Map<string, string>> {
  const { data, error } = await supabase
    .from("input_duplicate_reviews")
    .select("entity_low, entity_high, decision, created_at")
    .eq("entity_type", entityType)
    .or(`entity_low.eq.${entityId},entity_high.eq.${entityId}`)
    .order("created_at", { ascending: true });
  if (error) throw error;
  const out = new Map<string, string>();
  for (const r of (data ?? []) as Review[]) out.set(r.entity_low === entityId ? r.entity_high : r.entity_low, r.decision);
  return out;
}

type Candidate = { id: string; name: string; status: string; reasons: string[]; decision: string | null; library?: string };

/** Deterministic duplicates from the database plus similar names, with decisions. */
async function productCandidates(productId: string, deterministic: Candidate[] | null = null): Promise<Candidate[]> {
  let det = deterministic;
  if (!det) {
    const { data, error } = await rpc<{ productId: string; name: string; status: string; library: string; reasons: string[]; decision: string | null }[]>(
      "input_product_duplicates", { p_product_id: productId });
    if (error) throw error;
    det = (data ?? []).map((d) => ({ id: d.productId, name: d.name, status: d.status, library: d.library, reasons: d.reasons, decision: d.decision }));
  }
  const { data: index, error } = await rpc<{ productId: string; library: string; status: string; names: string[] }[]>("input_product_name_index", {});
  if (error) throw error;
  const mine = (index ?? []).find((p) => p.productId === productId);
  const out = new Map<string, Candidate>(det.map((c) => [c.id, c]));
  if (mine) {
    const decisions = await decisionsFor("product", productId);
    for (const other of index ?? []) {
      if (other.productId === productId || out.has(other.productId)) continue;
      if (mine.names.some((a) => other.names.some((b) => namesLookAlike(a, b)))) {
        out.set(other.productId, {
          id: other.productId, name: other.names[0], status: other.status, library: other.library,
          reasons: ["similar_name"], decision: decisions.get(other.productId) ?? null
        });
      }
    }
  }
  return Array.from(out.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export async function directoryCandidates(kind: "manufacturer" | "supplier", entityId: string | null, name: string): Promise<Candidate[]> {
  const { data, error } = await rpc<{ id: string; name: string; status: string }[]>("input_directory_list", { p_kind: kind, p_q: null, p_status: "all" });
  if (error) throw error;
  const decisions = entityId ? await decisionsFor(kind, entityId) : new Map<string, string>();
  return (data ?? [])
    .filter((d) => d.id !== entityId && namesLookAlike(d.name, name))
    .map((d) => ({ id: d.id, name: d.name, status: d.status, reasons: ["similar_name"], decision: decisions.get(d.id) ?? null }));
}

function readReviews(raw: unknown): { otherId: string; decision: string; note: string }[] {
  return list(raw, "Duplicate reviews", 100).map((x) => {
    const r = obj(x);
    const otherId = id(r.otherId, "Duplicate");
    if (!otherId) throw new BadInput("A duplicate review needs the other record.");
    const decision = pick(r.decision, new Set(["not_duplicate", "duplicate"]), "Decision") ?? "not_duplicate";
    const note = text(r.note, 1000, "Review note");
    if (!note || note.length < 3) throw new BadInput("Explain each duplicate decision.", "review_note_required");
    return { otherId, decision, note };
  });
}

// ── reads ────────────────────────────────────────────────────────────────────

productLibrariesRouter.get("/platform/library/options", canView, (_req, res) => res.json(LIBRARY_OPTIONS));

productLibrariesRouter.get("/platform/library/overview", canView, handle("Library overview error:", async (_req, res) => {
  const { data, error } = await rpc<Record<string, unknown>>("input_library_overview", {});
  if (error) throw error;
  return res.json(data);
}));

productLibrariesRouter.get("/platform/library/products", canView, handle("Library search error:", async (req, res) => {
  const q = req.query;
  const library = typeof q.library === "string" ? q.library : "";
  if (!values(O.libraries).has(library)) throw new BadInput("Choose a library.");
  const str = (v: unknown, max = 200) => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : null);
  const filters = {
    library,
    status: pick(str(q.status), new Set(["all", "draft", "published", "archived", "needs_review"]), "Status") ?? "all",
    q: str(q.q),
    manufacturerId: id(str(q.manufacturerId), "Manufacturer"),
    supplierId: id(str(q.supplierId), "Supplier"),
    category: pick(str(q.category), values(O.categories), "Category"),
    classification: pick(str(q.classification), values(O.classifications), "Classification"),
    resistanceGroup: str(q.resistanceGroup, 20),
    missingDocumentation: q.missingDocumentation === "true",
    limit: num(str(q.limit), "limit", { min: 1, integer: true }) ?? 50,
    offset: num(str(q.offset), "offset", { min: 0, integer: true }) ?? 0
  };
  const { data, error } = await rpc<Record<string, unknown>>("input_product_search", { p: filters });
  if (error) throw error;
  return res.json(data);
}));

productLibrariesRouter.get("/platform/library/products/:productId", canView, handle("Library product error:", async (req, res) => {
  const productId = id(req.params.productId, "Product");
  if (!productId) return res.status(404).json({ code: "not_found", message: "Product not found." });
  const { data, error } = await rpc<Record<string, any> | null>("input_product_detail", { p_product_id: productId });
  if (error) throw error;
  if (!data) return res.status(404).json({ code: "not_found", message: "Product not found." });
  const duplicates = await productCandidates(productId, (data.duplicates as any[]).map((d) => ({
    id: d.productId, name: d.name, status: d.status, library: d.library, reasons: d.reasons, decision: d.decision
  })));
  const emails = await emailsFor([
    data.updatedBy,
    ...(data.versions as any[]).map((v) => v.publishedBy),
    ...(data.documents as any[]).map((d) => d.verifiedBy)
  ]);
  return res.json({ ...data, duplicates, emails });
}));

productLibrariesRouter.get("/platform/library/products/:productId/versions/:versionId", canView, handle("Library version error:", async (req, res) => {
  const productId = id(req.params.productId, "Product");
  const versionId = id(req.params.versionId, "Version");
  const { data, error } = await rpc<Record<string, unknown> | null>("input_version_json", { p_version_id: versionId });
  if (error) throw error;
  if (!data || data.productId !== productId) return res.status(404).json({ code: "not_found", message: "Version not found." });
  return res.json(data);
}));

productLibrariesRouter.get("/platform/library/history", canView, handle("Library history error:", async (req, res) => {
  const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
  const productId = id(str(req.query.productId), "Product");
  const entityId = id(str(req.query.entityId), "Record");
  const entityType = pick(str(req.query.entityType), new Set(["product", "manufacturer", "supplier", "document", "duplicate_review", "import"]), "Type");
  const limit = num(str(req.query.limit), "limit", { min: 1, integer: true }) ?? 100;
  const offset = num(str(req.query.offset), "offset", { min: 0, integer: true }) ?? 0;
  let query = supabase
    .from("input_library_events")
    .select("id, entity_type, entity_id, product_id, action, actor_user_id, actor_aal, reason, details, created_at", { count: "exact" });
  if (productId) query = query.eq("product_id", productId);
  if (entityId) query = query.eq("entity_id", entityId);
  if (entityType) query = query.eq("entity_type", entityType);
  const { data, error, count } = await query.order("created_at", { ascending: false }).range(offset, offset + Math.min(limit, 200) - 1);
  if (error) throw error;
  const rows = (data ?? []) as Record<string, any>[];
  const emails = await emailsFor(rows.map((r) => r.actor_user_id));
  const names = await recordNames(rows);
  return res.json({
    total: count ?? rows.length,
    events: rows.map((r) => ({
      id: r.id, entityType: r.entity_type, entityId: r.entity_id, productId: r.product_id, action: r.action,
      recordName: names[r.product_id ?? r.entity_id] ?? null,
      actorEmail: emails[r.actor_user_id] ?? null, actorMfa: r.actor_aal === "aal2", reason: r.reason, details: r.details, createdAt: r.created_at
    }))
  });
}));

/** Current names of the products, manufacturers and suppliers in a page of events. */
async function recordNames(rows: Record<string, any>[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const productIds = Array.from(new Set(rows.map((r) => r.product_id).filter(Boolean)));
  const dirIds = (type: string) => Array.from(new Set(rows.filter((r) => r.entity_type === type).map((r) => r.entity_id)));
  if (productIds.length) {
    const { data, error } = await supabase
      .from("input_product_versions")
      .select("product_id, trade_name, created_at")
      .in("product_id", productIds)
      .order("created_at", { ascending: true });
    if (error) throw error;
    for (const v of (data ?? []) as { product_id: string; trade_name: string }[]) if (v.trade_name) out[v.product_id] = v.trade_name;
  }
  for (const [type, table] of [["manufacturer", "input_manufacturers"], ["supplier", "input_suppliers"]] as const) {
    const ids = dirIds(type);
    if (!ids.length) continue;
    const { data, error } = await supabase.from(table).select("id, name").in("id", ids);
    if (error) throw error;
    for (const d of (data ?? []) as { id: string; name: string }[]) out[d.id] = d.name;
  }
  return out;
}

// ── products ─────────────────────────────────────────────────────────────────

productLibrariesRouter.post("/platform/library/products", canEdit, handle("Library create error:", async (req, res) => {
  const raw = body(req);
  const library = pick(raw.library, values(O.libraries), "Library");
  if (!library) throw new BadInput("Choose a library.");
  const reason = readReason(raw);
  const data = cleanDraft(raw.data, library);
  const { data: result, error } = await rpc<{ productId: string; version: number }>("input_product_save_draft", {
    ...actor(req), p_product_id: null, p_library: library, p_expected_version: null, p_data: data, p_reason: reason
  });
  if (error) return sendRpcError(res, error, "Library create error:");
  return res.status(201).json({ result, duplicates: await productCandidates(result.productId) });
}));

productLibrariesRouter.put("/platform/library/products/:productId/draft", canEdit, handle("Library draft error:", async (req, res) => {
  const productId = id(req.params.productId, "Product");
  const raw = body(req);
  const reason = readReason(raw);
  const expectedVersion = readVersion(raw);
  const { data: product, error: readError } = await supabase.from("input_products").select("id, library").eq("id", productId).maybeSingle();
  if (readError) throw readError;
  if (!product) return res.status(404).json({ code: "not_found", message: "Product not found." });
  const data = cleanDraft(raw.data, (product as { library: string }).library);
  const { data: result, error } = await rpc<{ productId: string; version: number }>("input_product_save_draft", {
    ...actor(req), p_product_id: productId, p_library: null, p_expected_version: expectedVersion, p_data: data, p_reason: reason
  });
  if (error) return sendRpcError(res, error, "Library draft error:");
  return res.json({ result, duplicates: await productCandidates(productId!) });
}));

productLibrariesRouter.post("/platform/library/products/:productId/discard", canEdit, handle("Library discard error:", async (req, res) => {
  const raw = body(req);
  const { data: result, error } = await rpc("input_product_discard_draft", {
    ...actor(req), p_product_id: id(req.params.productId, "Product"), p_expected_version: readVersion(raw), p_reason: readReason(raw)
  });
  if (error) return sendRpcError(res, error, "Library discard error:");
  return res.json({ result });
}));

productLibrariesRouter.post("/platform/library/products/:productId/duplicates", canEdit, handle("Library duplicate review error:", async (req, res) => {
  const productId = id(req.params.productId, "Product");
  const reviews = readReviews(body(req).reviews);
  if (reviews.length === 0) throw new BadInput("Record at least one decision.");
  const { error } = await rpc("input_product_review_duplicates", { ...actor(req), p_product_id: productId, p_reviews: reviews });
  if (error) return sendRpcError(res, error, "Library duplicate review error:");
  return res.json({ duplicates: await productCandidates(productId!) });
}));

productLibrariesRouter.post("/platform/library/products/:productId/publish", canPublish, handle("Library publish error:", async (req, res) => {
  const productId = id(req.params.productId, "Product");
  if (!productId) return res.status(404).json({ code: "not_found", message: "Product not found." });
  const raw = body(req);
  const reason = readReason(raw);
  const expectedVersion = readVersion(raw);
  const { data: problems, error: readinessError } = await rpc<{ code: string; message: string }[]>("input_product_readiness", { p_product_id: productId });
  if (readinessError) throw readinessError;
  const unreviewed = (await productCandidates(productId)).filter((c) => c.decision !== "not_duplicate");
  const all = [...(problems ?? []).filter((p) => p.code !== "duplicates")];
  if (unreviewed.length) all.push({ code: "duplicates", message: "Review the possible duplicates." });
  if (all.length) {
    return res.status(409).json({ code: "not_ready", message: "This product isn't ready to publish.", problems: all, duplicates: unreviewed });
  }
  const { data: result, error } = await rpc("input_product_publish", { ...actor(req), p_product_id: productId, p_expected_version: expectedVersion, p_reason: reason });
  if (error) return sendRpcError(res, error, "Library publish error:");
  return res.json({ result });
}));

async function setProductStatus(req: Request, res: Response, status: "archived" | "published") {
  const raw = body(req);
  // Why it is archived (0185): 'regulatory' makes linked chemicals unusable;
  // 'commercial' (no longer sold) leaves existing stock usable while it stays
  // registered. Not given = not stated, which counts as unknown.
  let archiveKind: string | null = null;
  if (status === "archived" && raw.archiveKind !== undefined && raw.archiveKind !== null) {
    if (raw.archiveKind !== "commercial" && raw.archiveKind !== "regulatory") {
      throw new BadInput("Say whether the product is archived for commercial or regulatory reasons.");
    }
    archiveKind = raw.archiveKind;
  }
  const { data: result, error } = await rpc("input_product_set_status", {
    ...actor(req), p_product_id: id(req.params.productId, "Product"), p_status: status,
    p_expected_version: readVersion(raw), p_reason: readReason(raw),
    ...(archiveKind ? { p_archive_kind: archiveKind } : {})
  });
  if (error) return sendRpcError(res, error, "Library status error:");
  return res.json({ result });
}
productLibrariesRouter.post("/platform/library/products/:productId/archive", canArchive, requireMfa,
  handle("Library archive error:", (req, res) => setProductStatus(req, res, "archived")));
productLibrariesRouter.post("/platform/library/products/:productId/restore", canPublish, requireMfa,
  handle("Library restore error:", (req, res) => setProductStatus(req, res, "published")));

productLibrariesRouter.put("/platform/library/products/:productId/suppliers", canEdit, handle("Library suppliers error:", async (req, res) => {
  const raw = body(req);
  const links = list(raw.links, "Suppliers", 200).map((x) => {
    const l = obj(x);
    const supplierId = id(l.supplierId, "Supplier");
    if (!supplierId) throw new BadInput("Choose a supplier.");
    return { supplierId, packageKey: id(l.packageKey, "Package"), supplierSku: text(l.supplierSku, 80, "Supplier SKU"), notes: text(l.notes, 1000, "Notes") };
  });
  const { data: result, error } = await rpc("input_product_set_suppliers", {
    ...actor(req), p_product_id: id(req.params.productId, "Product"), p_expected_version: readVersion(raw), p_links: links, p_reason: readReason(raw)
  });
  if (error) return sendRpcError(res, error, "Library suppliers error:");
  return res.json({ result });
}));

// ── documents ────────────────────────────────────────────────────────────────

export const DOCUMENT_TYPES: Record<string, { ext: string; magic: (b: Buffer) => boolean }> = {
  "application/pdf": { ext: "pdf", magic: (b) => b.subarray(0, 5).toString("latin1") === "%PDF-" },
  "image/jpeg": { ext: "jpg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/png": { ext: "png", magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  "image/webp": { ext: "webp", magic: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" }
};
const PDF_KINDS = new Set(["label", "product_sheet", "safety_data_sheet"]);
const PHOTO_KINDS = new Set(["product_photo", "package_photo"]);
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

const documentUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1, fields: 10 } });

productLibrariesRouter.post(
  "/platform/library/products/:productId/documents",
  canEdit,
  (req, res, next) =>
    documentUpload.single("file")(req, res, (err: unknown) => {
      if (err) {
        const tooBig = (err as { code?: string }).code === "LIMIT_FILE_SIZE";
        return res.status(tooBig ? 413 : 400).json({ code: tooBig ? "file_too_large" : "invalid_upload", message: tooBig ? "Files can be up to 25 MB." : "The upload couldn't be read." });
      }
      return next();
    }),
  handle("Library document error:", async (req, res) => {
    const productId = id(req.params.productId, "Product");
    const raw = body(req);
    const file = req.file;
    if (!file) throw new BadInput("Choose a file.");
    const kind = pick(raw.kind, values(O.documentKinds), "Document type");
    if (!kind) throw new BadInput("Choose the document type.");
    const type = DOCUMENT_TYPES[file.mimetype];
    if (!type || !type.magic(file.buffer)) throw new BadInput("Upload a PDF, JPEG, PNG or WebP file.", "unsupported_file");
    if (PDF_KINDS.has(kind) && file.mimetype !== "application/pdf") throw new BadInput("Labels, product sheets and safety data sheets must be PDFs.", "unsupported_file");
    if (PHOTO_KINDS.has(kind) && file.mimetype === "application/pdf") throw new BadInput("Photos must be JPEG, PNG or WebP images.", "unsupported_file");
    const reason = readReason({ reason: raw.reason ?? "Document added" });
    const dateText = text(raw.documentDate, 10, "Document date");
    if (dateText && !/^\d{4}-\d{2}-\d{2}$/.test(dateText)) throw new BadInput("The document date must be YYYY-MM-DD.");
    const sourceUrl = text(raw.sourceUrl, 1000, "Source");
    if (sourceUrl && !/^https:\/\//i.test(sourceUrl)) throw new BadInput("The source must be an https:// link.");

    const { data: product, error: productError } = await supabase.from("input_products").select("id").eq("id", productId).maybeSingle();
    if (productError) throw productError;
    if (!product) return res.status(404).json({ code: "not_found", message: "Product not found." });

    const sha256 = crypto.createHash("sha256").update(file.buffer).digest("hex");
    const storagePath = `products/${productId}/${sha256}.${type.ext}`;
    // Never overwrite: the same file already stored is the same document.
    const { error: uploadError } = await supabase.storage.from(LIBRARY_BUCKET).upload(storagePath, file.buffer, { contentType: file.mimetype, upsert: false });
    if (uploadError && !/exists|duplicate/i.test(uploadError.message ?? "")) {
      return sendSafeError(res, 500, "The file couldn't be stored.", "Library document upload error:", uploadError);
    }
    const { data: result, error } = await rpc<{ documentId: string; existing: boolean }>("input_document_add", {
      ...actor(req), p_product_id: productId, p_kind: kind, p_storage_path: storagePath, p_sha256: sha256,
      p_size_bytes: file.size, p_mime_type: file.mimetype, p_original_filename: file.originalname.slice(0, 200),
      p_title: text(raw.title, 200, "Title"), p_source_url: sourceUrl, p_document_date: dateText, p_reason: reason
    });
    if (error) return sendRpcError(res, error, "Library document error:");
    return res.status(result.existing ? 200 : 201).json({ result });
  })
);

productLibrariesRouter.post("/platform/library/documents/:documentId/verify", canEdit, handle("Library verify error:", async (req, res) => {
  const raw = body(req);
  const note = text(raw.note, 1000, "Verification note");
  if (!note || note.length < 3) throw new BadInput("Describe how you verified the document (for example: compared with the PMRA label search, label dated …).", "note_required");
  const sourceUrl = text(raw.sourceUrl, 1000, "Source");
  if (sourceUrl && !/^https:\/\//i.test(sourceUrl)) throw new BadInput("The source must be an https:// link.");
  const dateText = text(raw.documentDate, 10, "Document date");
  if (dateText && !/^\d{4}-\d{2}-\d{2}$/.test(dateText)) throw new BadInput("The document date must be YYYY-MM-DD.");
  const { data: result, error } = await rpc("input_document_verify", {
    ...actor(req), p_document_id: id(req.params.documentId, "Document"), p_source_url: sourceUrl, p_document_date: dateText, p_note: note
  });
  if (error) return sendRpcError(res, error, "Library verify error:");
  return res.json({ result });
}));

productLibrariesRouter.get("/platform/library/documents/:documentId/file", canView, handle("Library file error:", async (req, res) => {
  const documentId = id(req.params.documentId, "Document");
  const { data: doc, error } = await supabase.from("input_documents").select("storage_path, original_filename").eq("id", documentId).maybeSingle();
  if (error) throw error;
  if (!doc) return res.status(404).json({ code: "not_found", message: "Document not found." });
  const { data, error: signError } = await supabase.storage.from(LIBRARY_BUCKET).createSignedUrl((doc as { storage_path: string }).storage_path, 60);
  if (signError || !data?.signedUrl) return sendSafeError(res, 500, "The file isn't available right now.", "Library file sign error:", signError);
  return res.json({ url: data.signedUrl, expiresInSeconds: 60 });
}));

// ── manufacturers and suppliers ──────────────────────────────────────────────

for (const kind of ["manufacturer", "supplier"] as const) {
  const path = `/platform/library/${kind}s`;

  productLibrariesRouter.get(path, canView, handle(`Library ${kind} list error:`, async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.slice(0, 200) : null;
    const status = pick(typeof req.query.status === "string" ? req.query.status : null, new Set(["all", "active", "archived"]), "Status") ?? "all";
    const { data, error } = await rpc<unknown[]>("input_directory_list", { p_kind: kind, p_q: q, p_status: status });
    if (error) throw error;
    return res.json({ items: data ?? [] });
  }));

  const readDirectory = (raw: Record<string, unknown>) => {
    const d = obj(raw.data);
    const name = text(d.name, 200, "Name");
    if (!name) throw new BadInput("Enter a name.");
    const countryCode = text(d.countryCode, 2, "Country");
    if (countryCode && !/^[A-Z]{2}$/.test(countryCode)) throw new BadInput("Use a two-letter country code, for example CA.");
    const website = text(d.website, 300, "Website");
    if (website && !/^https?:\/\//i.test(website)) throw new BadInput("The website must start with https://.");
    const email = text(d.contactEmail, 320, "Email");
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadInput("The contact email isn't valid.");
    return {
      name, countryCode, website, notes: text(d.notes, 2000, "Notes"),
      regions: kind === "supplier" ? words(d.regions, "Regions") : [],
      contactEmail: kind === "supplier" ? email : null,
      contactPhone: kind === "supplier" ? text(d.contactPhone, 40, "Phone") : null
    };
  };

  const save = async (req: Request, res: Response, entityId: string | null) => {
    const raw = body(req);
    const data = readDirectory(raw);
    const reason = readReason(raw);
    const expectedVersion = entityId ? readVersion(raw) : null;
    const reviews = readReviews(raw.reviews);
    const reviewed = new Set(reviews.map((r) => r.otherId));
    const unreviewed = (await directoryCandidates(kind, entityId, data.name)).filter((c) => c.decision !== "not_duplicate" && !reviewed.has(c.id));
    if (unreviewed.length) {
      return res.status(409).json({ code: "duplicate_review_required", message: `A ${kind} with a similar name exists. Review it before saving.`, duplicates: unreviewed });
    }
    const { data: result, error } = await rpc("input_directory_save", {
      ...actor(req), p_kind: kind, p_id: entityId, p_expected_version: expectedVersion, p_data: data, p_reason: reason, p_reviews: reviews
    });
    if (error) return sendRpcError(res, error, `Library ${kind} save error:`);
    return res.status(entityId ? 200 : 201).json({ result });
  };

  productLibrariesRouter.post(path, canManageDirectory, handle(`Library ${kind} create error:`, (req, res) => save(req, res, null)));
  productLibrariesRouter.put(`${path}/:entityId`, canManageDirectory, handle(`Library ${kind} update error:`, (req, res) => save(req, res, id(req.params.entityId, "Record"))));

  for (const [action, status] of [["archive", "archived"], ["restore", "active"]] as const) {
    productLibrariesRouter.post(`${path}/:entityId/${action}`, canManageDirectory, requireMfa, handle(`Library ${kind} ${action} error:`, async (req, res) => {
      const raw = body(req);
      const { data: result, error } = await rpc("input_directory_set_status", {
        ...actor(req), p_kind: kind, p_id: id(req.params.entityId, "Record"), p_status: status,
        p_expected_version: readVersion(raw), p_reason: readReason(raw)
      });
      if (error) return sendRpcError(res, error, `Library ${kind} ${action} error:`);
      return res.json({ result });
    }));
  }
}

export { productLibrariesRouter };
