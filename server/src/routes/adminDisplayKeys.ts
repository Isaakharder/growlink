import { randomBytes } from "crypto";
import { Request, Response, Router } from "express";
import { requireAdminUser } from "../middleware/requireAdminUser";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { DISPLAY_KEY_PREFIX, hashDisplayKey } from "../middleware/requireDisplayKey";

// GrowLink platform administrators issue and revoke TV display keys (migration
// 0174). Minimal by design: list, create (raw key returned once), revoke.
// Rotating a key = create a new one, update the display, revoke the old one.
const adminDisplayKeysRouter = Router();

const SCOPES = ["quality-summary:read"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type KeyRow = {
  id: string;
  organization_id: string;
  label: string;
  key_prefix: string;
  scopes: string[];
  status: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

const toSummary = (key: KeyRow) => ({
  id: key.id,
  organizationId: key.organization_id,
  label: key.label,
  keyPrefix: key.key_prefix,
  scopes: key.scopes,
  status: key.status,
  createdAt: key.created_at,
  lastUsedAt: key.last_used_at,
  revokedAt: key.revoked_at
});

const COLUMNS = "id, organization_id, label, key_prefix, scopes, status, created_at, last_used_at, revoked_at";

adminDisplayKeysRouter.get("/admin/display-keys", requireAdminUser, async (req: Request, res: Response) => {
  const organizationId = typeof req.query.organizationId === "string" ? req.query.organizationId.trim() : "";
  if (organizationId && !UUID.test(organizationId)) return res.status(400).json({ message: "organizationId must be a UUID." });

  let query = supabase.from("organization_display_keys").select(COLUMNS).order("created_at", { ascending: false });
  if (organizationId) query = query.eq("organization_id", organizationId);
  const { data, error } = await query;
  if (error) return sendSafeError(res, 500, "Failed to load display keys.", "Display key list error:", error);
  return res.json({ keys: ((data ?? []) as KeyRow[]).map(toSummary) });
});

adminDisplayKeysRouter.post("/admin/display-keys", requireAdminUser, async (req: Request, res: Response) => {
  const { organizationId, label, scopes } = (req.body ?? {}) as Record<string, unknown>;
  if (typeof organizationId !== "string" || !UUID.test(organizationId.trim())) {
    return res.status(400).json({ message: "organizationId is required." });
  }
  if (typeof label !== "string" || !label.trim() || label.trim().length > 100) {
    return res.status(400).json({ message: "label is required (up to 100 characters)." });
  }
  let keyScopes: string[] = [...SCOPES];
  if (scopes !== undefined) {
    if (!Array.isArray(scopes) || scopes.length === 0 || !scopes.every((s) => (SCOPES as readonly string[]).includes(s as string))) {
      return res.status(400).json({ message: `scopes must be a non-empty array of: ${SCOPES.join(", ")}` });
    }
    keyScopes = Array.from(new Set(scopes as string[])).sort();
  }

  const orgId = organizationId.trim();
  const { data: org, error: orgError } = await supabase.from("organizations").select("id").eq("id", orgId).maybeSingle();
  if (orgError) return sendSafeError(res, 500, "Failed to verify organization.", "Display key org lookup error:", orgError);
  if (!org) return res.status(400).json({ message: "Organization not found." });

  const rawKey = DISPLAY_KEY_PREFIX + randomBytes(32).toString("hex");
  const { data: inserted, error } = await supabase
    .from("organization_display_keys")
    .insert({
      organization_id: orgId,
      label: label.trim(),
      key_hash: hashDisplayKey(rawKey),
      key_prefix: rawKey.slice(0, DISPLAY_KEY_PREFIX.length + 6),
      // Only one scope exists today; the column default grants exactly it.
      ...(keyScopes.join(",") === SCOPES.join(",") ? {} : { scopes: keyScopes }),
      created_by: req.userId ?? null
    })
    .select(COLUMNS)
    .single();
  if (error || !inserted) return sendSafeError(res, 500, "Failed to create display key.", "Display key insert error:", error);

  console.log(`Display key created: id=${(inserted as KeyRow).id} org=${orgId} scopes=${keyScopes.join(",")} by=${req.userId ?? "unknown"}`);
  // The raw key is returned this once and never stored or logged.
  return res.status(201).json({ key: toSummary(inserted as KeyRow), rawKey });
});

adminDisplayKeysRouter.post("/admin/display-keys/:id/revoke", requireAdminUser, async (req: Request, res: Response) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(400).json({ message: "Invalid key id." });
  const { data, error } = await supabase
    .from("organization_display_keys")
    .update({ status: "revoked", revoked_at: new Date().toISOString(), revoked_by: req.userId ?? null })
    .eq("id", id)
    .eq("status", "active")
    .select(COLUMNS)
    .maybeSingle();
  if (error) return sendSafeError(res, 500, "Failed to revoke display key.", "Display key revoke error:", error);
  if (!data) return res.status(404).json({ message: "Active display key not found." });
  console.log(`Display key revoked: id=${id} by=${req.userId ?? "unknown"}`);
  return res.json({ key: toSummary(data as KeyRow) });
});

export { adminDisplayKeysRouter };
