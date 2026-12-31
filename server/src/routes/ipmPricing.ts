// Negotiated prices for the organization's products (A4a, migration 0186).
//
// Access, in order:
//   1. requireOrganizationContext (app.ts): a signed-in member of the org.
//   2. requireIpmEnabled: IPM must be enabled for the organization (it is
//      "coming soon", so every customer is refused until GrowLink enables it).
//   3. ipm:view and pricing:view to see prices; pricing:edit as well to record,
//      correct, withdraw or confirm them. pricing:view and pricing:edit belong to
//      the IPM feature and, like its other keys, aren't grantable until IPM
//      launches, so for now only owners and admins hold them.
//
// No other response carries a price: the catalog, Link chemicals and Pest
// Control routes never read these tables.
//
// Amounts travel as decimal strings in both directions and are computed by the
// database as numeric, never as JavaScript floats. Dates are the
// organization's local calendar dates.
import { Router, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requirePermission } from "../middleware/requirePermission";
import { rateLimitHandler, strictLimiterKey } from "../middleware/rateLimiters";
import { orgToday } from "../utils/orgWeek";
import { requireIpmEnabled } from "./ipm";
import { resolveActor } from "./foodSafety/services/actorIdentity";

export const ipmPricingRouter = Router();
ipmPricingRouter.use("/ipm/pricing", requireIpmEnabled);

const canView = [requirePermission("ipm:view"), requirePermission("pricing:view")];
const canEdit = [...canView, requirePermission("pricing:edit")];

const writeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => `${strictLimiterKey(req)}|${req.ip ?? ""}`,
  handler: rateLimitHandler("Too many price changes sent. Please try again later.")
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Up to 10 digits before the point and 4 after; no sign, exponent or grouping. */
const AMOUNT = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/;
export const PRICE_CURRENCIES = ["CAD", "USD", "EUR"] as const;
const MAX_CONFIRM = 500;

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

function isoDate(v: unknown): string | null {
  if (typeof v !== "string" || !ISO_DATE.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}

/** A price as a decimal string. Numbers are refused: they may already have lost precision. */
export function readAmount(v: unknown): string {
  if (typeof v !== "string") throw new BadInput("Send the price as text, for example \"412.50\".");
  const t = v.trim();
  if (!AMOUNT.test(t)) throw new BadInput("Enter a price above zero with at most 4 decimals, without symbols or separators.");
  if (/^0(?:\.0+)?$/.test(t)) throw new BadInput("A price must be above zero. Leave it out if it isn't known.");
  return t;
}

function param(req: Request, res: Response, name: string, what: string): string | null {
  const v = req.params[name];
  if (typeof v !== "string" || !UUID.test(v)) {
    res.status(404).json({ code: "not_found", message: `${what} not found.` });
    return null;
  }
  return v.toLowerCase();
}

const RPC_ERRORS: [RegExp, number, string][] = [
  [/changed since you loaded them/, 409, "version_conflict"],
  [/already starts on this date/, 409, "price_exists"],
  [/already withdrawn/, 409, "withdrawn"],
  [/^Not found/, 404, "not_found"],
  [/^Not a member/, 403, "forbidden"]
];

// What reaches the server log about a failed pricing query: its code and
// message with every number masked. A database error's details can quote the
// row ("Failing row contains (...)"), which would put a price in the log.
export function redactedPricingError(error: unknown): { code?: string; message: string } {
  const e = error as { code?: string; message?: string } | null;
  const message = typeof e?.message === "string" ? e.message : String(error);
  return { code: e?.code, message: message.replace(/\d+(?:\.\d+)?/g, "#") };
}

function sendRpcError(res: Response, error: { message: string; code?: string }, context: string) {
  const message = error.message ?? "";
  for (const [pattern, status, code] of RPC_ERRORS) {
    if (pattern.test(message)) {
      const plain = message.replace(/^Not found: /, "");
      return res.status(status).json({ code, message: plain.charAt(0).toUpperCase() + plain.slice(1) });
    }
  }
  if (error.code === "P0001") return res.status(400).json({ code: "rejected", message });
  if (error.code && /^(22|23)/.test(error.code)) {
    return res.status(400).json({ code: "invalid_value", message: "Some values aren't valid. Check them and try again." });
  }
  return sendSafeError(res, 500, "Prices couldn't be saved. Please try again.", context, redactedPricingError(error));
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
      return sendSafeError(res, 500, "Prices couldn't be loaded. Please try again.", context, redactedPricingError(error));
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

// ── reads ────────────────────────────────────────────────────────────────────

ipmPricingRouter.get("/ipm/pricing", ...canView, handle("Prices error:", async (req, res) => {
  const today = orgToday();
  const currentYear = Number(today.slice(0, 4));
  const raw = req.query.year;
  const year = raw === undefined ? currentYear : Number(raw);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new BadInput("Choose a year between 2000 and 2100.");
  const { data, error } = await rpc<Record<string, unknown>>("input_prices_year", { p_org: req.organizationId, p_year: year });
  if (error) return sendRpcError(res, error, "Prices error:");
  return res.json({ ...data, today, currentYear, currencies: PRICE_CURRENCIES });
}));

ipmPricingRouter.get("/ipm/pricing/options/:optionId/history", ...canView, handle("Price history error:", async (req, res) => {
  const optionId = param(req, res, "optionId", "Combination");
  if (!optionId) return;
  const { data, error } = await rpc<unknown[]>("input_price_history", { p_org: req.organizationId, p_option_id: optionId });
  if (error) return sendRpcError(res, error, "Price history error:");
  return res.json({ entries: data ?? [] });
}));

// The price in force on one local date (default: today), or why there isn't one.
ipmPricingRouter.get("/ipm/pricing/options/:optionId/at", ...canView, handle("Price lookup error:", async (req, res) => {
  const optionId = param(req, res, "optionId", "Combination");
  if (!optionId) return;
  const date = req.query.date === undefined ? orgToday() : isoDate(req.query.date);
  if (!date) throw new BadInput("Choose a date as YYYY-MM-DD.");
  const { data, error } = await rpc<unknown>("input_price_at", { p_org: req.organizationId, p_option_id: optionId, p_date: date });
  if (error) return sendRpcError(res, error, "Price lookup error:");
  return res.json(data);
}));

// ── writes ───────────────────────────────────────────────────────────────────

// A new price from a date, or (with replacesEntryId and a reason) a correction
// of the price already in force from that date.
ipmPricingRouter.post("/ipm/pricing/options/:optionId/prices", ...canEdit, writeLimiter, handle("Price save error:", async (req, res) => {
  const optionId = param(req, res, "optionId", "Combination");
  if (!optionId) return;
  const b = body(req);
  const effectiveFrom = isoDate(b.effectiveFrom);
  if (!effectiveFrom) throw new BadInput("Choose the date the price starts.");
  const amount = readAmount(b.amount);
  if (typeof b.currency !== "string" || !(PRICE_CURRENCIES as readonly string[]).includes(b.currency)) {
    throw new BadInput("Choose CAD, USD or EUR.");
  }
  let replaces: string | null = null;
  if (b.replacesEntryId !== undefined && b.replacesEntryId !== null) {
    if (typeof b.replacesEntryId !== "string" || !UUID.test(b.replacesEntryId)) throw new BadInput("Reload and try again.");
    replaces = b.replacesEntryId.toLowerCase();
  }
  const reason = text(b.reason, 1000, "Reason");
  if (replaces && (!reason || reason.length < 3)) throw new BadInput("Say why the price is being corrected.");
  const { data, error } = await rpc<Record<string, unknown>>("input_price_set", {
    ...(await actor(req)), p_option_id: optionId, p_effective_from: effectiveFrom, p_amount: amount, p_currency: b.currency,
    p_note: text(b.note, 1000, "Note"), p_replaces: replaces, p_reason: replaces ? reason : null
  });
  if (error) return sendRpcError(res, error, "Price save error:");
  return res.status(replaces ? 200 : 201).json({ entry: data });
}));

ipmPricingRouter.post("/ipm/pricing/entries/:entryId/withdraw", ...canEdit, writeLimiter, handle("Price withdraw error:", async (req, res) => {
  const entryId = param(req, res, "entryId", "Price");
  if (!entryId) return;
  const reason = text(body(req).reason, 1000, "Reason");
  if (!reason || reason.length < 3) throw new BadInput("Say why the price is being withdrawn.");
  const { data, error } = await rpc<Record<string, unknown>>("input_price_withdraw", { ...(await actor(req)), p_entry_id: entryId, p_reason: reason });
  if (error) return sendRpcError(res, error, "Price withdraw error:");
  return res.json({ entry: data });
}));

ipmPricingRouter.post("/ipm/pricing/confirm", ...canEdit, writeLimiter, handle("Price confirm error:", async (req, res) => {
  const ids = body(req).entryIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_CONFIRM) throw new BadInput(`Choose 1 to ${MAX_CONFIRM} prices to confirm.`);
  if (!ids.every((id) => typeof id === "string" && UUID.test(id))) throw new BadInput("Reload and try again.");
  const { data, error } = await rpc<{ confirmed: number }>("input_price_confirm", {
    ...(await actor(req)), p_entry_ids: [...new Set(ids.map((id) => (id as string).toLowerCase()))]
  });
  if (error) return sendRpcError(res, error, "Price confirm error:");
  return res.json(data);
}));
