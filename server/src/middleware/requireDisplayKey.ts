import { createHash } from "crypto";
import { NextFunction, Request, RequestHandler, Response } from "express";

// Display keys (migration 0174): one organization, explicit scopes, stored only
// as a SHA-256 hash. A display key authenticates display endpoints only; it
// never grants general API access (it sets no userId and is not accepted by
// requireOrganizationContext).

export const DISPLAY_KEY_PREFIX = "gdk_";

export function hashDisplayKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

export interface DisplayKeyRecord {
  id: string;
  organization_id: string;
  scopes: string[];
}

export interface DisplayKeyStore {
  /** The active key whose hash matches, or null. Throws on lookup failure. */
  findActiveByHash(keyHash: string): Promise<DisplayKeyRecord | null>;
  touch(keyId: string): Promise<void>;
}

function rawDisplayKey(req: Request): string | null {
  const key = req.headers["x-display-key"];
  if (typeof key !== "string") return null;
  const trimmed = key.trim();
  return trimmed.startsWith(DISPLAY_KEY_PREFIX) && trimmed.length <= 200 ? trimmed : null;
}

export function createDisplayKeyMiddleware(store: DisplayKeyStore, requiredScope: string): RequestHandler {
  return async function (req: Request, res: Response, next: NextFunction) {
    const rawKey = rawDisplayKey(req);
    if (!rawKey) return res.status(401).json({ message: "A valid X-Display-Key header is required." });

    let key: DisplayKeyRecord | null;
    try {
      key = await store.findActiveByHash(hashDisplayKey(rawKey));
    } catch (error) {
      console.error("Display key lookup error:", error);
      return res.status(500).json({ message: "Failed to validate display key." });
    }

    if (!key) return res.status(401).json({ message: "Invalid or revoked display key." });
    if (!key.scopes.includes(requiredScope)) {
      return res.status(403).json({ message: "This display key is not allowed to read this data." });
    }

    req.organizationId = key.organization_id;
    req.displayKeyId = key.id;
    void store.touch(key.id).catch((err: unknown) => console.error("Failed to update display key last_used_at:", err));
    return next();
  };
}

// Loaded lazily so tests of the factory never load ../config/supabase.
function supabaseDisplayKeyStore(): DisplayKeyStore {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { supabase } = require("../config/supabase") as typeof import("../config/supabase");
  const lastTouched = new Map<string, number>();
  return {
    async findActiveByHash(keyHash) {
      const { data, error } = await supabase
        .from("organization_display_keys")
        .select("id, organization_id, scopes")
        .eq("key_hash", keyHash)
        .eq("status", "active")
        .maybeSingle();
      if (error) throw error;
      return (data as DisplayKeyRecord | null) ?? null;
    },
    async touch(keyId) {
      // Displays poll; record use at most every five minutes per key.
      const now = Date.now();
      if (now - (lastTouched.get(keyId) ?? 0) < 5 * 60_000) return;
      lastTouched.set(keyId, now);
      const { error } = await supabase
        .from("organization_display_keys")
        .update({ last_used_at: new Date(now).toISOString() })
        .eq("id", keyId)
        .eq("status", "active");
      if (error) throw error;
    }
  };
}

export function requireDisplayKey(requiredScope: string): RequestHandler {
  let middleware: RequestHandler | null = null;
  return (req, res, next) => {
    middleware ??= createDisplayKeyMiddleware(supabaseDisplayKeyStore(), requiredScope);
    return middleware(req, res, next);
  };
}
