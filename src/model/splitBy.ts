// Long-format tables (one row per measurement, the condition written in a text column, as R, Python and plate
// readers save them): "Split by" in Plot Columns makes one curve or one group per value of that column. The split
// data is written as new columns in the same sheet, so the figure reads ordinary columns and every other command
// (fits, Compare Groups, Average Curves) works on them. Pure functions, shared by the dialog, its preview and the store.

import type { CellValue, Column, Sheet } from "./types";
import { uid } from "./defaults";
import { escapeMarkup } from "./markupEscape";
import { hasNumbers, isTextColumn } from "./plotSetup";

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const textOf = (v: CellValue | undefined): string => (typeof v === "string" ? v.trim() : "");

/** The most values a column may hold to be offered for splitting: more is a column of names, not of conditions. */
export const MAX_SPLIT_VALUES = 24;

/** The different values of a text column, in the order they first appear. */
export function splitValues(col: Column): string[] {
  const seen = new Set<string>();
  for (const v of col.values) {
    const t = textOf(v);
    if (t) seen.add(t);
  }
  return [...seen];
}

/**
 * The columns a plot can be split by: text columns whose values repeat (a condition, a strain, a treatment), not
 * columns of names or dates that differ on every row, and not a column with a stray comment or two.
 */
export function splitCandidates(sheet: Sheet): Column[] {
  const rows = sheet.columns.reduce((m, c) => Math.max(m, c.values.length), 0);
  return sheet.columns.filter((c) => {
    if (!isTextColumn(c)) return false;
    const filled = c.values.filter((v) => textOf(v) !== "").length;
    const distinct = splitValues(c).length;
    return distinct >= 2 && distinct <= MAX_SPLIT_VALUES && distinct * 2 <= filled && filled * 2 >= rows;
  });
}

// "Replicate", "Rep", "Run 2", "Sample", "ID", "Well" …: a column that counts the repeats, not a measurement
const COUNTER_NAME = /^(?:rep(?:licate)?s?|runs?|trials?|samples?|subjects?|ids?|wells?|n|no\.?|index|#)(?:[ _.-]?\w{0,3})?$/i;

/** The columns of numbers that hold measurements: not errors, not a counter of repeats. */
export function measureColumns(sheet: Sheet): Column[] {
  return sheet.columns.filter((c) => hasNumbers(c) && c.designation !== "yErr" && c.designation !== "xErr" && c.designation !== "label" && !c.excludedFrom && !c.splitOf && !COUNTER_NAME.test(c.longName.trim()));
}

/**
 * What Plot Columns proposes for a long-format sheet: the first column of measurements as X and the last as Y (the
 * value usually stands last). The user sees the preview and changes it.
 */
export function splitDefaults(sheet: Sheet): { byId: string; xId: string; yIds: string[] } | null {
  const by = splitCandidates(sheet)[0];
  if (!by) return null;
  const m = measureColumns(sheet);
  if (!m.length) return null;
  if (m.length === 1) return { byId: by.id, xId: "", yIds: [m[0].id] };
  return { byId: by.id, xId: m[0].id, yIds: [m[m.length - 1].id] };
}

export interface SplitChoice {
  /** the text column whose values make the groups */
  byId: string;
  /** rows of a group that share an X value: their mean with the SD as error bars, or every row as a point */
  repeats: "mean" | "points";
}

export interface SplitPlot {
  yColId: string;
  xColId: string | null;
  yErrColId: string | null;
  /** plot name (markup): the group, or "Y · group" when several Y columns are split */
  name: string;
}

export interface SplitResult {
  /** the new columns, in sheet order: X, then each Y with its SD */
  columns: Column[];
  plots: SplitPlot[];
  /** does any group hold several rows at one X value? (only then is "Mean ± SD" a choice) */
  hasRepeats: boolean;
}

// twelve significant digits: a mean of 99.1 is not written as 99.10000000000001
const tidy = (x: number): number => Number(x.toPrecision(12));
function mean(v: number[]): number {
  let s = 0;
  for (const x of v) s += x;
  return tidy(s / v.length);
}
function sd(v: number[]): number | null {
  if (v.length < 2) return null;
  const m = mean(v);
  let s = 0;
  for (const x of v) s += (x - m) * (x - m);
  return tidy(Math.sqrt(s / (v.length - 1)));
}
const sameList = (a: CellValue[], b: CellValue[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Do the rows of any one group repeat an X value? */
export function hasRepeatedX(sheet: Sheet, byId: string, xId: string | null): boolean {
  const by = sheet.columns.find((c) => c.id === byId);
  const x = xId ? sheet.columns.find((c) => c.id === xId) : undefined;
  if (!by || !x) return false;
  const seen = new Set<string>();
  for (let i = 0; i < by.values.length; i++) {
    const g = textOf(by.values[i]);
    const xv = x.values[i];
    if (!g || !isNumber(xv)) continue;
    const key = g + "\u0000" + xv;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

/**
 * Split the Y columns of a sheet by the values of a text column. With an X column: per group the X values and the
 * Y values (their mean and SD where rows share an X, or every row). Without X (histograms, boxes, row index): per
 * group the values. Groups with the same X values share one X column.
 */
export function splitTable(sheet: Sheet, o: { byId: string; xId: string | null; yIds: string[]; repeats: "mean" | "points" }): SplitResult | null {
  const by = sheet.columns.find((c) => c.id === o.byId);
  const ys = o.yIds.map((id) => sheet.columns.find((c) => c.id === id)).filter((c): c is Column => !!c && c.id !== o.byId);
  const xc = o.xId ? sheet.columns.find((c) => c.id === o.xId) : undefined;
  if (!by || !ys.length) return null;
  const groups = splitValues(by);
  if (groups.length < 1) return null;
  const rowsOf = new Map<string, number[]>(groups.map((g) => [g, []]));
  by.values.forEach((v, i) => {
    const g = textOf(v);
    if (g) rowsOf.get(g)!.push(i);
  });
  const withX = !!xc && hasNumbers(xc);
  const repeats = withX && hasRepeatedX(sheet, by.id, xc!.id);
  const asMean = withX && repeats && o.repeats === "mean";
  const byName = by.longName.trim() || "group";
  const nameOf = (c: Column) => c.longName.trim() || "Column";
  const col = (longName: string, units: string, designation: Column["designation"], values: CellValue[], comment: string): Column => ({ id: uid(), longName, units, designation, values, comment, splitOf: by.id });

  // per group: the X values (one per row, or one per different X when rows are averaged) and per Y its values
  const parts = groups.map((g) => {
    const rows = rowsOf.get(g)!;
    if (!withX) return { g, x: null as CellValue[] | null, y: ys.map((yc) => ({ values: rows.map((i) => yc.values[i] ?? null).filter((v) => v !== null && v !== ""), sd: null as CellValue[] | null })) };
    const xr = rows.filter((i) => isNumber(xc!.values[i]));
    if (!asMean) return { g, x: xr.map((i) => xc!.values[i]), y: ys.map((yc) => ({ values: xr.map((i) => (isNumber(yc.values[i]) ? yc.values[i] : null)), sd: null as CellValue[] | null })) };
    const xs = [...new Set(xr.map((i) => xc!.values[i] as number))].sort((a, b) => a - b);
    return {
      g,
      x: xs as CellValue[],
      y: ys.map((yc) => {
        const at = new Map<number, number[]>(xs.map((x) => [x, []]));
        for (const i of xr) if (isNumber(yc.values[i])) at.get(xc!.values[i] as number)!.push(yc.values[i] as number);
        return { values: xs.map((x) => (at.get(x)!.length ? mean(at.get(x)!) : null)) as CellValue[], sd: xs.map((x) => sd(at.get(x)!)) as CellValue[] };
      }),
    };
  });

  const columns: Column[] = [];
  const plots: SplitPlot[] = [];
  const sharedX = withX && parts.every((p) => sameList(p.x!, parts[0].x!));
  let sharedXId: string | null = null;
  if (sharedX) {
    const c = col(`${nameOf(xc!)} · by ${byName}`, xc!.units, "X", parts[0].x!, `${nameOf(xc!)} of the rows split by ${byName}`);
    columns.push(c);
    sharedXId = c.id;
  }
  for (const p of parts) {
    let xId = sharedXId;
    if (withX && !sharedX) {
      const c = col(`${nameOf(xc!)} · ${p.g}`, xc!.units, "X", p.x!, `${byName} = ${p.g}`);
      columns.push(c);
      xId = c.id;
    }
    p.y.forEach((part, k) => {
      const yc = ys[k];
      const what = asMean ? `mean of the rows with ${byName} = ${p.g}` : `rows with ${byName} = ${p.g}`;
      const c = col(`${asMean ? "Mean of " : ""}${nameOf(yc)} · ${p.g}`, yc.units, "Y", part.values, what);
      columns.push(c);
      let errId: string | null = null;
      if (part.sd && part.sd.some(isNumber)) {
        const e = col(`SD of ${nameOf(yc)} · ${p.g}`, yc.units, "yErr", part.sd, `standard deviation of the rows with ${byName} = ${p.g}`);
        columns.push(e);
        errId = e.id;
      }
      plots.push({ yColId: c.id, xColId: xId, yErrColId: errId, name: ys.length > 1 ? `${escapeMarkup(nameOf(yc))} · ${escapeMarkup(p.g)}` : escapeMarkup(p.g) });
    });
  }
  return { columns, plots, hasRepeats: repeats };
}

/**
 * Which of the split columns the sheet already holds (same name, same comment, same values: the same split was
 * plotted before) and which are new. Returns the columns to append and the result with ids pointing at the
 * columns that will be in the sheet; new columns get names no column of the sheet has.
 */
export function adoptSplitColumns(sheet: Sheet, r: SplitResult): { append: Column[]; plots: SplitPlot[] } {
  const idMap = new Map<string, string>();
  const append: Column[] = [];
  const taken = new Set(sheet.columns.map((c) => c.longName).filter(Boolean));
  for (const c of r.columns) {
    // the same column from an earlier split, also when it had to take a numbered name then ("… 2")
    const named = (x: Column) => x.longName === c.longName || (x.longName.startsWith(c.longName + " ") && /^\d+$/.test(x.longName.slice(c.longName.length + 1)));
    const old = sheet.columns.find((x) => x.splitOf === c.splitOf && named(x) && (x.comment ?? "") === (c.comment ?? "") && x.designation === c.designation && !x.formula && sameList(trimmed(x.values), trimmed(c.values)));
    if (old) {
      idMap.set(c.id, old.id);
      continue;
    }
    let name = c.longName;
    for (let k = 2; taken.has(name); k++) name = `${c.longName} ${k}`;
    taken.add(name);
    append.push(name === c.longName ? c : { ...c, longName: name });
  }
  const id = (x: string | null) => (x ? (idMap.get(x) ?? x) : x);
  return { append, plots: r.plots.map((p) => ({ ...p, yColId: id(p.yColId)!, xColId: id(p.xColId), yErrColId: id(p.yErrColId) })) };
}

function trimmed(v: CellValue[]): CellValue[] {
  let n = v.length;
  while (n > 0 && (v[n - 1] === null || v[n - 1] === "")) n--;
  return n === v.length ? v : v.slice(0, n);
}
