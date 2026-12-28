// A strict CSV reader for uploads (RFC 4180: commas, double-quoted fields,
// "" for a quote inside quotes, CRLF or LF line ends). It never guesses: a
// file that isn't plain UTF-8 text, or whose quoting is broken, is refused
// with a message a person can act on. No dependency; nothing is evaluated.

export class CsvError extends Error {}

export type CsvLimits = { maxBytes: number; maxRows: number; maxColumns: number; maxCellLength: number };

export type CsvRow = { row: number; cells: string[] };

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const OLE = [0xd0, 0xcf, 0x11, 0xe0];

/**
 * The records of a CSV file. Row numbers are as a spreadsheet shows them
 * (the header is row 1), so messages can point at them. Rows whose cells are
 * all empty are skipped.
 */
export function readCsv(bytes: Buffer, limits: CsvLimits): CsvRow[] {
  if (bytes.length === 0) throw new CsvError("The file is empty.");
  if (bytes.length > limits.maxBytes) throw new CsvError(`The file is too large (at most ${Math.round(limits.maxBytes / 1024 / 1024)} MB).`);
  const starts = (sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(ZIP) || starts(OLE)) {
    throw new CsvError("This is a spreadsheet file, not a CSV. In your spreadsheet app, save it as \"CSV UTF-8 (comma delimited)\".");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new CsvError("The file isn't UTF-8 text. Save it as \"CSV UTF-8 (comma delimited)\".");
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
    throw new CsvError("The file contains control characters, so it isn't a plain CSV file.");
  }

  const out: CsvRow[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let wasQuoted = false;
  let record = 1;
  let i = 0;
  const pushCell = () => {
    if (cell.length > limits.maxCellLength) throw new CsvError(`Row ${record}: a cell is longer than ${limits.maxCellLength} characters.`);
    cells.push(cell);
    if (cells.length > limits.maxColumns) throw new CsvError(`Row ${record} has more than ${limits.maxColumns} columns.`);
    cell = "";
    wasQuoted = false;
  };
  const pushRow = () => {
    pushCell();
    if (cells.some((c) => c.trim() !== "")) {
      out.push({ row: record, cells });
      if (out.length > limits.maxRows + 1) throw new CsvError(`The file has more than ${limits.maxRows} rows. Split it into smaller files.`);
    }
    cells = [];
    record++;
  };

  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        const next = text[i];
        if (next !== undefined && next !== "," && next !== "\n" && next !== "\r") {
          throw new CsvError(`Row ${record}: text follows a closing quote. Put the whole cell in quotes, and double any quote inside it ("").`);
        }
        continue;
      }
      cell += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      if (cell !== "" || wasQuoted) throw new CsvError(`Row ${record}: a quote appears inside a cell that doesn't start with one. Put the whole cell in quotes, and double any quote inside it ("").`);
      quoted = true;
      wasQuoted = true;
      i++;
      continue;
    }
    if (ch === ",") {
      pushCell();
      i++;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      pushRow();
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    cell += ch;
    i++;
  }
  if (quoted) throw new CsvError(`Row ${record}: a quoted cell is never closed.`);
  if (cell !== "" || cells.length > 0 || wasQuoted) pushRow();
  if (out.length === 0) throw new CsvError("The file is empty.");
  return out;
}

/**
 * True when a cell would be read as a formula by a spreadsheet (CSV/formula
 * injection): it starts with =, +, - or @, or with a tab or carriage return.
 * Plain negative numbers are the caller's to allow.
 */
export function looksLikeFormula(value: string): boolean {
  return /^[=+\-@\t\r]/.test(value);
}
