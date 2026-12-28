// /api/platform/library/imports: CSV import into the Product Libraries (A3b-2,
// migration 0180). Mounted with the other library routes, after
// requirePlatformAccess: platform staff only, never organization roles.
//
//   GET  /imports/guide              the four templates' columns (the client builds the template files)
//   GET  /imports                    import history
//   GET  /imports/:id                one import: file, people, dates, rows, results, records created
//   POST /imports                    upload a CSV (multipart: kind, file) → validated preview, staged
//   POST /imports/:id/commit         import the chosen rows (products as drafts only), all or nothing
//   POST /imports/:id/cancel         drop a preview
//   GET  /imports/:id/file           a 60-second link to the original CSV (import permission for its kind)
//
// The original file is kept in the private input-library-imports bucket at
// imports/<sha256>.csv; it is only stored once it passed every file-level
// check, including the refusal of formula-like cells.
// Chemicals and biologicals need catalog:edit_drafts; manufacturers and
// suppliers need catalog:manage_directory. A product import never creates a
// manufacturer or supplier: names must match the directory. Nothing existing
// is ever updated, so published products and existing drafts can't be
// overwritten; drafts are never published here.
import { Router, Request, Response } from "express";
import crypto from "crypto";
import multer from "multer";
import { supabase } from "../config/supabase";
import type { PlatformPermissionKey } from "../config/platformAccess";
import { requirePlatformPermission } from "../middleware/requirePlatformAccess";
import { normalizeName, namesLookAlike } from "../config/productLibrary";
import {
  FileProblem, IMPORT_COLUMNS, IMPORT_KINDS, IMPORT_LIMITS, isImportKind, isProductKind, parseImport,
  type ImportKind, type Message, type ParsedGroup
} from "../config/libraryImport";
import { CsvError, readCsv } from "../utils/strictCsv";
import { BadInput, actor, cleanDraft, emailsFor, handle, rpc, sendRpcError } from "./productLibraries";
import { sendSafeError } from "../utils/safeError";

const productLibraryImportsRouter = Router();
const canView = requirePlatformPermission("catalog:view_drafts");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PERMISSION: Record<ImportKind, PlatformPermissionKey> = {
  chemicals: "catalog:edit_drafts",
  biologicals: "catalog:edit_drafts",
  manufacturers: "catalog:manage_directory",
  suppliers: "catalog:manage_directory"
};
const LIBRARY: Record<string, string> = { chemicals: "crop_protection", biologicals: "biological" };
export const IMPORT_BUCKET = "input-library-imports";
const may = (req: Request, kind: ImportKind) => req.platform?.permissions.has(PERMISSION[kind]) === true;
const denied = (res: Response) => res.status(403).json({ code: "platform_permission_required", message: "Access denied." });

type Duplicate = { id?: string; key?: string; name: string; status?: string; reason: string };
export type StagedGroup = {
  key: string;
  rows: number[];
  name: string | null;
  status: "valid" | "error" | "exact_duplicate" | "possible_duplicate";
  messages: Message[];
  duplicates: Duplicate[];
  payload: Record<string, unknown> | null;
};
const normalizeRegistration = (v: string) => v.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/^0+/, "");

// ── names → directory records ────────────────────────────────────────────────

type DirectoryEntry = { id: string; name: string; status: string };
async function directory(kind: "manufacturer" | "supplier"): Promise<DirectoryEntry[]> {
  const { data, error } = await rpc<DirectoryEntry[]>("input_directory_list", { p_kind: kind, p_q: null, p_status: "all" });
  if (error) throw error;
  return data ?? [];
}

/** The one active directory record with this name, or a message. Never creates one. */
function resolveName(entries: DirectoryEntry[], name: string, what: "manufacturer" | "supplier"): { id: string } | { error: string } {
  const n = normalizeName(name);
  const same = entries.filter((e) => normalizeName(e.name) === n);
  const active = same.filter((e) => e.status === "active");
  const directoryName = what === "manufacturer" ? "Manufacturers" : "Suppliers";
  if (active.length === 1) return { id: active[0].id };
  if (active.length > 1) return { error: `More than one ${what} in the directory is named "${name}". Add it to the product after importing.` };
  if (same.length) return { error: `The ${what} "${name}" is archived. Restore it in the ${directoryName} directory first.` };
  return { error: `"${name}" isn't in the ${directoryName} directory. Import or add it there first; product imports never create ${what}s.` };
}

// ── products ─────────────────────────────────────────────────────────────────

/** A parsed product as the draft the database expects, or messages. */
function buildDraft(kind: ImportKind, group: ParsedGroup, makers: DirectoryEntry[], sellers: DirectoryEntry[]) {
  const p = group.product!;
  const messages: Message[] = [];
  const f = p.fields;
  let manufacturerId: string | null = null;
  if (p.manufacturer) {
    const r = resolveName(makers, p.manufacturer.name, "manufacturer");
    if ("error" in r) messages.push({ row: p.manufacturer.row, column: "manufacturer", message: r.error });
    else manufacturerId = r.id;
  }
  const supplierLinks = p.suppliers.flatMap((s) => {
    const r = resolveName(sellers, s.name, "supplier");
    if ("error" in r) {
      messages.push({ row: s.row, column: "supplier", message: r.error });
      return [];
    }
    return [{ supplierId: r.id, packageKey: null, supplierSku: s.supplierSku, notes: null }];
  });
  const raw: Record<string, unknown> = {
    tradeName: f.trade_name ?? "",
    manufacturerId,
    description: f.description ?? null,
    notes: f.notes ?? null,
    names: p.names.map((x) => ({ name: x.name, nameType: x.nameType })),
    documents: [],
    packages: p.packages.map((k) => ({
      sizeValue: k.sizeValue, sizeUnit: k.sizeUnit, containerType: k.containerType, gtin: k.gtin, manufacturerSku: k.manufacturerSku, notes: null,
      contents: k.contents.flatMap((c) => {
        let organism = p.organisms.length === 1 && !c.organism ? p.organisms[0] : null;
        if (c.organism) organism = p.organisms.find((o) => normalizeName(o.scientificName) === normalizeName(c.organism!)) ?? null;
        if (!organism) {
          messages.push({
            row: c.row, column: "package_organism",
            message: c.organism ? `"${c.organism}" isn't one of this product's organisms.` : "Name the organism this quantity counts (the product has more than one, or none)."
          });
          return [];
        }
        return [{ organismKey: organism.key, quantity: c.quantity, unit: c.unit }];
      })
    }))
  };
  if (kind === "chemicals") {
    Object.assign(raw, {
      category: f.category ?? null, classification: f.classification ?? null, formulation: f.formulation ?? null,
      actives: p.actives.map(({ row: _r, ...a }) => a),
      registrations: p.registrations.map((r) => ({ countryCode: "CA", authorityCode: "PMRA", registrationNumber: r.registrationNumber, registrant: r.registrant, registrationStatus: r.registrationStatus, labelDocumentId: null })),
      uses: []
    });
  } else {
    if (typeof f.storage_temp_min_c === "number" && typeof f.storage_temp_max_c === "number" && f.storage_temp_min_c > f.storage_temp_max_c) {
      messages.push({ row: group.rows[0], column: "storage_temp_min_c", message: "The minimum storage temperature is above the maximum." });
    }
    Object.assign(raw, {
      carrierMaterial: f.carrier_material ?? null, storageTempMinC: f.storage_temp_min_c ?? null, storageTempMaxC: f.storage_temp_max_c ?? null,
      shelfLifeDays: f.shelf_life_days ?? null, releaseMethods: f.release_methods ?? [],
      organisms: p.organisms.map(({ row: _r, ...o }) => o),
      targets: p.targets.map((t) => ({ targetName: t.targetName, notes: null })),
      recommendations: []
    });
  }
  if (messages.length) return { messages, payload: null };
  try {
    return { messages, payload: { draft: cleanDraft(raw, LIBRARY[kind]), suppliers: supplierLinks } };
  } catch (e) {
    if (e instanceof BadInput) return { messages: [{ row: group.rows[0], column: null, message: e.message }], payload: null };
    throw e;
  }
}

type DraftLike = { tradeName?: string; manufacturerId?: string | null; names?: { name: string }[]; registrations?: { registrationNumber: string }[]; packages?: { gtin: string | null }[] };
type NameIndexEntry = { productId: string; library: string; status: string; manufacturerId: string | null; names: string[] };

/**
 * Exact and possible duplicates of drafts about to be imported: against the
 * library (any status) and against earlier products in the same file.
 * Exact: the same registration, or the same name from the same manufacturer.
 * Possible: the same or a similar name, or the same GTIN.
 */
async function productDuplicates(kind: ImportKind, items: { key: string; rows: number[]; draft: DraftLike }[]) {
  const library = LIBRARY[kind];
  const out = new Map<string, { exact: Duplicate[]; possible: Duplicate[]; errors: Message[] }>();
  if (!items.length) return out;
  const { data: index, error } = await rpc<NameIndexEntry[]>("input_product_name_index", {});
  if (error) throw error;
  const products = new Map((index ?? []).map((p) => [p.productId, p]));
  const label = (id: string) => products.get(id)?.names[0] ?? "a product without a name";

  const numbers = Array.from(new Set(items.flatMap((i) => (i.draft.registrations ?? []).map((r) => normalizeRegistration(r.registrationNumber)))));
  const registrations = new Map<string, string>();
  if (numbers.length) {
    const { data, error: e } = await supabase.from("input_registrations").select("product_id, normalized_number").in("normalized_number", numbers);
    if (e) throw e;
    for (const r of (data ?? []) as { product_id: string; normalized_number: string }[]) registrations.set(r.normalized_number, r.product_id);
  }
  const gtins = Array.from(new Set(items.flatMap((i) => (i.draft.packages ?? []).map((k) => k.gtin).filter((g): g is string => !!g))));
  const gtinProducts = new Map<string, Set<string>>();
  if (gtins.length) {
    const { data, error: e } = await supabase.from("input_version_packages").select("gtin, version_id").in("gtin", gtins);
    if (e) throw e;
    const rows = (data ?? []) as { gtin: string; version_id: string }[];
    const versionIds = Array.from(new Set(rows.map((r) => r.version_id)));
    const { data: versions, error: ve } = versionIds.length
      ? await supabase.from("input_product_versions").select("id, product_id").in("id", versionIds)
      : { data: [], error: null };
    if (ve) throw ve;
    const productOf = new Map(((versions ?? []) as { id: string; product_id: string }[]).map((v) => [v.id, v.product_id]));
    for (const r of rows) {
      const pid = productOf.get(r.version_id);
      if (pid) (gtinProducts.get(r.gtin) ?? gtinProducts.set(r.gtin, new Set()).get(r.gtin)!).add(pid);
    }
  }

  const earlier: { key: string; rows: number[]; names: string[]; manufacturerId: string | null; numbers: string[]; gtins: string[] }[] = [];
  for (const item of items) {
    const d = item.draft;
    const names = [d.tradeName ?? "", ...(d.names ?? []).map((n) => n.name)].filter(Boolean);
    const norm = new Set(names.map(normalizeName).filter(Boolean));
    const myNumbers = (d.registrations ?? []).map((r) => normalizeRegistration(r.registrationNumber));
    const myGtins = (d.packages ?? []).map((k) => k.gtin).filter((g): g is string => !!g);
    const exact = new Map<string, Duplicate>();
    const possible = new Map<string, Duplicate>();
    const errors: Message[] = [];
    const add = (map: Map<string, Duplicate>, id: string, reason: string) => {
      if (!map.has(id)) map.set(id, { id, name: label(id), status: products.get(id)?.status, reason });
    };
    for (const n of myNumbers) {
      const holder = registrations.get(n);
      if (holder) add(exact, holder, "same_registration");
    }
    for (const p of products.values()) {
      const theirs = p.names.map(normalizeName);
      if (theirs.some((t) => norm.has(t))) {
        if (p.library === library && p.manufacturerId === (d.manufacturerId ?? null)) add(exact, p.productId, "same_name_and_manufacturer");
        else add(possible, p.productId, "same_name");
      } else if (names.some((a) => p.names.some((b) => namesLookAlike(a, b)))) {
        add(possible, p.productId, "similar_name");
      }
    }
    for (const g of myGtins) for (const pid of gtinProducts.get(g) ?? []) add(possible, pid, "same_gtin");
    for (const id of exact.keys()) possible.delete(id);

    // Within the file.
    const rowsOf = (e: { rows: number[] }) => (e.rows.length === 1 ? `row ${e.rows[0]}` : `rows ${e.rows.join(", ")}`);
    for (const e of earlier) {
      const sameName = e.names.some((n) => norm.has(n));
      if (myNumbers.some((n) => e.numbers.includes(n))) {
        errors.push({ row: item.rows[0], column: "registration_number", message: `The same registration is on product_ref ${e.key} (${rowsOf(e)}). One product per registration.` });
      } else if (sameName && e.manufacturerId === (d.manufacturerId ?? null)) {
        errors.push({ row: item.rows[0], column: "trade_name", message: `The same product as product_ref ${e.key} (${rowsOf(e)}). Put all of a product's rows under one product_ref.` });
      } else if (myGtins.some((g) => e.gtins.includes(g))) {
        errors.push({ row: item.rows[0], column: "package_gtin", message: `The same GTIN is on product_ref ${e.key} (${rowsOf(e)}).` });
      } else if (sameName || names.some((a) => e.names.some((b) => namesLookAlike(a, b)))) {
        possible.set(`file:${e.key}`, { key: e.key, name: e.names[0] ?? e.key, reason: sameName ? "same_name_in_file" : "similar_name_in_file" });
      }
    }
    earlier.push({ key: item.key, rows: item.rows, names: Array.from(norm), manufacturerId: d.manufacturerId ?? null, numbers: myNumbers, gtins: myGtins });
    out.set(item.key, { exact: Array.from(exact.values()), possible: Array.from(possible.values()), errors });
  }
  return out;
}

// ── directory ────────────────────────────────────────────────────────────────

function directoryPayload(record: Record<string, unknown>, kind: ImportKind) {
  const supplier = kind === "suppliers";
  return {
    name: record.name, countryCode: record.country_code ?? null, website: record.website ?? null, notes: record.notes ?? null,
    regions: supplier ? record.regions ?? [] : [], contactEmail: supplier ? record.contact_email ?? null : null,
    contactPhone: supplier ? record.contact_phone ?? null : null
  };
}

function directoryDuplicates(existing: DirectoryEntry[], items: { key: string; rows: number[]; name: string }[]) {
  const out = new Map<string, { exact: Duplicate[]; possible: Duplicate[]; errors: Message[] }>();
  const earlier: { key: string; row: number; name: string }[] = [];
  for (const item of items) {
    const n = normalizeName(item.name);
    const exact = existing.filter((e) => normalizeName(e.name) === n).map((e) => ({ id: e.id, name: e.name, status: e.status, reason: "same_name" }));
    const possible = existing.filter((e) => normalizeName(e.name) !== n && namesLookAlike(e.name, item.name))
      .map((e) => ({ id: e.id, name: e.name, status: e.status, reason: "similar_name" } as Duplicate));
    const errors: Message[] = [];
    for (const e of earlier) {
      if (normalizeName(e.name) === n) errors.push({ row: item.rows[0], column: "name", message: `The same name is on row ${e.row}.` });
      else if (namesLookAlike(e.name, item.name)) possible.push({ key: e.key, name: e.name, reason: "similar_name_in_file" });
    }
    earlier.push({ key: item.key, row: item.rows[0], name: item.name });
    out.set(item.key, { exact, possible, errors });
  }
  return out;
}

// ── analysis ─────────────────────────────────────────────────────────────────

const statusOf = (messages: Message[], exact: Duplicate[], possible: Duplicate[]): StagedGroup["status"] =>
  messages.length ? "error" : exact.length ? "exact_duplicate" : possible.length ? "possible_duplicate" : "valid";

/** Every group of a parsed file, validated, resolved and checked for duplicates. */
export async function analyze(kind: ImportKind, groups: ParsedGroup[]): Promise<StagedGroup[]> {
  if (isProductKind(kind)) {
    const [makers, sellers] = await Promise.all([directory("manufacturer"), directory("supplier")]);
    const built = groups.map((g) => {
      if (g.messages.length) return { g, messages: g.messages, payload: null as Record<string, any> | null };
      const b = buildDraft(kind, g, makers, sellers);
      return { g, messages: b.messages, payload: b.payload as Record<string, any> | null };
    });
    const dups = await productDuplicates(kind, built.filter((b) => b.payload).map((b) => ({ key: b.g.key, rows: b.g.rows, draft: b.payload!.draft as DraftLike })));
    return built.map(({ g, messages, payload }) => {
      const d = dups.get(g.key) ?? { exact: [], possible: [], errors: [] };
      const all = [...messages, ...d.errors];
      const status = statusOf(all, d.exact, d.possible);
      return { key: g.key, rows: g.rows, name: g.name, status, messages: all, duplicates: [...d.exact, ...d.possible], payload: status === "error" || status === "exact_duplicate" ? null : payload };
    });
  }
  const existing = await directory(kind === "manufacturers" ? "manufacturer" : "supplier");
  const dups = directoryDuplicates(existing, groups.filter((g) => !g.messages.length).map((g) => ({ key: g.key, rows: g.rows, name: g.name! })));
  return groups.map((g) => {
    const d = dups.get(g.key) ?? { exact: [], possible: [], errors: [] };
    const all = [...g.messages, ...d.errors];
    const status = statusOf(all, d.exact, d.possible);
    return {
      key: g.key, rows: g.rows, name: g.name, status, messages: all, duplicates: [...d.exact, ...d.possible],
      payload: status === "error" || status === "exact_duplicate" ? null : directoryPayload(g.record!, kind)
    };
  });
}

function summarize(groups: StagedGroup[], rowCount: number) {
  const count = (s: StagedGroup["status"]) => groups.filter((g) => g.status === s).length;
  return { rows: rowCount, records: groups.length, valid: count("valid"), errors: count("error"), exactDuplicates: count("exact_duplicate"), possibleDuplicates: count("possible_duplicate") };
}

// ── reads ────────────────────────────────────────────────────────────────────

type ImportRow = {
  id: string; kind: ImportKind; status: string; file_name: string; file_sha256: string; file_size_bytes: number; file_storage_path: string; row_count: number;
  summary: Record<string, number>; result: Record<string, number> | null; created_by: string; created_at: string;
  committed_by: string | null; committed_at: string | null; cancelled_by: string | null; cancelled_at: string | null;
};
const IMPORT_FIELDS = "id, kind, status, file_name, file_sha256, file_size_bytes, file_storage_path, row_count, summary, result, created_by, created_at, committed_by, committed_at, cancelled_by, cancelled_at";
const EXPIRY_MS = 24 * 60 * 60 * 1000;

function importJson(r: ImportRow, emails: Record<string, string | null>) {
  return {
    id: r.id, kind: r.kind, status: r.status, fileName: r.file_name, fileSha256: r.file_sha256, fileSizeBytes: r.file_size_bytes,
    rowCount: r.row_count, summary: r.summary, result: r.result,
    createdBy: emails[r.created_by] ?? null, createdAt: r.created_at,
    committedBy: r.committed_by ? emails[r.committed_by] ?? null : null, committedAt: r.committed_at,
    cancelledBy: r.cancelled_by ? emails[r.cancelled_by] ?? null : null, cancelledAt: r.cancelled_at,
    expiresAt: new Date(new Date(r.created_at).getTime() + EXPIRY_MS).toISOString()
  };
}

async function previousImports(sha: string, exceptId: string | null) {
  let q = supabase.from("input_imports").select("id, committed_by, committed_at").eq("file_sha256", sha).eq("status", "committed");
  if (exceptId) q = q.neq("id", exceptId);
  const { data, error } = await q.order("committed_at", { ascending: false }).limit(10);
  if (error) throw error;
  const rows = (data ?? []) as { id: string; committed_by: string; committed_at: string }[];
  const emails = await emailsFor(rows.map((r) => r.committed_by));
  return rows.map((r) => ({ id: r.id, committedAt: r.committed_at, committedBy: emails[r.committed_by] ?? null }));
}

async function importDetail(importId: string) {
  const { data: row, error } = await supabase.from("input_imports").select(IMPORT_FIELDS).eq("id", importId).maybeSingle();
  if (error) throw error;
  if (!row) return null;
  const r = row as ImportRow;
  const { data: groups, error: ge } = await supabase
    .from("input_import_groups")
    .select("key, position, row_numbers, name, status, messages, duplicates, payload, outcome, entity_type, entity_id, duplicate_note")
    .eq("import_id", importId)
    .order("position", { ascending: true });
  if (ge) throw ge;
  const list = (groups ?? []) as Record<string, any>[];
  const productIds = list.filter((g) => g.entity_type === "product").map((g) => g.entity_id as string);
  const productStatus = new Map<string, string>();
  if (productIds.length) {
    const { data: ps, error: pe } = await supabase.from("input_products").select("id, status").in("id", productIds);
    if (pe) throw pe;
    for (const p of (ps ?? []) as { id: string; status: string }[]) productStatus.set(p.id, p.status);
  }
  const emails = await emailsFor([r.created_by, r.committed_by, r.cancelled_by]);
  return {
    ...importJson(r, emails),
    previousImports: await previousImports(r.file_sha256, r.id),
    groups: list.map((g) => ({
      key: g.key, rows: g.row_numbers, name: g.name, status: g.status, messages: g.messages, duplicates: g.duplicates,
      payload: g.payload, outcome: g.outcome, entityType: g.entity_type, entityId: g.entity_id, duplicateNote: g.duplicate_note,
      entityStatus: g.entity_id ? productStatus.get(g.entity_id) ?? null : null
    }))
  };
}

productLibraryImportsRouter.get("/platform/library/imports/guide", canView, (_req, res) =>
  res.json({
    limits: { maxBytes: IMPORT_LIMITS.maxBytes, maxRows: IMPORT_LIMITS.maxRows },
    kinds: IMPORT_KINDS.map((kind) => ({
      kind,
      permission: PERMISSION[kind],
      columns: IMPORT_COLUMNS[kind].map((c) => ({
        name: c.name, level: c.level, type: c.type, required: !!c.required, description: c.description,
        options: c.options?.map((o) => o.label) ?? null
      }))
    }))
  })
);

productLibraryImportsRouter.get("/platform/library/imports", canView, handle("Library import list error:", async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const { data, error, count } = await supabase.from("input_imports").select(IMPORT_FIELDS, { count: "exact" })
    .order("created_at", { ascending: false }).range(offset, offset + limit - 1);
  if (error) throw error;
  const rows = (data ?? []) as ImportRow[];
  const emails = await emailsFor(rows.flatMap((r) => [r.created_by, r.committed_by, r.cancelled_by]));
  return res.json({ total: count ?? rows.length, imports: rows.map((r) => importJson(r, emails)) });
}));

productLibraryImportsRouter.get("/platform/library/imports/:importId", canView, handle("Library import error:", async (req, res) => {
  const importId = String(req.params.importId);
  if (!UUID.test(importId)) return res.status(404).json({ code: "not_found", message: "Import not found." });
  const detail = await importDetail(importId);
  if (!detail) return res.status(404).json({ code: "not_found", message: "Import not found." });
  return res.json(detail);
}));

// ── preview ──────────────────────────────────────────────────────────────────

const csvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: IMPORT_LIMITS.maxBytes, files: 1, fields: 5, fieldSize: 200 } });

/** The uploaded file's name without any path, control characters or excess. */
export function cleanFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return (name.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
}

productLibraryImportsRouter.post(
  "/platform/library/imports",
  canView,
  (req, res, next) =>
    csvUpload.single("file")(req, res, (err: unknown) => {
      if (err) {
        const tooBig = (err as { code?: string }).code === "LIMIT_FILE_SIZE";
        return res.status(tooBig ? 413 : 400).json({ code: tooBig ? "file_too_large" : "invalid_upload", message: tooBig ? "CSV files can be up to 2 MB." : "The upload couldn't be read." });
      }
      return next();
    }),
  handle("Library import preview error:", async (req, res) => {
    const kind = (req.body as Record<string, unknown>)?.kind;
    if (!isImportKind(kind)) throw new BadInput("Choose what the file contains.");
    if (!may(req, kind)) return denied(res);
    const file = req.file;
    if (!file) throw new BadInput("Choose a CSV file.");
    const fileName = cleanFileName(file.originalname);
    if (!/\.csv$/i.test(fileName)) throw new BadInput("Upload a .csv file. In your spreadsheet app, save it as \"CSV UTF-8 (comma delimited)\".", "unsupported_file");

    let groups: StagedGroup[];
    let rowCount: number;
    try {
      const parsed = parseImport(kind, readCsv(file.buffer, IMPORT_LIMITS));
      rowCount = parsed.rowCount;
      groups = await analyze(kind, parsed.groups);
    } catch (e) {
      if (e instanceof CsvError || e instanceof FileProblem) return res.status(400).json({ code: "invalid_file", message: e.message });
      throw e;
    }
    const sha256 = crypto.createHash("sha256").update(file.buffer).digest("hex");
    const summary = summarize(groups, rowCount);
    // Keep the original (it passed every file check). The same file is the same object: never overwritten.
    const storagePath = `imports/${sha256}.csv`;
    const { error: uploadError } = await supabase.storage.from(IMPORT_BUCKET).upload(storagePath, file.buffer, { contentType: "text/csv", upsert: false });
    if (uploadError && !/exists|duplicate/i.test(uploadError.message ?? "")) {
      return sendSafeError(res, 500, "The file couldn't be stored.", "Library import file upload error:", uploadError);
    }
    const { data, error } = await rpc<{ importId: string }>("input_import_stage", {
      ...actor(req), p_kind: kind, p_file_name: fileName, p_sha256: sha256, p_size_bytes: file.size, p_row_count: rowCount,
      p_summary: summary, p_groups: groups.map((g) => ({ ...g })), p_file_storage_path: storagePath
    });
    if (error) return sendRpcError(res, error, "Library import stage error:");
    return res.status(201).json(await importDetail(data.importId));
  })
);

// ── commit and cancel ────────────────────────────────────────────────────────

const COMMIT_ERRORS: [RegExp, number, string][] = [
  [/already imported from this preview/, 409, "already_imported"],
  [/was cancelled/, 409, "cancelled"],
  [/has expired/, 409, "expired"],
  [/Explain why each chosen possible duplicate/, 400, "duplicate_reason_required"],
  [/already in the library|already recorded for another product|Possible duplicate needs review/, 409, "duplicate"]
];

async function loadImport(importId: string) {
  if (!UUID.test(importId)) return null;
  const { data, error } = await supabase.from("input_imports").select(IMPORT_FIELDS).eq("id", importId).maybeSingle();
  if (error) throw error;
  return (data as ImportRow | null) ?? null;
}

const RANK: Record<StagedGroup["status"], number> = { valid: 0, possible_duplicate: 1, exact_duplicate: 2, error: 3 };

productLibraryImportsRouter.post("/platform/library/imports/:importId/commit", canView, handle("Library import commit error:", async (req, res) => {
  const imp = await loadImport(String(req.params.importId));
  if (!imp) return res.status(404).json({ code: "not_found", message: "Import not found." });
  if (!may(req, imp.kind)) return denied(res);
  const raw = (req.body ?? {}) as Record<string, unknown>;
  if (!Array.isArray(raw.keys) || raw.keys.length === 0 || raw.keys.length > 2000 || raw.keys.some((k) => typeof k !== "string" || k.length > 100)) {
    throw new BadInput("Choose at least one row to import.");
  }
  const keys = Array.from(new Set(raw.keys as string[]));
  const rawNotes = raw.duplicateNotes !== null && typeof raw.duplicateNotes === "object" && !Array.isArray(raw.duplicateNotes) ? (raw.duplicateNotes as Record<string, unknown>) : {};
  const notes: Record<string, string> = {};
  for (const key of keys) {
    const n = rawNotes[key];
    if (typeof n === "string" && n.trim()) {
      if (n.trim().length > 1000) throw new BadInput("Keep each duplicate reason under 1,000 characters.");
      notes[key] = n.trim();
    }
  }
  if (imp.status === "previewed") {
    const repeats = await previousImports(imp.file_sha256, imp.id);
    if (repeats.length && raw.confirmRepeat !== true) {
      return res.status(409).json({ code: "repeat_import", message: "This file was imported before. Confirm that you want to import it again.", previousImports: repeats });
    }

    // The library may have changed since the preview: check the chosen rows again.
    const { data: staged, error } = await supabase.from("input_import_groups").select("key, row_numbers, status, payload, name")
      .eq("import_id", imp.id).in("key", keys);
    if (error) throw error;
    const chosen = (staged ?? []) as { key: string; row_numbers: number[]; status: StagedGroup["status"]; payload: Record<string, any> | null; name: string | null }[];
    if (chosen.length !== keys.length) throw new BadInput("A chosen row isn't in this import.");
    const unexplained = chosen.filter((g) => g.status === "possible_duplicate" && (notes[g.key] ?? "").length < 10);
    if (unexplained.length) {
      return res.status(400).json({
        code: "duplicate_reason_required",
        message: "Explain why each chosen possible duplicate is a different record (at least 10 characters).",
        problems: unexplained.map((g) => ({ key: g.key, message: "Give a reason for importing this possible duplicate." }))
      });
    }
    const sendable = chosen.filter((g) => g.payload);
    const reviews: Record<string, { otherId: string; decision: string; note: string }[]> = {};
    const problems: { key: string; message: string }[] = [];
    if (sendable.length) {
      const fresh = isProductKind(imp.kind)
        ? await productDuplicates(imp.kind, sendable.map((g) => ({ key: g.key, rows: g.row_numbers, draft: g.payload!.draft as DraftLike })))
        : directoryDuplicates(await directory(imp.kind === "manufacturers" ? "manufacturer" : "supplier"),
                              sendable.map((g) => ({ key: g.key, rows: g.row_numbers, name: String(g.payload!.name) })));
      for (const g of sendable) {
        const d = fresh.get(g.key)!;
        const now = statusOf(d.errors, d.exact, d.possible);
        if (RANK[now] > RANK[g.status]) {
          problems.push({ key: g.key, message: now === "possible_duplicate" ? "A possible duplicate was added to the library since the preview." : "An exact duplicate was added to the library since the preview." });
        }
        if (!isProductKind(imp.kind) && now === "possible_duplicate") {
          reviews[g.key] = d.possible.filter((x) => x.id).map((x) => ({
            otherId: x.id!, decision: "not_duplicate",
            note: `${notes[g.key]} (CSV import of ${imp.file_name})`.slice(0, 1000)
          }));
        }
      }
    }
    if (problems.length) {
      return res.status(409).json({ code: "preview_out_of_date", message: "The library changed since this preview. Upload the file again to see the current duplicates.", problems });
    }
    const { error: commitError } = await rpc("input_import_commit", {
      ...actor(req), p_import_id: imp.id, p_keys: keys, p_notes: notes, p_reviews: reviews
    });
    if (commitError) {
      for (const [pattern, status, code] of COMMIT_ERRORS) {
        if (pattern.test(commitError.message)) return res.status(status).json({ code, message: commitError.message });
      }
      return sendRpcError(res, commitError, "Library import commit error:");
    }
    return res.json(await importDetail(imp.id));
  }
  return res.status(409).json(
    imp.status === "committed"
      ? { code: "already_imported", message: "This file was already imported from this preview." }
      : { code: "cancelled", message: "This import was cancelled. Upload the file again." }
  );
}));

productLibraryImportsRouter.post("/platform/library/imports/:importId/cancel", canView, handle("Library import cancel error:", async (req, res) => {
  const imp = await loadImport(String(req.params.importId));
  if (!imp) return res.status(404).json({ code: "not_found", message: "Import not found." });
  if (!may(req, imp.kind)) return denied(res);
  const { error } = await rpc("input_import_cancel", { ...actor(req), p_import_id: imp.id });
  if (error) return sendRpcError(res, error, "Library import cancel error:");
  return res.json(await importDetail(imp.id));
}));

productLibraryImportsRouter.get("/platform/library/imports/:importId/file", canView, handle("Library import file error:", async (req, res) => {
  const imp = await loadImport(String(req.params.importId));
  if (!imp) return res.status(404).json({ code: "not_found", message: "Import not found." });
  if (!may(req, imp.kind)) return denied(res);
  const { data, error } = await supabase.storage.from(IMPORT_BUCKET).createSignedUrl(imp.file_storage_path, 60, { download: imp.file_name });
  if (error || !data?.signedUrl) return sendSafeError(res, 500, "The file isn't available right now.", "Library import file sign error:", error);
  return res.json({ url: data.signedUrl, expiresInSeconds: 60 });
}));

export { productLibraryImportsRouter };
