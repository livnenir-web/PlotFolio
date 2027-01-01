// What a first plot of some columns should look like before the user touches it: which column holds the errors of
// which, which columns are groups, what to call an axis that several columns share. Pure functions, shared by the
// Plot Columns dialog, its preview and the store, so the three never disagree.

import type { Column, Sheet } from "./types";
import { escapeMarkup } from "./markupEscape";

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Does the column hold at least one number? */
export const hasNumbers = (c: Column): boolean => c.values.some(isNumber);

/** A column with values and no number among them: names, dates kept as text. */
export const isTextColumn = (c: Column): boolean => !hasNumbers(c) && c.values.some((v) => typeof v === "string" && v.trim() !== "");

// "SD", "SEM", "Std dev", "Error", "±", "SD of Mean", "Force error", "y_err" …
const ERROR_NAME =
  /^(?:s\.?d\.?|s\.?e\.?m\.?|s\.?e\.?|std\.?|st\.? ?dev\.?|std\.? ?dev\.?|stdev|err|errors?|±|\+\/-|uncertainty|sigma|σ|[xy][ _-]?err(?:or)?)$|^(?:sd|sem|se|std|stdev|err|error) (?:of|for) |[ _-](?:sd|sem|stdev|std|err|error)$/i;

/** Is the column named like a column of errors (SD, SEM, Error …)? A guess from the name, offered to the user, never applied silently. */
export const looksLikeErrorColumn = (c: Column): boolean => hasNumbers(c) && ERROR_NAME.test(c.longName.trim());

/**
 * The column an error column names as its owner: "Force error" → "force", "SD of Mean" → "mean". Null for a bare
 * name (SD, SEM, Error), which belongs to the column before it.
 */
export function errorOwnerName(c: Column): string | null {
  const name = c.longName.trim();
  const tail = /^(.*\S)[ _-](?:sd|sem|stdev|std|err|error)$/i.exec(name);
  if (tail) return tail[1].trim().toLowerCase();
  const head = /^(?:sd|sem|se|std|stdev|err|error) (?:of|for) (.+)$/i.exec(name);
  return head ? head[1].trim().toLowerCase() : null;
}

const sameName = (c: Column, owner: string) => c.longName.trim().toLowerCase() === owner;

/**
 * The column that holds the Y errors of the column at `yIdx`: the nearest following column marked "Y error", before
 * the next data column. With `byName`, a following Y column named like errors (SD, SEM …) counts too; one that names
 * its owner ("Force error") goes to that column, never to another one that happens to stand before it, also when
 * other data columns stand between the two.
 */
export function yErrorColumnOf(sheet: Sheet, yIdx: number, byName = false): string | null {
  const me = sheet.columns[yIdx];
  let first: Column | null = null;
  for (let i = yIdx + 1; i < sheet.columns.length; i++) {
    const c = sheet.columns[i];
    if (c.designation === "yErr") return first ? first.id : c.id;
    if (c.designation === "xErr" || c.designation === "label" || c.designation === "none") continue;
    if (!(byName && c.designation === "Y" && looksLikeErrorColumn(c))) break;
    // a run of error columns after the data (Length, Force, Length error, Force error): take the one that names this column
    const owner = errorOwnerName(c);
    if (owner && me && sameName(me, owner)) return c.id;
    if (!first) {
      const others = owner !== null && sheet.columns.some((o) => o !== c && o !== me && sameName(o, owner));
      if (others) continue; // it says whose errors it holds, and that is another column
      first = c;
    }
  }
  if (first) return first.id;
  // all the means first, then all their errors (Control, Treated, Control SD, Treated SD): an error column that names
  // this column is its own wherever it stands
  if (byName && me && !looksLikeErrorColumn(me)) {
    const named = sheet.columns.find((c) => c !== me && c.designation === "Y" && looksLikeErrorColumn(c) && errorOwnerName(c) !== null && sameName(me, errorOwnerName(c)!));
    if (named) return named.id;
  }
  return null;
}

/** With errors named after their columns: is this Y column the errors of an X column ("Length error" beside the X column "Length")? */
export function isErrorOfX(sheet: Sheet, c: Column): boolean {
  if (c.designation !== "Y" || !looksLikeErrorColumn(c)) return false;
  const owner = errorOwnerName(c);
  return owner !== null && sheet.columns.some((o) => o.designation === "X" && sameName(o, owner));
}

/** The column that holds the X errors of an X column: the nearest following column marked "X error", before the next X column. */
export function xErrorColumnOf(sheet: Sheet, xColId: string | null | undefined): string | null {
  const xIdx = xColId ? sheet.columns.findIndex((c) => c.id === xColId) : -1;
  if (xIdx < 0) return null;
  for (let i = xIdx + 1; i < sheet.columns.length; i++) {
    const c = sheet.columns[i];
    if (c.designation === "xErr") return c.id;
    if (c.designation === "X") return null;
  }
  return null;
}

/** The Y columns ticked when Plot Columns opens: the sheet's Y columns without those offered as the errors of another. */
export function defaultYColumns(sheet: Sheet): string[] {
  const asError = new Set<string>();
  sheet.columns.forEach((c, i) => {
    if (c.designation !== "Y" || asError.has(c.id)) return;
    // the errors of the X column are not a curve either
    if (isErrorOfX(sheet, c)) return void asError.add(c.id);
    const e = yErrorColumnOf(sheet, i, true);
    if (e) asError.add(e);
  });
  // a column without a single number (comments, an empty column) is not ticked: it would be an empty curve in the legend
  const ys = sheet.columns.filter((c) => c.designation === "Y" && !asError.has(c.id) && hasNumbers(c)).map((c) => c.id);
  if (ys.length) return ys;
  // a sheet of one column (imported as "X"): that column is the data, plotted against the row number
  const only = sheet.columns.find(hasNumbers);
  return only ? [only.id] : [];
}

const monotonic = (values: Column["values"]): boolean => {
  const v = values.filter(isNumber);
  if (v.length < 3) return false;
  let up = true;
  let down = true;
  for (let i = 1; i < v.length; i++) {
    if (v[i] < v[i - 1]) up = false;
    if (v[i] > v[i - 1]) down = false;
  }
  return up || down;
};

/**
 * The columns that are groups of values (for box plots, histograms, group comparisons), in sheet order. A file with
 * one group per column is imported with its first column as X; that column is a group like the others unless it
 * runs in order the way a real X column does (time, dose, concentration).
 */
export function groupColumns(sheet: Sheet): Column[] {
  return sheet.columns.filter((c) => hasNumbers(c) && (c.designation === "Y" || (c.designation === "X" && !monotonic(c.values))));
}

/** Names a column of running numbers has when it lists the subjects of a study. */
const SUBJECT_NAME = /^(?:id|subject|patient|participant|animal|mouse|rat|donor|sample|volunteer|case|pair)\b/i;

/**
 * The column that names the subjects when these columns look like repeated measurements of the same ones: every row
 * holds a number in all of them or in none, at least three rows do, and another column names each such row once.
 * null when they do not. Only ever used to point out the paired test, never to choose it.
 */
export function subjectColumn(sheet: Sheet, colIds: string[]): Column | null {
  const cols = colIds.map((id) => sheet.columns.find((c) => c.id === id));
  if (cols.length < 2 || !cols.every((c): c is Column => !!c)) return null;
  const n = Math.max(...cols.map((c) => c.values.length));
  const rows: number[] = [];
  for (let r = 0; r < n; r++) {
    const k = cols.filter((c) => isNumber(c.values[r])).length;
    if (k === cols.length) rows.push(r);
    else if (k > 0) return null;
  }
  if (rows.length < 3) return null;
  return (
    sheet.columns.find((c) => {
      if (colIds.includes(c.id)) return false;
      const names = rows.map((r) => c.values[r]);
      if (names.some((v) => v === null || v === undefined || String(v).trim() === "")) return false;
      const text = names.every((v) => typeof v === "string");
      return (text || SUBJECT_NAME.test(c.longName.trim())) && new Set(names.map(String)).size === names.length;
    }) ?? null
  );
}

/** Ids in the order of the sheet's columns: plots are drawn in sheet order, whichever box was ticked first. */
export function inSheetOrder(sheet: Sheet, ids: string[]): string[] {
  const pos = new Map(sheet.columns.map((c, i) => [c.id, i]));
  return [...ids].sort((a, b) => (pos.get(a) ?? 0) - (pos.get(b) ?? 0));
}

/** The words that all names start with ("WT r1", "WT r2" → "WT"); "" when they share no whole word. */
export function commonWords(names: string[]): string {
  if (names.length < 2) return "";
  const split = names.map((n) => n.trim().split(/\s+/));
  const out: string[] = [];
  for (let i = 0; i < split[0].length; i++) {
    const w = split[0][i];
    if (!split.every((s) => s[i] === w && s.length > i + 1)) break;
    out.push(w);
  }
  const text = out.join(" ");
  return /[\p{L}]{2}/u.test(text) ? text : "";
}

/**
 * The title of an axis that several columns share: what they have in common ("WT (OD600)", or the units alone),
 * never the name of the first of them. null when they share nothing, and the caller keeps its own title.
 */
export function sharedAxisTitle(cols: Column[]): string | null {
  if (cols.length < 2) return null;
  const units = cols[0].units.trim();
  const sameUnits = cols.every((c) => c.units.trim() === units);
  const words = commonWords(cols.map((c) => c.longName));
  if (!sameUnits) return words ? escapeMarkup(words) : null;
  if (words) return units ? `${escapeMarkup(words)} (${units})` : escapeMarkup(words);
  return units || null;
}

/** A short name for what was made from several curves: "Mean of WT (n = 3)", "Mean of A, B". Plain text. */
export function summaryName(what: string, names: string[]): string {
  if (names.length <= 2) return `${what} of ${names.join(", ")}`;
  const words = commonWords(names);
  return words ? `${what} of ${words} (n = ${names.length})` : `${what} of ${names[0]} … ${names[names.length - 1]} (n = ${names.length})`;
}

/**
 * Tick labels for a text column used as X: the points stand at their row numbers and the axis shows the text. The
 * layout never drops a label itself, so a long column (dates, one per day) gets only as many labels, at even steps,
 * as fit side by side along an axis of this length; the user can add more in the axis's custom ticks.
 */
export function textAxisTicks(col: Column, axisMm: number, fontPt = 8): { value: number; label: string }[] {
  const rows: { value: number; label: string }[] = [];
  col.values.forEach((v, i) => {
    if (typeof v === "string" && v.trim() !== "") rows.push({ value: i + 1, label: escapeMarkup(v.trim()) });
    else if (isNumber(v)) rows.push({ value: i + 1, label: String(v) });
  });
  // about half the font size per character, plus a gap
  const longest = rows.reduce((m, r) => Math.max(m, r.label.length), 1);
  const labelMm = longest * fontPt * 0.19 + 1.5;
  // labels are centered on their ticks, so the first and the last may reach half a label past the ends of the axis
  const fit = Math.max(2, Math.floor(axisMm / labelMm) + 1);
  if (rows.length <= fit) return rows;
  const step = Math.ceil((rows.length - 1) / (fit - 1));
  return rows.filter((_, i) => i % step === 0);
}
