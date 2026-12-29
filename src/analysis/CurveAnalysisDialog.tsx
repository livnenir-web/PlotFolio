import { useMemo, useState } from "react";
import { Dialog } from "../ui/Dialog";
import { CheckField, NumberField, Row, Segmented, SelectField } from "../ui/Fields";
import { useDialogs } from "../app/dialogs";
import { oneUndoStep, useStore } from "../model/store";
import { newColumn, uid, uniqueName } from "../model/defaults";
import type { Column, PlotSource, PlotType, Project, Sheet } from "../model/types";
import { getCurveWithGaps, getPlotData } from "../graph/data";
import { ecdf } from "./compare";
import { averageCurves, fftSpectrum } from "./signal";
import { curvesForAnalysis, curvesToAverage, dataCurves, useOfOp, type GraphCurve } from "./graphCurves";
import { ANALYSIS_LABELS, DEFAULT_OPTIONS, MATH_SIGN, OptionFields, RESULT_SUFFIX, analysisInfo, applyCurveOp, curveMath, freqUnits, isCurveOp, mathName, mathUnits, resultUnits, type AnalysisOp, type AnalysisOptions, type MathOp } from "./ops";
import { SharedAxes, averageNames, sameNumbers, uniqueColumnNames } from "./results";
import { markupToPlain } from "../graph/textMarkup";
import { replicateGroups, replicateStem } from "./replicates";
import { setPlotShown } from "../model/figure";
import { escapeMarkup } from "../model/markupEscape";

/** An Analysis command started from a graph: which one, and the plots that were selected when it was chosen. */
export interface CurveAnalysisInit {
  op: Exclude<AnalysisOp, "fill">;
  graphId: string;
  plotIds: string[];
}

type AddMean = "sd" | "sem" | "sdBars" | "semBars" | "mean" | "none";
/** Where a result with axes of its own (a spectrum, a cumulative distribution) is drawn. */
type Place = "panel" | "figure" | "none";

const num = (v: unknown): number => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN);
const r6 = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(10)) : null);
const mk = (name: string, units: string, d: Column["designation"], values: Column["values"]): Column => {
  const c = newColumn(d);
  c.longName = name;
  c.units = units;
  c.values = values;
  return c;
};
const titled = (name: string, units: string) => (units ? `${name} (${units})` : name);
/** Plot names are markup; a column or sheet name made from one is plain text (no backslashes in the sheet). */
const plain = (plotName: string) => markupToPlain(plotName);

/** The sheet columns a curve reads, row for row (missing cells are NaN; a curve without an X column counts its rows). */
function curveColumns(project: Project, c: GraphCurve) {
  const sheet = project.sheets.find((s) => s.id === c.plot.source.sheetId);
  const yc = sheet?.columns.find((col) => col.id === c.plot.source.yColId);
  const xc = sheet?.columns.find((col) => col.id === c.plot.source.xColId);
  const y = (yc?.values ?? []).map(num);
  const x = xc ? xc.values.map(num) : y.map((_, k) => k + 1);
  return { sheet, xc, yc, x, y, xKey: `${sheet?.id}:${xc?.id ?? ""}` };
}

/**
 * An Analysis command on the plots of a graph: the selected ones are ticked, and they may read different sheets
 * and sit in different panels. Each one is computed from its own columns. The results become new columns in the
 * sheet the data came from (or a new sheet, on request) and are drawn on the figure, which stays in front.
 * (From a sheet the same commands run on columns: AnalysisDialog.)
 */
export function CurveAnalysisDialog({ op, graphId, plotIds }: CurveAnalysisInit) {
  const close = () => useDialogs.getState().setCurveAnalysis(null);
  const project = useStore((s) => s.project);
  const graph = project.graphs.find((g) => g.id === graphId);
  const use = useOfOp(op);
  const curves = useMemo(() => (graph ? dataCurves(project, graph, use) : []), [project, graph, use]);
  // the second curve of curve math may also be a fitted curve (a baseline to subtract)
  const others = useMemo(() => (graph && op === "math" ? dataCurves(project, graph, "average") : curves), [project, graph, op, curves]);

  const initial = useMemo(() => {
    if (!graph) return { picked: [] as string[], other: "" };
    const sel = useStore.getState().ui.selection;
    const start = (op === "average" ? curvesToAverage(project, graph, plotIds, "layerId" in sel ? sel.layerId : undefined) : curvesForAnalysis(project, graph, plotIds, "layerId" in sel ? sel.layerId : undefined, use)).map((c) => c.plot.id);
    // curve math with two curves selected: the first one, with the second
    const second = op === "math" ? plotIds.find((id) => id !== start[0] && others.some((c) => c.plot.id === id)) : undefined;
    if (second) return { picked: start.filter((id) => id !== second), other: second };
    return { picked: start, other: (others.find((c) => !start.includes(c.plot.id)) ?? others[0])?.plot.id ?? "" };
    // the starting state only: later changes of the project do not re-tick the list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [picked, setPicked] = useState<string[]>(initial.picked);
  const [o, setO] = useState<AnalysisOptions>(() => ({ ...DEFAULT_OPTIONS, mathWith: op === "math" && plotIds.length > 1 && initial.other && plotIds.includes(initial.other) ? "curve" : "number" }));
  const [target, setTarget] = useState<string>(initial.other);
  const [output, setOutput] = useState<"columns" | "sheet">("columns");
  const [toGraph, setToGraph] = useState(true);
  const [addMean, setAddMean] = useState<AddMean>("sd");
  const [place, setPlace] = useState<Place>("panel");
  // Average: one mean per group. The groups are read from the names; `groupText` holds those typed by the user.
  const groupable = useMemo(() => replicateGroups(curves.filter((c) => initial.picked.includes(c.plot.id)).map((c) => plain(c.plot.name))), [curves, initial]);
  const [byGroup, setByGroup] = useState(op === "average" && !!groupable);
  const [groupText, setGroupText] = useState<Record<string, string>>({});
  const groupOf = (c: GraphCurve) => (groupText[c.plot.id] ?? replicateStem(plain(c.plot.name))).trim();
  const [hideCurves, setHideCurves] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!graph) return null;
  const manyPanels = new Set(curves.map((c) => c.layer.id)).size > 1;
  const label = (c: GraphCurve) => `${plain(c.plot.name)}${manyPanels ? ` — ${c.layer.name}` : ""}`;

  const run = () => {
    setError(null);
    const st = useStore.getState();
    const p = st.project;
    const chosen = curves.filter((c) => picked.includes(c.plot.id));
    const sheetName = (what: string) => uniqueName(`${what} of ${graph.name}`, p.sheets.map((s) => s.name));
    const toast = (msg: string) => useDialogs.getState().showToast(msg);
    // read when the message is made: the sheet may be one this command has just added
    const quoted = (ids: Iterable<string>) => [...new Set(ids)].map((id) => `“${useStore.getState().project.sheets.find((s) => s.id === id)?.name ?? "?"}”`).join(", ");
    const n = chosen.length;
    if (!n) return setError(use === "values" ? "Tick at least one plot." : "Tick at least one curve.");

    if (op === "average") {
      // one mean of all ticked curves, or one per group
      const parts = new Map<string, GraphCurve[]>();
      for (const c of chosen) {
        const key = byGroup ? groupOf(c) : "";
        if (byGroup && !key) return setError(`Type a group for “${plain(c.plot.name)}”, or untick it.`);
        parts.set(key, [...(parts.get(key) ?? []), c]);
      }
      const alone = [...parts].find(([, cs]) => cs.length < 2);
      if (alone) return setError(byGroup ? `“${alone[0]}” holds one curve only: give it the group of others, or untick it.` : "Tick at least two curves.");
      const runs = [...parts].map(([group, cs]) => {
        const a = averageCurves(cs.map((c) => getCurveWithGaps(p, c.plot)), o.grid, o.points, o.overlapOnly);
        // names and units follow the columns of the first curve that reads a sheet; its sheet takes the result
        const first = curveColumns(p, cs.find((c) => c.plot.type !== "fitCurve") ?? cs[0]);
        // the name on the figure is markup (it may hold italics or a raised part), the column's name plain text
        const stems = new Set(cs.map((c) => replicateStem(c.plot.name)));
        const nameOfGroup = stems.size === 1 && plain([...stems][0]).trim() === group ? [...stems][0] : escapeMarkup(group);
        return { group, cs, a, first, of: group ? nameOfGroup : averageNames(cs.map((c) => c.plot.name)), ofPlain: group || averageNames(cs.map((c) => plain(c.plot.name))) };
      });
      const empty = runs.find((r) => !r.a.x.length);
      if (empty) return setError((o.overlapOnly ? "The ticked curves do not overlap in x" : "The ticked curves hold no data") + (empty.group ? ` (“${empty.group}”).` : "."));
      const beside = output === "columns" && runs.every((r) => !!r.first.sheet);
      const spread = addMean === "sd" || addMean === "sdBars" ? "sd" : addMean === "sem" || addMean === "semBars" ? "sem" : null;
      oneUndoStep(() => {
        const newSheet: Sheet | null = beside ? null : { id: uid(), name: sheetName("Average"), columns: [] };
        if (newSheet) st.addSheetObject(newSheet);
        const grids = new SharedAxes<Column>();
        const into: string[] = [];
        for (const [k, { group, cs, a, first, of, ofPlain }] of runs.entries()) {
          const sheetId = newSheet?.id ?? first.sheet!.id;
          into.push(sheetId);
          const yUnits = first.yc?.units ?? "";
          const xName = first.xc?.longName || "X";
          const xKey = `${sheetId}:${first.xKey}`;
          // the first curve's own X column serves when the mean sits on exactly its values, and so does an earlier mean's
          const reuseX = (beside && first.xc && sameNumbers(first.xc.values, a.x) ? first.xc : null) ?? grids.find(xKey, a.x) ?? null;
          const x = reuseX ?? mk(beside ? `${xName} (grid of the mean)` : xName, first.xc?.units ?? "", "X", a.x.map(r6));
          if (!reuseX) grids.add(xKey, a.x, x);
          const mean = mk(`Mean of ${ofPlain}`, yUnits, "Y", a.mean.map(r6));
          mean.averaged = true;
          const sd = mk(`SD of ${ofPlain}`, yUnits, "yErr", a.sd.map(r6));
          const sem = mk(`SEM of ${ofPlain}`, yUnits, "none", a.sem.map(r6));
          const cols = [...(reuseX ? [] : [x]), mean, sd, sem, mk(`N of ${ofPlain}`, "", "none", a.n)];
          // a repeated run gets "… 2" names; the plot of the mean follows its column
          const added = uniqueColumnNames(useStore.getState().project.sheets.find((s) => s.id === sheetId)?.columns ?? [], cols)[cols.indexOf(mean)];
          st.appendColumns(sheetId, cols);
          // the mean joins the panel of its first curve; adding a plot brings the graph back to the front
          if (addMean === "none") continue;
          st.addPlot(graphId, cs[0].layer.id, "line", { sheetId, xColId: x.id, yColId: mean.id, yErrColId: spread === "sd" ? sd.id : spread === "sem" ? sem.id : null }, (group ? of : `Mean of ${of}`) + added, (pl) => {
            if (group) {
              // a group is one thing on the figure: a solid line, in the color of its first curve;
              // when curves of several colors are hidden, the groups take the palette from its start
              const palette = p.defaults.colors;
              pl.color = hideCurves && new Set(cs.map((c) => c.plot.color)).size > 1 ? palette[k % palette.length] : cs[0].plot.color;
              pl.line = { ...pl.line, style: "solid", widthPt: Math.max(pl.line.widthPt, cs[0].plot.line.widthPt) };
            }
            if (spread) pl.errorBars = { ...pl.errorBars, show: true, style: addMean === "sd" || addMean === "sem" ? "band" : "bars" };
          });
        }
        if (hideCurves && addMean !== "none") {
          const ids = new Set(chosen.map((c) => c.plot.id));
          useStore.getState().updateGraph(graphId, (g) => g.layers.forEach((l) => l.plots.forEach((pl) => ids.has(pl.id) && setPlotShown(l, pl, false))));
          for (const id of new Set(chosen.map((c) => c.layer.id))) useStore.getState().settleLegend(graphId, id);
        }
        toast(`${byGroup ? `${runs.length} means of ${n} curves` : `Mean of ${n} curves`}: new columns in ${quoted(into)}`);
      });
      return close();
    }

    if (op === "fft" || op === "cdf") {
      // per plot: the new columns, the sheet they belong to, and what is drawn of them
      // `base`: the drawn column's name before it was made unique; the plot name then gets the same addition
      const made: { sheetId: string; cols: Column[]; x: Column; y: Column; name: string; base: string; xTitle: string; yTitle: string }[] = [];
      // curves of one X column share a frequency column only when their frequencies are the same (same length)
      const freqOf = new SharedAxes<Column>();
      for (const c of chosen) {
        const { sheet, xc, yc, y, xKey } = curveColumns(p, c);
        if (!sheet) continue;
        if (op === "fft") {
          const d = getPlotData(p, c.plot);
          if (d.x.length < 2) continue;
          const s = fftSpectrum(d.x, d.y, o.fftWindow);
          let freq = freqOf.find(xKey, s.freq);
          const cols: Column[] = [];
          if (!freq) {
            freq = mk(xc?.longName ? `Frequency (from ${xc.longName})` : "Frequency", freqUnits(xc?.units), "X", s.freq.map(r6));
            freqOf.add(xKey, s.freq, freq);
            cols.push(freq);
          }
          const amp = mk(`${plain(c.plot.name)} (FFT amplitude)`, yc?.units ?? "", "Y", s.amplitude.map(r6));
          cols.push(amp, mk(`${plain(c.plot.name)} (FFT power)`, "", "Y", s.power.map(r6)));
          made.push({ sheetId: sheet.id, cols, x: freq, y: amp, name: `${c.plot.name} (FFT amplitude)`, base: amp.longName, xTitle: titled("Frequency", freq.units), yTitle: titled("Amplitude", amp.units) });
        } else {
          const e = ecdf(y.filter(Number.isFinite));
          if (!e.n) continue;
          const xs = mk(`${plain(c.plot.name)} (sorted)`, yc?.units ?? "", "X", e.x.map(r6));
          const frac = mk(`${plain(c.plot.name)} (cumulative fraction)`, "", "Y", e.count.map((k) => r6(k / e.n)));
          made.push({ sheetId: sheet.id, cols: [xs, frac], x: xs, y: frac, name: c.plot.name, base: "", xTitle: titled(n === 1 ? (yc?.longName ? escapeMarkup(yc.longName) : c.plot.name) : "Value", yc?.units ?? ""), yTitle: "Cumulative fraction" });
        }
      }
      if (!made.length) return setError("The ticked plots hold no data.");
      const what = op === "fft" ? "FFT" : "CDF";
      oneUndoStep(() => {
        const newSheet: Sheet | null = output === "sheet" ? { id: uid(), name: sheetName(what), columns: made.flatMap((m) => m.cols) } : null;
        if (newSheet) {
          uniqueColumnNames([], newSheet.columns);
          st.addSheetObject(newSheet);
          for (const m of made) m.sheetId = newSheet.id;
        } else {
          const bySheet = new Map<string, Column[]>();
          for (const m of made) bySheet.set(m.sheetId, [...(bySheet.get(m.sheetId) ?? []), ...m.cols]);
          for (const [sheetId, cols] of bySheet) {
            uniqueColumnNames(useStore.getState().project.sheets.find((x) => x.id === sheetId)?.columns ?? [], cols);
            st.appendColumns(sheetId, cols);
          }
        }
        // a spectrum whose columns were renamed "… 2" is named the same way on the figure
        for (const m of made) if (m.base && m.y.longName.startsWith(m.base)) m.name += m.y.longName.slice(m.base.length);
        const where = quoted(made.map((m) => m.sheetId));
        if (place === "none") {
          if (!newSheet) toast(`${what}: new columns in ${where}`);
          return;
        }
        // a spectrum or a distribution has axes of its own: a new panel below the others, or a figure of its own
        const g = place === "figure" ? useStore.getState().addGraph(`${what} of ${graph.name}`) : graphId;
        const layerId = place === "figure" ? useStore.getState().project.graphs.find((x) => x.id === g)!.layers[0].id : useStore.getState().addLayer(g);
        for (const m of made)
          useStore.getState().addPlot(g, layerId, "line", { sheetId: m.sheetId, xColId: m.x.id, yColId: m.y.id }, m.name, (pl) => {
            if (op === "cdf") pl.line = { ...pl.line, connect: "stepH" };
          });
        useStore.getState().updateLayer(g, layerId, (l) => {
          l.axes.x.title = made[0].xTitle;
          l.axes.y.title = made[0].yTitle;
          if (place === "panel") l.name = uniqueName(op === "fft" ? "Spectrum" : "CDF", graph.layers.map((x) => x.name));
        });
        useStore.getState().setSelection({ kind: "layer", graphId: g, layerId });
        toast(`${what} drawn in ${place === "panel" ? "a new panel" : "a new figure"}; the columns are in ${where}`);
      });
      return close();
    }

    if (!isCurveOp(op) && op !== "math") return;
    const onto = op === "interpolate" ? curves.find((c) => c.plot.id === target) : undefined;
    if (op === "interpolate" && !onto) return setError("Choose the curve whose x values to interpolate onto.");
    const ontoCols = onto ? curveColumns(p, onto) : undefined;
    const withCurve = op === "math" && o.mathWith === "curve" ? others.find((c) => c.plot.id === target) : undefined;
    if (op === "math" && o.mathWith === "curve") {
      if (!withCurve) return setError("Choose the other curve.");
      if (chosen.some((c) => c.plot.id === withCurve.plot.id)) return setError(`“${plain(withCurve.plot.name)}” is the other curve: untick it in the list.`);
    }
    if (op === "math" && o.mathWith === "number" && !Number.isFinite(o.mathValue)) return setError("Type the number.");
    if (op === "math" && o.mathWith === "number" && o.mathOp === "div" && o.mathValue === 0) return setError("Dividing by zero leaves no values.");
    const withData = withCurve ? getPlotData(p, withCurve.plot) : undefined;
    const withUnits = withCurve ? (curveColumns(p, withCurve).yc?.units ?? "") : null;

    // one result per curve, with the sheet and X column it lines up with row for row
    // the column gets a plain name, the plot drawn from it the same name in markup
    const results = chosen.map((c) => {
      const src = curveColumns(p, c);
      const home = ontoCols ?? src;
      const yUnits = src.yc?.units ?? "";
      const col =
        op === "math"
          ? mk(mathName(plain(c.plot.name), o.mathOp, withCurve ? plain(withCurve.plot.name) : o.mathValue), mathUnits(o.mathOp, yUnits, withUnits), "Y", curveMath(src.x, src.y, o.mathOp, withData ?? o.mathValue).map(r6))
          : mk(`${plain(c.plot.name)} (${RESULT_SUFFIX[op]})`, resultUnits(op, yUnits, src.xc?.units), "Y", applyCurveOp(op, src.x, src.y, o, ontoCols?.x).map(r6));
      const plotName = op === "math" ? mathName(c.plot.name, o.mathOp, withCurve ? withCurve.plot.name : o.mathValue) : `${c.plot.name} (${RESULT_SUFFIX[op]})`;
      return { c, col, home, plotName };
    });
    if (results.every((r) => r.col.values.every((v) => v === null))) return setError(withCurve ? "The curves do not overlap in x: nothing to compute." : "The ticked curves hold no data.");

    oneUndoStep(() => {
      const sources: PlotSource[] = [];
      let newSheet: Sheet | null = null;
      if (output === "sheet") {
        // a new sheet: each X column once, followed by the results that go with it
        const cols: Column[] = [];
        const xOf = new Map<string, Column>();
        for (const r of results) {
          let x = xOf.get(r.home.xKey);
          if (!x) {
            x = r.home.xc ? mk(r.home.xc.longName || "X", r.home.xc.units, "X", [...r.home.xc.values]) : mk("Row", "", "X", r.home.x);
            xOf.set(r.home.xKey, x);
            cols.push(x);
          }
          cols.push(r.col);
          sources.push({ sheetId: "", xColId: x.id, yColId: r.col.id });
        }
        newSheet = { id: uid(), name: sheetName(ANALYSIS_LABELS[op]), columns: cols };
        const added = uniqueColumnNames([], cols);
        results.forEach((r) => (r.plotName += added[cols.indexOf(r.col)] ?? ""));
        for (const s of sources) s.sheetId = newSheet.id;
        st.addSheetObject(newSheet);
      } else {
        // beside the data: each result goes to the sheet whose rows it follows
        const bySheet = new Map<string, Column[]>();
        for (const r of results) {
          if (!r.home.sheet) continue;
          bySheet.set(r.home.sheet.id, [...(bySheet.get(r.home.sheet.id) ?? []), r.col]);
          sources.push({ sheetId: r.home.sheet.id, xColId: r.home.xc?.id ?? null, yColId: r.col.id });
        }
        for (const [sheetId, cols] of bySheet) {
          const added = uniqueColumnNames(useStore.getState().project.sheets.find((x) => x.id === sheetId)?.columns ?? [], cols);
          for (const r of results) {
            const k = cols.indexOf(r.col);
            if (k >= 0) r.plotName += added[k];
          }
          st.appendColumns(sheetId, cols);
        }
      }
      if (toGraph) {
        // each result joins the panel of its curve; adding a plot brings the graph back to the front
        const typeOf = (t: PlotType): PlotType => (op === "normalize" || op === "math" ? t : "line");
        results.forEach((r, k) => sources[k] && st.addPlot(graphId, r.c.layer.id, typeOf(r.c.plot.type), sources[k], r.plotName));
        if (!newSheet) toast(`${n === 1 ? `“${results[0].col.longName}”` : `${n} curves`} added to the graph; the ${n === 1 ? "column is" : "columns are"} in ${quoted(sources.map((s) => s.sheetId))}`);
      } else if (!newSheet) {
        toast(`${n} ${n === 1 ? "column" : "columns"} added to ${quoted(sources.map((s) => s.sheetId))}`);
      }
    });
    close();
  };

  const ownAxes = op === "fft" || op === "cdf";
  return (
    <Dialog
      title={ANALYSIS_LABELS[op]}
      info={analysisInfo(op, true)}
      onClose={close}
      width={660}
      actions={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" onClick={run}>
            Run
          </button>
        </>
      }
    >
      <div style={{ display: "grid", gridTemplateColumns: `${byGroup ? 290 : 230}px minmax(0, 1fr)`, gap: "0 20px" }}>
        <div>
          <div className="group-title">{use === "values" ? "Plots" : "Curves"} of “{graph.name}”</div>
          <div style={{ border: "1px solid var(--border)", borderRadius: 3, padding: 4, maxHeight: 220, overflow: "auto", marginBottom: 8 }}>
            {curves.map((c) => (
              <label key={c.plot.id} className="check" style={{ padding: "2px 4px" }}>
                <input type="checkbox" checked={picked.includes(c.plot.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, c.plot.id] : picked.filter((k) => k !== c.plot.id))} />
                <span style={{ width: 9, height: 9, borderRadius: 2, background: c.plot.color, flex: "none" }} />
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label(c)}</span>
                {byGroup && (
                  <input
                    className="input"
                    style={{ width: 96, flex: "none" }}
                    aria-label={`Group of ${label(c)}`}
                    title="The group this curve is averaged with: curves with the same text here make one mean, named after it"
                    disabled={!picked.includes(c.plot.id)}
                    value={groupText[c.plot.id] ?? replicateStem(plain(c.plot.name))}
                    onChange={(e) => setGroupText({ ...groupText, [c.plot.id]: e.target.value })}
                  />
                )}
              </label>
            ))}
            {!curves.length && <div className="note">This graph has no {use === "values" ? "plots" : "curves"} that read sheet columns.</div>}
          </div>
        </div>
        <div>
          {op === "average" && (
            <Row label="" title="Replicates are recognized by their names: WT r1, WT r2 and WT r3 are the group WT. The group of each curve stands beside it in the list and can be changed.">
              <CheckField label="One mean per group" checked={byGroup} onChange={setByGroup} />
            </Row>
          )}
          <OptionFields op={op} o={o} set={(patch) => setO((cur) => ({ ...cur, ...patch }))} />
          {op === "math" && (
            <>
              <Row label="Operation" title="What is done to every y value of each ticked curve">
                <Segmented<MathOp> value={o.mathOp} options={(["add", "sub", "mul", "div"] as const).map((m) => ({ value: m, label: MATH_SIGN[m] }))} onChange={(mathOp) => setO((cur) => ({ ...cur, mathOp }))} />
              </Row>
              <Row label="With">
                <Segmented value={o.mathWith} options={[{ value: "number", label: "A number" }, { value: "curve", label: "Another curve" }]} onChange={(mathWith) => setO((cur) => ({ ...cur, mathWith }))} />
              </Row>
              {o.mathWith === "number" ? (
                <Row label="Number">
                  <NumberField value={o.mathValue} onCommit={(mathValue) => setO((cur) => ({ ...cur, mathValue }))} style={{ width: 90 }} />
                </Row>
              ) : (
                <Row label="Curve" title="Read at the x values of each ticked curve (linear interpolation). A fitted curve can be chosen, for example a baseline.">
                  <SelectField value={target} options={others.map((c) => ({ value: c.plot.id, label: label(c) }))} onChange={setTarget} />
                </Row>
              )}
            </>
          )}
          {op === "interpolate" && (
            <Row label="Onto the x of" title="The ticked curves are evaluated at the x values of this curve">
              <SelectField value={target} options={curves.map((c) => ({ value: c.plot.id, label: label(c) }))} onChange={setTarget} />
            </Row>
          )}
          <Row label="Result" title="Beside the data: new columns in the sheet the data came from, named after the curve. New sheet: a sheet of its own.">
            <Segmented value={output} options={[{ value: "columns", label: "Beside the data" }, { value: "sheet", label: "New sheet" }]} onChange={setOutput} />
          </Row>
          {op === "average" && (
            <Row label="On the graph">
              <SelectField<AddMean>
                value={addMean}
                options={[
                  { value: "sd", label: "Mean with SD band" },
                  { value: "sem", label: "Mean with SEM band" },
                  { value: "sdBars", label: "Mean with SD bars" },
                  { value: "semBars", label: "Mean with SEM bars" },
                  { value: "mean", label: "Mean only" },
                  { value: "none", label: "Nothing (columns only)" },
                ]}
                onChange={setAddMean}
              />
            </Row>
          )}
          {op === "average" && (
            <Row label="" title="The averaged curves stay on the graph, unticked in its Plots list: tick them there to see them again.">
              <CheckField label="Hide the averaged curves" checked={hideCurves && addMean !== "none"} disabled={addMean === "none"} onChange={setHideCurves} />
            </Row>
          )}
          {ownAxes && (
            <Row label="On the graph" title={op === "fft" ? "A spectrum has a frequency axis, so it cannot share the panel of its curve." : "A cumulative distribution has axes of its own, so it cannot share the panel of its plot."}>
              <SelectField<Place>
                value={place}
                options={[
                  { value: "panel", label: "A new panel of this figure" },
                  { value: "figure", label: "A new figure" },
                  { value: "none", label: "Nothing (columns only)" },
                ]}
                onChange={setPlace}
              />
            </Row>
          )}
          {(isCurveOp(op) || op === "math") && (
            <Row label="">
              <CheckField label="Add the result to the graph" checked={toGraph} onChange={setToGraph} />
            </Row>
          )}
          {error && <div style={{ color: "var(--danger)", fontSize: 11.5 }}>{error}</div>}
        </div>
      </div>
    </Dialog>
  );
}
