import Papa from "papaparse";
import type { CellValue, Column, Designation, Sheet } from "../model/types";
import { newColumn, uid } from "../model/defaults";

export interface TextImportOptions {
  delimiter: "auto" | "," | "\t" | ";" | " " | "|";
  /** 1-based header row index, 0 = no header row */
  headerRow: number;
  /** 1-based row that contains units, 0 = none */
  unitsRow: number;
  /** 1-based first data row */
  firstDataRow: number;
  decimalComma: boolean;
  skipEmptyLines: boolean;
}

export const defaultTextImportOptions: TextImportOptions = {
  delimiter: "auto",
  headerRow: 1,
  unitsRow: 0,
  firstDataRow: 2,
  decimalComma: false,
  skipEmptyLines: true,
};

export interface ParsedTable {
  rows: string[][];
  delimiter: string;
  /** rows (0-based) that a blank line stood above; the blank lines themselves are not in `rows` */
  breaks: number[];
  /** rows (0-based) whose extra fields were joined back into the last column (a delimiter inside a comment) */
  joined?: number[];
}

/**
 * A comment line before the table: starts with `#` or `%` ("# measured 2026-12-01", "% x y"). A `#` directly
 * followed by a delimiter is a column called "#" ("#,value"), not a comment.
 */
const COMMENT_LINE = /^\s*[#%](?![,;\t|])/;

/** The text without the comment lines (and blank lines) before the first line of the table. */
export function stripLeadingComments(text: string): string {
  const lines = text.split(/\r?\n/);
  let k = 0;
  while (k < lines.length && (lines[k].trim() === "" || COMMENT_LINE.test(lines[k]))) k++;
  return k === 0 ? text : lines.slice(k).join("\n");
}

/** The comment lines before the table, without the blank ones. */
const leadingComments = (text: string): string[] => {
  const out: string[] = [];
  for (const l of text.split(/\r\n?|\n/)) {
    if (l.trim() === "") continue;
    if (!COMMENT_LINE.test(l)) break;
    out.push(l.trim());
  }
  return out;
};

/**
 * Names written as a comment right above the numbers, as NumPy's savetxt does ("# time,signal"): the last comment
 * line when it has as many cells as the first row of the table and that row holds numbers. A lone "%" may belong to
 * the first name ("% acetonitrile"), so it is kept unless other comment lines start with it too.
 */
function headerInComment(comments: string[], first: string[] | undefined, split: (line: string) => string[]): string[] | null {
  const last = comments[comments.length - 1];
  if (!last || !first || first.length < 2 || !mostlyNumeric(first)) return null;
  const keep = last.startsWith("%") && comments.filter((c) => c.startsWith("%")).length === 1 && !first.some((_, k) => k > 0 && /^\s*%/.test(split(last)[k] ?? ""));
  const cells = split(keep ? last : last.replace(/^[#%]+\s*/, "")).map((c) => c.trim());
  return cells.length === first.length && cells.every((c) => c !== "") && numericCount(cells) === 0 ? cells : null;
}

export function parseDelimited(text: string, delimiter: TextImportOptions["delimiter"]): ParsedTable {
  const whole = text.replace(/^\uFEFF/, "");
  const clean = stripLeadingComments(whole);
  // the delimiter is guessed without the blank lines, which would mislead it; the table is read with them, to know where they stood
  const used = delimiter === "auto" ? Papa.parse<string[]>(clean, { delimiter: "", delimitersToGuess: [",", "\t", ";", "|", " "], skipEmptyLines: "greedy", preview: 50 }).meta.delimiter : delimiter;
  // space-aligned columns: a run of spaces (or tabs) is one separator
  const all = used === " " ? clean.split(/\r\n?|\n/).map((l) => l.trim().split(/\s+/)) : Papa.parse<string[]>(clean, { delimiter: used, skipEmptyLines: false }).data;
  const rows: string[][] = [];
  const breaks: number[] = [];
  let blank = false;
  for (const r of all) {
    if (r.every((c) => !c || c.trim() === "")) {
      blank = true;
      continue;
    }
    if (blank && rows.length) breaks.push(rows.length);
    blank = false;
    rows.push(r.map((c) => (c ?? "").toString()));
  }
  const joined = joinOverflow(rows, used === " " ? " " : used);
  const names = headerInComment(leadingComments(whole), rows[0], (line) => (used === " " ? line.split(/\s+/) : (Papa.parse<string[]>(line, { delimiter: used }).data[0] ?? [])));
  if (names) return { rows: [names, ...rows], delimiter: used, breaks: breaks.map((b) => b + 1), ...(joined.length ? { joined: joined.map((r) => r + 1) } : {}) };
  return { rows, delimiter: used, breaks, ...(joined.length ? { joined } : {}) };
}

/**
 * A free-text last column ("refill; valve 2" in a semicolon file) whose text holds the delimiter splits a few rows
 * into more fields than the table has. When the table's usual width is clear, its last column holds text, and only a
 * few rows run past it, those rows get their extra fields joined back into the last column (in place). Returns the
 * rows (0-based) that were joined.
 */
function joinOverflow(rows: string[][], delimiter: string): number[] {
  if (rows.length < 5) return [];
  const width = (r: string[]) => {
    let n = r.length;
    while (n > 0 && r[n - 1].trim() === "") n--;
    return n;
  };
  // the table's width: how many fields most rows have, as written (an empty last field still counts)
  const counts = new Map<number, number>();
  for (const r of rows) counts.set(r.length, (counts.get(r.length) ?? 0) + 1);
  let w = 0;
  for (const [k, n] of counts) if (n > (counts.get(w) ?? 0)) w = k;
  if (w < 2 || (counts.get(w) ?? 0) < rows.length * 0.6) return [];
  const longer = rows.map((r, i) => (width(r) > w ? i : -1)).filter((i) => i >= 0);
  if (!longer.length || longer.length > Math.max(1, rows.length * 0.1)) return [];
  // a longer row of names is a column of its own, not text that was split
  if (longer.some((i) => !mostlyNumeric(rows[i]))) return [];
  // the last column must be text where it is filled (a column of numbers is not a comment)
  const last = rows.filter((r) => r.length === w).map((r) => r[w - 1].trim()).filter((c) => c !== "");
  if (!last.length || last.filter((c) => !numericText(c)).length < last.length * 0.8) return [];
  for (const i of longer) {
    const r = rows[i];
    rows[i] = [...r.slice(0, w - 1), r.slice(w - 1, width(r)).join(delimiter)];
  }
  return longer;
}

const MISSING = new Set(["NaN", "nan", "NA", "--"]);
/** A cell that holds a number (in either decimal convention) or a missing-value marker. */
function numericText(s: string): boolean {
  const t = s.trim();
  if (t === "") return false;
  if (MISSING.has(t)) return true;
  // a percentage (87.5%) is a number too: it is read as one when the whole column is written so
  const p = PERCENT_CELL.exec(t);
  const u = p ? p[1] : t;
  return typeof toCell(u, false) === "number" || typeof toCell(u, true) === "number";
}
function numericCount(row: string[]): number {
  return row.filter(numericText).length;
}
/** At least half of the filled cells are numbers. */
function mostlyNumeric(row: string[]): boolean {
  const filled = row.filter((c) => c.trim() !== "").length;
  const n = numericCount(row);
  return n > 0 && n * 2 >= filled;
}

const plainNumber = (s: string): number => {
  const v = toCell(s, false);
  const w = typeof v === "number" ? v : toCell(s, true);
  return typeof w === "number" ? w : NaN;
};

/**
 * A matrix written with its coordinates: the corner cell is empty or holds a name ("y\\x (µm)"), the rest of the first row holds the X values
 * (numbers that only rise or only fall), and the first column below holds the Y values.
 */
export function isMatrixHeader(rows: string[][], headerRow = 1): boolean {
  const head = rows[headerRow - 1];
  const below = rows.slice(headerRow, headerRow + 5);
  if (!head || head.length < 3 || below.length < 2 || (head[0].trim() !== "" && !isName(head[0]))) return false;
  const xs = head.slice(1).map(plainNumber);
  if (!xs.every(Number.isFinite)) return false;
  const rising = xs[1] > xs[0];
  for (let i = 1; i < xs.length; i++) if (rising ? !(xs[i] > xs[i - 1]) : !(xs[i] < xs[i - 1])) return false;
  return below.every((r) => Number.isFinite(plainNumber(r[0] ?? "")) && mostlyNumeric(r));
}

/** Text with a letter in it that is no word for a missing value: what a column is called. */
const NO_VALUE = /^(?:n\.?\s?[ad]\.?|nd|err(?:or)?|none|inf(?:inity)?|overflow|missing)$/i;
const isName = (c: string | undefined): boolean => isText(c) && /\p{L}/u.test(c!) && !NO_VALUE.test(c!.trim());

const isYear = (c: string): boolean => /^(?:19|20)\d\d$/.test(c.trim());

/**
 * Column names that are numbers. Doses or temperatures after a name that stands above a column of numbers
 * ("Time,10,10,20"); or years, also over rows that start with text ("Year,2023,2024" above "Field A,12,15"). Other
 * numbers over rows of text stay data: nothing tells them from a table without names.
 */
function namesAreNumbers(rows: string[][]): boolean {
  const [head, ...rest] = rows;
  const below = rest.slice(0, 5);
  const cells = head.slice(1);
  if (cells.length < 2 || below.length < 2 || !cells.every(isNumber)) return false;
  if (isName(head[0]) && below.every((r) => isNumber(r[0]))) return true;
  const years = (c: string[]) => c.every(isYear) && c.every((v, i) => i === 0 || Number(v) > Number(c[i - 1]));
  return !isNumber(head[0]) && years(cells) && below.every((r) => !years(r.slice(1)) && r.slice(1).some(isNumber));
}

export interface TableLayout {
  headerRow: number;
  unitsRow: number;
  firstDataRow: number;
}

/** A real number (not a missing-value word). */
const isNumber = (c: string | undefined): boolean => !!c && !MISSING.has(c.trim()) && numericText(c);
const isText = (c: string | undefined): boolean => !!c && c.trim() !== "" && !numericText(c) && !SOFT_MISSING.has(c.trim().toLowerCase());
const filled = (r: string[] | undefined) => (r ? r.filter((c) => c.trim() !== "").length : 0);
const hasUnits = (r: string[]) => r.some((c) => splitNameUnits(c.trim()) !== null);

/** Common unit words written out, and short unit symbols (anything with a digit, symbol or at most 3 letters). */
const UNIT_WORDS = /^(?:counts?|cps|cpm|rpm|ppm|ppb|percent|seconds?|minutes?|hours?|days?|weeks?|volts?|amps?|degrees?|celsius|kelvin|lux|ratio|fold|none|a\.?u\.?|arb\.?\s?units?|rfu|rlu|abs|od\d*|grams?|lit(?:er|re)s?|met(?:er|re)s?|mol|molar|cells|events|units?)$/i;
const looksLikeUnit = (c: string): boolean => {
  const t = c.trim().replace(/^[([]|[)\]]$/g, "");
  return t === "" || t.length <= 3 || /[^\p{L}\s]/u.test(t) || UNIT_WORDS.test(t);
};
/** Every filled cell of the row could be a unit (s, mV, °C, µm, %, counts): a row of words such as "Signal" is not. */
const looksLikeUnits = (r: string[]): boolean => r.every(looksLikeUnit);

/**
 * The first row of the table when lines like "Operator,Lab A" or "Temperature,37" stand above it: the row of names
 * (text only, numbers below it) that comes after a blank line, has more cells than those lines, or carries units in
 * parentheses. Lines are only passed over as notes when each of them starts with text, fills at most two cells and
 * more rows follow than are passed over: a small table above another one is never taken for notes.
 */
function afterNotes(rows: string[][], breaks: number[]): number {
  for (let h = Math.min(rows.length - 2, 30); h >= 1; h--) {
    const row = rows[h];
    if (filled(row) < 2 || row.some(isNumber) || h > rows.length - h - 1) continue;
    if (!rows[h + 1].some(isNumber) && !rows[h + 2]?.some(isNumber)) continue;
    const above = rows.slice(0, h);
    if (!above.every((r) => filled(r) <= 2 && !isNumber(r[0]))) continue;
    // Two cells above and two in the table: only when the table counts something in its first column, or a table of
    // names and scores with a gap in it ("P02,n.d.") would lose its first rows.
    const counts = isNumber(rows[h + 1][0]) || (!rows[h + 1].some(isNumber) && isNumber(rows[h + 2]?.[0]));
    if ((counts && (breaks.includes(h) || hasUnits(row))) || (filled(row) > 2 && above.every((r) => filled(r) < filled(row)) && above.some((r) => filled(r) === 2))) return h;
  }
  return 0;
}

/**
 * Where the header, the units and the data are (1-based rows, 0 = none). There is a header when the first row is
 * mostly text and a row of numbers follows: the names are in the row above the numbers, or two rows above with the
 * units between. Note lines before the table are passed over; `breaks` are the rows a blank line stood above.
 */
export function guessLayout(rows: string[][], breaks: number[] = []): TableLayout {
  // a matrix with its X values in the first row: these become the column names, which a heatmap, contour plot or
  // surface reads as X ("X from column names")
  if (isMatrixHeader(rows)) return { headerRow: 1, unitsRow: 0, firstDataRow: 2 };
  const start = afterNotes(rows, breaks);
  if (!start) return tableLayout(rows, breaks);
  const l = tableLayout(rows.slice(start));
  const at = (r: number) => (r ? r + start : 0);
  return { headerRow: at(l.headerRow), unitsRow: at(l.unitsRow), firstDataRow: l.firstDataRow + start };
}

function tableLayout(rows: string[][], breaks: number[] = []): TableLayout {
  const none: TableLayout = { headerRow: 0, unitsRow: 0, firstDataRow: 1 };
  if (rows.length > 2 && namesAreNumbers(rows)) return { headerRow: 1, unitsRow: 0, firstDataRow: 2 };
  // a file of names only ("x,y,z" and no data): the names are a header, not a row of text
  if (rows.length === 1 && filled(rows[0]) > 0 && rows[0].every((c) => c.trim() === "" || isName(c))) return { headerRow: 1, unitsRow: 0, firstDataRow: 2 };
  if (rows.length < 2 || mostlyNumeric(rows[0])) return none;
  const scan = Math.min(rows.length, 20);
  let data = -1;
  for (let i = 1; i < scan && data < 0; i++) if (mostlyNumeric(rows[i])) data = i;
  if (data < 0) {
    // no row of numbers (text columns): a header when the second row has more numbers than the first
    return numericCount(rows[0]) < numericCount(rows[1]) ? { headerRow: 1, unitsRow: 0, firstDataRow: 2 } : none;
  }
  // Rows of data can hold more text than numbers (ID, sex, group, age): the rows above that have numbers where this
  // one has them, and no text there, are data too. They must never be taken for names or units.
  const sameKind = (r: string[], next: string[]) => r.some((c, k) => isNumber(c) && isNumber(next[k])) && !r.some((c, k) => isText(c) && isNumber(next[k]));
  while (data > 1 && sameKind(rows[data - 1], rows[data])) data--;
  if (data === 1 && sameKind(rows[0], rows[1]) && numericCount(rows[0]) >= numericCount(rows[1])) return none;
  // Count back from the first row of numbers: the row above it holds the names, or the units with the names one
  // row further up. Lines that fill a single cell of a table with several columns are notes ("Instrument: …"),
  // unless such a line sits between the names and the data (units given for one column only).
  const oneColumn = filled(rows[data]) <= 1;
  const tableRow = (i: number) => i >= 0 && (oneColumn ? filled(rows[i]) > 0 : filled(rows[i]) >= 2);
  const a = data - 1;
  const b = data - 2;
  if (tableRow(a)) {
    // names that carry their units ("Time (s)") need no units row: what stands above them is something else
    // (and a blank line between the two rows separates notes from names)
    // and a row of words that are no units ("Time,Signal" under "Sample,GFP-1") is the names, with notes above it
    const named = breaks.includes(a) || (!oneColumn && hasUnits(rows[a]) && b >= 0 && !hasUnits(rows[b]) && filled(rows[b]) < filled(rows[a])) || (!oneColumn && !looksLikeUnits(rows[a]) && b >= 0 && filled(rows[b]) <= 2 && filled(rows[b]) <= filled(rows[a]) && !rows.slice(0, b).some((r) => filled(r) > 2));
    return tableRow(b) && !named ? { headerRow: b + 1, unitsRow: a + 1, firstDataRow: data + 1 } : { headerRow: a + 1, unitsRow: 0, firstDataRow: data + 1 };
  }
  if (tableRow(b)) return { headerRow: b + 1, unitsRow: a + 1, firstDataRow: data + 1 };
  // only notes above the numbers: as before, the first line names the first column
  return { headerRow: 1, unitsRow: data >= 2 ? 2 : 0, firstDataRow: data + 1 };
}

/** Heuristic: does the first row look like a header? */
export function looksLikeHeader(rows: string[][]): boolean {
  return guessLayout(rows).headerRow > 0;
}

const DECIMAL_COMMA_CELL = /^[+-]?\d*,\d+(?:[eE][+-]?\d+)?$/;
const DOT_NUMBER_CELL = /^[+-]?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function guessOptions(text: string): TextImportOptions {
  const { rows, delimiter, breaks } = parseDelimited(text, "auto");
  const layout = guessLayout(rows, breaks);
  // a ";", tab or space separated file whose numbers are written 1,5 (and none 1.5) uses the decimal comma
  let decimalComma = false;
  if (delimiter === ";" || delimiter === "\t" || delimiter === " ") {
    let commas = 0;
    let dots = 0;
    for (const r of rows.slice(layout.firstDataRow - 1, layout.firstDataRow + 199)) {
      for (const c of r) {
        const t = c.trim();
        if (DECIMAL_COMMA_CELL.test(t)) commas++;
        else if (DOT_NUMBER_CELL.test(t)) dots++;
      }
    }
    decimalComma = commas > 0 && dots === 0;
  } else decimalComma = usesDecimalComma(rows.slice(layout.firstDataRow - 1, layout.firstDataRow + 199).flat());
  return { ...defaultTextImportOptions, ...layout, decimalComma };
}

/** Commas between groups of three digits: 1,234 or 12,345,678.5 (never after a lone 0: 0,250 is a decimal comma) */
const THOUSANDS_COMMA = /^[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?(?:[eE][+-]?\d+)?$/;
/** Dots between groups of three digits (decimal-comma notation): 1.234 or 1.234.567,5 */
const THOUSANDS_DOT = /^[+-]?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d*)?(?:[eE][+-]?\d+)?$/;

/**
 * Do these cells belong to a table written with decimal commas? One that can only be a decimal comma (0,985 or 1,5)
 * settles it for all of them, so 1,021 beside it is not read as a thousand; not when a decimal point (1.5) or
 * thousands in more than one group (1,234,567) stand there too.
 */
export function usesDecimalComma(cells: readonly string[]): boolean {
  let only = false;
  for (const c of cells) {
    const t = c.trim();
    if (DOT_NUMBER_CELL.test(t) || (THOUSANDS_COMMA.test(t) && /[,.].*[,.]/.test(t))) return false;
    if (DECIMAL_COMMA_CELL.test(t) && !THOUSANDS_COMMA.test(t)) only = true;
  }
  return only;
}

/**
 * A cell's text as a number when it is one, else the text (empty and missing markers → null).
 * Without `decimalComma` a comma is a thousands separator only between groups of three digits (1,234 · 12,345.5);
 * any other single comma is a decimal comma (1,5 · 0,25 · -3,75 · 1,2345). With `decimalComma` the comma is the
 * decimal mark and dots are thousands separators (1.234,5); a lone dot that does not group thousands (1.5) is
 * still read as a decimal point.
 */
export function toCell(raw: string, decimalComma: boolean): CellValue {
  const s = raw.trim();
  if (s === "" || MISSING.has(s)) return null;
  let t = s;
  if (decimalComma) {
    if (s.includes(",")) t = s.replace(/\./g, "").replace(",", ".");
    else if (THOUSANDS_DOT.test(s)) t = s.replace(/\./g, "");
  } else if (s.includes(",")) {
    if (THOUSANDS_COMMA.test(s)) t = s.replace(/,/g, "");
    else if (DECIMAL_COMMA_CELL.test(s)) t = s.replace(",", ".");
  }
  const n = Number(t);
  return Number.isFinite(n) ? n : s;
}

/**
 * Words instruments and spreadsheets write for "no value". Unlike NaN and NA they are also ordinary text, so they
 * count as missing only in a column whose other cells are all numbers; a column of text keeps them.
 */
const SOFT_MISSING = new Set(["n/a", "#n/a", "-", "null"]);
/** A word for "no value" that counts as missing in a column of numbers (n/a, #N/A, -, null). */
export const isSoftMissing = (s: string): boolean => SOFT_MISSING.has(s.trim().toLowerCase());

/** A number written with a percent sign: "87.5%", "42 %", "-3,5%". */
const PERCENT_CELL = /^([+-]?[\d.,]+(?:[eE][+-]?\d+)?)\s?%$/;
/**
 * The values of a column whose filled cells are all numbers with a percent sign, as numbers (87.5% → 87.5), or null
 * when the column is anything else. Missing-value words may stand between them.
 */
export function percentValues(cells: string[], decimalComma: boolean): CellValue[] | null {
  let n = 0;
  const out: CellValue[] = [];
  for (const raw of cells) {
    const t = raw.trim();
    if (t === "" || MISSING.has(t) || isSoftMissing(t)) {
      out.push(null);
      continue;
    }
    const m = PERCENT_CELL.exec(t);
    const v = m ? toCell(m[1], decimalComma) : null;
    if (typeof v !== "number") return null;
    out.push(v);
    n++;
  }
  return n ? out : null;
}

/** "1E2", "2E5": written like a number in E notation, but in a column of names more likely a plate or clone ID. */
const ID_LIKE = /^\d+[eE]\d+$/;
/**
 * A column where such cells stand among text (1E2, 1F2, A1) or alone, with no ordinary number: the cells stay as
 * they were written, so IDs are not turned into 100 or 200000.
 */
function keepIdsAsText(cells: string[], values: CellValue[]): CellValue[] {
  let ids = 0;
  for (let i = 0; i < cells.length; i++) {
    const t = cells[i].trim();
    if (ID_LIKE.test(t)) ids++;
    else if (typeof values[i] === "number") return values; // an ordinary number: the column holds numbers
  }
  return ids ? values.map((v, i) => (ID_LIKE.test(cells[i].trim()) ? cells[i].trim() : v)) : values;
}
function softMissingToEmpty(values: CellValue[]): CellValue[] {
  let numbers = 0;
  let soft = 0;
  for (const v of values) {
    if (typeof v === "number") numbers++;
    else if (typeof v === "string") {
      if (!SOFT_MISSING.has(v.toLowerCase())) return values; // real text: leave the column as it is
      soft++;
    }
  }
  return soft > 0 && numbers > 0 ? values.map((v) => (typeof v === "string" ? null : v)) : values;
}

export function defaultDesignations(count: number): Designation[] {
  return Array.from({ length: count }, (_, i) => (i === 0 ? "X" : "Y"));
}

/**
 * Units written into a header: "Time (s)" (a space before the parenthesis) or "Voltage [mV]" / "Voltage[mV]".
 * A name like "S(q)" or "g(r)" stays whole.
 */
export function splitNameUnits(header: string): { name: string; units: string } | null {
  const m = /^(.*\S)\s+\(([^()[\]]{1,12})\)\s*$/.exec(header) ?? /^(.*\S)\s*\[([^()[\]]{1,12})\]\s*$/.exec(header);
  return m ? { name: m[1], units: m[2] } : null;
}

export function tableToSheet(rows: string[][], opts: TextImportOptions, name: string): Sheet {
  const nCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const header = opts.headerRow > 0 ? rows[opts.headerRow - 1] ?? [] : [];
  const units = opts.unitsRow > 0 ? rows[opts.unitsRow - 1] ?? [] : [];
  const data = rows.slice(Math.max(0, opts.firstDataRow - 1));
  const designations = defaultDesignations(nCols);
  // X values of a matrix become names a plot can read as numbers: "0,5" in a decimal-comma file is named 0.5
  const xNames = opts.decimalComma && opts.headerRow > 0 && isMatrixHeader(rows, opts.headerRow);
  const columns: Column[] = [];
  for (let c = 0; c < nCols; c++) {
    const col = newColumn(designations[c]);
    let longName = (header[c] ?? "").trim();
    if (xNames && c > 0) {
      const x = toCell(longName, true);
      if (typeof x === "number") longName = String(x);
    }
    let unit = (units[c] ?? "").trim();
    const split = unit ? null : splitNameUnits(longName);
    if (split) {
      longName = split.name;
      unit = split.units;
    }
    const cells = data.map((r) => r[c] ?? "");
    const pct = percentValues(cells, opts.decimalComma);
    if (pct && !unit) unit = "%";
    col.longName = longName;
    col.units = unit;
    col.values = pct ?? keepIdsAsText(cells, softMissingToEmpty(cells.map((x) => toCell(x, opts.decimalComma))));
    columns.push(col);
  }
  return { id: uid(), name, columns };
}

/**
 * The text of a data file, whatever it was saved as: UTF-16 (Excel's "Unicode Text") by its byte-order mark or by
 * the zero bytes of its letters, else UTF-8, and when the bytes are not valid UTF-8 the Western Windows encoding
 * that older instrument software writes (°C, µm, ü).
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  const head = bytes.subarray(0, 400);
  const zeros = [0, 0];
  head.forEach((b, i) => b === 0 && zeros[i % 2]++);
  if (zeros[1] > head.length / 5 && !zeros[0]) return new TextDecoder("utf-16le").decode(bytes);
  if (zeros[0] > head.length / 5 && !zeros[1]) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Parse clipboard text (TSV from Excel/Numbers, or CSV) into a 2-D string array. */
export function parseClipboard(text: string): string[][] {
  const delim = text.includes("\t") ? "\t" : "auto";
  return parseDelimited(text, delim).rows;
}
