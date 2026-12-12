import { supabase } from "../config/supabase";

// The products an organization has enabled from the GrowLink catalog
// (migrations 0148/0149), with the capabilities the app branches on:
//   tracksColour  varieties carry a colour (Bell Peppers) or none (Cucumbers)
//   tracksSizes   every harvest is recorded per yield size (Bell Peppers);
//                 otherwise sizes are optional, from the crop's own size
//                 list (migration 0152), and imports never target it
// One lookup shared by Products, Varieties, Manual Entry and Yield Analytics,
// so they can't disagree about what a product is.
export type OrganizationProduct = {
  code: string;
  name: string;
  tracksColour: boolean;
  tracksSizes: boolean;
  status: "active" | "inactive";
  defaultUnitCode: string;
};

export type CatalogProduct = {
  code: string;
  name: string;
  tracksColour: boolean;
  tracksSizes: boolean;
  defaultUnitCode: string;
};

type CatalogRow = { code: string; name: string; tracks_colour: boolean; tracks_sizes: boolean; default_unit_code: string };

export async function loadCatalogProducts(): Promise<CatalogProduct[]> {
  const { data, error } = await supabase
    .from("catalog_products")
    .select("code, name, tracks_colour, tracks_sizes, default_unit_code");
  if (error) throw error;
  return ((data ?? []) as CatalogRow[])
    .map((row) => ({
      code: row.code,
      name: row.name,
      tracksColour: row.tracks_colour === true,
      tracksSizes: row.tracks_sizes === true,
      defaultUnitCode: row.default_unit_code
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Every product the organization has enabled, active or not, by name. */
export async function loadOrganizationProducts(organizationId: string): Promise<OrganizationProduct[]> {
  const [enabledResult, catalog] = await Promise.all([
    supabase
      .from("organization_products")
      .select("product_code, default_unit_code, status")
      .eq("organization_id", organizationId),
    loadCatalogProducts()
  ]);
  if (enabledResult.error) throw enabledResult.error;

  const catalogByCode = new Map(catalog.map((p) => [p.code, p]));
  return ((enabledResult.data ?? []) as Array<{ product_code: string; default_unit_code: string; status: "active" | "inactive" }>)
    .map((row) => {
      const product = catalogByCode.get(row.product_code);
      return {
        code: row.product_code,
        name: product?.name ?? row.product_code,
        tracksColour: product?.tracksColour ?? false,
        tracksSizes: product?.tracksSizes ?? false,
        status: row.status,
        defaultUnitCode: row.default_unit_code
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The client-facing shape: what a page needs to branch on a product. */
export function productView(product: OrganizationProduct) {
  return {
    code: product.code,
    name: product.name,
    tracksColour: product.tracksColour,
    tracksSizes: product.tracksSizes,
    status: product.status,
    defaultUnitCode: product.defaultUnitCode
  };
}

/** The units a catalog product can be recorded in (catalog_product_units). */
export async function loadSupportedUnitCodes(productCode: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("catalog_product_units")
    .select("unit_code")
    .eq("product_code", productCode);
  if (error) throw error;
  return ((data ?? []) as Array<{ unit_code: string }>).map((row) => row.unit_code);
}

/** "Kilograms (kg)", "Pounds (lb)", "Pieces (pcs)": how a unit is named to users. */
export function unitLabel(code: string): string {
  return code === "kg" ? "Kilograms (kg)" : code === "lb" ? "Pounds (lb)" : code === "pcs" ? "Pieces (pcs)" : code;
}

/** The international pound, exactly (measurement_units 'lb', migration 0167). */
export const KG_PER_LB = 0.45359237;

/**
 * Pounds as the kilograms they are stored as. Rounded to the microgram so a
 * float product (100 × 0.45359237 = 45.359237000000004) stores as the exact
 * decimal; that is far below any scale's resolution.
 */
export function lbToKg(lb: number): number {
  return Math.round(lb * KG_PER_LB * 1e9) / 1e9;
}

// Yield imports (FlowMaster PDF/CSV, CSV templates, the Agent review queue)
// map rows onto yield size buckets, so they can only target varieties of a
// product that tracks sizes. Cucumber imports come later; until then a
// cucumber variety is never matched or accepted as an import target.
// Rows without a product_code (fixtures from before products) pass.
export async function sizedProductVarietiesOnly<T extends { product_code?: string | null }>(rows: T[]): Promise<T[]> {
  if (!rows.some((row) => row.product_code)) return rows;
  const unsized = new Set((await loadCatalogProducts()).filter((p) => !p.tracksSizes).map((p) => p.code));
  return rows.filter((row) => !row.product_code || !unsized.has(row.product_code));
}

/** The product's name when its harvests have no size buckets, else null. */
export async function unsizedProductName(productCode: string | null | undefined): Promise<string | null> {
  if (!productCode) return null;
  const product = (await loadCatalogProducts()).find((p) => p.code === productCode);
  return product && !product.tracksSizes ? product.name : null;
}
