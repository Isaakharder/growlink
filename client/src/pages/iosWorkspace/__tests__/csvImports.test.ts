import { describe, expect, it } from "vitest";
import { canImportPreview, checkCsvFile, errorMessageFor, formatPackDates, MAX_CSV_BYTES, summarizePreview, type CsvGroup } from "../csvImports";

const response = (status: number, body: unknown) => ({ status, json: async () => body }) as Response;
const group = (packedDate: string | null, kg: number, lotNumber: string | null = null): CsvGroup => ({
  groupKey: `${packedDate}-${lotNumber}`,
  varietyRaw: "Roma",
  packedDate,
  isoYear: 2026,
  isoWeek: 41,
  lotNumber,
  reconciliation: { recognizedSizeKg: kg, ignoredKg: 0 },
  rows: [{ action: "included" }, { action: "unresolved" }]
});

describe("formatPackDates", () => {
  it("formats one day, a range, and a range across years", () => {
    expect(formatPackDates("2026-10-05", "2026-10-05")).toBe("Oct 5, 2026");
    expect(formatPackDates("2026-10-05", "2026-10-06")).toBe("Oct 5 – Oct 6, 2026");
    expect(formatPackDates("2026-12-31", "2027-01-01")).toBe("Dec 31, 2026 – Jan 1, 2027");
    expect(formatPackDates(null, null)).toBe("Not recorded");
  });
});

describe("summarizePreview", () => {
  it("adds up the server's groups and orders their pack dates", () => {
    const s = summarizePreview({ groups: [group("2026-10-06", 1.25, "B"), group("2026-10-05", 2.5, "A"), group(null, 1)], validationIssues: [], canImport: true });
    expect(s).toMatchObject({ rowCount: 6, includedRows: 3, unresolvedRows: 3, mappedKg: 4.75, firstPackDate: "2026-10-05", lastPackDate: "2026-10-06", groupCount: 3, lots: ["B", "A"] });
  });
});

describe("canImportPreview", () => {
  it("needs the server's canImport, no issues, and at least one group", () => {
    expect(canImportPreview({ groups: [group("2026-10-05", 1)], validationIssues: [], canImport: true })).toBe(true);
    expect(canImportPreview({ groups: [], validationIssues: [], canImport: true })).toBe(false);
    expect(canImportPreview({ groups: [group("2026-10-05", 1)], validationIssues: [], canImport: false })).toBe(false);
    expect(canImportPreview({ groups: [group("2026-10-05", 1)], validationIssues: [{ code: "x", message: "x" }], canImport: true })).toBe(false);
  });
});

describe("errorMessageFor", () => {
  it("passes through the server's user-facing messages, and replaces everything else", async () => {
    expect(await errorMessageFor(response(409, { message: "Already imported." }), "fallback")).toBe("Already imported.");
    expect(await errorMessageFor(response(429, { message: "Too many requests for this operation. Please wait before retrying." }), "fallback")).toMatch(/Too many/);
    expect(await errorMessageFor(response(500, { message: "relation does not exist" }), "fallback")).toBe("fallback");
    expect(await errorMessageFor(response(400, null), "fallback")).toBe("fallback");
    expect(await errorMessageFor(response(403, { message: "Forbidden" }), "fallback")).toMatch(/permission/);
  });
});

describe("checkCsvFile", () => {
  it("accepts a CSV and refuses other types, empty files and files over the server's limit", () => {
    expect(checkCsvFile(new File(["a"], "x.CSV"))).toBeNull();
    expect(checkCsvFile(new File(["a"], "x.xlsx"))).toMatch(/\.csv/);
    expect(checkCsvFile(new File([], "x.csv"))).toMatch(/empty/);
    const big = new File(["a"], "x.csv");
    Object.defineProperty(big, "size", { value: MAX_CSV_BYTES + 1 });
    expect(checkCsvFile(big)).toMatch(/too large/);
  });
});
