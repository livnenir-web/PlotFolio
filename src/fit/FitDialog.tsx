import { useEffect, useMemo, useRef, useState } from "react";
import { markupToPlain } from "../graph/textMarkup";
import { CheckField, NumberField, Row, Segmented, SelectField, TextField } from "../ui/Fields";
import { useDialogs } from "../app/dialogs";
import { useStore } from "../model/store";
import { curveXs, refineXs } from "./engine";
import { BUILTIN_FUNCTIONS, extent, type FitFunctionDef } from "./functions";
import { applyFit, canFit, computeFit, fitCurvePoints, fitData, fitInput, labelPeaks, plotResiduals, resolveFunction, type FitOutcome } from "./runFit";
import { MAX_PEAKS, countPeaks, parsePeaksId, peakAreas, peaksDef, peaksId, type PeakBaseline, type PeakShape, type PeaksSetup } from "./peaks";
import { isLogScale } from "../graph/ticks";
import { Icon } from "../ui/Icon";
import type { FitLabelOptions } from "../model/types";
import { useFitPreview } from "./FitPreview";
import { FitLabelFields, StoredFitLabelFields, revealFitLabel } from "./FitLabelFields";

const PEAKS = "peaks";
const FUNCTION_OPTIONS = [...BUILTIN_FUNCTIONS.map((f) => ({ value: f.id, label: f.name })), { value: "poly4", label: "Polynomial (degree 4)" }, { value: "poly5", label: "Polynomial (degree 5)" }, { value: PEAKS, label: "Peaks (one or several)" }, { value: "custom", label: "Custom expression…" }];

/**
 * Fitting panel docked under the graph. The graph stays interactive while it is open:
 * selecting another plot in the graph switches the data, and "Pick on graph" enables range dragging.
 */
export function FitPanel({ graphId, layerId, plotId }: { graphId: string; layerId: string; plotId: string | null }) {
  const close = () => {
    useDialogs.getState().setRangePick(null);
    useDialogs.getState().setFitDialog(null);
  };
  // the preview curve belongs to the open panel: it goes when the panel does (closed, or its figure put away)
  useEffect(() => () => useFitPreview.getState().set(null), []);
  const sheets = useStore((s) => s.project.sheets); // re-render on data changes; the project itself is read on demand
  const graphs = useStore((s) => s.project.graphs);
  const project = useStore.getState().project;
  void sheets;
  void graphs;
  const selection = useStore((s) => s.ui.selection);
  const graph = project.graphs.find((g) => g.id === graphId);
  const layer = graph?.layers.find((l) => l.id === layerId);
  const candidates = useMemo(() => layer?.plots.filter((p) => canFit(p)) ?? [], [layer]);

  const [srcId, setSrcId] = useState<string>(plotId && candidates.some((c) => c.id === plotId) ? plotId : (candidates[0]?.id ?? ""));
  // follow plot selection on the graph
  useEffect(() => {
    if (selection.kind === "plot" && selection.layerId === layerId && candidates.some((c) => c.id === selection.plotId)) setSrcId(selection.plotId);
  }, [selection, layerId, candidates]);

  const existingFit = layer?.plots.find((p) => p.type === "fitCurve" && p.fit?.sourcePlotId === srcId);
  const prefill = existingFit?.fit;

  const [functionId, setFunctionId] = useState<string>(prefill?.functionId ?? "linear");
  const [expression, setExpression] = useState<string>(prefill?.functionId === "custom" ? prefill.expression : "a*exp(-x/t) + y0");
  const [guess, setGuess] = useState<number[]>([]);
  const [fixed, setFixed] = useState<boolean[]>([]);
  const [useRange, setUseRange] = useState<boolean>(prefill ? prefill.rangeFrom !== null || prefill.rangeTo !== null : false);
  const [rangeFrom, setRangeFrom] = useState<number | null>(prefill?.rangeFrom ?? null);
  const [rangeTo, setRangeTo] = useState<number | null>(prefill?.rangeTo ?? null);
  const [weighted, setWeighted] = useState<boolean>(prefill?.weighted ?? false);
  const [showBand, setShowBand] = useState<boolean>(prefill?.showBand ?? false);
  const [showPredBand, setShowPredBand] = useState<boolean>(prefill?.showPredBand ?? false);
  const [showPeaks, setShowPeaks] = useState<boolean>(prefill?.showPeaks ?? false);
  const peaks = parsePeaksId(functionId);
  // peaks placed by clicking: their centers, and the start values that go with the function they make
  const placed = useRef<number[]>([]);
  const functionNow = useRef(functionId);
  functionNow.current = functionId;
  const seed = useRef<{ functionId: string; guess: number[] } | null>(null);
  const [outcome, setOutcome] = useState<FitOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fitPlotIdDone, setFitPlotIdDone] = useState<string | null>(existingFit?.id ?? null);
  // "Fit on": null follows the fit that exists, else the Y axis (log axis → log scale) at the moment the fit is made
  const [scaleChoice, setScaleChoice] = useState<"linear" | "log" | null>(null);
  // the results label of a fit that is not on the graph yet (afterwards the stored fit holds it)
  const [newLabel, setNewLabel] = useState<FitLabelOptions | null>(null);
  const picking = useDialogs((s) => s.rangePick);

  const source = candidates.find((p) => p.id === srcId);
  const hasErr = source ? !!fitData(project, source).yErr : false;
  const yAxisLog = !!source && !!layer && isLogScale((source.yAxis === "y2" ? (layer.axes.y2 ?? layer.axes.y) : layer.axes.y).scale);
  const scale: "linear" | "log" = scaleChoice ?? (prefill ? (prefill.scale === "log" ? "log" : "linear") : yAxisLog ? "log" : "linear");

  let def: FitFunctionDef | null = null;
  let defError: string | null = null;
  try {
    def = resolveFunction(functionId, expression);
  } catch (e) {
    defError = (e as Error).message;
  }

  // reset guesses when the function or source changes
  useEffect(() => {
    if (!def || !source) return;
    const data = fitInput(project, source, useRange ? rangeFrom : null, useRange ? rangeTo : null);
    const samePrefill = prefill && prefill.functionId === functionId && prefill.params.length === def.params.length;
    const seeded = seed.current?.functionId === functionId ? seed.current.guess : null;
    seed.current = null;
    const g = seeded ? seeded : samePrefill ? prefill.params : data.x.length >= 2 ? def.guess(data.x, data.y) : def.params.map(() => 1);
    setGuess(g.map((v) => (Number.isFinite(v) ? Number(v.toPrecision(6)) : 1)));
    setFixed(def.params.map((_, i) => (samePrefill && !seeded ? !!prefill.fixed?.[i] : false)));
    setOutcome(null);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [functionId, expression, srcId]);
  useEffect(() => {
    setScaleChoice(null);
    setNewLabel(null);
  }, [srcId]);
  // a preview shows one fit: it goes as soon as what is fitted, or how, is changed
  useEffect(() => {
    useFitPreview.getState().set(null);
  }, [functionId, expression, srcId, useRange, rangeFrom, rangeTo, weighted, scale]);

  const dataRange = useMemo(() => {
    if (!source) return null;
    const d = fitData(project, source);
    if (!d.x.length) return null;
    const e = extent(d.x);
    return [e.min, e.max];
  }, [project, source, sheets]);

  const request = () => ({ plotId: source!.id, functionId, expression, guess, fixed, rangeFrom: useRange ? rangeFrom : null, rangeTo: useRange ? rangeTo : null, weighted, showBand, showPredBand, showPeaks: !!peaks && showPeaks, scale });

  const runPreview = () => {
    if (!def || !source || !layer) return;
    setError(null);
    try {
      const req = request();
      const out = computeFit(project, req, layer);
      setOutcome(out);
      setGuess(out.result.params.map((v) => Number(v.toPrecision(6))));
      // draw the fitted curve over the figure: seen at once, and not part of the project until "Add fit to graph"
      const curve = fitCurvePoints(out, req.rangeFrom, req.rangeTo, isLogScale(layer.axes.x.scale));
      useFitPreview.getState().set({ graphId, layerId, yAxis: source.yAxis === "y2" ? "y2" : "y", x: curve.x, y: curve.y });
    } catch (e) {
      setError((e as Error).message);
      setOutcome(null);
      useFitPreview.getState().set(null);
    }
  };

  const commit = () => {
    if (!def || !source) return;
    setError(null);
    try {
      // a new fit takes the label chosen in the panel along (one undo step); an existing fit keeps its own
      const { plotId: fitPlotId, outcome: out } = applyFit({ graphId, layerId, ...request(), ...(existingFit ? {} : { label: newLabel }), existingFitPlotId: existingFit?.id });
      useFitPreview.getState().set(null); // the real curve takes its place
      const id = fitPlotId || existingFit?.id || null;
      setFitPlotIdDone(id);
      setOutcome(out);
      setGuess(out.result.params.map((v) => Number(v.toPrecision(6))));
      // a fit that did not work out is not announced as a plain success: the toast says so and the note is brought into view
      const doubt = !out.result.converged || !!out.result.warning;
      useDialogs.getState().showToast(
        doubt
          ? `${existingFit ? "Fit updated" : "Fit added"}, but ${out.result.converged ? "some parameters could not be determined" : "it did not converge"}: see the note in the fit panel`
          : existingFit
            ? "Fit updated"
            : newLabel
              ? "Fit curve and report sheet added; results label placed right of the page"
              : "Fit curve and report sheet added",
      );
      if (doubt) setTimeout(() => document.querySelector(".fit-warning, .fit-panel .danger")?.scrollIntoView({ block: "nearest" }), 60);
      if (!existingFit && newLabel && id) {
        const l = useStore.getState().project.graphs.find((g) => g.id === graphId)?.layers.find((x) => x.id === layerId);
        revealFitLabel(l?.texts.find((t) => t.fitId === id)?.id);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // ---- peaks
  const dataNow = () => fitInput(project, source!, useRange ? rangeFrom : null, useRange ? rangeTo : null);
  const setPeaks = (s: PeaksSetup) => setFunctionId(peaksId(s));
  const findPeaks = (shape: PeakShape, baseline: PeakBaseline) => {
    if (!source) return;
    const data = dataNow();
    const next = peaksId({ shape, baseline, n: data.x.length >= 5 ? countPeaks(data.x, data.y, shape, baseline) : 1 });
    if (next === functionId) setGuess(resolveFunction(next, "").guess(data.x, data.y).map((v) => Number(v.toPrecision(6))));
    else setFunctionId(next);
  };
  const chooseFunction = (id: string) => {
    if (picking?.point) useDialogs.getState().setRangePick(null);
    // a histogram stands on zero: no baseline to begin with
    if (id === PEAKS) findPeaks("gauss", source?.type === "histogram" ? "none" : "line");
    else setFunctionId(id);
  };
  const placePeaks = () => {
    if (picking) return useDialogs.getState().setRangePick(null);
    placed.current = [];
    const { shape, baseline } = peaks!;
    useDialogs.getState().setRangePick({
      graphId,
      layerId,
      point: true,
      onPick: (x) => {
        if (placed.current.length >= MAX_PEAKS) return useDialogs.getState().showToast(`Up to ${MAX_PEAKS} peaks in one fit`);
        placed.current = [...placed.current, x];
        const s: PeaksSetup = { shape, baseline, n: placed.current.length };
        const data = dataNow();
        const at = peaksDef(s, placed.current);
        const g = at.guess(data.x, data.y).map((v) => Number(v.toPrecision(6)));
        // the change of function would find start values of its own: hand it these
        if (functionNow.current !== peaksId(s)) seed.current = { functionId: peaksId(s), guess: g };
        setFunctionId(peaksId(s));
        setGuess(g);
        // the peaks as placed so far, drawn as the preview (after the effects that clear an old one)
        setTimeout(() => {
          const e = extent(data.x);
          const xs = refineXs(curveXs(e.min, e.max), (v) => at.fn(v, g), placed.current);
          useFitPreview.getState().set({ graphId, layerId, yAxis: source!.yAxis === "y2" ? "y2" : "y", x: xs, y: xs.map((v) => at.fn(v, g)) });
        }, 0);
      },
    });
  };

  const pickRange = () => {
    if (picking) {
      useDialogs.getState().setRangePick(null);
      return;
    }
    useDialogs.getState().setRangePick({
      graphId,
      layerId,
      onPick: (from, to) => {
        useDialogs.getState().setRangePick(null);
        setUseRange(true);
        setRangeFrom(Number(from.toPrecision(6)));
        setRangeTo(Number(to.toPrecision(6)));
      },
    });
  };

  if (!graph || !layer) return null;
  const f = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(5)).toString() : "–");
  const previewShown = useFitPreview((s) => !!s.curve && s.curve.graphId === graphId && s.curve.layerId === layerId);
  const lost = new Set(outcome?.result.undetermined ?? []);
  const of = outcome?.result.scale === "log" ? " (log y)" : "";

  return (
    <div className="fit-panel">
      <div className="panel-head">
        <Icon name="fit" size={14} />
        <span>Fit a curve</span>
        <span className="hint" style={{ fontWeight: 400 }} title="Click a plot on the graph to fit it. Fit (preview) draws the fitted curve over the figure as a dashed line and shows its parameters, without adding anything to the graph; Add fit to graph makes it a plot. Initial values come from the data.">
          {layer.name}
        </span>
        {previewShown && (
          <span className="note" style={{ fontWeight: 400 }} title="The dashed curve on the figure is a preview. It is not part of the graph or of an export, and goes when you change the fit, add it or close this panel.">
            Preview on the figure (dashed)
          </span>
        )}
        <span style={{ flex: 1 }} />
        {fitPlotIdDone && existingFit && parsePeaksId(existingFit.fit?.functionId ?? "") && (
          <button
            className="btn small"
            title="Write the center of every fitted peak above it. The labels are ordinary texts you can move and edit; they say the new centers when the fit runs again."
            onClick={() => {
              const n = labelPeaks(graphId, layerId, existingFit.id);
              useDialogs.getState().showToast(n ? `${n} ${n === 1 ? "peak" : "peaks"} labeled` : "No peak lies inside the axes");
            }}
          >
            Label peaks
          </button>
        )}
        {fitPlotIdDone && (
          <button className="btn small" onClick={() => plotResiduals(graphId, layerId, fitPlotIdDone)}>
            Residual plot
          </button>
        )}
        <button className="btn small" onClick={runPreview} disabled={!def || !source} title="Run the fit and draw its curve over the figure as a dashed line, without adding it to the graph">
          Fit (preview)
        </button>
        <button className="btn small primary" onClick={commit} disabled={!def || !source}>
          {existingFit ? "Update fit on graph" : "Add fit to graph"}
        </button>
        <button className="icon-btn" title="Close" onClick={close}>
          <Icon name="close" size={14} />
        </button>
      </div>
      {candidates.length === 0 ? (
        <div className="note" style={{ padding: 12 }}>
          This layer has no curves, points or histogram to fit.
        </div>
      ) : (
        <div className="panel-body">
          <div>
            <Row label="Data">
              <SelectField value={srcId} options={candidates.map((p) => ({ value: p.id, label: markupToPlain(p.name) }))} onChange={setSrcId} />
            </Row>
            <Row label="Function">
              <SelectField value={peaks ? PEAKS : functionId} options={FUNCTION_OPTIONS} onChange={chooseFunction} />
            </Row>
            {peaks ? (
              <>
                <Row label="Peaks" title="How many peaks are fitted together. Find counts the ones the data shows; Place on graph lets you click each peak yourself. The table then holds a start value for every center, height and width.">
                  <NumberField value={peaks.n} min={1} max={MAX_PEAKS} step={1} onCommit={(v) => setPeaks({ ...peaks, n: Math.round(v) })} style={{ width: 52 }} />
                  <button className="btn small" onClick={() => findPeaks(peaks.shape, peaks.baseline)} title="Count the peaks the data shows and start from them">
                    Find
                  </button>
                  <button className={"btn small" + (picking?.point ? " primary" : "")} onClick={placePeaks} title="Click every peak on the figure">
                    {picking?.point ? "Done" : "Place on graph"}
                  </button>
                </Row>
                <Row label="Shape">
                  <Segmented<PeakShape> value={peaks.shape} options={[{ value: "gauss", label: "Gaussian" }, { value: "lorentz", label: "Lorentzian" }]} onChange={(shape) => setPeaks({ ...peaks, shape })} />
                </Row>
                <Row label="Baseline" title="What the peaks stand on">
                  <SelectField<PeakBaseline>
                    value={peaks.baseline}
                    options={[
                      { value: "none", label: "None (zero)" },
                      { value: "const", label: "Constant" },
                      { value: "line", label: "Straight line" },
                    ]}
                    onChange={(baseline) => setPeaks({ ...peaks, baseline })}
                  />
                </Row>
                <Row label="">
                  <CheckField label="Draw each peak" checked={showPeaks} onChange={setShowPeaks} />
                </Row>
              </>
            ) : functionId === "custom" ? (
              <Row label="y =">
                <TextField value={expression} onCommit={setExpression} mono placeholder="a*exp(-x/t) + y0" />
              </Row>
            ) : (
              <div className="mono hint" style={{ margin: "2px 0 6px 88px", color: "var(--text-2)" }}>
                y = {def?.expression}
              </div>
            )}
            {defError && <div style={{ color: "var(--danger)", fontSize: 11.5, marginLeft: 88 }}>{defError}</div>}
            <Row label="">
              <CheckField label="Restrict x range" checked={useRange} onChange={setUseRange} />
              <button className={"btn small" + (picking && !picking.point ? " primary" : "")} onClick={pickRange} title="Drag across the graph to choose the range">
                {picking && !picking.point ? "Drag on the graph…" : "Pick on graph"}
              </button>
            </Row>
            <Row label="From · To">
              <OptionalNumber value={rangeFrom} disabled={!useRange} placeholder={dataRange ? f(dataRange[0]) : ""} title="Empty: from the first point" onCommit={setRangeFrom} />
              <OptionalNumber value={rangeTo} disabled={!useRange} placeholder={dataRange ? f(dataRange[1]) : ""} title="Empty: to the last point" onCommit={setRangeTo} />
            </Row>
            <Row label="">
              <CheckField label="Weight by Y errors (1/σ²)" checked={weighted} disabled={!hasErr} onChange={setWeighted} />
            </Row>
            <Row
              label="Fit on"
              title="Linear scale: the usual least squares, the curve stays close to the points in y. Log scale: the differences of log y are made small, so every decade counts alike. Use it for data that spans decades and is shown on a logarithmic Y axis (a power law, a decay over orders of magnitude). Points with y of zero or below are left out, and R² then refers to log y. A new fit starts on the log scale when the Y axis is logarithmic."
            >
              <SelectField
                value={scale}
                options={[
                  { value: "linear", label: "Linear scale" },
                  { value: "log", label: "Log scale (log y)" },
                ]}
                onChange={(v) => setScaleChoice(v)}
              />
            </Row>
            <Row label="">
              <CheckField label="Draw 95% confidence band" checked={showBand} onChange={setShowBand} />
            </Row>
            <Row label="">
              <CheckField label="Draw 95% prediction band" checked={showPredBand} onChange={setShowPredBand} />
            </Row>
          </div>
          <div>
            <table className="preview-table" style={{ marginBottom: 6 }}>
              <thead>
                <tr>
                  <th>Parameter</th>
                  <th>Initial / value</th>
                  <th>Fixed</th>
                  <th>± error</th>
                </tr>
              </thead>
              <tbody>
                {def?.params.map((name, i) => (
                  <tr key={name}>
                    <td className="mono" data-label={(!peaks && def?.labels?.[i]) || undefined} title={!peaks && def?.labels?.[i] ? `${name}: ${def.labels[i]}` : undefined}>
                      {peaks ? def!.labels![i] : name}
                    </td>
                    <td style={{ padding: 1 }}>
                      <NumberField value={guess[i] ?? 1} onCommit={(v) => setGuess(guess.map((g, j) => (j === i ? v : g)))} />
                    </td>
                    <td style={{ textAlign: "center" }}>
                      <input type="checkbox" checked={fixed[i] ?? false} onChange={(e) => setFixed(fixed.map((fx, j) => (j === i ? e.target.checked : fx)))} />
                    </td>
                    <td className="mono" style={{ color: "var(--text-2)" }}>
                      {outcome ? (lost.has(i) ? "not determined" : f(outcome.result.errors[i])) : ""}
                    </td>
                  </tr>
                ))}
                {peaks &&
                  // right after the function changed, the outcome is still that of the function before
                  outcome?.def.id === functionId &&
                  peakAreas(functionId, outcome.result.params, outcome.result.cov).map((a, i) => (
                    <tr key={`area${i}`}>
                      <td className="mono" title="Area under the peak, without the baseline (from its height and width)">
                        area {i + 1}
                      </td>
                      <td className="mono" style={{ paddingLeft: 8 }}>
                        {f(a.value)}
                      </td>
                      <td />
                      <td className="mono" style={{ color: "var(--text-2)" }}>
                        {f(a.error)}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
            {outcome && (
              <div style={{ fontSize: 12, display: "grid", gridTemplateColumns: "auto 1fr auto 1fr", gap: "1px 10px", fontVariantNumeric: "tabular-nums" }}>
                <span style={{ color: "var(--text-2)" }}>R²{of}</span>
                <span>{f(outcome.result.rSquared)}</span>
                <span style={{ color: "var(--text-2)" }}>Adj. R²{of}</span>
                <span>{f(outcome.result.adjRSquared)}</span>
                <span style={{ color: "var(--text-2)" }}>Reduced χ²</span>
                <span>{f(outcome.result.reducedChi2)}</span>
                <span style={{ color: "var(--text-2)" }}>N · DOF</span>
                <span>
                  {outcome.result.n} · {outcome.result.dof}
                </span>
                {outcome.result.leftOut > 0 && (
                  <span style={{ gridColumn: "1 / -1", color: "var(--text-2)" }}>
                    {outcome.result.leftOut} {outcome.result.leftOut === 1 ? "point" : "points"} without a Y error left out of the weighted fit
                  </span>
                )}
                {!!outcome.result.leftOutLog && (
                  <span style={{ gridColumn: "1 / -1", color: "var(--text-2)" }}>
                    {outcome.result.leftOutLog} {outcome.result.leftOutLog === 1 ? "point" : "points"} with y ≤ 0 left out of the log-scale fit
                  </span>
                )}
                {outcome.result.message && <span style={{ gridColumn: "1 / -1", color: "var(--danger)" }}>{outcome.result.message}</span>}
                {outcome.result.warning && (
                  <span className="fit-warning" style={{ gridColumn: "1 / -1", color: "var(--danger)" }}>
                    {outcome.result.warning}
                  </span>
                )}
              </div>
            )}
            {error && <div style={{ color: "var(--danger)", fontSize: 11.5 }}>{error}</div>}
            <div className="fit-label-fields" style={{ marginTop: 8 }}>
              {existingFit ? <StoredFitLabelFields graphId={graphId} layer={layer} plot={existingFit} /> : <FitLabelFields value={newLabel} onChange={setNewLabel} />}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * A number that may be left empty, meaning automatic (a fit range end: the first or last point). Only the fit
 * panel's own state changes, so no undo step is involved; the shared NumberField treats an empty field as a
 * cancelled edit.
 */
function OptionalNumber({ value, onCommit, disabled, placeholder, title }: { value: number | null; onCommit: (v: number | null) => void; disabled?: boolean; placeholder?: string; title?: string }) {
  const fmt = (n: number | null) => (n === null ? "" : String(Number(n.toPrecision(8))));
  const [text, setText] = useState(fmt(value));
  const focused = useRef(false);
  const cancelled = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(fmt(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const commit = () => {
    focused.current = false;
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    const t = text.trim();
    if (t === "") return onCommit(null);
    const n = Number(t);
    if (Number.isFinite(n)) onCommit(n);
    else setText(fmt(value)); // no number: back to what it was
  };
  return (
    <input
      className="input"
      type="number"
      step="any"
      value={text}
      disabled={disabled}
      placeholder={placeholder}
      title={title}
      onFocus={() => (focused.current = true)}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        else if (e.key === "Escape") {
          cancelled.current = true;
          setText(fmt(value));
          (e.target as HTMLInputElement).blur();
        }
        e.stopPropagation();
      }}
    />
  );
}
