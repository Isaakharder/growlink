// Customer requests for the Product Libraries (A3c-2, migration 0182).
//
// Same access as the catalog (routes/ipmCatalog.ts): a signed-in member of an
// organization with IPM enabled; ipm:view to read the organization's own
// requests, ipm:edit to send a request or add information. The organization
// always comes from the session. Supporting files go to the private
// input-library-requests bucket and are never library documents: they stay
// unverified, and only this organization and GrowLink staff can open them.
import { Router, type NextFunction, type Request, type Response } from "express";
import crypto from "crypto";
import multer from "multer";
import { rateLimit } from "express-rate-limit";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requirePermission } from "../middleware/requirePermission";
import { requireIpmEnabled } from "./ipm";
import { DOCUMENT_TYPES } from "./productLibraries";
import { rateLimitHandler, strictLimiterKey } from "../middleware/rateLimiters";

export const ipmCatalogRequestsRouter = Router();
ipmCatalogRequestsRouter.use("/ipm/catalog", requireIpmEnabled);

export const REQUEST_BUCKET = "input-library-requests";
export const REQUEST_KINDS = ["chemical", "biological", "manufacturer", "supplier", "package_size", "correction"] as const;
export const MAX_REQUEST_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILES_PER_UPLOAD = 3;

// Per signed-in user: sending requests and replies. The database also limits
// each organization per day (requests, files, bytes, replies) and each request
// (10 files, 25 MB), whichever server instance handles the call.
export function createRequestWriteLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: (req) => `${strictLimiterKey(req)}|${req.ip ?? ""}`,
    handler: rateLimitHandler("Too many requests sent. Please try again later.")
  });
}
const writeLimiter = createRequestWriteLimiter();

const canView = requirePermission("ipm:view");
const canEdit = requirePermission("ipm:edit");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class BadInput extends Error {
  constructor(message: string, public code = "invalid_input") {
    super(message);
  }
}

const body = (req: Request) => (req.body !== null && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;

function text(v: unknown, max: number, field: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new BadInput(`${field} must be text.`);
  const t = v.trim();
  if (t.length > max) throw new BadInput(`Keep ${field.toLowerCase()} under ${max} characters.`);
  return t === "" ? null : t;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_REQUEST_FILE_BYTES, files: MAX_FILES_PER_UPLOAD, fields: 20 } });
function readFiles(req: Request, res: Response, next: NextFunction) {
  upload.array("files", MAX_FILES_PER_UPLOAD)(req, res, (err: unknown) => {
    if (!err) return next();
    const code = (err as { code?: string }).code;
    if (code === "LIMIT_FILE_SIZE") return res.status(413).json({ code: "file_too_large", message: "Files can be up to 10 MB." });
    if (code === "LIMIT_FILE_COUNT" || code === "LIMIT_UNEXPECTED_FILE") {
      return res.status(400).json({ code: "too_many_files", message: `Attach up to ${MAX_FILES_PER_UPLOAD} files at a time.` });
    }
    return res.status(400).json({ code: "invalid_upload", message: "The upload couldn't be read." });
  });
}

type Checked = { buffer: Buffer; mime: string; ext: string; name: string; sha256: string; size: number };

/** Every file is checked before anything is saved: PDF, JPEG, PNG or WebP, by content. */
function checkFiles(files: Express.Multer.File[] | undefined): Checked[] {
  return (files ?? []).map((f) => {
    const type = DOCUMENT_TYPES[f.mimetype];
    if (!type || !type.magic(f.buffer)) throw new BadInput(`"${f.originalname.slice(0, 80)}" isn't a PDF, JPEG, PNG or WebP file.`, "unsupported_file");
    const name = f.originalname.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200) || `file.${type.ext}`;
    return { buffer: f.buffer, mime: f.mimetype, ext: type.ext, name, size: f.size, sha256: crypto.createHash("sha256").update(f.buffer).digest("hex") };
  });
}

const RPC_ERRORS: [RegExp, number, string][] = [
  [/^Not found/, 404, "not_found"],
  [/^Not a member/, 403, "forbidden"],
  [/is closed/, 409, "closed"],
  [/^Limit: /, 429, "limit"]
];

const plain = (m: string) => {
  const t = m.replace(/^(Not found|Limit): /, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

function sendRpcError(res: Response, error: { message: string; code?: string }, context: string) {
  for (const [pattern, status, code] of RPC_ERRORS) {
    if (pattern.test(error.message)) return res.status(status).json({ code, message: plain(error.message) });
  }
  if (error.code === "P0001") return res.status(400).json({ code: "rejected", message: error.message });
  if (error.code && /^(22|23)/.test(error.code)) return res.status(400).json({ code: "invalid_value", message: "Some values aren't valid. Check them and try again." });
  return sendSafeError(res, 500, "Your request couldn't be saved. Please try again.", context, error);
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
      return sendSafeError(res, 500, "Your request couldn't be completed. Please try again.", context, error);
    }
  };
}

const who = (req: Request) => ({ p_org: req.organizationId, p_actor: req.userId });

/** Would these files (and a new request) fit the limits? Nothing is stored before this passes. */
async function checkLimits(req: Request, requestId: string | null, newRequests: number, files: Checked[]) {
  return rpc("input_request_check_limits", {
    p_org: req.organizationId, p_request_id: requestId, p_new_requests: newRequests, p_files: files.length,
    p_bytes: files.reduce((n, f) => n + f.size, 0)
  });
}

/**
 * Store each file (never overwriting) and record it on the request. A stored
 * object the database then refuses is removed again, so nothing unrecorded
 * stays in the bucket (recorded files can't be removed: see 0182).
 */
async function attach(req: Request, requestId: string, files: Checked[]): Promise<{ message: string; code?: string } | null> {
  for (const f of files) {
    const storagePath = `requests/${requestId}/${f.sha256}.${f.ext}`;
    const { error: uploadError } = await supabase.storage.from(REQUEST_BUCKET).upload(storagePath, f.buffer, { contentType: f.mime, upsert: false });
    if (uploadError && !/exists|duplicate/i.test(uploadError.message ?? "")) return { message: uploadError.message, code: "upload" };
    const { error } = await rpc("input_request_add_file", {
      ...who(req), p_request_id: requestId, p_storage_path: storagePath, p_sha256: f.sha256, p_size_bytes: f.size,
      p_mime_type: f.mime, p_original_filename: f.name
    });
    if (error) {
      const { error: removeError } = await supabase.storage.from(REQUEST_BUCKET).remove([storagePath]);
      if (removeError) console.error("Catalog request file cleanup error:", removeError);
      return error;
    }
  }
  return null;
}

// ── reads ────────────────────────────────────────────────────────────────────

ipmCatalogRequestsRouter.get("/ipm/catalog/requests", canView, handle("Catalog requests error:", async (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : "all";
  if (!["all", "open", "closed", "submitted", "in_review", "needs_info", "added", "already_available", "declined"].includes(status)) {
    throw new BadInput("Choose a status.");
  }
  const { data, error } = await rpc("input_request_list_org", { p_org: req.organizationId, p: { status, limit: 200 } });
  if (error) throw error;
  return res.json(data);
}));

ipmCatalogRequestsRouter.get("/ipm/catalog/requests/:requestId", canView, handle("Catalog request error:", async (req, res) => {
  const requestId = String(req.params.requestId);
  if (!UUID.test(requestId)) return res.status(404).json({ code: "not_found", message: "Request not found." });
  const { data, error } = await rpc<Record<string, any> | null>("input_request_detail_org", { p_org: req.organizationId, p_request_id: requestId });
  if (error) throw error;
  if (!data) return res.status(404).json({ code: "not_found", message: "Request not found." });
  // Opening it clears the update badge for the organization.
  const seen = await rpc("input_request_mark_seen", { ...who(req), p_request_id: requestId });
  if (seen.error) throw seen.error;
  return res.json(data);
}));

ipmCatalogRequestsRouter.get("/ipm/catalog/request-files/:fileId/file", canView, handle("Catalog request file error:", async (req, res) => {
  const fileId = String(req.params.fileId);
  if (!UUID.test(fileId)) return res.status(404).json({ code: "not_found", message: "File not found." });
  const { data, error } = await rpc<{ storagePath: string; filename: string } | null>("input_request_file_org", { p_org: req.organizationId, p_file_id: fileId });
  if (error) throw error;
  if (!data) return res.status(404).json({ code: "not_found", message: "File not found." });
  const { data: signed, error: signError } = await supabase.storage.from(REQUEST_BUCKET).createSignedUrl(data.storagePath, 60, { download: data.filename });
  if (signError || !signed?.signedUrl) return sendSafeError(res, 500, "The file isn't available right now.", "Catalog request file sign error:", signError);
  return res.json({ url: signed.signedUrl, expiresInSeconds: 60 });
}));

// ── writes ───────────────────────────────────────────────────────────────────

ipmCatalogRequestsRouter.post("/ipm/catalog/requests", canEdit, writeLimiter, readFiles, handle("Catalog request create error:", async (req, res) => {
  const raw = body(req);
  const kind = typeof raw.kind === "string" ? raw.kind : "";
  if (!(REQUEST_KINDS as readonly string[]).includes(kind)) throw new BadInput("Choose what you're requesting.");
  const subject = text(raw.subject, 200, "Name");
  if (!subject || subject.length < 2) throw new BadInput("Enter the name of what you're requesting.");
  const website = text(raw.website, 300, "Website");
  if (website && !/^https?:\/\/[^\s]+$/i.test(website)) throw new BadInput("The website must start with https:// or http://.");
  const productId = text(raw.productId, 36, "Product");
  if (productId && !UUID.test(productId)) throw new BadInput("Choose a product from the catalog.");
  if ((kind === "package_size" || kind === "correction") !== Boolean(productId)) {
    throw new BadInput(productId ? "Only package size and correction requests refer to a catalog product." : "Choose the product this is about.");
  }
  const files = checkFiles(req.files as Express.Multer.File[] | undefined);
  const limits = await checkLimits(req, null, 1, files);
  if (limits.error) return sendRpcError(res, limits.error, "Catalog request limits error:");

  const { data, error } = await rpc<{ requestId: string; version: number }>("input_request_create", {
    ...who(req), p_kind: kind, p_subject: subject, p_registration_number: text(raw.registrationNumber, 40, "Registration number"),
    p_manufacturer_name: text(raw.manufacturerName, 200, "Manufacturer"), p_supplier_name: text(raw.supplierName, 200, "Supplier"),
    p_website: website, p_details: text(raw.details, 4000, "Details"), p_product_id: productId
  });
  if (error) return sendRpcError(res, error, "Catalog request create error:");
  const fileLimits = files.length ? await checkLimits(req, data.requestId, 0, files) : { error: null };
  const fileError = fileLimits.error ?? (await attach(req, data.requestId, files));
  if (fileError) {
    // The request itself is saved; say which part didn't work.
    if (fileError.code === "upload") return sendSafeError(res, 500, "Your request was sent, but a file couldn't be stored. Add it again from the request.", "Catalog request file upload error:", fileError);
    return sendRpcError(res, fileError, "Catalog request file error:");
  }
  return res.status(201).json(data);
}));

ipmCatalogRequestsRouter.post("/ipm/catalog/requests/:requestId/reply", canEdit, writeLimiter, readFiles, handle("Catalog request reply error:", async (req, res) => {
  const requestId = String(req.params.requestId);
  if (!UUID.test(requestId)) return res.status(404).json({ code: "not_found", message: "Request not found." });
  const raw = body(req);
  const message = text(raw.message, 4000, "Message");
  const files = checkFiles(req.files as Express.Multer.File[] | undefined);
  if (!message && files.length === 0) throw new BadInput("Write a message or attach a file.");
  // Before anything is saved: the request is this organization's, still open, and the files fit the limits.
  const limits = await checkLimits(req, requestId, 0, files);
  if (limits.error) return sendRpcError(res, limits.error, "Catalog request limits error:");
  if (message) {
    const { error } = await rpc("input_request_customer_reply", { ...who(req), p_request_id: requestId, p_message: message });
    if (error) return sendRpcError(res, error, "Catalog request reply error:");
  }
  const fileError = await attach(req, requestId, files);
  if (fileError) {
    if (fileError.code === "upload") return sendSafeError(res, 500, "A file couldn't be stored. Please try again.", "Catalog request file upload error:", fileError);
    return sendRpcError(res, fileError, "Catalog request file error:");
  }
  return res.json({ requestId });
}));
