// /api/platform/library/requests: GrowLink's queue of customer requests (A3c-2, 0182).
// Mounted inside platformRouter after requirePlatformAccess; every route needs
// catalog:review_requests (which itself needs catalog:view_drafts).
//
// Staff can change a request's status, reply to the customer, add an internal
// note and link it to a catalog record, in one versioned step. That changes
// nothing in the libraries: adding the product itself still goes through the
// draft, verification, duplicate review, publishing and MFA flow, and the
// database refuses "Approved and added" / "Already available" until the
// request is linked to a published product or an active directory record; a
// package size needs the package in the published version (new since the
// request, for "added"), and a correction needs a newer published version.
// Customer files are opened through short signed links and are never
// treated as verified library documents.
import { Router } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requirePlatformPermission } from "../middleware/requirePlatformAccess";
import { BadInput, actor, emailsFor, handle, rpc, sendRpcError } from "./productLibraries";
import { REQUEST_BUCKET, REQUEST_KINDS } from "./ipmCatalogRequests";

export const productLibraryRequestsRouter = Router();
const canReview = requirePlatformPermission("catalog:review_requests");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const REQUEST_STATUSES = ["submitted", "in_review", "needs_info", "added", "already_available", "declined"] as const;

const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
function optionalId(v: unknown, label: string): string | null {
  const s = str(v);
  if (s && !UUID.test(s)) throw new BadInput(`${label} isn't valid.`);
  return s;
}

productLibraryRequestsRouter.get("/platform/library/requests", canReview, handle("Library requests error:", async (req, res) => {
  const status = str(req.query.status) ?? "open";
  if (!["open", "all", ...REQUEST_STATUSES].includes(status)) throw new BadInput("Choose a status.");
  const kind = str(req.query.kind);
  if (kind && !(REQUEST_KINDS as readonly string[]).includes(kind)) throw new BadInput("Choose a request type.");
  const q = str(req.query.q);
  if (q && q.length > 200) throw new BadInput("Keep the search under 200 characters.");
  const offset = Number(str(req.query.offset) ?? 0);
  if (!Number.isInteger(offset) || offset < 0) throw new BadInput("offset isn't valid.");
  const { data, error } = await rpc("input_request_queue", {
    p: { status, kind, q, organizationId: optionalId(req.query.organizationId, "Organization"),
         linkedProductId: optionalId(req.query.linkedProductId, "Product"), limit: 100, offset }
  });
  if (error) throw error;
  return res.json(data);
}));

productLibraryRequestsRouter.get("/platform/library/requests/:requestId", canReview, handle("Library request error:", async (req, res) => {
  if (!UUID.test(String(req.params.requestId))) return res.status(404).json({ code: "not_found", message: "Request not found." });
  const { data, error } = await rpc<Record<string, any> | null>("input_request_staff_detail", { p_request_id: String(req.params.requestId) });
  if (error) throw error;
  if (!data) return res.status(404).json({ code: "not_found", message: "Request not found." });
  const events = (data.events ?? []) as Record<string, any>[];
  const emails = await emailsFor([data.createdBy, ...events.map((e) => e.actorUserId)]);
  return res.json({
    ...data,
    createdByEmail: emails[data.createdBy] ?? null,
    events: events.map((e) => ({ ...e, actorEmail: emails[e.actorUserId] ?? null }))
  });
}));

productLibraryRequestsRouter.patch("/platform/library/requests/:requestId", canReview, handle("Library request update error:", async (req, res) => {
  if (!UUID.test(String(req.params.requestId))) return res.status(404).json({ code: "not_found", message: "Request not found." });
  const raw = (req.body ?? {}) as Record<string, unknown>;
  if (typeof raw.expectedVersion !== "number" || !Number.isInteger(raw.expectedVersion) || raw.expectedVersion < 1) {
    throw new BadInput("expectedVersion is required.", "version_required");
  }
  const status = str(raw.status);
  if (status && !(REQUEST_STATUSES as readonly string[]).includes(status)) throw new BadInput("Choose a status.");
  for (const field of ["message", "internalNote"]) {
    if (raw[field] !== undefined && raw[field] !== null && typeof raw[field] !== "string") throw new BadInput(`${field} must be text.`);
    if (typeof raw[field] === "string" && (raw[field] as string).length > 4000) throw new BadInput("Keep messages under 4,000 characters.");
  }
  let link: Record<string, string | null> | null = null;
  if (raw.link !== undefined && raw.link !== null) {
    if (typeof raw.link !== "object" || Array.isArray(raw.link)) throw new BadInput("link isn't valid.");
    const entries = Object.entries(raw.link as Record<string, unknown>);
    if (entries.length !== 1 || !["productId", "manufacturerId", "supplierId", "packageKey"].includes(entries[0][0])) {
      throw new BadInput("Link one product, manufacturer, supplier or package.");
    }
    link = { [entries[0][0]]: optionalId(entries[0][1], "Linked record") };
  }
  const { data, error } = await rpc("input_request_staff_update", {
    ...actor(req), p_request_id: String(req.params.requestId), p_expected_version: raw.expectedVersion, p_status: status,
    p_message: str(raw.message), p_internal_note: str(raw.internalNote), p_link: link
  });
  if (error) return sendRpcError(res, error, "Library request update error:");
  return res.json(data);
}));

productLibraryRequestsRouter.get("/platform/library/request-files/:fileId/file", canReview, handle("Library request file error:", async (req, res) => {
  if (!UUID.test(String(req.params.fileId))) return res.status(404).json({ code: "not_found", message: "File not found." });
  const { data, error } = await rpc<{ storagePath: string; filename: string } | null>("input_request_file_staff", { p_file_id: String(req.params.fileId) });
  if (error) throw error;
  if (!data) return res.status(404).json({ code: "not_found", message: "File not found." });
  const { data: signed, error: signError } = await supabase.storage.from(REQUEST_BUCKET).createSignedUrl(data.storagePath, 60, { download: data.filename });
  if (signError || !signed?.signedUrl) return sendSafeError(res, 500, "The file isn't available right now.", "Library request file sign error:", signError);
  return res.json({ url: signed.signedUrl, expiresInSeconds: 60 });
}));
