import { useStore } from "../model/store";
import { newColumn, newPlot, uid, uniqueName } from "../model/defaults";
import type { Column, FitSpec, Layer, Plot, Project, Sheet } from "../model/types";
import { getPlotData } from "../graph/data";
import { BUILTIN_FUNCTIONS, compileCustom, extent, polynomialDef, type FitFunctionDef } from "./functions";
import { curveXs, fitCurve, predictWithBand, weightablePoints, type FitResult } from "./engine";
import { isLogScale } from "../graph/ticks";
import { markupToPlain } from "../graph/textMarkup";

export function resolveFunction(functionId: string, expression: string): FitFunctionDef {
  if (functionId === "custom") return compileCustom(expression);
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

/** Collect the data of a plot restricted to the fit range. */
export function fitInput(project: Project, plot: Plot, rangeFrom: number | null, rangeTo: number | null) {
  const d = getPlotData(project, plot);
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
export function fitWithRetries(def: FitFunctionDef, data: { x: number[]; y: number[]; sigma?: number[] }, guessIn: number[], fixedIn: boolean[], weightedIn: boolean): FitOutcome {
  const weighted = weightedIn && !!data.sigma;
  let used = data;
  let leftOut = 0;
  if (weighted) ({ data: used, leftOut } = weightablePoints(data));
  if (used.x.length < def.params.length) {
    const what = weighted && leftOut ? " with a Y error" : "";
    throw new Error(`Need at least ${def.params.length} points${what} in the range (have ${used.x.length})`);
  }
  const fixed = def.params.map((_, i) => !!fixedIn[i]);
  const guess = def.params.map((_, i) => (Number.isFinite(guessIn[i]) ? guessIn[i] : 1));
  // a start for every free parameter; fixed ones keep the typed value
  const hold = (v: number[]) => def.params.map((_, i) => (fixed[i] ? guess[i] : Number.isFinite(v[i]) ? v[i] : 1));
  const opts = { weighted, fixed };
  let result = fitCurve(def, used, guess, opts);
  // Non-linear fits can stall from a poor start: retry from scaled variants of the automatic guess and keep the best χ².
  if (!def.linear && fixed.some((f) => !f)) {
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
  result.leftOut = leftOut;
  return { result, def, x: used.x, y: used.y };
}

/** Run a fit without touching the project (used for previews). */
export function computeFit(project: Project, req: Omit<FitRequest, "graphId" | "layerId" | "existingFitPlotId">, layer: Layer): FitOutcome {
  const plot = layer.plots.find((p) => p.id === req.plotId);
  if (!plot) throw new Error("Plot not found");
  const def = resolveFunction(req.functionId, req.expression);
  const data = fitInput(project, plot, req.rangeFrom, req.rangeTo);
  return fitWithRetries(def, data, req.guess, req.fixed, req.weighted);
}

function buildSpec(req: FitRequest, out: FitOutcome, logX: boolean): FitSpec {
  const { result, def, x, y } = out;
  const ex = extent(x);
  const from = req.rangeFrom ?? ex.min;
  const to = req.rangeTo ?? ex.max;
  const xs = curveXs(from, to, 300, logX);
  // residual variance in y units (unweighted), for the prediction band
  let ss = 0;
  for (let i = 0; i < x.length; i++) {
    const r = y[i] - def.fn(x[i], result.params);
    if (Number.isFinite(r)) ss += r * r;
  }
  const residualVariance = result.dof > 0 ? ss / result.dof : 0;
  const band = predictWithBand(def, result.params, result.cov, result.dof, xs, 0.95, residualVariance);
  const fixed = def.params.map((_, i) => !!req.fixed[i]);
  return {
    functionId: req.functionId,
    expression: def.expression,
    paramNames: def.params,
    params: result.params,
    errors: result.errors,
    ...(fixed.some(Boolean) ? { fixed } : {}),
    rangeFrom: req.rangeFrom,
    rangeTo: req.rangeTo,
    weighted: req.weighted,
    frozen: false,
    showBand: req.showBand,
    showPredBand: !!req.showPredBand,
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
    },
    curveX: xs,
    curveY: band.y,
    bandLower: band.lower,
    bandUpper: band.upper,
    predLower: band.predLower,
    predUpper: band.predUpper,
  };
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
  const fixedNames = def.params.map((p, i) => (req.fixed[i] ? `${p} (fixed)` : p));
  const names = [...fixedNames, "", "Function", "Fitted plot", "Range", "Weighting", "N", "DOF", "R²", "Adj. R²", "χ²", "Reduced χ²", "Converged"];
  const values: Column["values"] = [
    ...result.params.map(f6),
    null,
    def.expression,
    sourcePlotName,
    req.rangeFrom === null && req.rangeTo === null ? "all" : `${req.rangeFrom ?? "–"} … ${req.rangeTo ?? "–"}`,
    weightingText(req.weighted, result.leftOut),
    result.n,
    result.dof,
    f6(result.rSquared),
    f6(result.adjRSquared),
    f6(result.chi2),
    f6(result.reducedChi2),
    result.converged ? "yes" : "no",
  ];
  const errors: Column["values"] = [...result.errors.map(f6), ...new Array(names.length - result.errors.length).fill(null)];
  const columns = [
    col("Parameter", "label", names),
    col("Value", "none", values),
    col("Std. error", "none", errors),
    col("x", "X", x.map(f6)),
    col("y", "Y", y.map(f6)),
    col("Fit", "Y", result.fitted.map(f6)),
    col("Residual", "Y", result.residuals.map(f6)),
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
  if (prev.rangeFrom !== next.rangeFrom || prev.rangeTo !== next.rangeTo || prev.weighted !== next.weighted) return false;
  if (prev.reportSheetId !== next.reportSheetId) return false;
  if (prev.params.length !== next.params.length || !prev.params.every((v, i) => near(v, next.params[i]))) return false;
  if (!sameFlags(prev.fixed, next.fixed, next.params.length)) return false;
  if (prev.stats?.n !== next.stats?.n || (prev.stats?.leftOut ?? 0) !== (next.stats?.leftOut ?? 0)) return false;
  if (!prev.curveX || !next.curveX || prev.curveX.length !== next.curveX.length || !prev.curveX.every((v, i) => near(v, next.curveX![i]))) return false;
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
      const layers = g.layers.map((x) => (x.id === l.id ? { ...l, plots } : x));
      const graphs = project.graphs.map((x) => (x.id === g.id ? { ...g, layers } : x));
      return { project: { ...project, sheets, graphs }, dirty: true };
    });
  if (mode === "refit") writeUnrecorded(write);
  else write();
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
        keys.set(p.id, s ? `${s.sheetId}|${s.xColId ?? ""}|${s.yColId ?? ""}|${s.yErrColId ?? ""}` : "");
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
                showBand: p.fit.showBand,
                showPredBand: p.fit.showPredBand,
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
