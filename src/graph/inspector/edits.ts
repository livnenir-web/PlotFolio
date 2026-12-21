// Pure helpers behind inspector edits that need more than one assignment: kept apart from the components so they
// can be tested.

import type { PlotSource, Sheet } from "../../model/types";

/**
 * A list of numbers as typed in a text field ("0.1, 0.5 1; 2"): separated by commas, semicolons or white space.
 * Empty text, and pieces that are no number, give nothing (never a 0).
 */
export function parseNumberList(text: string): number[] {
  return text
    .split(/[\s,;]+/)
    .filter((s) => s !== "")
    .map(Number)
    .filter((n) => Number.isFinite(n));
}

/** The column fields of a plot source that name one column each. */
export const SOURCE_COLUMN_KEYS = ["xColId", "yColId", "yErrColId", "xErrColId", "zColId"] as const;
export type SourceColumnKey = (typeof SOURCE_COLUMN_KEYS)[number];

/**
 * A plot source moved to another sheet: every column it reads becomes the column of the new sheet with the same name
 * (long name), else the one at the same position, else none. Y, which a plot cannot do without, falls back to the
 * first Y column of the new sheet (or its second, or its first column).
 */
export function remapSourceToSheet(source: PlotSource, from: Sheet | undefined, to: Sheet): PlotSource {
  const next: PlotSource = { ...source, sheetId: to.id };
  const map = (id: string | null | undefined): string | null => {
    if (!id || !from) return null;
    const i = from.columns.findIndex((c) => c.id === id);
    if (i < 0) return null;
    const name = from.columns[i].longName.trim();
    if (name) {
      const same = to.columns.find((c) => c.longName.trim() === name) ?? to.columns.find((c) => c.longName.trim().toLowerCase() === name.toLowerCase());
      if (same) return same.id;
    }
    return to.columns[i]?.id ?? null;
  };
  for (const k of SOURCE_COLUMN_KEYS) {
    if (k === "yColId") continue;
    if (k === "xColId") next.xColId = map(source.xColId);
    else if (source[k] != null) next[k] = map(source[k]);
  }
  next.yColId = map(source.yColId) ?? (to.columns.find((c) => c.designation === "Y") ?? to.columns[1] ?? to.columns[0])?.id ?? "";
  return next;
}

/**
 * Limits for an axis that becomes logarithmic: a log axis cannot show 0 or less. Positive limits are kept; one that is
 * not is the lower end, and becomes the automatic (data) lower limit when that lies below the kept one, else the kept
 * limit / 1000. With no positive limit at all, the automatic range is taken whole. The order of `from` and `to` (a
 * range typed high to low) is kept.
 */
export function positiveLogLimits(from: number, to: number, auto: { from: number; to: number }): { from: number; to: number } {
  if (from > 0 && to > 0) return { from, to };
  const aLo = Math.min(auto.from, auto.to);
  const aHi = Math.max(auto.from, auto.to);
  const autoOk = aLo > 0 && aHi > 0;
  if (!(from > 0) && !(to > 0)) {
    const lo = autoOk ? aLo : 1;
    const hi = autoOk && aHi > lo ? aHi : lo * 1000;
    return from <= to ? { from: lo, to: hi } : { from: hi, to: lo };
  }
  // one limit is positive and the other is not, so the other is the lower end
  const kept = from > 0 ? from : to;
  const lower = autoOk && aLo < kept ? aLo : kept / 1000;
  return from > 0 ? { from, to: lower } : { from: lower, to };
}
