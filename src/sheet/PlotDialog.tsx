import { useMemo, useState } from "react";
import { Dialog } from "../ui/Dialog";
import { Row, SelectField, Segmented } from "../ui/Fields";
import { useDialogs } from "../app/dialogs";
import { oneUndoStep, useStore } from "../model/store";
import { columnLetter } from "../model/defaults";
import { sheetSelectionRef, DESIGNATION_LABEL } from "./SheetView";
import type { PlotSource } from "../model/types";
import { isMatrixType } from "../graph/inspector/PlotSourceFields";
import { defaultMatrixSource } from "../graph/matrix";
import { PLOT_KINDS, PLOT_KIND_GROUPS, plotKind } from "../graph/plotKinds";
import { PlotKindIcon } from "./PlotKindIcon";
import { LONG_RECORDING_ROWS, previewGraph, previewSample, sheetRows } from "./plotPreview";
import { layoutGraph } from "../graph/layout";
import { GraphSvg } from "../graph/render/GraphSvg";
import { isDateColumn } from "../model/dates";
import { defaultYColumns, groupColumns, hasNumbers, inSheetOrder, isTextColumn, yErrorColumnOf } from "../model/plotSetup";
import { hasRepeatedX, splitCandidates, splitDefaults, splitTable, splitValues } from "../model/splitBy";
import { splitTitles } from "../model/store";

export function PlotDialog({ sheetId }: { sheetId: string }) {
  const close = () => useDialogs.getState().setPlotDialog(null);
  const sheet = useStore((s) => s.project.sheets.find((x) => x.id === sheetId));
  const graphs = useStore((s) => s.project.graphs);
  const activeTab = useStore((s) => s.ui.activeTab);

  // a long-format sheet (a text column of conditions that repeat) opens split by that column, unless columns were picked in the sheet
  const longFormat = useMemo(() => {
    if (!sheet) return null;
    const sel = sheetSelectionRef.sheetId === sheetId ? sheetSelectionRef.cols : [];
    return sel.length ? null : splitDefaults(sheet);
  }, [sheet, sheetId]);

  const initialY = useMemo(() => {
    if (!sheet) return [];
    if (longFormat) return longFormat.yIds;
    const sel = sheetSelectionRef.sheetId === sheetId ? sheetSelectionRef.cols : [];
    const fromSel = sel.filter((i) => sheet.columns[i] && sheet.columns[i].designation !== "X" && sheet.columns[i].designation !== "yErr" && sheet.columns[i].designation !== "xErr" && sheet.columns[i].designation !== "label");
    if (fromSel.length) return fromSel.map((i) => sheet.columns[i].id);
    return defaultYColumns(sheet);
  }, [sheet, sheetId, longFormat]);

  // histograms, boxes and the like take no X: every column of values is a group, also the one imported as "X"
  const initialGroups = useMemo(() => {
    if (!sheet) return [];
    if (longFormat) return longFormat.yIds;
    const sel = sheetSelectionRef.sheetId === sheetId ? sheetSelectionRef.cols : [];
    const fromSel = sel.filter((i) => sheet.columns[i] && !["yErr", "xErr", "label"].includes(sheet.columns[i].designation));
    if (fromSel.length) return fromSel.map((i) => sheet.columns[i].id);
    return groupColumns(sheet).map((c) => c.id);
  }, [sheet, sheetId, longFormat]);

  const initialX = useMemo(() => {
    if (!sheet) return "";
    if (longFormat) return longFormat.xId;
    const sel = sheetSelectionRef.sheetId === sheetId ? sheetSelectionRef.cols : [];
    const firstY = sel.length ? Math.min(...sel) : sheet.columns.length;
    let x = sheet.columns.find((c) => c.designation === "X")?.id ?? "";
    for (let i = firstY; i >= 0; i--)
      if (sheet.columns[i]?.designation === "X" || sheet.columns[i]?.designation === "label") {
        x = sheet.columns[i].id;
        break;
      }
    // the only column of a sheet is plotted against the row number, not against itself
    return initialY.includes(x) ? "" : x;
  }, [sheet, sheetId, initialY, longFormat]);

  const [xyIds, setXyIds] = useState<string[]>(initialY);
  const [groupIds, setGroupIds] = useState<string[]>(initialGroups);
  // the error column of each Y column: what the user chose here, else the one marked or named as its errors
  const [errChoice, setErrChoice] = useState<Record<string, string>>({});
  const [xId, setXId] = useState<string>(initialX);
  // a table of exactly three columns of numbers is a list of points for a map (x, y, value), not a grid
  const [xyzCol] = useState(() => {
    const cols = sheet ? sheet.columns.filter(hasNumbers) : [];
    return cols.length === 3 && cols[0].id === initialX && !cols.slice(1).every((c) => c.longName.trim() !== "" && Number.isFinite(Number(c.longName))) ? cols[2].id : "";
  });
  const [zId, setZId] = useState<string>(xyzCol);
  const [layoutMode, setLayoutMode] = useState<"block" | "xyz">(xyzCol ? "xyz" : "block");
  // a long recording is a line: 200 000 symbols are a slow, solid band
  const [kindId, setKindId] = useState(() => (sheet && sheetRows(sheet) > LONG_RECORDING_ROWS ? "line" : "scatter"));
  const [splitId, setSplitId] = useState<string>(longFormat?.byId ?? "");
  const [repeats, setRepeats] = useState<"mean" | "points">("mean");
  const kind = plotKind(kindId);
  const type = kind.type;
  const groupKind = type === "histogram" || type === "box";
  const yIds = groupKind ? groupIds : xyIds;
  const setYIds = (ids: string[]) => (groupKind ? setGroupIds : setXyIds)(sheet ? inSheetOrder(sheet, ids) : ids);
  const withErrors = type === "scatter" || type === "line" || type === "lineScatter" || type === "bar";
  const errOf = (yId: string): string => {
    if (yId in errChoice) return errChoice[yId];
    const i = sheet ? sheet.columns.findIndex((c) => c.id === yId) : -1;
    return (sheet && i >= 0 ? yErrorColumnOf(sheet, i, true) : null) ?? "";
  };
  // columns in other units than the first ticked one: offered on a right Y axis (two quantities, two axes)
  const xyKind = type === "scatter" || type === "line" || type === "lineScatter";
  const unitGroups = useMemo(() => {
    if (!sheet || !xyKind) return [];
    const by = new Map<string, string[]>();
    for (const id of yIds) {
      const c = sheet.columns.find((x) => x.id === id);
      if (!c) continue;
      const u = c.units.trim();
      by.set(u, [...(by.get(u) ?? []), id]);
    }
    return [...by.entries()].map(([units, ids]) => ({ units, ids }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet, xyKind, yIds.join(",")]);
  // "auto": two quantities with units go on two axes; the user sees it in the preview and can choose otherwise
  const [rightChoice, setRightChoice] = useState<string | null>(null);
  const [xByRow, setXByRow] = useState(false);
  const unitKey = (g: { units: string }) => "u:" + g.units;
  const rightUnits = unitGroups.length < 2 ? "" : rightChoice !== null && (rightChoice === "" || unitGroups.slice(1).some((g) => unitKey(g) === rightChoice)) ? rightChoice : unitGroups.length === 2 && unitGroups.every((g) => g.units) ? unitKey(unitGroups[1]) : "";
  const rightAxis = unitGroups.length >= 2 && rightUnits !== "" ? (unitGroups.find((g, i) => i > 0 && unitKey(g) === rightUnits)?.ids ?? []) : [];
  const rightKey = rightAxis.join(",");
  const yErr = withErrors ? Object.fromEntries(yIds.map((id) => [id, errOf(id) || null])) : undefined;
  const yErrKey = JSON.stringify(yErr ?? null);
  const project = useStore((s) => s.project);
  // split by a text column: the groups become columns of a copy of the sheet for the preview, of the sheet itself on Plot
  const paired = kind.id === "paired"; // rows are subjects: splitting a long table would lose which value belongs to whom
  const canSplit = !paired && (type === "scatter" || type === "line" || type === "lineScatter" || type === "bar" || type === "histogram" || type === "box");
  const splitOn = canSplit && !!splitId;
  const splitX = groupKind ? null : xId || null;
  const yKey = yIds.join(",");
  const split = useMemo(() => {
    if (!sheet || !splitOn) return null;
    const made = splitTable(sheet, { byId: splitId, xId: splitX, yIds, repeats });
    if (!made || !made.plots.length) return null;
    const withCols = { ...sheet, columns: [...sheet.columns, ...made.columns] };
    return { made, sheet: withCols, project: { ...project, sheets: project.sheets.map((s) => (s.id === sheet.id ? withCols : s)) } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, sheet, splitOn, splitId, splitX, yKey, repeats]);
  const [target, setTarget] = useState<string>(activeTab?.kind === "graph" ? activeTab.id : "new");
  const targetGraph = graphs.find((g) => g.id === target);
  const [layerId, setLayerId] = useState<string>("new");

  // a long sheet is previewed from a sample of its rows (matrix kinds read rows as a grid and keep them all)
  const sample = useMemo(() => (sheet ? previewSample(project, sheet) : null), [project, sheet]);
  // the figure these choices would give, drawn from the real columns (never added to the project)
  const preview = useMemo(() => {
    if (!sheet) return null;
    try {
      if (splitOn) {
        if (!split) return null;
        const p = split.made.plots;
        const g = previewGraph(split.project, split.sheet, {
          kind,
          yIds: p.map((x) => x.yColId),
          xId: null,
          zId: null,
          matrixMode: layoutMode,
          yErr: Object.fromEntries(p.map((x) => [x.yColId, x.yErrColId])),
          xOf: Object.fromEntries(p.map((x) => [x.yColId, x.xColId])),
          names: Object.fromEntries(p.map((x) => [x.yColId, x.name])),
          titles: splitTitles(sheet, { xId: splitX, yIds }, type),
        });
        return g ? layoutGraph(split.project, g) : null;
      }
      const from = sample && !isMatrixType(kind.type) ? sample : { project, sheet };
      const g = previewGraph(from.project, from.sheet, { kind, yIds, xId: xId || null, zId: zId || null, matrixMode: layoutMode, yErr, rightAxis, xByRow });
      return g ? layoutGraph(from.project, g) : null;
    } catch {
      return null;
    }
    // yErr is rebuilt on every render: its text stands in for it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, sheet, sample, kind, yIds, xId, zId, layoutMode, yErrKey, splitOn, split, rightKey, xByRow]);

  if (!sheet) return null;
  const matrix = isMatrixType(type);
  const xyz = matrix && layoutMode === "xyz";
  const needsZ = xyz || type === "scatter3d";
  const noXy = type === "histogram" || type === "box";
  // a sheet without a single number (empty, or names only) cannot be plotted: say that rather than ask for columns
  const noNumbers = !sheet?.columns.some((c) => c.values.some((v) => typeof v === "number"));
  const ready = splitOn ? !!split : matrix && !xyz ? true : needsZ ? yIds.length === 1 && !!zId : yIds.length > (paired ? 1 : 0);
  const splitCols = canSplit ? splitCandidates(sheet) : [];
  const splitCol = splitOn ? sheet.columns.find((c) => c.id === splitId) : undefined;
  const splitRepeats = splitOn && !!splitX && hasRepeatedX(sheet, splitId, splitX);

  const doPlot = () => {
    if (!ready) return;
    const t = target === "new" ? null : { graphId: target, layerId: layerId || "new" };
    // the new graph and its plots are one undo step
    oneUndoStep(() => {
      const st = useStore.getState();
      if (splitOn) st.plotSplit(sheetId, { byId: splitId, xId: splitX, yIds, repeats }, t, type, kind.apply);
      else if (matrix || type === "scatter3d") {
        const graphId = t?.graphId ?? st.addGraph();
        const lid = t?.layerId ?? useStore.getState().project.graphs.find((g) => g.id === graphId)?.layers[0].id ?? "new";
        const src: PlotSource = { sheetId, xColId: xId || null, yColId: yIds[0] ?? "", zColId: zId || null };
        if (matrix) src.matrix = { ...defaultMatrixSource(sheet), mode: layoutMode, zColId: zId || null };
        useStore.getState().addPlot(graphId, lid, type, src, undefined, kind.apply);
      } else st.plotColumns(sheetId, yIds, noXy ? null : xId || null, t, type, kind.apply, yErr || rightAxis.length || xByRow ? { yErr, rightAxis, xByRow } : undefined);
    });
    close();
  };

  const colLabel = (i: number) => {
    const c = sheet.columns[i];
    const d = DESIGNATION_LABEL[c.designation];
    return `${columnLetter(i)}${d ? ` (${d})` : ""}${c.longName ? ` — ${c.longName}` : ""}`;
  };
  const colOpts = sheet.columns.map((c, i) => ({ value: c.id, label: colLabel(i) }));
  const numeric = new Set(sheet.columns.filter(hasNumbers).map((c) => c.id));
  const xCol = sheet.columns.find((c) => c.id === xId);
  const dateX = xyKind && !!xCol && isDateColumn(xCol);
  const textXNote = xyKind && xCol && isTextColumn(xCol) && !(dateX && !xByRow) ? "The X column holds text: the points are placed row by row, with the text as tick labels." : "";

  return (
    <Dialog
      title="Plot columns"
      onClose={close}
      width={840}
      actions={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" onClick={doPlot} disabled={!ready}>
            Plot
          </button>
        </>
      }
    >
      <div className="plot-dialog">
      <div className="plot-gallery">
        {PLOT_KIND_GROUPS.map((group) => (
          <div key={group}>
            <div className="gallery-label">{group}</div>
            <div className="gallery-tiles">
              {PLOT_KINDS.filter((k) => k.group === group).map((k) => (
                <button
                  key={k.id}
                  type="button"
                  className={"gallery-tile" + (k.id === kindId ? " on" : "")}
                  title={k.hint}
                  aria-pressed={k.id === kindId}
                  onClick={() => {
                    setKindId(k.id);
                    // kinds with a single Y column keep the first ticked one
                    if ((k.type === "scatter3d" || isMatrixType(k.type)) && xyIds.length > 1) setXyIds(xyIds.slice(0, 1));
                  }}
                  onDoubleClick={() => ready && doPlot()}
                >
                  <PlotKindIcon id={k.id} />
                  <span>{k.label}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
        <div className="note" style={{ marginTop: 10 }}>{kind.hint}</div>
      </div>
      <div className="plot-side">
      <div className="plot-preview" aria-label="Preview">
        {preview ? <GraphSvg layout={preview} background widthCss="100%" heightCss="100%" /> : <span className="note">{noNumbers ? "This sheet has no numbers yet: paste or import data" : ready ? "No preview for these columns" : "Choose the columns to see a preview"}</span>}
      </div>
      {matrix && (
        <Row label="Data layout" title="Column block: the Y columns of the sheet form the Z grid — each column is one X position (numeric column names give the X values), each row one Y position, and an X column gives the Y values of the rows. Adjustable in the plot inspector.">
          <Segmented value={layoutMode} options={[{ value: "block", label: "Column block (Z grid)" }, { value: "xyz", label: "X, Y, Z columns" }]} onChange={setLayoutMode} />
        </Row>
      )}
      {(!matrix || xyz) && !noXy && (
        <Row label="X column">
          <SelectField value={xId} options={[{ value: "", label: "Row index" }, ...colOpts]} onChange={setXId} />
        </Row>
      )}
      {(!matrix || xyz) && (
        <Row label={noXy ? "Data columns" : needsZ ? "Y column" : "Y columns"}>
          <div style={{ border: "1px solid var(--border)", borderRadius: 3, padding: 4, maxHeight: 132, overflow: "auto", width: "100%" }}>
            {sheet.columns.map((c, i) => (
              <label key={c.id} className="check" style={{ padding: "2px 4px" }}>
                <input
                  type={needsZ ? "radio" : "checkbox"}
                  name="ycol"
                  checked={yIds.includes(c.id)}
                  onChange={(e) => setYIds(needsZ ? [c.id] : e.target.checked ? [...yIds, c.id] : yIds.filter((id) => id !== c.id))}
                />
                <span>{colLabel(i)}</span>
                {!hasNumbers(c) && <span className="hint" style={{ marginLeft: 6 }}>no numbers</span>}
              </label>
            ))}
          </div>
        </Row>
      )}
      {paired && yIds.length < 2 && <div className="note">Tick at least two columns: one for each measurement of the same subjects.</div>}
      {splitCols.length > 0 && (
        <Row label="Split by" title="For a table with one row per measurement: one curve (or one box, one histogram) for each value of this column. The split data is added to the sheet as new columns, which the figure then reads, so fits and comparisons work on them like on any column.">
          <SelectField value={splitOn ? splitId : ""} options={[{ value: "", label: "None" }, ...splitCols.map((c) => ({ value: c.id, label: `${colLabel(sheet.columns.indexOf(c))} (${splitValues(c).length} values)` }))]} onChange={setSplitId} />
        </Row>
      )}
      {splitRepeats && (
        <Row label="Repeats" title="Rows of one group that share an X value (replicates): plot their mean with the standard deviation as error bars, or every row as its own point.">
          <Segmented value={repeats} options={[{ value: "mean", label: "Mean ± SD" }, { value: "points", label: "Every point" }]} onChange={setRepeats} />
        </Row>
      )}
      {splitOn && split && splitCol && (
        <div className="note">
          {split.made.plots.length} {groupKind ? "groups" : "curves"}, one per value of {splitCol.longName || "the column"}. Their data is added to this sheet as new columns.
        </div>
      )}
      {withErrors && !splitOn && yIds.length > 0 && (
        <Row label="Error bars" title="The column that holds the errors (SD, SEM …) of each plotted column, drawn as error bars. A column marked Y error in the sheet, or named like one, is offered here; choose None to plot without.">
          <div style={{ display: "flex", flexDirection: "column", gap: 4, width: "100%", maxHeight: 122, overflow: "auto" }}>
            {yIds.map((id) => {
              const i = sheet.columns.findIndex((c) => c.id === id);
              if (i < 0) return null;
              return (
                <div key={id} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  {yIds.length > 1 && (
                    <span className="hint" style={{ flex: "0 0 38%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={colLabel(i)}>
                      {sheet.columns[i].longName || columnLetter(i)}
                    </span>
                  )}
                  <SelectField
                    value={errOf(id)}
                    options={[{ value: "", label: "None" }, ...colOpts.filter((o) => o.value !== id && o.value !== xId && numeric.has(o.value))]}
                    onChange={(v) => setErrChoice({ ...errChoice, [id]: v })}
                    style={{ flex: 1, minWidth: 0 }}
                  />
                </div>
              );
            })}
          </div>
        </Row>
      )}
      {!splitOn && unitGroups.length >= 2 && (
        <Row label="Right Y axis" title="The ticked columns are in different units. Columns chosen here get a Y axis of their own on the right of the figure, titled after them; the others stay on the left axis. A plot can be moved between the axes later with a right-click.">
          <SelectField
            value={rightUnits}
            options={[
              { value: "", label: "None: one axis for all" },
              ...unitGroups.slice(1).map((g) => ({ value: unitKey(g), label: `${g.ids.map((id) => sheet.columns.find((c) => c.id === id)?.longName || "column").join(", ")}${g.units ? ` (${g.units})` : ""}` })),
            ]}
            onChange={setRightChoice}
          />
        </Row>
      )}
      {dateX && (
        <Row label="Dates" title="The X column holds dates. By date: each point stands at its date, so measurements taken days or months apart keep their distance, and fits run in days. By row: the points are evenly spaced, with the dates as tick labels.">
          <SelectField
            value={xByRow ? "row" : "date"}
            options={[
              { value: "date", label: "By date" },
              { value: "row", label: "By row, evenly spaced" },
            ]}
            onChange={(v) => setXByRow(v === "row")}
          />
        </Row>
      )}
      {textXNote && <div className="note">{textXNote}</div>}
      {needsZ && (
        <Row label="Z column">
          <SelectField value={zId} options={[{ value: "", label: "Choose…" }, ...colOpts]} onChange={setZId} />
        </Row>
      )}
      <Row label="Target">
        <SelectField
          value={target}
          options={[{ value: "new", label: "New graph" }, ...graphs.map((g) => ({ value: g.id, label: g.name }))]}
          onChange={(v) => {
            setTarget(v);
            setLayerId("new");
          }}
        />
      </Row>
      {targetGraph && (
        <Row label="Layer">
          <SelectField value={layerId} options={[{ value: "new", label: "New layer (below the existing ones)" }, ...targetGraph.layers.map((l) => ({ value: l.id, label: `Add to ${l.name}${l.hidden ? " (hidden)" : ""}` }))]} onChange={setLayerId} />
        </Row>
      )}
      </div>
      </div>
    </Dialog>
  );
}
