// CSV import for the Product Libraries (A3b-2): the four templates, and how a
// file's rows become products or directory records with row-level messages.
// Pure (no database); routes/productLibraryImports.ts resolves names, finds
// duplicates and stages the result.
//
// Products span rows: rows with the same product_ref are one product. Product
// details (trade name, manufacturer, …) go on one of its rows, or are repeated
// exactly; each row can add one of each repeating item (an alternate name, a
// registration, an active ingredient or organism, a target, a package, a
// supplier). Nothing in a file is ever run or evaluated: a cell that a
// spreadsheet would treat as a formula is refused. Prices are never imported.
import { LIBRARY_OPTIONS, normalizeName } from "./productLibrary";
import { looksLikeFormula, type CsvRow } from "../utils/strictCsv";

export type ImportKind = "chemicals" | "biologicals" | "manufacturers" | "suppliers";
export const IMPORT_KINDS: ImportKind[] = ["chemicals", "biologicals", "manufacturers", "suppliers"];
export const isImportKind = (v: unknown): v is ImportKind => typeof v === "string" && (IMPORT_KINDS as string[]).includes(v);
export const isProductKind = (k: ImportKind) => k === "chemicals" || k === "biologicals";
export const IMPORT_LIMITS = { maxBytes: 2 * 1024 * 1024, maxRows: 2000, maxColumns: 80, maxCellLength: 4000 };

type Option = { value: string; label: string };
type ColType = "text" | "number" | "integer" | "choice" | "list" | "country" | "url" | "email" | "gtin" | "registration";
export type Column = {
  name: string;
  level: "product" | "item" | "record";
  type: ColType;
  description: string;
  required?: boolean;
  max?: number;
  min?: number;
  above?: number;
  range?: [number, number];
  options?: Option[];
};

const O = LIBRARY_OPTIONS;
const col = (name: string, level: Column["level"], type: ColType, description: string, extra: Partial<Column> = {}): Column => ({ name, level, type, description, ...extra });

const productRef = col("product_ref", "product", "text", "Your own label for the product, such as P1. Every row with the same product_ref belongs to one product; use one row per ingredient, package or supplier.", { required: true, max: 100 });
const tradeName = col("trade_name", "product", "text", "The product's trade name, as on its label. Required on one of the product's rows.", { max: 200 });
const manufacturer = col("manufacturer", "product", "text", "The manufacturer's name, exactly as in the Manufacturers directory. Import new manufacturers first; this import never creates them.", { max: 200 });
const description = col("description", "product", "text", "Optional description.", { max: 4000 });
const notes = col("notes", "product", "text", "Optional internal notes.", { max: 4000 });
const altName = col("alternate_name", "item", "text", "Another trade name, or a former name. One per row.", { max: 200 });
const altType = col("alternate_name_type", "item", "choice", "What the alternate name is. Leave empty for an alternate trade name.", { options: O.nameTypes });
const packages: Column[] = [
  col("package_size", "item", "number", "A package size, such as 10. One package per row.", { above: 0 }),
  col("package_unit", "item", "choice", "The package size's unit.", { options: O.sizeUnits }),
  col("package_container", "item", "text", "Container, such as jug, bag or bottle.", { max: 80 }),
  col("package_gtin", "item", "gtin", "GTIN/UPC barcode: 8, 12, 13 or 14 digits.", {}),
  col("package_sku", "item", "text", "Manufacturer's SKU for this package.", { max: 80 })
];
const suppliers = [
  col("supplier", "item", "text", "A supplier's name, exactly as in the Suppliers directory. One per row. This import never creates suppliers, and never takes prices.", { max: 200 }),
  col("supplier_sku", "item", "text", "The supplier's own SKU for the product.", { max: 80 })
];

export const IMPORT_COLUMNS: Record<ImportKind, Column[]> = {
  chemicals: [
    productRef, tradeName, manufacturer,
    col("category", "product", "choice", "What the product is.", { options: O.categories }),
    col("classification", "product", "choice", "Conventional, microbial, biochemical or other.", { options: O.classifications }),
    col("formulation", "product", "text", "Formulation code or name, such as SC or WP.", { max: 80 }),
    description, notes, altName, altType,
    col("registration_number", "item", "registration", "PCP registration number (PMRA), 1 to 6 digits. One per row.", {}),
    col("registrant", "item", "text", "The registrant named for that registration.", { max: 200 }),
    col("registration_status", "item", "choice", "The registration's status.", { options: O.registrationStatuses }),
    col("active_ingredient", "item", "text", "An active ingredient. One per row.", { max: 200 }),
    col("active_strain", "item", "text", "Strain, for microbial actives.", { max: 120 }),
    col("active_concentration", "item", "number", "The active's concentration. Leave empty when unknown; never enter 0 for unknown.", { min: 0 }),
    col("active_concentration_unit", "item", "choice", "The concentration's unit.", { options: O.concentrationUnits }),
    col("resistance_scheme", "item", "choice", "IRAC, FRAC or HRAC, with the group.", { options: O.resistanceSchemes }),
    col("resistance_group", "item", "text", "Resistance group, such as 11 or 4A, with the scheme.", { max: 20 }),
    ...packages, ...suppliers
  ],
  biologicals: [
    productRef, tradeName, manufacturer,
    col("carrier_material", "product", "text", "Carrier, such as vermiculite or bran.", { max: 200 }),
    col("storage_temp_min_c", "product", "number", "Lowest storage temperature, °C.", { range: [-80, 60] }),
    col("storage_temp_max_c", "product", "number", "Highest storage temperature, °C.", { range: [-80, 60] }),
    col("shelf_life_days", "product", "integer", "Shelf life in days.", { min: 0 }),
    col("release_methods", "product", "list", "Release methods, separated by semicolons, such as Sachet; Loose.", {}),
    description, notes, altName, altType,
    col("organism", "item", "text", "An organism's scientific name. One per row.", { max: 200 }),
    col("organism_common_name", "item", "text", "Its common name.", { max: 200 }),
    col("organism_type", "item", "choice", "Insect, mite, nematode or other.", { options: O.organismTypes }),
    col("organism_strain", "item", "text", "Strain.", { max: 120 }),
    col("organism_life_stage", "item", "text", "Life stage supplied, such as adults.", { max: 120 }),
    col("target", "item", "text", "A pest or disease it targets. One per row.", { max: 200 }),
    ...packages,
    col("package_organism", "item", "text", "Which organism the package quantity counts (its scientific name). Can be left empty when the product has one organism.", { max: 200 }),
    col("package_organism_quantity", "item", "number", "How many of that organism the package holds. On a row without a package, it adds to the package on the row above.", { above: 0 }),
    col("package_organism_unit", "item", "choice", "The quantity's unit.", { options: O.contentUnits }),
    ...suppliers
  ],
  manufacturers: [
    col("name", "record", "text", "The manufacturer's name.", { required: true, max: 200 }),
    col("country_code", "record", "country", "Two-letter country code, such as CA.", {}),
    col("website", "record", "url", "Website, starting with https://.", { max: 300 }),
    col("notes", "record", "text", "Optional notes.", { max: 2000 })
  ],
  suppliers: [
    col("name", "record", "text", "The supplier's name.", { required: true, max: 200 }),
    col("country_code", "record", "country", "Two-letter country code, such as CA.", {}),
    col("regions", "record", "list", "Regions served, separated by semicolons, such as ON; BC.", {}),
    col("website", "record", "url", "Website, starting with https://.", { max: 300 }),
    col("contact_email", "record", "email", "Contact email.", { max: 320 }),
    col("contact_phone", "record", "text", "Contact phone.", { max: 40 }),
    col("notes", "record", "text", "Optional notes.", { max: 2000 })
  ]
};

/** The header-only CSV template for a kind. */
export function templateCsv(kind: ImportKind): string {
  return IMPORT_COLUMNS[kind].map((c) => c.name).join(",") + "\r\n";
}

export type Message = { row: number | null; column: string | null; message: string };
export type ParsedProduct = {
  fields: Record<string, unknown>;
  manufacturer: { name: string; row: number } | null;
  names: { name: string; nameType: string; row: number }[];
  registrations: { registrationNumber: string; registrant: string | null; registrationStatus: string | null; row: number }[];
  actives: { ingredientName: string; strain: string | null; concentrationValue: number | null; concentrationUnit: string | null; resistanceScheme: string | null; resistanceGroup: string | null; row: number }[];
  organisms: { key: string; scientificName: string; commonName: string | null; organismType: string | null; strain: string | null; lifeStage: string | null; row: number }[];
  targets: { targetName: string; row: number }[];
  packages: { sizeValue: number | null; sizeUnit: string | null; containerType: string | null; gtin: string | null; manufacturerSku: string | null; row: number;
              contents: { organism: string | null; quantity: number | null; unit: string | null; row: number }[] }[];
  suppliers: { name: string; supplierSku: string | null; row: number }[];
};
export type ParsedGroup = {
  key: string;
  rows: number[];
  name: string | null;
  messages: Message[];
  product?: ParsedProduct;
  record?: Record<string, unknown>;
};
export type ParsedFile = { kind: ImportKind; rowCount: number; groups: ParsedGroup[] };

export class FileProblem extends Error {}

// Digits, spaces, + - . and brackets only (a phone number such as +1 555 0100):
// a spreadsheet can't reference or call anything from it.
const ARITHMETIC_ONLY = /^[+-][\d\s().+-]*$/;
const PRICE_HEADER = /(price|cost|currency|discount|amount|msrp|invoice|paid)/i;
const normalizeHeader = (h: string) => h.trim().toLowerCase().replace(/[\s-]+/g, "_");
const optionKey = (s: string) => s.trim().toLowerCase().replace(/[\s_]+/g, " ");

/** A cell's value, or a message. Empty cells are null: unknown stays unknown. */
export function readCell(column: Column, raw: string): { value: unknown } | { error: string } {
  const v = raw.trim();
  if (v === "") return { value: null };
  const numeric = column.type === "number" || column.type === "integer";
  if (looksLikeFormula(v) && !(numeric && /^-\d+(\.\d+)?$/.test(v)) && !(!numeric && ARITHMETIC_ONLY.test(v))) {
    return { error: "Starts with =, +, - or @, which spreadsheets run as a formula. Remove that character." };
  }
  if (looksLikeFormula(raw) && raw !== v) {
    return { error: "Starts with a tab or line break. Remove it." };
  }
  switch (column.type) {
    case "text":
      if (column.max && v.length > column.max) return { error: `Too long (at most ${column.max} characters).` };
      return { value: v };
    case "number":
    case "integer": {
      if (!/^-?\d+(\.\d+)?$/.test(v)) return { error: "Enter a number using digits and a decimal point only (no commas, units or spaces), or leave it empty." };
      const n = Number(v);
      if (column.type === "integer" && !Number.isInteger(n)) return { error: "Enter a whole number." };
      if (column.min !== undefined && n < column.min) return { error: `Can't be below ${column.min}.` };
      if (column.above !== undefined && n <= column.above) return { error: `Must be above ${column.above}. Leave it empty when unknown.` };
      if (column.range && (n < column.range[0] || n > column.range[1])) return { error: `Must be between ${column.range[0]} and ${column.range[1]}.` };
      return { value: n };
    }
    case "choice": {
      const k = optionKey(v);
      const hit = (column.options ?? []).find((o) => optionKey(o.value) === k || optionKey(o.label) === k);
      if (!hit) return { error: `Use one of: ${(column.options ?? []).map((o) => o.label).join(", ")}.` };
      return { value: hit.value };
    }
    case "list": {
      const items = v.split(";").map((x) => x.trim()).filter(Boolean);
      if (items.length > 50) return { error: "At most 50 entries." };
      if (items.some((x) => x.length > 200)) return { error: "Each entry can have at most 200 characters." };
      if (items.some((x) => looksLikeFormula(x))) return { error: "An entry starts with =, +, - or @, which spreadsheets run as a formula." };
      return { value: items };
    }
    case "country":
      if (!/^[A-Za-z]{2}$/.test(v)) return { error: "Use a two-letter country code, such as CA." };
      return { value: v.toUpperCase() };
    case "url":
      if (!/^https?:\/\/[^\s]+$/i.test(v)) return { error: "Must be a web address starting with https://." };
      if (column.max && v.length > column.max) return { error: `Too long (at most ${column.max} characters).` };
      return { value: v };
    case "email":
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) || v.length > 320) return { error: "Isn't a valid email address." };
      return { value: v };
    case "gtin": {
      const digits = v.replace(/\s/g, "");
      if (!/^(\d{8}|\d{12,14})$/.test(digits)) return { error: "A GTIN/UPC has 8, 12, 13 or 14 digits. Format the column as text so leading zeros stay." };
      return { value: digits };
    }
    case "registration": {
      const auth = O.authorities[0];
      if (!new RegExp(auth.numberPattern).test(v)) return { error: `${auth.numberLabel} must be 1 to 6 digits.` };
      return { value: v };
    }
  }
}

/**
 * The file's rows as products (rows grouped by product_ref) or directory
 * records (one per row), each with its messages. Problems with the file as a
 * whole (headers) throw FileProblem.
 */
export function parseImport(kind: ImportKind, rows: CsvRow[]): ParsedFile {
  const columns = IMPORT_COLUMNS[kind];
  const byName = new Map(columns.map((c) => [c.name, c]));
  const [header, ...data] = rows;
  if (header.cells.length === 1 && header.cells[0].includes(";")) {
    throw new FileProblem("The columns are separated by semicolons. Save the file as \"CSV UTF-8 (comma delimited)\".");
  }
  const headers = header.cells.map(normalizeHeader);
  const priced = header.cells.filter((h, i) => PRICE_HEADER.test(headers[i]));
  if (priced.length) {
    throw new FileProblem(`Prices aren't imported into the global library; they stay private to each organization. Remove these columns: ${priced.join(", ")}.`);
  }
  const unknown = header.cells.filter((h, i) => headers[i] !== "" && !byName.has(headers[i]));
  if (unknown.length) {
    throw new FileProblem(`Unknown columns: ${unknown.join(", ")}. Download the ${kind} template for the column names.`);
  }
  const seen = new Set<string>();
  for (const h of headers) {
    if (h === "") continue;
    if (seen.has(h)) throw new FileProblem(`The column ${h} appears twice.`);
    seen.add(h);
  }
  const missing = columns.filter((c) => c.required && !seen.has(c.name)).map((c) => c.name);
  if (missing.length) throw new FileProblem(`Missing required columns: ${missing.join(", ")}.`);
  if (data.length === 0) throw new FileProblem("The file has a header but no rows.");

  // A file with a cell a spreadsheet would run as a formula is refused as a
  // whole, so a kept original never carries one (a plain negative number in
  // a number column is fine).
  const formulas: string[] = [];
  for (const r of data) {
    r.cells.forEach((cell, i) => {
      const column = byName.get(headers[i] ?? "");
      const numeric = column?.type === "number" || column?.type === "integer";
      const v = cell.trim();
      const risky = (looksLikeFormula(v) && !ARITHMETIC_ONLY.test(v)) || (/^[\t\r]/.test(cell) && v !== "");
      if (risky && !(numeric && /^-\d+(\.\d+)?$/.test(v))) formulas.push(`row ${r.row}${headers[i] ? ` (${headers[i]})` : ""}`);
    });
  }
  if (formulas.length) {
    const shown = formulas.slice(0, 5).join(", ") + (formulas.length > 5 ? ` and ${formulas.length - 5} more` : "");
    throw new FileProblem(`Some cells start with =, +, - or @, which spreadsheets run as formulas: ${shown}. Remove those characters and upload the file again.`);
  }

  // Each row's values, with its cell messages.
  const parsedRows = data.map((r) => {
    const values: Record<string, unknown> = {};
    const messages: Message[] = [];
    r.cells.forEach((cell, i) => {
      const name = headers[i];
      if (name === undefined || name === "") {
        if (cell.trim() !== "") messages.push({ row: r.row, column: null, message: "This row has a value in a column without a header." });
        return;
      }
      const result = readCell(byName.get(name)!, cell);
      if ("error" in result) messages.push({ row: r.row, column: name, message: result.error });
      else values[name] = result.value;
    });
    return { row: r.row, values, messages };
  });

  if (!isProductKind(kind)) {
    return {
      kind,
      rowCount: data.length,
      groups: parsedRows.map((r) => {
        const messages = [...r.messages];
        const name = (r.values.name as string | null) ?? null;
        if (!name && !messages.some((m) => m.column === "name")) messages.push({ row: r.row, column: "name", message: "Enter a name." });
        const record: Record<string, unknown> = {};
        for (const c of columns) record[c.name] = r.values[c.name] ?? (c.type === "list" ? [] : null);
        return { key: `row ${r.row}`, rows: [r.row], name, messages, record };
      })
    };
  }

  // Group product rows by product_ref (case-insensitive), in file order.
  const groups = new Map<string, typeof parsedRows>();
  const order: string[] = [];
  for (const r of parsedRows) {
    const ref = typeof r.values.product_ref === "string" ? r.values.product_ref : null;
    const k = ref ? `ref:${ref.toLowerCase()}` : `row-${r.row}`;
    if (!groups.has(k)) {
      groups.set(k, []);
      order.push(k);
    }
    groups.get(k)!.push(r);
  }
  const productColumns = columns.filter((c) => c.level === "product" && c.name !== "product_ref");
  const usedKeys = new Set<string>();
  const uniqueKey = (wanted: string) => {
    let key = wanted.slice(0, 90);
    for (let i = 2; usedKeys.has(key.toLowerCase()); i++) key = `${wanted.slice(0, 90)} #${i}`;
    usedKeys.add(key.toLowerCase());
    return key;
  };

  return {
    kind,
    rowCount: data.length,
    groups: order.map((k) => {
      const members = groups.get(k)!;
      const messages: Message[] = members.flatMap((m) => m.messages);
      const first = members[0];
      const ref = typeof first.values.product_ref === "string" ? first.values.product_ref : null;
      if (!ref && !messages.some((m) => m.column === "product_ref")) {
        messages.push({ row: first.row, column: "product_ref", message: "Give each row a product_ref; rows with the same product_ref are one product." });
      }

      // Product details: on one row, or repeated exactly.
      const fields: Record<string, unknown> = {};
      const from: Record<string, number> = {};
      for (const c of productColumns) {
        for (const m of members) {
          const v = m.values[c.name];
          if (v === null || v === undefined || (Array.isArray(v) && v.length === 0)) continue;
          if (fields[c.name] === undefined) {
            fields[c.name] = v;
            from[c.name] = m.row;
          } else if (JSON.stringify(fields[c.name]) !== JSON.stringify(v)) {
            messages.push({ row: m.row, column: c.name, message: `Differs from row ${from[c.name]}. Put a product's details on one row, or repeat them exactly.` });
          }
        }
      }
      if (!fields.trade_name && !messages.some((m) => m.column === "trade_name")) {
        messages.push({ row: first.row, column: "trade_name", message: "Enter the product's trade name." });
      }

      const product: ParsedProduct = {
        fields,
        manufacturer: fields.manufacturer ? { name: fields.manufacturer as string, row: from.manufacturer } : null,
        names: [], registrations: [], actives: [], organisms: [], targets: [], packages: [], suppliers: []
      };
      const needs = (row: number, has: boolean, others: string[], what: string, values: Record<string, unknown>) => {
        if (has) return;
        const stray = others.filter((o) => values[o] !== null && values[o] !== undefined);
        for (const s of stray) messages.push({ row, column: s, message: `Has a value but no ${what} on this row.` });
      };
      for (const m of members) {
        const v = m.values;
        const s = (n: string) => (v[n] as string | null | undefined) ?? null;
        const n = (x: string) => (v[x] as number | null | undefined) ?? null;
        needs(m.row, !!s("alternate_name"), ["alternate_name_type"], "alternate_name", v);
        if (s("alternate_name")) product.names.push({ name: s("alternate_name")!, nameType: s("alternate_name_type") ?? "alternate_trade_name", row: m.row });
        needs(m.row, !!s("supplier"), ["supplier_sku"], "supplier", v);
        if (s("supplier")) product.suppliers.push({ name: s("supplier")!, supplierSku: s("supplier_sku"), row: m.row });
        const hasPackage = ["package_size", "package_unit", "package_container", "package_gtin", "package_sku"].some((x) => v[x] !== null && v[x] !== undefined);
        if (hasPackage) {
          if ((n("package_size") === null) !== (s("package_unit") === null)) {
            messages.push({ row: m.row, column: n("package_size") === null ? "package_size" : "package_unit", message: "Enter both the package size and its unit, or neither." });
          }
          product.packages.push({ sizeValue: n("package_size"), sizeUnit: s("package_unit"), containerType: s("package_container"), gtin: s("package_gtin"), manufacturerSku: s("package_sku"), row: m.row, contents: [] });
        }
        if (kind === "chemicals") {
          needs(m.row, !!s("registration_number"), ["registrant", "registration_status"], "registration_number", v);
          if (s("registration_number")) product.registrations.push({ registrationNumber: s("registration_number")!, registrant: s("registrant"), registrationStatus: s("registration_status"), row: m.row });
          needs(m.row, !!s("active_ingredient"), ["active_strain", "active_concentration", "active_concentration_unit", "resistance_scheme", "resistance_group"], "active_ingredient", v);
          if (s("active_ingredient")) {
            if ((s("resistance_scheme") === null) !== (s("resistance_group") === null)) {
              messages.push({ row: m.row, column: s("resistance_scheme") === null ? "resistance_scheme" : "resistance_group", message: "Give both the resistance scheme (IRAC/FRAC/HRAC) and the group, or neither." });
            }
            if (n("active_concentration") !== null && s("active_concentration_unit") === null) {
              messages.push({ row: m.row, column: "active_concentration_unit", message: "Give the concentration's unit." });
            }
            product.actives.push({ ingredientName: s("active_ingredient")!, strain: s("active_strain"), concentrationValue: n("active_concentration"), concentrationUnit: s("active_concentration_unit"), resistanceScheme: s("resistance_scheme"), resistanceGroup: s("resistance_group"), row: m.row });
          }
        } else {
          needs(m.row, !!s("organism"), ["organism_common_name", "organism_type", "organism_strain", "organism_life_stage"], "organism", v);
          if (s("organism")) product.organisms.push({ key: `o${product.organisms.length + 1}`, scientificName: s("organism")!, commonName: s("organism_common_name"), organismType: s("organism_type"), strain: s("organism_strain"), lifeStage: s("organism_life_stage"), row: m.row });
          if (s("target")) product.targets.push({ targetName: s("target")!, row: m.row });
          const hasContent = n("package_organism_quantity") !== null || s("package_organism") !== null || s("package_organism_unit") !== null;
          if (hasContent) {
            const pkg = product.packages[product.packages.length - 1];
            if (!pkg) {
              messages.push({ row: m.row, column: "package_organism_quantity", message: "Organism quantities belong to a package: add the package on this row or a row above." });
            } else {
              if (n("package_organism_quantity") !== null && s("package_organism_unit") === null) {
                messages.push({ row: m.row, column: "package_organism_unit", message: "Give the quantity's unit." });
              }
              pkg.contents.push({ organism: s("package_organism"), quantity: n("package_organism_quantity"), unit: s("package_organism_unit"), row: m.row });
            }
          }
        }
      }

      // The same item twice in one product is a mistake, not a merge.
      const twice = <T>(items: T[], keyOf: (x: T) => string, rowOf: (x: T) => number, column: string, what: string) => {
        const firstRow = new Map<string, number>();
        for (const it of items) {
          const key = keyOf(it);
          if (firstRow.has(key)) messages.push({ row: rowOf(it), column, message: `The same ${what} is already on row ${firstRow.get(key)}.` });
          else firstRow.set(key, rowOf(it));
        }
      };
      twice(product.names, (x) => normalizeName(x.name), (x) => x.row, "alternate_name", "alternate name");
      twice(product.registrations, (x) => x.registrationNumber.replace(/^0+/, ""), (x) => x.row, "registration_number", "registration");
      twice(product.actives, (x) => `${normalizeName(x.ingredientName)}|${x.strain ?? ""}`, (x) => x.row, "active_ingredient", "active ingredient");
      twice(product.organisms, (x) => `${normalizeName(x.scientificName)}|${x.strain ?? ""}`, (x) => x.row, "organism", "organism");
      twice(product.targets, (x) => normalizeName(x.targetName), (x) => x.row, "target", "target");
      twice(product.suppliers, (x) => normalizeName(x.name), (x) => x.row, "supplier", "supplier");
      twice(product.packages.filter((p) => p.gtin), (x) => x.gtin!, (x) => x.row, "package_gtin", "GTIN");
      const tn = fields.trade_name ? normalizeName(fields.trade_name as string) : "";
      for (const a of product.names) {
        if (tn && normalizeName(a.name) === tn) messages.push({ row: a.row, column: "alternate_name", message: "Is the same as the trade name." });
      }

      return { key: uniqueKey(ref ?? `row ${first.row}`), rows: members.map((m) => m.row), name: (fields.trade_name as string) ?? null, messages, product };
    })
  };
}
