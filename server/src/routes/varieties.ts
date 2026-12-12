import { Router } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requirePermission, requireAnyPermission } from "../middleware/requirePermission";
import { loadCatalogProducts } from "../utils/organizationProducts";

type VarietyStatus = "active" | "inactive";
type VarietyColor = "red" | "orange" | "yellow" | "green";

// Area and the variety-level dates are legacy (Crop Planner keeps dates on
// each planting, and area comes from the rows a planting is linked to). The
// Varieties form no longer sends them, but reports still read area_m2 (Yield
// Analytics kg/m², colour kg/m², pieces/m², CSV weekly cards, integrations),
// so they are kept: written only when a request includes them, never cleared
// by an edit that leaves them out. A new variety without them gets area 0 and
// no dates, as the old form sent by default.
type VarietyPayload = {
  name: string;
  case_kg: number;
  status: VarietyStatus;
};
type LegacyVarietyFields = { area_m2?: number; planting_date?: string | null; pull_out_date?: string | null };
// Track plant stages (0168): off unless a request turns it on; an edit that
// leaves it out keeps it as it is. Turning it off keeps every logged batch.
type TrackingField = { track_stages?: boolean };
const LEGACY_DEFAULTS = { area_m2: 0, planting_date: null, pull_out_date: null } as const;

const STATUS_VALUES: VarietyStatus[] = ["active", "inactive"];
const COLOR_VALUES: VarietyColor[] = ["red", "orange", "yellow", "green"];

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }

  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function parseNonNegativeNumber(value: unknown, fieldName: string): number {
  const parsed = typeof value === "number" ? value : Number(value);

  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${fieldName} must be 0 or greater`);
  }

  return parsed;
}

// A request the client can correct: an unknown or inactive product, or a
// colour that does not fit the product. Answered with 400.
class ProductSelectionError extends Error {}

function validatePayload(input: unknown): VarietyPayload {
  if (!input || typeof input !== "object") {
    throw new Error("Invalid request body");
  }

  const body = input as Record<string, unknown>;
  const name = typeof body.name === "string" ? body.name.trim() : "";

  if (!name) {
    throw new Error("name is required");
  }

  const case_kg = parseNonNegativeNumber(body.case_kg, "case_kg");

  const statusValue =
    typeof body.status === "string" ? body.status.toLowerCase() : "";

  if (!STATUS_VALUES.includes(statusValue as VarietyStatus)) {
    throw new Error("status must be active or inactive");
  }

  return { name, case_kg, status: statusValue as VarietyStatus };
}

function trackingField(input: unknown): TrackingField {
  const body = (input ?? {}) as Record<string, unknown>;
  if (!("track_stages" in body) || body.track_stages === undefined) return {};
  if (typeof body.track_stages !== "boolean") {
    throw new Error("track_stages must be true or false");
  }
  return { track_stages: body.track_stages };
}

/** The legacy fields this request includes (validated); absent keys stay absent. */
function legacyFields(input: unknown): LegacyVarietyFields {
  const body = (input ?? {}) as Record<string, unknown>;
  const fields: LegacyVarietyFields = {};

  if ("area_m2" in body && body.area_m2 !== undefined) {
    fields.area_m2 = parseNonNegativeNumber(body.area_m2, "area_m2");
  }

  for (const key of ["planting_date", "pull_out_date"] as const) {
    if (!(key in body) || body[key] === undefined) continue;
    const value = body[key];
    if (value === null || value === "") {
      fields[key] = null;
    } else if (isValidDate(value)) {
      fields[key] = value;
    } else {
      throw new Error(`${key} must be in YYYY-MM-DD format`);
    }
  }

  return fields;
}

// A variety has a colour exactly when its product tracks colour (migration
// 0149): Bell Peppers need one of the four; Cucumbers store none — never a
// placeholder.
function resolveColor(input: unknown, product: { name: string; tracksColour: boolean }): VarietyColor | null {
  const raw = (input as Record<string, unknown>).color;
  const colorValue = typeof raw === "string" ? raw.trim().toLowerCase() : "";

  if (!product.tracksColour) {
    if (colorValue) {
      throw new ProductSelectionError(`${product.name} varieties have no colour`);
    }
    return null;
  }

  if (!COLOR_VALUES.includes(colorValue as VarietyColor)) {
    throw new ProductSelectionError("color must be red, orange, yellow, or green");
  }
  return colorValue as VarietyColor;
}

async function catalogCapabilities(code: string) {
  const product = (await loadCatalogProducts()).find((p) => p.code === code);
  if (!product) {
    throw new ProductSelectionError("product_code must be an active product enabled for your organization");
  }
  return product;
}


// A variety belongs to a product its organization has enabled and is using
// (migration 0148). A request without product_code — what every client sent
// before products existed — gets the organization's only active product.
async function resolveProductCode(organizationId: string, requested: unknown): Promise<string> {
  const { data, error } = await supabase
    .from("organization_products")
    .select("product_code")
    .eq("organization_id", organizationId)
    .eq("status", "active");

  if (error) {
    throw error;
  }

  const activeCodes = (data ?? []).map((row) => row.product_code as string);

  if (requested !== undefined && requested !== null && requested !== "") {
    const code = typeof requested === "string" ? requested.trim() : "";
    if (!activeCodes.includes(code)) {
      throw new ProductSelectionError("product_code must be an active product enabled for your organization");
    }
    return code;
  }

  if (activeCodes.length !== 1) {
    throw new ProductSelectionError("product_code is required");
  }

  return activeCodes[0];
}

const varietiesRouter = Router();

const canView = requireAnyPermission(["greenhouse_setup:view", "greenhouse_setup:edit"]);
const canEdit = requirePermission("greenhouse_setup:edit");

varietiesRouter.get("/varieties", canView, async (req, res) => {
  const organizationId = req.organizationId;

  const { data, error } = await supabase
    .from("varieties")
    .select("*")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false });

  if (error) {
    return sendSafeError(res, 500, "Failed to load varieties.", "Varieties fetch error:", error);
  }

  return res.json(data ?? []);
});

varietiesRouter.post("/varieties", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  let payload: VarietyPayload;
  let legacy: LegacyVarietyFields;
  let tracking: TrackingField;

  try {
    payload = validatePayload(req.body);
    legacy = legacyFields(req.body);
    tracking = trackingField(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }

  let product_code: string;
  let color: VarietyColor | null;

  try {
    product_code = await resolveProductCode(organizationId, (req.body as Record<string, unknown>).product_code);
    color = resolveColor(req.body, await catalogCapabilities(product_code));
  } catch (error) {
    if (error instanceof ProductSelectionError) {
      return res.status(400).json({ message: error.message });
    }
    return sendSafeError(res, 500, "Failed to create variety.", "Variety product lookup error:", error);
  }

  const { data, error } = await supabase
    .from("varieties")
    .insert({ ...LEGACY_DEFAULTS, ...legacy, ...tracking, ...payload, color, product_code, organization_id: organizationId })
    .select("*")
    .single();

  // The database's product rules (migration 0148) explain themselves.
  if (error?.code === "23514") {
    return res.status(409).json({ message: error.message });
  }

  if (error) {
    return sendSafeError(res, 500, "Failed to create variety.", "Variety insert error:", error);
  }

  return res.status(201).json(data);
});

varietiesRouter.put("/varieties/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;
  let payload: VarietyPayload;
  let legacy: LegacyVarietyFields;
  let tracking: TrackingField;

  try {
    payload = validatePayload(req.body);
    legacy = legacyFields(req.body);
    tracking = trackingField(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request body";
    return res.status(400).json({ message });
  }

  // Without product_code the variety keeps its product. Changing it is
  // refused by the database once the variety has recorded harvests (0149).
  const requestedProduct = (req.body as Record<string, unknown>).product_code;
  let productUpdate: { product_code?: string } = {};
  let color: VarietyColor | null;

  try {
    const { data: existing, error: existingError } = await supabase
      .from("varieties")
      .select("product_code")
      .eq("id", id)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (existingError) throw existingError;
    if (!existing) {
      return res.status(404).json({ message: "Variety not found." });
    }

    let productCode = (existing as { product_code: string }).product_code;
    if (requestedProduct !== undefined && requestedProduct !== null && requestedProduct !== productCode) {
      productCode = await resolveProductCode(organizationId, requestedProduct);
      productUpdate = { product_code: productCode };
    }
    color = resolveColor(req.body, await catalogCapabilities(productCode));
  } catch (error) {
    if (error instanceof ProductSelectionError) {
      return res.status(400).json({ message: error.message });
    }
    return sendSafeError(res, 500, "Failed to update variety.", "Variety product lookup error:", error);
  }

  const { data, error } = await supabase
    .from("varieties")
    .update({ ...legacy, ...tracking, ...payload, color, ...productUpdate, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", organizationId)
    .select("*")
    .single();

  if (error?.code === "23514") {
    return res.status(409).json({ message: error.message });
  }

  if (error) {
    return sendSafeError(res, 500, "Failed to update variety.", "Variety update error:", error);
  }

  return res.json(data);
});

varietiesRouter.delete("/varieties/:id", canEdit, async (req, res) => {
  const organizationId = req.organizationId;
  const { id } = req.params;

  const { error } = await supabase
    .from("varieties")
    .delete()
    .eq("id", id)
    .eq("organization_id", organizationId);

  // Still referenced (plant stage batches from 0168, plantings, harvests…):
  // its history stays, so say how to retire it instead.
  if (error?.code === "23503") {
    return res.status(409).json({
      message: "This variety has recorded history (such as plant stage batches or plantings), so it can't be deleted. Set it to Inactive instead."
    });
  }

  if (error) {
    return sendSafeError(res, 500, "Failed to delete variety.", "Variety delete error:", error);
  }

  return res.status(204).send();
});

export { varietiesRouter };
