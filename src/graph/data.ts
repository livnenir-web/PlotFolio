import type { Column, HistogramOptions, Plot, Project, Sheet } from "../model/types";
import { ecdf } from "../analysis/compare";
import { isDateColumn, parseDate } from "../model/dates";

export interface XYData {
  x: number[];
  y: number[];
  yErr?: number[];
  xErr?: number[];
  /** text of a label column, per kept row */
  labels?: (string | number | null)[];
  /** values of the color-by column, per kept row */
  colorVals?: number[];
}

function col(sheet: Sheet | undefined, id: string | null | undefined): Column | undefined {
  if (!sheet || !id) return undefined;
  return sheet.columns.find((c) => c.id === id);
}

const num = (v: unknown): number => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN);

/** Reads the cells of an X column: numbers, or for a column of dates kept as text the days since 1970-01-01. */
const xReader = (xc: Column | undefined): ((v: unknown) => number) => (isDateColumn(xc) ? (v) => parseDate(v) ?? NaN : num);

// Caches. Immer keeps the identity of untouched objects, so a plot's source (and the sheet columns it
// points at) only change identity when they really change. Everything derived from them is cached on
// those identities and reused by every layout of every layer that did not change.
interface PlotDataEntry {
  yc?: Column;
  xc?: Column;
  yec?: Column;
  xec?: Column;
  lc?: Column;
  cc?: Column;
  ignoreX: boolean;
  result: XYData;
}
const plotDataCache = new WeakMap<object, PlotDataEntry>();
const fitDataCache = new WeakMap<object, XYData>();

/** Resolve a plot's data from the project, dropping rows where x or y is missing. Cached per plot source. */
export function getPlotData(project: Project, plot: Plot, opts?: { ignoreX?: boolean }): XYData {
  if (plot.type === "fitCurve" && plot.fit?.curveX && plot.fit.curveY) {
    const hit = fitDataCache.get(plot.fit);
    if (hit && hit.x === plot.fit.curveX && hit.y === plot.fit.curveY) return hit;
    const r = { x: plot.fit.curveX, y: plot.fit.curveY };
    fitDataCache.set(plot.fit, r);
    return r;
  }
  const ignoreX = !!opts?.ignoreX;
  const sheet = project.sheets.find((s) => s.id === plot.source.sheetId);
  const yc = col(sheet, plot.source.yColId);
  const xc = ignoreX ? undefined : col(sheet, plot.source.xColId);
  const yec = col(sheet, plot.source.yErrColId);
  const xec = col(sheet, plot.source.xErrColId);
  const lc = plot.labels?.source === "column" ? col(sheet, plot.labels.colId) : undefined;
  const cc = col(sheet, plot.colorBy?.colId);
  const key = plot.source;
  const hit = plotDataCache.get(key);
  if (hit && hit.yc === yc && hit.xc === xc && hit.yec === yec && hit.xec === xec && hit.lc === lc && hit.cc === cc && hit.ignoreX === ignoreX) return hit.result;
  const result = computePlotData(sheet, yc, xc, yec, xec, lc, cc);
  plotDataCache.set(key, { yc, xc, yec, xec, lc, cc, ignoreX, result });
  return result;
}

function computePlotData(sheet: Sheet | undefined, yc?: Column, xc?: Column, yec?: Column, xec?: Column, lc?: Column, cc?: Column): XYData {
  if (!sheet || !yc) return { x: [], y: [] };
  const n = Math.max(yc.values.length, xc?.values.length ?? 0);
  const x: number[] = [];
  const y: number[] = [];
  const yErr: number[] = [];
  const xErr: number[] = [];
  const labels: (string | number | null)[] = [];
  const colorVals: number[] = [];
  const xnum = xReader(xc);
  for (let i = 0; i < n; i++) {
    const yv = num(yc.values[i]);
    const xv = xc ? xnum(xc.values[i]) : i + 1;
    if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
    x.push(xv);
    y.push(yv);
    if (yec) yErr.push(Math.abs(num(yec.values[i])) || 0);
    if (xec) xErr.push(Math.abs(num(xec.values[i])) || 0);
    if (lc) labels.push(lc.values[i] ?? null);
    if (cc) colorVals.push(num(cc.values[i]));
  }
  return { x, y, yErr: yec ? yErr : undefined, xErr: xec ? xErr : undefined, labels: lc ? labels : undefined, colorVals: cc ? colorVals : undefined };
}

/**
 * The sheet row of each point of a plot, in the order getPlotData returns the points (the same rows are dropped:
 * those without a number in x or y). For going from a point on the figure back to its cell.
 */
export function plotRowIndices(project: Project, plot: Plot): number[] {
  const sheet = project.sheets.find((s) => s.id === plot.source.sheetId);
  const yc = col(sheet, plot.source.yColId);
  const xc = col(sheet, plot.source.xColId);
  if (!yc) return [];
  const n = Math.max(yc.values.length, xc?.values.length ?? 0);
  const rows: number[] = [];
  const xnum = xReader(xc);
  for (let i = 0; i < n; i++) if (Number.isFinite(num(yc.values[i])) && (!xc || Number.isFinite(xnum(xc.values[i])))) rows.push(i);
  return rows;
}

/** A curve with its gaps: like getPlotData, but rows with an x and no y are kept (y = NaN), so averaging can leave them out. */
export function getCurveWithGaps(project: Project, plot: Plot): { x: number[]; y: number[] } {
  const sheet = project.sheets.find((s) => s.id === plot.source.sheetId);
  const yc = col(sheet, plot.source.yColId);
  const xc = col(sheet, plot.source.xColId);
  if (plot.type === "fitCurve" || !yc || !xc) return getPlotData(project, plot);
  const x: number[] = [];
  const y: number[] = [];
  const xnum = xReader(xc);
  xc.values.forEach((v, i) => {
    const xv = xnum(v);
    if (!Number.isFinite(xv)) return;
    x.push(xv);
    y.push(num(yc.values[i]));
  });
  return { x, y };
}

const rowPointCache = new WeakMap<XYData, number[]>();

/**
 * For a plot read by sheet row (bars and boxes: `getPlotData(…, { ignoreX: true })` gives x = row + 1), the index of
 * its point on each row, or -1 where the row has no number. A bar keeps its category (its row) when rows above it
 * are empty, and grouped or stacked series stay in step. Cached on the data object.
 */
export function pointOfRow(d: XYData): number[] {
  const hit = rowPointCache.get(d);
  if (hit) return hit;
  let n = 0;
  for (const x of d.x) if (Number.isFinite(x) && x > n) n = Math.round(x);
  const out = new Array<number>(n).fill(-1);
  d.x.forEach((x, k) => {
    const i = Math.round(x) - 1;
    if (i >= 0 && i < n && out[i] < 0) out[i] = k;
  });
  rowPointCache.set(d, out);
  return out;
}

export interface XYZData extends XYData {
  z: number[];
}
const xyzCache = new WeakMap<object, { xc?: Column; yc?: Column; zc?: Column; result: XYZData }>();

/** Aligned x/y/z triples for 3D scatter plots. Cached per plot source. */
export function getScatter3dData(project: Project, plot: Plot): XYZData {
  const sheet = project.sheets.find((s) => s.id === plot.source.sheetId);
  const xc = col(sheet, plot.source.xColId);
  const yc = col(sheet, plot.source.yColId);
  const zc = col(sheet, plot.source.zColId);
  const hit = xyzCache.get(plot.source);
  if (hit && hit.xc === xc && hit.yc === yc && hit.zc === zc) return hit.result;
  const n = Math.max(xc?.values.length ?? 0, yc?.values.length ?? 0, zc?.values.length ?? 0);
  const numOnly = (v: unknown) => (typeof v === "number" ? v : NaN);
  const x: number[] = [];
  const y: number[] = [];
  const z: number[] = [];
  for (let i = 0; i < n; i++) {
    const xv = xc ? numOnly(xc.values[i]) : i + 1;
    const yv = numOnly(yc?.values[i]);
    const zv = numOnly(zc?.values[i]);
    if (Number.isFinite(xv) && Number.isFinite(yv) && Number.isFinite(zv)) {
      x.push(xv);
      y.push(yv);
      z.push(zv);
    }
  }
  const result = { x, y, z };
  xyzCache.set(plot.source, { xc, yc, zc, result });
  return result;
}

export interface Bin {
  x0: number;
  x1: number;
  count: number;
  value: number;
}

const binCache = new WeakMap<number[], Map<HistogramOptions, { lo?: number; hi?: number; bins: Bin[] }>>();

/**
 * Histogram bins for the values. `shared`: the range an automatic range takes in place of the values' own (the
 * combined range of the histograms that share their bins, `sharedBinRange`). Cached per (values array, options object)
 * identity and that range.
 */
export function histogramBins(values: number[], opts: HistogramOptions, shared?: [number, number] | null): Bin[] {
  let byOpts = binCache.get(values);
  const hit = byOpts?.get(opts);
  if (hit && hit.lo === shared?.[0] && hit.hi === shared?.[1]) return hit.bins;
  const r = computeBins(values, opts, shared ?? null);
  if (!byOpts) binCache.set(values, (byOpts = new Map()));
  byOpts.set(opts, { lo: shared?.[0], hi: shared?.[1], bins: r });
  return r;
}

/** Does this plot take part in "Same bins for all"? (bars only: a cumulative curve has no bins) */
export const sharesBins = (p: Plot): boolean => p.type === "histogram" && !!p.histogram?.sharedBins && p.histogram.display !== "cdf";

/** The combined range of the data of a layer's histograms that share their bins; null when fewer than two do. */
export function sharedBinRange(project: Project, plots: Plot[]): [number, number] | null {
  const sharing = plots.filter(sharesBins);
  if (sharing.length < 2) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of sharing) {
    const e = extent(getPlotData(project, p).y);
    if (!e) continue;
    if (e[0] < lo) lo = e[0];
    if (e[1] > hi) hi = e[1];
  }
  return lo <= hi ? [lo, hi] : null;
}

/** The bins a histogram plot is drawn with, its layer's shared range included. */
export function plotBins(project: Project, plot: Plot, layerPlots?: Plot[]): Bin[] {
  const opts = plot.histogram ?? DEFAULT_HISTOGRAM;
  let shared: [number, number] | null = null;
  if (sharesBins(plot)) {
    const plots = layerPlots ?? project.graphs.flatMap((g) => g.layers).find((l) => l.plots.some((p) => p.id === plot.id))?.plots;
    if (plots) shared = sharedBinRange(project, plots);
  }
  return histogramBins(getPlotData(project, plot).y, opts, shared);
}

function computeBins(values: number[], opts: HistogramOptions, shared: [number, number] | null = null): Bin[] {
  if (opts.display === "cdf") {
    // one step per distinct value: from x0 the curve stays at `value` until x1, the next distinct value
    const e = ecdf(values);
    return e.x.map((x, i) => ({ x0: x, x1: e.x[i + 1] ?? x, count: e.count[i], value: opts.normalization === "count" ? e.count[i] : e.count[i] / e.n }));
  }
  const v = values.filter((x) => Number.isFinite(x));
  if (!v.length) return [];
  const ext = shared ?? extent(v)!;
  let lo = opts.rangeAuto ? ext[0] : opts.from;
  let hi = opts.rangeAuto ? ext[1] : opts.to;
  if (hi <= lo) hi = lo + 1;
  let width: number;
  let count: number;
  if (opts.binMode === "width" && opts.binWidth > 0) {
    width = opts.binWidth;
    if (opts.rangeAuto) {
      lo = Math.floor(lo / width) * width;
      hi = Math.ceil(hi / width) * width;
      if (hi <= lo) hi = lo + width;
    }
    count = Math.max(1, Math.round((hi - lo) / width));
  } else {
    count = Math.max(1, Math.round(opts.binCount) || 10);
    width = (hi - lo) / count;
  }
  const bins: Bin[] = Array.from({ length: count }, (_, i) => ({ x0: lo + i * width, x1: lo + (i + 1) * width, count: 0, value: 0 }));
  for (const x of v) {
    let i = Math.floor((x - lo) / width);
    if (i === count && x === hi) i = count - 1;
    if (i >= 0 && i < count) bins[i].count++;
  }
  const total = v.length;
  for (const b of bins) {
    b.value = opts.normalization === "density" ? b.count / (total * width) : opts.normalization === "probability" ? b.count / total : b.count;
  }
  return bins;
}

/**
 * How many bins a new histogram starts with: the Freedman–Diaconis rule (a bin width from the spread of the middle
 * half of the data), at least what Sturges' rule gives and at most 100. The user changes it like any other setting.
 */
export function startBinCount(values: readonly unknown[]): number {
  const v = values.map(num).filter(Number.isFinite).sort((a, b) => a - b);
  const n = v.length;
  if (n < 2 || v[n - 1] === v[0]) return 10;
  const least = Math.ceil(Math.log2(n)) + 1;
  const iqr = v[Math.floor(0.75 * (n - 1))] - v[Math.floor(0.25 * (n - 1))];
  const width = (2 * iqr) / Math.cbrt(n);
  return Math.min(100, Math.max(least, width > 0 ? Math.ceil((v[n - 1] - v[0]) / width) : 10));
}

export function defaultHistogramOptions(): HistogramOptions {
  return { binMode: "count", binCount: 10, binWidth: 1, rangeAuto: true, from: 0, to: 1, normalization: "count", filled: true };
}
/** Shared default options object, so layouts of plots without explicit options hit the bin cache. */
export const DEFAULT_HISTOGRAM: HistogramOptions = Object.freeze(defaultHistogramOptions()) as HistogramOptions;

/**
 * Several histograms made together in one layer start so that they can be compared: the same bins (one count, from
 * all their values; one range) and see-through bars. Ordinary settings afterwards. Cumulative curves are left alone.
 */
export function comparableHistograms(plots: Plot[], columns: (readonly unknown[])[]): void {
  const hs = plots.filter((p) => p.type === "histogram" && p.histogram && p.histogram.display !== "cdf");
  if (hs.length < 2) return;
  // the bin width a typical one of them would get alone, carried over the range of all of them (a few far values
  // must not cut the bins into slivers: at most twice the bins the finest of them would get alone)
  const widths: number[] = [];
  let most = 1;
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of columns) {
    const e = extent(c.map(num));
    if (!e) continue;
    lo = Math.min(lo, e[0]);
    hi = Math.max(hi, e[1]);
    most = Math.max(most, startBinCount(c));
    if (e[1] > e[0]) widths.push((e[1] - e[0]) / startBinCount(c));
  }
  widths.sort((a, b) => a - b);
  const width = widths[Math.floor((widths.length - 1) / 2)];
  const count = width > 0 && hi > lo ? Math.min(100, 2 * most, Math.max(1, Math.ceil((hi - lo) / width - 1e-9))) : 10;
  for (const p of hs) Object.assign(p.histogram!, { sharedBins: true, fillOpacity: 0.5, binMode: "count", binCount: count });
}

/** Numeric extent of an array, ignoring non-finite values. */
export function extent(values: number[], positiveOnly = false): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (positiveOnly && v <= 0) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo <= hi ? [lo, hi] : null;
}
