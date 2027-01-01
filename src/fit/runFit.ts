import { useStore, oneUndoStep } from "../model/store";
import { newColumn, newPlot, uid, uniqueName } from "../model/defaults";
import type { Column, FitLabelOptions, FitSpec, Layer, Plot, Project, Sheet } from "../model/types";
import { getPlotData, plotBins } from "../graph/data";
import { BUILTIN_FUNCTIONS, compileCustom, extent, polynomialDef, type FitFunctionDef } from "./functions";
import { curveXs, fitCurve, refineXs, turningPoints, logOf, positivePoints, predictWithBand, weightablePoints, type FitResult } from "./engine";
import { peakLabelText, syncFitLabel, syncPeakLabels } from "./label";
import { parsePeaksId, peakAreas, peaksDef, peakTops } from "./peaks";
import { layoutLayer, textItemBBox } from "../graph/layout";
import { isLogScale } from "../graph/ticks";
import { markupToPlain } from "../graph/textMarkup";

export function resolveFunction(functionId: string, expression: string): FitFunctionDef {
  if (functionId === "custom") return compileCustom(expression);
  const peaks = parsePeaksId(functionId);
  if (peaks) return peaksDef(peaks);
  const m = /^poly(\d+)$/.exec(functionId);
  if (m) return polynomialDef(parseInt(m[1], 10));
  const def = BUILTIN_FUNCTIONS.find((f) => f.id === functionId);
  if (!def) throw new Error(`Unknown function ${functionId}`);
  return def;
}

export interface FitRequest {
  graphId: string;
  layerId: string;
  /** plot to fit */
  plotId: string;
  functionId: string;
  expression: string;
  guess: number[];
  fixed: boolean[];
  rangeFrom: number | null;
  rangeTo: number | null;
  weighted: boolean;
  showBand: boolean;
  showPredBand?: boolean;
  /** a fit of several peaks: draw each peak as well as their sum */
  showPeaks?: boolean;
  /** "log": least squares on log y (missing or "linear": on y) */
  scale?: "linear" | "log";
  /** the results label beside the figure: its parts, null for none; missing keeps what the existing fit has */
  label?: FitLabelOptions | null;
  /** existing fit-curve plot to replace (refit) */
  existingFitPlotId?: string;
}

export interface FitOutcome {
  result: FitResult;
  def: FitFunctionDef;
  /** the points that were fitted (in a weighted fit, those with a usable Y error) */
  x: number[];
  y: number[];
}

/** Plots a curve can be fitted to: points and lines, and histograms (their bin heights; a CDF is not a histogram here). */
export function canFit(plot: Plot): boolean {
  return ["scatter", "line", "lineScatter"].includes(plot.type) || (plot.type === "histogram" && plot.histogram?.display !== "cdf");
}

/** What a fit reads from a plot: its points, or for a histogram the middle and the height of every bin. */
export function fitData(project: Project, plot: Plot): { x: number[]; y: number[]; yErr?: number[] } {
  const d = getPlotData(project, plot);
  if (plot.type !== "histogram") return d;
  const bins = plotBins(project, plot);
  return { x: bins.map((b) => (b.x0 + b.x1) / 2), y: bins.map((b) => b.value) };
}

/** Collect the data of a plot restricted to the fit range. */
export function fitInput(project: Project, plot: Plot, rangeFrom: number | null, rangeTo: number | null) {
  const d = fitData(project, plot);
  const x: number[] = [];
  const y: number[] = [];
  const sigma: number[] = [];
  for (let i = 0; i < d.x.length; i++) {
    if (rangeFrom !== null && d.x[i] < rangeFrom) continue;
    if (rangeTo !== null && d.x[i] > rangeTo) continue;
    x.push(d.x[i]);
    y.push(d.y[i]);
    if (d.yErr) sigma.push(d.yErr[i]);
  }
  return { x, y, sigma: d.yErr ? sigma : undefined };
}

/**
 * Fit a function to (x, y[, σ]) with LM, retrying non-linear fits from variants of the automatic guess and keeping
 * the lowest χ². Fixed parameters are held at their value in `guess` in every attempt.
 */
export function fitWithRetries(def: FitFunctionDef, data: { x: number[]; y: number[]; sigma?: number[] }, guessIn: number[], fixedIn: boolean[], weightedIn: boolean, scale: "linear" | "log" = "linear"): FitOutcome {
  const weighted = weightedIn && !!data.sigma;
  const log = scale === "log";
  let used = data;
  let leftOut = 0;
  let leftOutLog = 0;
  if (weighted) ({ data: used, leftOut } = weightablePoints(data));
  if (log) ({ data: used, leftOut: leftOutLog } = positivePoints(used));
  if (used.x.length < def.params.length) {
    const what = (weighted && leftOut ? " with a Y error" : "") + (log && leftOutLog ? " with y above zero" : "");
    throw new Error(`Need at least ${def.params.length} points${what} in the range (have ${used.x.length})`);
  }
  const fixed = def.params.map((_, i) => !!fixedIn[i]);
  const guess = def.params.map((_, i) => (Number.isFinite(guessIn[i]) ? guessIn[i] : 1));
  // a start for every free parameter; fixed ones keep the typed value
  const hold = (v: number[]) => def.params.map((_, i) => (fixed[i] ? guess[i] : Number.isFinite(v[i]) ? v[i] : 1));
  const opts = { weighted, fixed, ...(log ? { scale: "log" as const } : {}) };
  let result = fitCurve(def, used, guess, opts);
  // Non-linear fits can stall from a poor start: retry from scaled variants of the automatic guess and keep the best χ².
  // (On the log scale every function is non-linear in its parameters.)
  // (Peaks start from values found for them, or placed by the user: tried again only when that led nowhere.)
  const settled = !!parsePeaksId(def.id) && result.converged && result.rSquared > 0.5;
  if ((!def.linear || log) && fixed.some((f) => !f) && !settled) {
    const auto = used.x.length >= 2 ? def.guess(used.x, used.y) : guess;
    const last = auto.length - 1;
    const variants: number[][] = [auto, auto.map((g, i) => (i === last ? g * 3 : g)), auto.map((g, i) => (i === last ? g / 3 : g)), auto.map((g, i) => (i === last ? g * 10 : g)), auto.map((g, i) => (i === last ? g / 10 : g))];
    // peak-type functions: also try the opposite extremum as the center
    const xcIdx = def.params.indexOf("xc");
    if (xcIdx >= 0 && used.x.length) {
      const e = extent(used.y);
      for (const idx of [e.iMax, e.iMin]) {
        const v = [...auto];
        v[xcIdx] = used.x[idx];
        if (def.params[1] === "A") v[1] = -v[1] * (idx === e.iMin ? 1 : -1) * Math.sign(v[1] || 1);
        variants.push(v);
      }
    }
    for (const raw of variants) {
      const v = hold(raw);
      if (v.every((g, i) => g === guess[i])) continue;
      try {
        const r = fitCurve(def, used, v, opts);
        if (Number.isFinite(r.chi2) && (!Number.isFinite(result.chi2) || r.chi2 < result.chi2 * 0.999)) result = r;
      } catch {
        /* ignore failed variant */
      }
    }
  }
  def.tidy?.(result.params, result.cov);
  result.leftOut = leftOut;
  if (leftOutLog) result.leftOutLog = leftOutLog;
  return { result, def, x: used.x, y: used.y };
}

/** Run a fit without touching the project (used for previews). */
export function computeFit(project: Project, req: Omit<FitRequest, "graphId" | "layerId" | "existingFitPlotId">, layer: Layer): FitOutcome {
  const plot = layer.plots.find((p) => p.id === req.plotId);
  if (!plot) throw new Error("Plot not found");
  const def = resolveFunction(req.functionId, req.expression);
  const data = fitInput(project, plot, req.rangeFrom, req.rangeTo);
  return fitWithRetries(def, data, req.guess, req.fixed, req.weighted, req.scale === "log" ? "log" : "linear");
}

/**
 * The fitted curve over the fitted range, with its bands, for drawing. On the log scale the bands are made in
 * ln y and brought back, so they are symmetric on a log axis and never cross zero.
 */
export function fitCurvePoints(out: FitOutcome, rangeFrom: number | null, rangeTo: number | null, logX: boolean): { x: number[]; y: number[]; lower: number[]; upper: number[]; predLower: number[]; predUpper: number[] } {
  const { result, def, x, y } = out;
  const ex = extent(x);
  const from = rangeFrom ?? ex.min;
  const to = rangeTo ?? ex.max;
  const s = parsePeaksId(def.id);
  // the centers of peaks between two data points too: a narrow line keeps its height
  const seeds = [...turningPoints(x, x.map((v) => def.fn(v, result.params))), ...(s ? Array.from({ length: s.n }, (_, i) => result.params[3 * i]) : [])];
  const xs = refineXs(curveXs(from, to, 300, logX), (v) => def.fn(v, result.params), seeds, logX && from > 0);
  const log = result.scale === "log";
  // residual variance (unweighted) in the units the fit worked in, for the prediction band
  let ss = 0;
  for (let i = 0; i < x.length; i++) {
    const m = def.fn(x[i], result.params);
    const r = log ? Math.log(y[i]) - Math.log(m) : y[i] - m;
    if (Number.isFinite(r)) ss += r * r;
  }
  const residualVariance = result.dof > 0 ? ss / result.dof : 0;
  if (!log) {
    const band = predictWithBand(def, result.params, result.cov, result.dof, xs, 0.95, residualVariance);
    return { x: xs, y: band.y, lower: band.lower, upper: band.upper, predLower: band.predLower, predUpper: band.predUpper };
  }
  const band = predictWithBand(logOf(def), result.params, result.cov, result.dof, xs, 0.95, residualVariance);
  return { x: xs, y: xs.map((v) => def.fn(v, result.params)), lower: band.lower.map(Math.exp), upper: band.upper.map(Math.exp), predLower: band.predLower.map(Math.exp), predUpper: band.predUpper.map(Math.exp) };
}

function buildSpec(req: FitRequest, out: FitOutcome, logX: boolean): FitSpec {
  const { result, def } = out;
  const curve = fitCurvePoints(out, req.rangeFrom, req.rangeTo, logX);
  const fixed = def.params.map((_, i) => !!req.fixed[i]);
  return {
    functionId: req.functionId,
    expression: def.expression,
    paramNames: def.params,
    params: result.params,
    // a parameter the data cannot determine has no error: 0 here, and listed in stats.undetermined
    errors: result.errors.map((e) => (Number.isFinite(e) ? e : 0)),
    ...(fixed.some(Boolean) ? { fixed } : {}),
    rangeFrom: req.rangeFrom,
    rangeTo: req.rangeTo,
    weighted: req.weighted,
    frozen: false,
    showBand: req.showBand,
    showPredBand: !!req.showPredBand,
    ...(req.showPeaks && parsePeaksId(req.functionId) ? { showPeaks: true } : {}),
    sourcePlotId: req.plotId,
    stats: {
      n: result.n,
      dof: result.dof,
      rSquared: result.rSquared,
      adjRSquared: result.adjRSquared,
      chiSquared: result.chi2,
      reducedChiSquared: result.reducedChi2,
      covariance: result.cov,
      ...(result.leftOut ? { leftOut: result.leftOut } : {}),
      ...(result.leftOutLog ? { leftOutLog: result.leftOutLog } : {}),
      ...(result.undetermined?.length ? { undetermined: result.undetermined } : {}),
      ...(result.warning ? { note: result.warning } : {}),
    },
    curveX: curve.x,
    curveY: curve.y,
    bandLower: curve.lower,
    bandUpper: curve.upper,
    predLower: curve.predLower,
    predUpper: curve.predUpper,
    ...(result.scale === "log" ? { scale: "log" as const } : {}),
  };
}

/** What the "Fit on" row of a fit report says for a log-scale fit. */
export function logScaleText(leftOutLog: number | undefined): string {
  const base = "log scale (differences of log y)";
  if (!leftOutLog) return base;
  return `${base}; ${leftOutLog} ${leftOutLog === 1 ? "point" : "points"} with y ≤ 0 left out`;
}

/** What the Weighting row of a fit report says. */
export function weightingText(weighted: boolean, leftOut: number | undefined): string {
  if (!weighted) return "none";
  if (!leftOut) return "1/σ²";
  return `1/σ² (${leftOut} ${leftOut === 1 ? "point" : "points"} without a Y error left out)`;
}

function reportSheet(name: string, out: FitOutcome, req: FitRequest, sourcePlotName: string, existing?: Sheet): Sheet {
  const { result, def, x, y } = out;
  const col = (longName: string, designation: Column["designation"], values: Column["values"], units = ""): Column => {
    const c = newColumn(designation);
    c.longName = longName;
    c.units = units;
    c.values = values;
    return c;
  };
  const f6 = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(8)) : null);
  // the parameters of a peak go by their readable names, and each peak has its area
  const peaks = parsePeaksId(def.id);
  const areas = peakAreas(def.id, result.params, result.cov);
  const fixedNames = def.params.map((p, i) => {
    const name = peaks ? def.labels![i] : p;
    return req.fixed[i] ? `${name} (fixed)` : name;
  });
  // rows that only some fits have (a log-scale fit, a note about undetermined parameters) are added for those
  // fits alone, so the report of every other fit keeps the rows it always had
  const log = result.scale === "log";
  const of = log ? " (of log y)" : "";
  const names = [...fixedNames, ...areas.map((_, i) => `area ${i + 1}`), "", "Function", "Fitted plot", "Range", "Weighting", ...(log ? ["Fit on"] : []), "N", "DOF", `R²${of}`, `Adj. R²${of}`, `χ²${of}`, `Reduced χ²${of}`, ...(result.warning ? ["Note"] : []), "Converged"];
  const values: Column["values"] = [
    ...result.params.map(f6),
    ...areas.map((a) => f6(a.value)),
    null,
    def.expression,
    sourcePlotName,
    req.rangeFrom === null && req.rangeTo === null ? "all" : `${req.rangeFrom ?? "–"} … ${req.rangeTo ?? "–"}`,
    weightingText(req.weighted, result.leftOut),
    ...(log ? [logScaleText(result.leftOutLog)] : []),
    result.n,
    result.dof,
    f6(result.rSquared),
    f6(result.adjRSquared),
    f6(result.chi2),
    f6(result.reducedChi2),
    ...(result.warning ? [result.warning] : []),
    // "yes" alone would read as "the result is sound" beside a note that says some parameters are not
    result.converged ? (result.warning ? "yes, but see Note" : "yes") : "no",
  ];
  const lost = new Set(result.undetermined ?? []);
  const errors: Column["values"] = [...result.errors.map((e, i) => (lost.has(i) ? "not determined" : f6(e))), ...areas.map((a) => f6(a.error)), ...new Array(names.length - result.errors.length - areas.length).fill(null)];
  const columns = [
    col("Parameter", "label", names),
    col("Value", "none", values),
    col("Std. error", "none", errors),
    col("x", "X", x.map(f6)),
    col("y", "Y", y.map(f6)),
    col("Fit", "Y", result.fitted.map(f6)),
    col(log ? "Residual (log y − log fit)" : "Residual", "Y", result.residuals.map(f6)),
  ];
  if (existing) {
    // keep column ids stable so residual plots stay linked
    existing.columns.forEach((c, i) => {
      if (columns[i]) columns[i].id = c.id;
    });
    return { ...existing, columns };
  }
  return { id: uid(), name, columns };
}

const sameCells = (a: Column["values"] | undefined, b: Column["values"] | undefined) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);
const near = (a: number, b: number) => a === b || Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
const sameFlags = (a: boolean[] | undefined, b: boolean[] | undefined, n: number) => Array.from({ length: n }, (_, i) => !!a?.[i] === !!b?.[i]).every(Boolean);

/** Would writing `next` (and its report) change nothing that matters? Then a refit leaves the project alone. */
function sameFit(prev: FitSpec, next: FitSpec, prevReport: Sheet | undefined, nextReport: Sheet | undefined): boolean {
  if (prev.functionId !== next.functionId || prev.expression !== next.expression || prev.sourcePlotId !== next.sourcePlotId) return false;
  if (prev.rangeFrom !== next.rangeFrom || prev.rangeTo !== next.rangeTo || prev.weighted !== next.weighted || prev.scale !== next.scale) return false;
  if ((prev.stats?.note ?? "") !== (next.stats?.note ?? "") || (prev.stats?.leftOutLog ?? 0) !== (next.stats?.leftOutLog ?? 0)) return false;
  if (prev.reportSheetId !== next.reportSheetId) return false;
  if (prev.params.length !== next.params.length || !prev.params.every((v, i) => near(v, next.params[i]))) return false;
  if (!sameFlags(prev.fixed, next.fixed, next.params.length)) return false;
  if (prev.stats?.n !== next.stats?.n || (prev.stats?.leftOut ?? 0) !== (next.stats?.leftOut ?? 0)) return false;
  if (!prev.curveX || !next.curveX || prev.curveX.length !== next.curveX.length || !prev.curveX.every((v, i) => near(v, next.curveX![i]))) return false;
  if (!prev.showPeaks !== !next.showPeaks) return false;
  if (!!prevReport !== !!nextReport) return false;
  if (prevReport && nextReport) {
    // the fitted points themselves (x and y), row for row
    for (const k of [3, 4]) if (!sameCells(prevReport.columns[k]?.values, nextReport.columns[k]?.values)) return false;
  }
  return true;
}

/** Write a project change that is never an undo step of its own (it follows the edit that caused it). */
function writeUnrecorded(fn: () => void): void {
  const history = useStore.temporal.getState();
  if (!history.isTracking) return fn(); // paused already: it joins the step that is being recorded
  history.pause();
  try {
    fn();
  } finally {
    history.resume();
  }
}

/** The name a new fit curve gets: short, so it fits in a legend ("B fit"); the function is in the fit details. */
export const fitPlotName = (sourceName: string) => `${sourceName} fit`;

/**
 * Run the fit and write the fit curve plot + report sheet into the project. Returns the fit plot id.
 * `refit`: the automatic refit after a data change. It writes nothing when the result is what is stored, is never
 * an undo step of its own (undoing the data edit takes the fit back with it), and does not bring back a report
 * sheet the user deleted.
 */
export function applyFit(req: FitRequest, mode: "user" | "refit" = "user"): { plotId: string; outcome: FitOutcome } {
  const st = useStore.getState();
  const graph = st.project.graphs.find((g) => g.id === req.graphId);
  const layer = graph?.layers.find((l) => l.id === req.layerId);
  if (!graph || !layer) throw new Error("Layer not found");
  const source = layer.plots.find((p) => p.id === req.plotId);
  if (!source) throw new Error("Plot not found");
  const outcome = computeFit(st.project, req, layer);
  const spec = buildSpec(req, outcome, isLogScale(layer.axes.x.scale));
  const existingFit = req.existingFitPlotId ? layer.plots.find((p) => p.id === req.existingFitPlotId) : undefined;
  const existingReport = existingFit?.fit?.reportSheetId ? st.project.sheets.find((s) => s.id === existingFit.fit!.reportSheetId) : undefined;
  const plainSource = markupToPlain(source.name);
  // a refit updates the report sheet only while it exists; the fit panel's button makes a new one
  const report = mode === "refit" && !existingReport ? undefined : reportSheet(uniqueName(`Fit of ${plainSource}`, st.project.sheets.map((s) => s.name)), outcome, req, plainSource, existingReport);
  if (report) spec.reportSheetId = report.id;
  // the results label: what the request says, else what the fit already has
  const label = req.label === undefined ? existingFit?.fit?.label : (req.label ?? undefined);
  if (label) spec.label = label;
  if (mode === "refit" && existingFit?.fit && sameFit(existingFit.fit, spec, existingReport, report)) return { plotId: existingFit.id, outcome };

  let plotId = existingFit?.id ?? "";
  const write = () =>
    useStore.setState((s) => {
      const project = s.project;
      const g = project.graphs.find((x) => x.id === req.graphId)!;
      const l = g.layers.find((x) => x.id === req.layerId)!;
      const sheets = !report ? project.sheets : existingReport ? project.sheets.map((sh) => (sh.id === report.id ? report : sh)) : [...project.sheets, report];
      let plots: Plot[];
      if (existingFit) {
        plots = l.plots.map((p) => (p.id === existingFit.id ? { ...p, fit: spec } : p));
      } else {
        const p = newPlot(project.defaults, l, { ...source.source }, fitPlotName(source.name), "fitCurve");
        p.color = "#d62728"; // fits default to red
        p.showMarkers = false;
        p.showLine = true;
        p.line = { ...p.line, widthPt: Math.max(1, source.line.widthPt), style: "solid" };
        p.yAxis = source.yAxis; // drawn against the axis of the data it fits
        p.fit = spec;
        plotId = p.id;
        plots = [...l.plots, p];
      }
      // the label beside the figure follows the fit in the same write (so never an undo step of its own)
      const fitPlot = plots.find((p) => p.id === plotId);
      const next: Layer = { ...l, plots };
      if (fitPlot && (spec.label || l.texts.some((t) => t.fitId === plotId))) {
        next.texts = l.texts.map((t) => ({ ...t }));
        syncFitLabel(g, next, fitPlot, project.defaults.legend, mode === "user" && req.label !== undefined, uid);
      }
      if (fitPlot && l.texts.some((t) => t.peakOf?.id === plotId)) {
        if (next.texts === l.texts) next.texts = l.texts.map((t) => ({ ...t }));
        syncPeakLabels(next, fitPlot, l.plots.find((p) => p.id === plotId)?.fit);
      }
      const layers = g.layers.map((x) => (x.id === l.id ? next : x));
      const graphs = project.graphs.map((x) => (x.id === g.id ? { ...g, layers } : x));
      return { project: { ...project, sheets, graphs }, dirty: true };
    });
  if (mode === "refit") writeUnrecorded(write);
  else
    oneUndoStep(() => {
      write();
      // a new legend entry: the legend keeps clear of the data while the user has not placed it (same undo step)
      if (!req.existingFitPlotId) useStore.getState().settleLegend(req.graphId, req.layerId);
    });
  return { plotId, outcome };
}

/** What a fit reads: its source plot's columns. A fit follows when they change, as when the sheets change. */
function fitSourceKeys(project: Project): Map<string, string> {
  const keys = new Map<string, string>();
  for (const g of project.graphs)
    for (const l of g.layers)
      for (const p of l.plots) {
        if (p.type !== "fitCurve" || !p.fit) continue;
        const src = l.plots.find((x) => x.id === p.fit!.sourcePlotId);
        const s = src?.source;
        // other bins are other data for a fit to a histogram
        const bins = src?.type === "histogram" ? `|${JSON.stringify(src.histogram ?? null)}` : "";
        keys.set(p.id, s ? `${s.sheetId}|${s.xColId ?? ""}|${s.yColId ?? ""}|${s.yErrColId ?? ""}${bins}` : "");
      }
  return keys;
}

/**
 * Re-run every unfrozen fit whose source data may have changed: those reading one of `changedSheetIds` or listed in
 * `fitPlotIds` (all when neither is given). Writes are never undo steps of their own.
 */
let refitting = false;
export function refitAll(changedSheetIds?: Set<string>, fitPlotIds?: Set<string>): void {
  if (refitting) return;
  refitting = true;
  try {
    const st = useStore.getState();
    const all = !changedSheetIds && !fitPlotIds;
    for (const g of st.project.graphs) {
      for (const l of g.layers) {
        for (const p of l.plots) {
          if (p.type !== "fitCurve" || !p.fit || p.fit.frozen) continue;
          const src = l.plots.find((x) => x.id === p.fit!.sourcePlotId);
          if (!src) continue;
          if (!all && !changedSheetIds?.has(src.source.sheetId) && !fitPlotIds?.has(p.id)) continue; // its data did not change
          try {
            applyFit(
              {
                graphId: g.id,
                layerId: l.id,
                plotId: src.id,
                functionId: p.fit.functionId,
                expression: p.fit.functionId === "custom" ? p.fit.expression : "",
                guess: p.fit.params,
                fixed: p.fit.paramNames.map((_, i) => !!p.fit!.fixed?.[i]),
                rangeFrom: p.fit.rangeFrom,
                rangeTo: p.fit.rangeTo,
                weighted: p.fit.weighted,
                scale: p.fit.scale,
                showBand: p.fit.showBand,
                showPredBand: p.fit.showPredBand,
                showPeaks: p.fit.showPeaks,
                existingFitPlotId: p.id,
              },
              "refit",
            );
          } catch (e) {
            console.warn("refit failed", e);
          }
        }
      }
    }
  } finally {
    refitting = false;
  }
}

/** Subscribe once: refit when sheet data changes, or when a fitted plot is pointed at other columns. */
let subscribed = false;
export function installRefitWatcher(): void {
  if (subscribed) return;
  subscribed = true;
  let lastSheets = useStore.getState().project.sheets;
  let lastGraphs = useStore.getState().project.graphs;
  let lastKeys = fitSourceKeys(useStore.getState().project);
  let lastLoad = useStore.getState().loadSeq;
  useStore.subscribe((s) => {
    if (s.loadSeq !== lastLoad) {
      // a project was opened or reset: nothing to refit
      lastLoad = s.loadSeq;
      lastSheets = s.project.sheets;
      lastGraphs = s.project.graphs;
      lastKeys = fitSourceKeys(s.project);
      return;
    }
    let changed: Set<string> | undefined;
    let moved: Set<string> | undefined;
    if (s.project.sheets !== lastSheets) {
      const prev = lastSheets;
      lastSheets = s.project.sheets;
      // only data changes of non-report sheets should trigger a refit
      const reportIds = new Set(s.project.graphs.flatMap((g) => g.layers.flatMap((l) => l.plots.map((p) => p.fit?.reportSheetId).filter(Boolean))));
      const prevById = new Map(prev.map((p) => [p.id, p]));
      const ids = s.project.sheets.filter((sh) => !reportIds.has(sh.id) && prevById.get(sh.id) !== sh).map((sh) => sh.id);
      if (ids.length) changed = new Set(ids);
    }
    if (s.project.graphs !== lastGraphs) {
      lastGraphs = s.project.graphs;
      const keys = fitSourceKeys(s.project);
      for (const [id, key] of keys) {
        const before = lastKeys.get(id);
        if (before !== undefined && before !== key) (moved ??= new Set()).add(id);
      }
      lastKeys = keys;
    }
    if (changed || moved) {
      const c = changed;
      const m = moved;
      setTimeout(() => refitAll(c ?? new Set(), m ?? new Set()), 0);
    }
  });
}

/** Create a residual plot (new graph) from a fit's report sheet. */
export function plotResiduals(graphId: string, layerId: string, fitPlotId: string): void {
  const st = useStore.getState();
  const layer = st.project.graphs.find((g) => g.id === graphId)?.layers.find((l) => l.id === layerId);
  const fit = layer?.plots.find((p) => p.id === fitPlotId)?.fit;
  const sheet = fit?.reportSheetId ? st.project.sheets.find((s) => s.id === fit.reportSheetId) : undefined;
  if (!sheet) return;
  const xCol = sheet.columns[3];
  const resCol = sheet.columns[6];
  const gid = st.plotColumns(sheet.id, [resCol.id], xCol.id, null, "scatter");
  useStore.getState().renameGraph(gid, uniqueName("Residuals", st.project.graphs.map((g) => g.name)));
  useStore.getState().updateGraph(gid, (g) => {
    g.layers[0].axes.y.title = "Residual";
    g.layers[0].axes.x.title = layer!.axes.x.title;
  });
}

/**
 * Show, change or remove the results label of a fit curve (one undo step): `opts` null removes a linked label.
 * Returns the id of the label's text item, if there is one afterwards.
 */
export function setFitLabel(graphId: string, layerId: string, fitPlotId: string, opts: FitLabelOptions | null): string | undefined {
  let id: string | undefined;
  const st = useStore.getState();
  st.updateGraph(graphId, (g) => {
    const l = g.layers.find((x) => x.id === layerId);
    const p = l?.plots.find((x) => x.id === fitPlotId);
    if (!l || !p?.fit) return;
    if (opts) p.fit.label = opts;
    else delete p.fit.label;
    id = syncFitLabel(g, l, p, st.project.defaults.legend, true, uid);
  });
  return id;
}

/** Cut the link between a fit and its label: the text stays where it is, as plain text that is not rewritten. */
export function unlinkFitLabel(graphId: string, layerId: string, fitPlotId: string): void {
  useStore.getState().updateGraph(graphId, (g) => {
    const l = g.layers.find((x) => x.id === layerId);
    const p = l?.plots.find((x) => x.id === fitPlotId);
    if (!l || !p?.fit) return;
    for (const t of l.texts)
      if (t.fitId === fitPlotId) {
        delete t.fitId;
        delete t.fitText;
      }
    delete p.fit.label;
  });
}

/**
 * Write the center of every fitted peak above it (one undo step): ordinary texts, tied to the axes, that say the new
 * center when the fit runs again. Labels this fit already has are put back over their peaks.
 */
export function labelPeaks(graphId: string, layerId: string, fitPlotId: string): number {
  const st = useStore.getState();
  const layer = st.project.graphs.find((g) => g.id === graphId)?.layers.find((l) => l.id === layerId);
  const plot = layer?.plots.find((p) => p.id === fitPlotId);
  const fit = plot?.fit;
  if (!layer || !plot || !fit) return 0;
  const ll = layoutLayer(st.project, layer);
  const xs = ll.x.scale;
  const ys = (plot.yAxis === "y2" ? ll.y2?.scale : undefined) ?? ll.y.scale;
  const src = layer.plots.find((p) => p.id === fit.sourcePlotId);
  const data = src ? fitData(st.project, src) : { x: [], y: [] };
  const style = { ...st.project.defaults.tickLabel };
  const f = layer.frame;
  const made: { n: number; x: number; y: number; text: string }[] = [];
  peakTops(fit.functionId, fit.params).forEach((top, n) => {
    const xMm = xs.map(top.x);
    const yMm = ys.map(top.y);
    if (xMm === null || yMm === null || xMm < f.xMm || xMm > f.xMm + f.wMm) return;
    const text = peakLabelText(fit, n);
    const box = textItemBBox({ text, xMm, yMm: 0, style, anchor: "middle", rotation: 0 });
    // clear of the points under the label as well as of the curve
    let up = yMm;
    data.x.forEach((v, i) => {
      const px = xs.map(v);
      const py = ys.map(data.y[i]);
      if (px !== null && py !== null && px >= box.x0 && px <= box.x1) up = Math.min(up, py);
    });
    fit.curveX?.forEach((v, i) => {
      const px = xs.map(v);
      const py = ys.map(fit.curveY![i]);
      if (px !== null && py !== null && px >= box.x0 && px <= box.x1) up = Math.min(up, py);
    });
    made.push({ n, x: xMm, y: Math.max(1 - box.y0, up - 1.2 - box.y1), text });
  });
  if (!made.length) return 0;
  st.updateGraph(graphId, (g) => {
    const l = g.layers.find((x) => x.id === layerId);
    if (!l) return;
    l.texts = l.texts.filter((t) => t.peakOf?.id !== fitPlotId || t.text !== t.peakOf.text);
    for (const m of made) {
      const at = plot.yAxis === "y2" ? { xMm: m.x, yMm: m.y } : (({ x, y }) => ({ xMm: x, yMm: y, coord: "data" as const }))(ll.toData(m.x, m.y));
      l.texts.push({ id: uid(), text: m.text, ...at, style, rotation: 0, anchor: "middle", peakOf: { id: fitPlotId, n: m.n, text: m.text } });
    }
  });
  return made.length;
}
