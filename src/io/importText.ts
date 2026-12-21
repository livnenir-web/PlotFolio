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

export function parseDelimited(text: string, delimiter: TextImportOptions["delimiter"]): ParsedTable {
  const clean = stripLeadingComments(text.replace(/^﻿/, ""));
  const res = Papa.parse<string[]>(clean, {
    delimiter: delimiter === "auto" ? "" : delimiter,
    delimitersToGuess: [",", "\t", ";", "|", " "],
    skipEmptyLines: "greedy",
  });
  let rows = res.data.map((r) => r.map((c) => (c ?? "").toString()));
  const used = delimiter === "auto" ? res.meta.delimiter : delimiter;
  if (used === " ") {
    // space-aligned columns: a run of spaces (or tabs) is one separator
    rows = clean
      .split(/\r?\n/)
      .filter((l) => l.trim() !== "")
      .map((l) => l.trim().split(/\s+/));
  }
  return { rows, delimiter: used };
}

const MISSING = new Set(["NaN", "nan", "NA", "--"]);
/** A cell that holds a number (in either decimal convention) or a missing-value marker. */
function numericText(s: string): boolean {
  const t = s.trim();
  if (t === "") return false;
  if (MISSING.has(t)) return true;
  return typeof toCell(t, false) === "number" || typeof toCell(t, true) === "number";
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

export interface TableLayout {
  headerRow: number;
  unitsRow: number;
  firstDataRow: number;
}

/**
 * Where the header, the units and the data are (1-based rows, 0 = none). The first row is a header when it is
 * mostly text and a row of numbers follows; a text row between the two holds the units.
 */
export function guessLayout(rows: string[][]): TableLayout {
  const none: TableLayout = { headerRow: 0, unitsRow: 0, firstDataRow: 1 };
  if (rows.length < 2 || mostlyNumeric(rows[0])) return none;
  const scan = Math.min(rows.length, 20);
  let data = -1;
  for (let i = 1; i < scan && data < 0; i++) if (mostlyNumeric(rows[i])) data = i;
  if (data < 0) {
    // no row of numbers (text columns): a header when the second row has more numbers than the first
    return numericCount(rows[0]) < numericCount(rows[1]) ? { headerRow: 1, unitsRow: 0, firstDataRow: 2 } : none;
  }
  return { headerRow: 1, unitsRow: data >= 2 ? 2 : 0, firstDataRow: data + 1 };
}

/** Heuristic: does the first row look like a header? */
export function looksLikeHeader(rows: string[][]): boolean {
  return guessLayout(rows).headerRow > 0;
}

const DECIMAL_COMMA_CELL = /^[+-]?\d*,\d+(?:[eE][+-]?\d+)?$/;
const DOT_NUMBER_CELL = /^[+-]?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function guessOptions(text: string): TextImportOptions {
  const { rows, delimiter } = parseDelimited(text, "auto");
  const layout = guessLayout(rows);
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
  }
  return { ...defaultTextImportOptions, ...layout, decimalComma };
}

/** Commas between groups of three digits: 1,234 or 12,345,678.5 (never after a lone 0: 0,250 is a decimal comma) */
const THOUSANDS_COMMA = /^[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?(?:[eE][+-]?\d+)?$/;
/** Dots between groups of three digits (decimal-comma notation): 1.234 or 1.234.567,5 */
const THOUSANDS_DOT = /^[+-]?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d*)?(?:[eE][+-]?\d+)?$/;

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
  const columns: Column[] = [];
  for (let c = 0; c < nCols; c++) {
    const col = newColumn(designations[c]);
    let longName = (header[c] ?? "").trim();
    let unit = (units[c] ?? "").trim();
    const split = unit ? null : splitNameUnits(longName);
    if (split) {
      longName = split.name;
      unit = split.units;
    }
    col.longName = longName;
    col.units = unit;
    col.values = data.map((r) => toCell(r[c] ?? "", opts.decimalComma));
    columns.push(col);
  }
  return { id: uid(), name, columns };
}

/** Parse clipboard text (TSV from Excel/Numbers, or CSV) into a 2-D string array. */
export function parseClipboard(text: string): string[][] {
  const delim = text.includes("\t") ? "\t" : "auto";
  return parseDelimited(text, delim).rows;
}
