// Strict CSV reading and the import templates' cell rules (A3b-2).
// Run: node --require tsx/cjs --test src/utils/__tests__/strictCsv.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { CsvError, looksLikeFormula, readCsv } from "../strictCsv";
import { FileProblem, IMPORT_COLUMNS, IMPORT_LIMITS, parseImport, readCell, templateCsv } from "../../config/libraryImport";

const read = (s: string | Buffer) => readCsv(Buffer.isBuffer(s) ? s : Buffer.from(s, "utf8"), IMPORT_LIMITS);

test("reads quoted cells, doubled quotes, commas and line breaks inside quotes, CRLF and a BOM", () => {
  const rows = read('\ufeffa,b,c\r\n"x, y","say ""hi""","two\nlines"\r\n,,\r\nlast,,\n');
  assert.deepEqual(rows, [
    { row: 1, cells: ["a", "b", "c"] },
    { row: 2, cells: ["x, y", 'say "hi"', "two\nlines"] },
    { row: 4, cells: ["last", "", ""] }
  ]);
});

test("refuses files that aren't plain UTF-8 CSV text, with a message a person can act on", () => {
  assert.throws(() => read(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2])), (e: Error) => e instanceof CsvError && /spreadsheet file/.test(e.message));
  assert.throws(() => read(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1])), /spreadsheet file/);
  assert.throws(() => read(Buffer.from([0x61, 0x2c, 0xe9, 0x0a])), /isn't UTF-8/);
  assert.throws(() => read("a,b\n1,\u0000\n"), /control characters/);
  assert.throws(() => read(""), /empty/);
  assert.throws(() => read('a,b\n"open,1\n'), /never closed/);
  assert.throws(() => read('a,b\n"x"y,1\n'), /closing quote/);
  assert.throws(() => read('a,b\nx"y,1\n'), /quote appears inside/);
  assert.throws(() => readCsv(Buffer.alloc(10, 0x61), { ...IMPORT_LIMITS, maxBytes: 5 }), /too large/);
  assert.throws(() => readCsv(Buffer.from("a\n1\n2\n3\n"), { ...IMPORT_LIMITS, maxRows: 2 }), /more than 2 rows/);
  assert.throws(() => readCsv(Buffer.from("a,b,c\n"), { ...IMPORT_LIMITS, maxColumns: 2 }), /more than 2 columns/);
});

test("formula-like cells are refused; plain negative numbers are allowed only in number columns", () => {
  for (const v of ["=1+1", "+1", "-1", "@SUM(A1)", "\t=1", "=HYPERLINK(\"https://example.test\")"]) assert.equal(looksLikeFormula(v), true, v);
  const text = IMPORT_COLUMNS.manufacturers.find((c) => c.name === "notes")!;
  const temp = IMPORT_COLUMNS.biologicals.find((c) => c.name === "storage_temp_min_c")!;
  assert.match((readCell(text, "=cmd|' /C calc'!A0") as { error: string }).error, /formula/);
  assert.match((readCell(text, "  @evil") as { error: string }).error, /formula/);
  assert.match((readCell(text, "-dash") as { error: string }).error, /formula/);
  assert.deepEqual(readCell(temp, "-5"), { value: -5 });
  assert.match((readCell(temp, "-5+1") as { error: string }).error, /formula/);
});

test("cells: unknown stays null, numbers are strict, choices accept the value or its label", () => {
  const c = (kind: keyof typeof IMPORT_COLUMNS, name: string) => IMPORT_COLUMNS[kind].find((x) => x.name === name)!;
  assert.deepEqual(readCell(c("chemicals", "active_concentration"), "  "), { value: null });
  assert.deepEqual(readCell(c("chemicals", "active_concentration"), "250"), { value: 250 });
  assert.ok("error" in readCell(c("chemicals", "active_concentration"), "1,000"));
  assert.ok("error" in readCell(c("chemicals", "active_concentration"), "250 g/L"));
  assert.ok("error" in readCell(c("chemicals", "package_size"), "0"));
  assert.deepEqual(readCell(c("chemicals", "category"), "Acaricide (miticide)"), { value: "acaricide" });
  assert.deepEqual(readCell(c("chemicals", "category"), "plant growth regulator"), { value: "plant_growth_regulator" });
  assert.ok("error" in readCell(c("chemicals", "category"), "Pesticide"));
  assert.deepEqual(readCell(c("chemicals", "package_gtin"), "0 12345 67890 5"), { value: "012345678905" });
  assert.ok("error" in readCell(c("chemicals", "package_gtin"), "1.23457E+11"));
  assert.ok("error" in readCell(c("chemicals", "registration_number"), "PCP 1234567"));
  assert.deepEqual(readCell(c("suppliers", "regions"), "ON; BC ;"), { value: ["ON", "BC"] });
  assert.deepEqual(readCell(c("suppliers", "country_code"), "ca"), { value: "CA" });
  assert.ok("error" in readCell(c("suppliers", "website"), "javascript:alert(1)"));
});

test("headers: prices, unknown, duplicate, missing and semicolon-separated columns are refused for the whole file", () => {
  const parse = (kind: "chemicals" | "suppliers", s: string) => parseImport(kind, read(s));
  assert.throws(() => parse("chemicals", "product_ref,trade_name,unit_price\nP1,X,10\n"), (e: Error) => e instanceof FileProblem && /Prices aren't imported/.test(e.message));
  assert.throws(() => parse("suppliers", "name,Cost per case\nA,1\n"), /Prices aren't imported/);
  assert.throws(() => parse("chemicals", "product_ref,trade_name,colour\nP1,X,red\n"), /Unknown columns: colour/);
  assert.throws(() => parse("chemicals", "product_ref,trade_name,Trade Name\nP1,X,X\n"), /appears twice/);
  assert.throws(() => parse("chemicals", "trade_name\nX\n"), /Missing required columns: product_ref/);
  assert.throws(() => parse("suppliers", "name;country_code\nA;CA\n"), /semicolons/);
  assert.throws(() => parse("suppliers", "name\n"), /no rows/);
});

test("templates are the header row only: no example products", () => {
  for (const kind of ["chemicals", "biologicals", "manufacturers", "suppliers"] as const) {
    const t = templateCsv(kind);
    assert.equal(t.split("\r\n").filter(Boolean).length, 1);
    assert.doesNotMatch(t, /price|cost|currency/i);
    assert.deepEqual(parseImport(kind, read(t + (kind === "chemicals" || kind === "biologicals" ? "P1,Name\n" : "Name\n"))).rowCount, 1);
  }
});

test("rows with the same product_ref are one product, each row adding its items", () => {
  const file = [
    "product_ref,trade_name,manufacturer,category,active_ingredient,active_concentration,active_concentration_unit,package_size,package_unit,supplier,alternate_name",
    "P1,Northwind 50,Alderbrook Agro,Fungicide,examplestrobin,250,g/L,1,L,Harbour Supply,Northwind Fifty",
    "p1,,,,secondazole,100,g/L,10,L,Lakeside Inputs,",
    "P1,Northwind 50,,,,,,,,,",
    "P2,Other,,,,,,,,,",
    "P2,Different,,,,,,,,,"
  ].join("\n");
  const parsed = parseImport("chemicals", read(file));
  assert.equal(parsed.groups.length, 2);
  const [p1, p2] = parsed.groups;
  assert.deepEqual(p1.rows, [2, 3, 4]);
  assert.deepEqual(p1.messages, []);
  assert.equal(p1.product!.actives.length, 2);
  assert.equal(p1.product!.packages.length, 2);
  assert.equal(p1.product!.suppliers.length, 2);
  assert.equal(p1.product!.names.length, 1);
  assert.equal(p1.product!.fields.category, "fungicide");
  assert.deepEqual(p2.messages.map((m) => [m.row, m.column]), [[6, "trade_name"]]);
  assert.match(p2.messages[0].message, /Differs from row 5/);
});

test("row-level mistakes name their row and column", () => {
  const file = [
    "product_ref,trade_name,active_ingredient,resistance_scheme,resistance_group,active_concentration,package_size,package_unit,supplier_sku,registration_number",
    "P1,Name A,,FRAC,,,5,,SKU1,123",
    ",Name B,,,,,,,,",
    "P3,Name C,thing,FRAC,,12,,,,123",
    "P3,,thing,,,,,,,0123"
  ].join("\n");
  const g = parseImport("chemicals", read(file)).groups;
  const where = (i: number) => g[i].messages.map((m) => `${m.row}:${m.column}`).sort();
  assert.deepEqual(where(0), ["2:package_unit", "2:resistance_scheme", "2:supplier_sku"]);
  assert.deepEqual(where(1), ["3:product_ref"]);
  assert.deepEqual(where(2), ["4:active_concentration_unit", "4:resistance_group", "5:active_ingredient", "5:registration_number"]);
});
