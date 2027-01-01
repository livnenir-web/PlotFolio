import { automaticNames, followSourceNames, oneUndoStep, useStore } from "../../model/store";
import { MAX_CANVAS_MM, columnLetter, defaultColormap, newAxis } from "../../model/defaults";
import { JOURNAL_WIDTHS_MM, JOURNAL_WIDTH_LABELS, fitToPageWidth } from "../journalWidth";
import type { Axis, BandConnect, DataLabels, Graph, Layer, LineConnect, LineStyle, MarkerShape, NumberFormat, Plot, Selection, TextItem } from "../../model/types";
import { CheckField, ColorField, FontFields, Group, InTab, InspectorPanel, NumberField, OpacityField, PanelTabs, RangeInput, Row, Segmented, SelectField, TextField } from "../../ui/Fields";
import { Icon } from "../../ui/Icon";
import { reorderRow } from "../../ui/reorder";
import { axisLookOf, layoutGraph, layoutLayer, type LayerLayout } from "../layout";
import { useMemo, useRef, useState } from "react";
import { SYMBOL_LIST, markupToPlain } from "../textMarkup";
import { defaultHistogramOptions, sharesBins } from "../data";
import { shapeSmoothing } from "../paths";
import { StoredFitLabelFields } from "../../fit/FitLabelFields";
import { useDialogs } from "../../app/dialogs";
import { validateFunction } from "../functionPlot";
import { isLogScale } from "../ticks";
import { formatDate, parseDate } from "../../model/dates";
import type { CoordMode, LineEnd, Shape, TextStyle } from "../../model/types";
import { lineEndOf } from "../paths";

/** mm ⇄ axis-units switch for a positioned object; converts the stored values so the object stays put. */
function CoordModeField({ graph, layer, mode, onSwitch }: { graph: Graph; layer: Layer; mode: CoordMode; onSwitch: (to: CoordMode, ll: ReturnType<typeof layoutLayer>) => void }) {
  const sheets = useStore((s) => s.project.sheets);
  const ll = useMemo(() => layoutLayer(useStore.getState().project, layer), [sheets, layer]);
  void graph;
  return (
    <Row label="Position in" title="Millimeters on the canvas, or values on this layer's axes (the object then follows the axis range)">
      <Segmented
        value={mode}
        options={[
          { value: "mm", label: "mm" },
          { value: "data", label: "Axis units" },
        ]}
        onChange={(v) => v !== mode && onSwitch(v, ll)}
      />
    </Row>
  );
}
import { confirmDialog } from "../../ui/confirm";
import { AddPlotBlock, PlotSourceFields, isMatrixType } from "./PlotSourceFields";
import { parseNumberList, remapSourceToSheet } from "./edits";
import { BreaksEditor } from "./BreaksEditor";
import { limitsForScale, switchAxisScale } from "../axisEdits";
import { formatCustomTicks, parseCustomTicks } from "../customTicks";
import { PALETTES, paletteIdOf } from "../../model/palettes";
import { groupMembers, groupOf } from "../../model/plotGroups";
import { fitCanvasToContent, withUnlinked } from "../panels";
import { PlotGroupSection, PlotList } from "./PlotGroups";
import { keyHint } from "../../app/shortcuts";
import { ALT_KEY, formatKeys, MOD_KEY } from "../../app/menuModel";
import { syncHistogramTitle, axisPartMoved, placeAxisPart, resetAxisPart, setLayerShown, setPlotShown, soloLayer, applyPalette, applyPlotStyle, applyStyleToPlots, copyPlotStyle, forEachTextStyle, hasLegendOrder, legendOrder, moveLegendEntry, pastedPlotStyle, placeLegendEntry, plotStyleOf, resetLegendOrder, textStylesOf } from "../../model/figure";
import { FONT_FAMILIES } from "../../ui/Fields";
import { loadImageSize, pickImageFile } from "../../io/images";
import { AnimationGroup } from "./AnimationFields";
import { BarFields, BoxFields, ColormapFields, ColorScaleFields, ContourFields, MatrixSourceFields, SurfaceFields, View3DFields } from "./PlotTypeFields";

export function GraphInspector({ graphId }: { graphId: string }) {
  const graph = useStore((s) => s.project.graphs.find((g) => g.id === graphId));
  const selection = useStore((s) => s.ui.selection);
  if (!graph) return null;
  const sel = "graphId" in selection && selection.graphId === graphId ? selection : ({ kind: "canvas", graphId } as Selection);
  const layer = "layerId" in sel ? graph.layers.find((l) => l.id === sel.layerId) : undefined;
  // every panel is keyed by the object it edits, so nothing typed for one object is carried over to the next
  if (sel.kind === "axis" && layer) return <AxisInspector key={layer.id + sel.axis} graph={graph} layer={layer} which={sel.axis} />;
  if (sel.kind === "plot" && layer) {
    const plot = layer.plots.find((p) => p.id === sel.plotId);
    if (plot) return <PlotInspector key={plot.id} graph={graph} layer={layer} plot={plot} />;
  }
  if (sel.kind === "legend" && layer) return <LegendInspector key={layer.id} graph={graph} layer={layer} />;
  if (sel.kind === "colorScale" && layer)
    return (
      <InspectorPanel key={layer.id} kind="colorScale" defaultOpen="Color scale">
        <Head icon="legend" title="Color scale" />
        <Breadcrumb graph={graph} layer={layer} />
        <ColorScaleFields graph={graph} layer={layer} />
      </InspectorPanel>
    );
  if (sel.kind === "text" && layer) {
    const t = layer.texts.find((x) => x.id === sel.textId);
    if (t) return <TextInspector key={t.id} graph={graph} layer={layer} text={t} />;
  }
  if (sel.kind === "shape" && layer) {
    const sh = layer.shapes?.find((x) => x.id === sel.shapeId);
    if (sh) return <ShapeInspector key={sh.id} graph={graph} layer={layer} shape={sh} />;
  }
  if (sel.kind === "layer" && layer) return <LayerInspector key={layer.id} graph={graph} layer={layer} />;
  return <CanvasInspector key={graph.id} graph={graph} />;
}

function Head({ icon, title, children }: { icon: string; title: string; children?: React.ReactNode }) {
  return (
    <div className="head">
      <Icon name={icon} size={14} /> <span style={{ flex: 1 }}>{title}</span>
      {children}
    </div>
  );
}

function Breadcrumb({ graph, layer }: { graph: Graph; layer?: Layer }) {
  const st = useStore;
  return (
    <>
    <div className="crumbs">
      <span onClick={() => st.getState().setSelection({ kind: "canvas", graphId: graph.id })}>{graph.name}</span>
      {layer && (
        <>
          <span className="sep">›</span>
          <span onClick={() => st.getState().setSelection({ kind: "layer", graphId: graph.id, layerId: layer.id })}>{layer.name}</span>
        </>
      )}
    </div>
    {layer?.hidden && <HiddenLayerNote graph={graph} layer={layer} />}
    </>
  );
}

/** "3 plots", with the hidden ones counted apart: "3 plots, 1 hidden". */
function plotCount(l: Layer): string {
  const hidden = l.plots.filter((p) => !p.visible).length;
  return `${l.plots.length} plot${l.plots.length === 1 ? "" : "s"}${hidden ? `, ${hidden} hidden` : ""}`;
}

/** Shown wherever a hidden layer or something in it is being edited: nothing of it is on the canvas, which would otherwise look like a fault. */
function HiddenLayerNote({ graph, layer }: { graph: Graph; layer: Layer }) {
  return (
    <div className="note hidden-note">
      <span>{layer.name} is hidden: it is not drawn or exported.</span>
      <button className="btn small" onClick={() => useStore.getState().updateLayer(graph.id, layer.id, (l) => setLayerShown(l, true))}>
        Show
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- canvas

/** The figure inspector in three parts: the page and its layers, the look of the whole figure, and its animation. */
const FIGURE_TABS = [
  { id: "figure", label: "Figure" },
  { id: "style", label: "Style" },
  { id: "animation", label: "Animation" },
];

// what the two boxes under the journal widths were left at: kept while the app runs, for every figure
const journalChoice = { resize: true, keepShape: false };

/** Journal width buttons: set the page to a column width and, if ticked, let the figure fill it. One undo step. */
function JournalWidthRows({ graph }: { graph: Graph }) {
  const widths = useStore((s) => s.project.defaults.journalWidthsMm) ?? JOURNAL_WIDTHS_MM;
  const [resize, setResize] = useState(journalChoice.resize);
  const [keepShape, setKeepShape] = useState(journalChoice.keepShape);
  const apply = (w: number) => {
    const st = useStore.getState();
    const g = st.project.graphs.find((x) => x.id === graph.id);
    if (!g) return;
    if (!resize) st.updateGraph(graph.id, (d) => void (d.canvas.widthMm = w));
    else {
      const fitted = fitToPageWidth(st.project, g, w, keepShape);
      st.updateGraph(graph.id, (d) => {
        d.canvas = fitted.canvas;
        d.layers = fitted.layers;
      });
    }
    // the page has another size: show all of it (after the view has drawn the new page)
    window.setTimeout(() => window.dispatchEvent(new CustomEvent("plotkit:zoom", { detail: "zoomFit" })), 60);
  };
  return (
    <>
      <Row label="Journal width" wrap title="Set the page to the width of a journal figure. With the box below ticked, the data areas stretch so the figure fills the page; text sizes and line widths stay as they are, in points. The widths can be changed in Settings.">
        {widths.map((w, i) => (
          <button key={i} className={"btn small" + (Math.abs(graph.canvas.widthMm - w) < 0.01 ? " on" : "")} title={`${w} mm`} onClick={() => apply(w)}>
            {JOURNAL_WIDTH_LABELS[i]}
          </button>
        ))}
      </Row>
      <Row label="">
        <CheckField label="Resize the plot to fill the page" checked={resize} onChange={(v) => { journalChoice.resize = v; setResize(v); }} />
      </Row>
      {resize && (
        <Row label="" title="Ticked: the data area keeps its proportions, so the figure also grows taller or shorter. Not ticked: only the width changes.">
          <CheckField label="Keep the plot's shape" checked={keepShape} onChange={(v) => { journalChoice.keepShape = v; setKeepShape(v); }} />
        </Row>
      )}
    </>
  );
}

function CanvasInspector({ graph }: { graph: Graph }) {
  const st = useStore;
  const sheets = useStore((s) => s.project.sheets);
  const update = (fn: (g: Graph) => void) => st.getState().updateGraph(graph.id, fn);
  const layout = useMemo(() => layoutGraph(st.getState().project, graph), [sheets, graph, st]);
  const soloAlt = useRef(false);
  return (
    <InspectorPanel kind="canvas" defaultOpen="Canvas" tabs={FIGURE_TABS}>
      <Head icon="chart" title={graph.name} />
      <PanelTabs />
      <Group title="Canvas" info="The canvas is the exported page. Anything placed outside it (drafts, supporting data) stays in the project and on screen, veiled, but is left out of every export. Figure size is set per layer (the data area). SVG exports have no background.">
        <Row label="Name">
          <TextField value={graph.name} onCommit={(v) => v.trim() && st.getState().renameGraph(graph.id, v.trim())} />
        </Row>
        <Row label="Width (mm)">
          <NumberField value={graph.canvas.widthMm} min={10} max={MAX_CANVAS_MM} step={1} onCommit={(v) => update((g) => void (g.canvas.widthMm = v))} />
        </Row>
        <JournalWidthRows graph={graph} />
        <Row label="Height (mm)">
          <NumberField value={layout.heightMm} min={10} max={MAX_CANVAS_MM} step={1} disabled={graph.canvas.autoHeight} onCommit={(v) => update((g) => void (g.canvas.heightMm = v))} />
        </Row>
        <Row label="">
          <CheckField label="Auto height (fit content)" checked={graph.canvas.autoHeight} onChange={(v) => update((g) => void (g.canvas.autoHeight = v))} />
        </Row>
        <Row label="">
          <button
            className="btn small"
            onClick={() =>
              update((g) => fitCanvasToContent(g, layout.content))
            }
          >
            Fit canvas to content
          </button>
        </Row>
        <Row label="Background">
          <ColorField value={graph.canvas.background} onChange={(v) => update((g) => void (g.canvas.background = v))} />
        </Row>
      </Group>
      <InTab tab="style">
        <FigureGroup graph={graph} />
      </InTab>
      <InTab tab="animation">
        <AnimationGroup graph={graph} />
      </InTab>
      <Group
        title="Layers"
        info="Click a layer to edit it. Drag one to change the drawing order: lower in the list draws on top. Untick a layer to hide it: it stays in the figure with its plots, but is not drawn or exported."
        right={
          <span style={{ display: "inline-flex", gap: 4 }}>
            <button className="btn small" title="Arrange the figure as a grid of panels (1 × 2, 2 × 2 …), adding the empty panels that are missing" onClick={() => useDialogs.getState().setPanelsDialog({ graphId: graph.id })}>
              Panels…
            </button>
            <button className="btn small" onClick={() => st.getState().setSelection({ kind: "layer", graphId: graph.id, layerId: st.getState().addLayer(graph.id) })}>
              Add
            </button>
          </span>
        }
      >
        {graph.layers.map((l) => (
          <div key={l.id} className="list-item" {...reorderRow(`layers:${graph.id}`, l.id, (from, to) => st.getState().moveLayer(graph.id, from, to))} onClick={() => st.getState().setSelection({ kind: "layer", graphId: graph.id, layerId: l.id })}>
            <Icon name="layer" size={13} style={{ opacity: l.hidden ? 0.4 : 1 }} />
            <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", opacity: l.hidden ? 0.55 : 1 }}>{l.name}</span>
            <span className="hint">{plotCount(l)}</span>
            <input
              type="checkbox"
              checked={!l.hidden}
              title={`Visible. With ${ALT_KEY}: show only this layer (again: all of them)`}
              onClick={(e) => {
                e.stopPropagation();
                soloAlt.current = e.altKey;
              }}
              onChange={(e) => {
                const v = e.target.checked;
                if (soloAlt.current) update((g) => soloLayer(g, l.id));
                else st.getState().updateLayer(graph.id, l.id, (x) => setLayerShown(x, v));
              }}
            />
          </div>
        ))}
      </Group>
      <Group>
        <button className="btn" onClick={() => useDialogs.getState().setExportDialog({ graphId: graph.id })}>
          <Icon name="export" size={13} /> Export as PNG / JPEG / SVG…
        </button>
      </Group>
    </InspectorPanel>
  );
}

/** Edits that touch the whole figure: one font for every text, one palette for every plot. */
function FigureGroup({ graph }: { graph: Graph }) {
  const st = useStore;
  const defaults = useStore((s) => s.project.defaults);
  const update = (fn: (g: Graph) => void) => st.getState().updateGraph(graph.id, fn);
  const styles = textStylesOf(graph);
  const fonts = new Set(styles.map((x) => x.font));
  const font = fonts.size === 1 ? styles[0].font : "";
  const colors = new Set(styles.map((x) => x.color));
  const plotColors = graph.layers.flatMap((l) => l.plots.map((p) => p.color));
  const nPlots = plotColors.length;
  // the palette currently in use: the one whose cycle matches every layer's plots in order
  const currentPalette =
    PALETTES.find((p) => graph.layers.every((l) => l.plots.every((pl, i) => pl.color.toLowerCase() === p.colors[i % p.colors.length].toLowerCase()))) ?? null;
  const resize = (fn: (pt: number) => number) =>
    update((g) => forEachTextStyle(g, (x) => void (x.sizePt = Math.max(1, Math.round(fn(x.sizePt) * 2) / 2))));
  return (
    <Group title="Whole figure">
      <Row label="Font" title="Font family of every text in the figure: axis titles, tick labels, legends, color-scale titles and text labels">
        <SelectField
          value={font}
          options={[...(font ? [] : [{ value: "", label: fonts.size > 1 ? "Mixed" : "—" }]), ...FONT_FAMILIES.map((f) => ({ value: f, label: f }))]}
          onChange={(f) => f && update((g) => forEachTextStyle(g, (x) => void (x.font = f)))}
        />
      </Row>
      <Row label="Text sizes" title="Make every text in the figure smaller or larger by 1 pt, or set them all to one size">
        <button className="btn small" onClick={() => resize((pt) => pt - 1)}>
          −1 pt
        </button>
        <button className="btn small" onClick={() => resize((pt) => pt + 1)}>
          +1 pt
        </button>
        <NumberField value={null} placeholder="all = …" step={0.5} min={1} onCommit={(v) => v > 0 && resize(() => v)} style={{ width: 62 }} />
      </Row>
      <Row label="Text color" title="Color of every text in the figure">
        <ColorField value={colors.size === 1 ? styles[0].color : "#000000"} onChange={(c) => update((g) => forEachTextStyle(g, (x) => void (x.color = c)))} />
        {colors.size > 1 && <span className="hint">mixed</span>}
      </Row>
      <Row label="Palette" title={`Recolor every plot of every layer with this palette, in order.${currentPalette?.note ? ` ${currentPalette.name}: ${currentPalette.note}.` : currentPalette ? "" : " Plots keep their own colors until you pick one."}`}>
        <SelectField
          value={currentPalette?.id ?? ""}
          options={[...(currentPalette ? [] : [{ value: "", label: nPlots ? "Custom colors" : "—" }]), ...PALETTES.map((p) => ({ value: p.id, label: p.name }))]}
          onChange={(id) => {
            const pal = PALETTES.find((p) => p.id === id);
            if (pal) update((g) => applyPalette(g, pal.colors));
          }}
        />
      </Row>
      <div style={{ display: "flex", gap: 3, marginLeft: 88, marginBottom: 4 }}>
        {(currentPalette?.colors ?? defaults.colors).map((c, i) => (
          <span key={i} title={c} style={{ width: 14, height: 14, borderRadius: 3, background: c, border: "1px solid var(--border)" }} />
        ))}
      </div>
      <Row label="">
        <button
          className="btn small"
          disabled={!currentPalette || paletteIdOf(defaults.colors) === currentPalette.id}
          title="Use this palette for new plots in every graph of the project (Settings ▸ Palette)"
          onClick={() => currentPalette && useStore.setState((s) => ({ project: { ...s.project, defaults: { ...s.project.defaults, colors: [...currentPalette.colors] } }, dirty: true }))}
        >
          Make it the project default
        </button>
      </Row>
    </Group>
  );
}

// ---------------------------------------------------------------- layer

/** Other selected objects of a kind (from the multi-selection), for editing several at once. */
function useCoSelected<K extends Selection["kind"]>(kind: K): Extract<Selection, { kind: K }>[] {
  return useStore((s) => s.ui.multi).filter((x): x is Extract<Selection, { kind: K }> => x.kind === kind);
}
function MultiHint({ n, what }: { n: number; what: string }) {
  return n > 0 ? <div className="note">Editing {n + 1} selected {what} together.</div> : null;
}

/** The layer inspector in three parts: what it shows, its axes, and where it sits on the canvas. */
const LAYER_TABS = [
  { id: "plots", label: "Plots" },
  { id: "axes", label: "Axes" },
  { id: "layout", label: "Layout" },
];

function LayerInspector({ graph, layer }: { graph: Graph; layer: Layer }) {
  const st = useStore;
  const others = useCoSelected("layer").filter((x) => x.layerId !== layer.id);
  const updOne = (fn: (l: Layer) => void) => st.getState().updateLayer(graph.id, layer.id, fn);
  // size, position and style changes apply to every selected layer in one undo step
  const upd = (fn: (l: Layer) => void) =>
    st.getState().updateGraph(graph.id, (g) => {
      for (const id of [layer.id, ...others.map((x) => x.layerId)]) {
        const l = g.layers.find((x) => x.id === id);
        if (l) fn(l);
      }
    });
  const f = layer.frame;
  // Duplicate, Copy and Delete act on every selected layer, in the figure's drawing order
  const pickedIds = new Set([layer.id, ...others.map((x) => x.layerId)]);
  const picked = graph.layers.filter((l) => pickedIds.has(l.id));
  const duplicate = () => {
    const ids = oneUndoStep(() => picked.map((l) => st.getState().addLayer(graph.id, l)));
    const sel = ids.map((layerId): Selection => ({ kind: "layer", graphId: graph.id, layerId }));
    st.getState().selectMany(sel[0], sel.slice(1));
  };
  return (
    <InspectorPanel kind="layer" defaultOpen="Plots" tabs={LAYER_TABS}>
      <Head icon="layer" title={layer.name} />
      <Breadcrumb graph={graph} />
      {layer.hidden && <HiddenLayerNote graph={graph} layer={layer} />}
      <PanelTabs />
      <MultiHint n={others.length} what="layers" />
      <Group tab="layout">
        <Row label="Name">
          <TextField value={layer.name} onCommit={(v) => v.trim() && updOne((l) => void (l.name = v.trim()))} />
        </Row>
        <Row label="">
          <CheckField label="Visible" checked={!layer.hidden} onChange={(v) => upd((l) => setLayerShown(l, v))} />
        </Row>
        <Row wrap label="">
          <button className="btn small" title={picked.length > 1 ? `Duplicate the ${picked.length} selected layers` : undefined} onClick={duplicate}>
            Duplicate
          </button>
          <button className="btn small" title={`Copy the ${picked.length > 1 ? `${picked.length} selected layers` : "layer"}; paste ${picked.length > 1 ? "them" : "it"} into any graph with ${formatKeys("Mod+V")}`} onClick={() => st.getState().setLayerClipboard(picked)}>
            Copy
          </button>
          <button
            className="btn small"
            disabled={graph.layers.length <= picked.length}
            title={graph.layers.length <= picked.length ? "A figure keeps at least one layer" : undefined}
            onClick={() =>
              void confirmDialog(picked.length > 1 ? `Delete the ${picked.length} selected layers and their plots?` : "Delete this layer and its plots?").then((ok) => {
                if (!ok) return;
                st.getState().deleteLayers(graph.id, picked.map((l) => l.id));
                st.getState().selectMany({ kind: "canvas", graphId: graph.id }, []);
              })
            }
          >
            {picked.length > 1 ? `Delete ${picked.length}` : "Delete"}
          </button>
        </Row>
      </Group>
      <Group title="Figure size (data area, mm)" tab="layout" info="Drag the layer on the canvas to move it, or drag a corner to resize. Shift keeps it square.">
        <Row label="Width × height">
          <NumberField value={f.wMm} min={5} max={MAX_CANVAS_MM} step={1} onCommit={(v) => upd((l) => void (l.frame.wMm = v))} />
          <NumberField value={f.hMm} min={5} max={MAX_CANVAS_MM} step={1} onCommit={(v) => upd((l) => void (l.frame.hMm = v))} />
        </Row>
        <Row label="Position">
          <NumberField value={f.xMm} step={1} onCommit={(v) => upd((l) => void (l.frame.xMm = v))} />
          <NumberField value={f.yMm} step={1} onCommit={(v) => upd((l) => void (l.frame.yMm = v))} />
        </Row>
      </Group>
      <Group title="Axes" tab="axes">
        {(["x", "y", "y2", "z"] as const).map((w) =>
          layer.axes[w] ? (
            <div key={w} className="list-item" onClick={() => st.getState().setSelection({ kind: "axis", graphId: graph.id, layerId: layer.id, axis: w })}>
              <Icon name="axis" size={13} /> {w === "x" ? "X axis" : w === "y" ? "Y axis" : w === "z" ? "Z axis" : "Right Y axis"}
              <span className="hint" style={{ marginLeft: "auto" }}>
                {{ linear: "linear", log: "log₁₀", log2: "log₂", ln: "ln" }[layer.axes[w]!.scale]}
              </span>
            </div>
          ) : null,
        )}
        {!layer.view3d && (
        <Row label="">
          {layer.axes.y2 ? (
            <button className="btn small" onClick={() => upd((l) => void delete l.axes.y2)}>
              Remove right Y axis
            </button>
          ) : (
            <button className="btn small" onClick={() => upd((l) => void (l.axes.y2 = newAxis(st.getState().project.defaults, "y2", "Y2 axis title")))}>
              Add right Y axis
            </button>
          )}
        </Row>
        )}
        <Row label="">
          <button
            className="btn small"
            title="Copy the look of this layer's axes (fonts, tick direction and length, line, mirror and grid) to every layer in this graph"
            onClick={() =>
              st.getState().updateGraph(graph.id, (g) => {
                const src = g.layers.find((l) => l.id === layer.id)!;
                for (const l of g.layers) {
                  if (l.id === layer.id) continue;
                  for (const w of ["x", "y", "y2"] as const) {
                    const a = l.axes[w];
                    const s = src.axes[w] ?? src.axes.x;
                    if (!a) continue;
                    Object.assign(a, {
                      titleStyle: { ...s.titleStyle },
                      tickLabelStyle: { ...s.tickLabelStyle },
                      tickDir: s.tickDir,
                      majorTickMm: s.majorTickMm,
                      minorTickMm: s.minorTickMm,
                      lineWidthPt: s.lineWidthPt,
                      color: s.color,
                      titleGapMm: s.titleGapMm,
                      mirror: s.mirror,
                      grid: s.grid,
                    });
                  }
                  l.legend.style = { ...src.legend.style };
                }
              })
            }
          >
            Apply style to all layers
          </button>
        </Row>
      </Group>
      <InTab tab="axes">{layer.view3d && <View3DFields graph={graph} layer={layer} />}</InTab>
      {layer.colorScale && (
        <Group tab="axes">
          <Row label="Color scale">
            <CheckField label="Show" checked={layer.colorScale.visible} onChange={(v) => upd((l) => void (l.colorScale!.visible = v))} />
            <button className="btn small" onClick={() => st.getState().setSelection({ kind: "colorScale", graphId: graph.id, layerId: layer.id })}>
              Settings…
            </button>
          </Row>
        </Group>
      )}
      <Group title="Plots" info={`Click a plot to select it, ${MOD_KEY}-click or Shift-click for several; double-click opens its details. Selected plots can be grouped${keyHint("group") ? ` (on the figure: Shift-click curves, then ${keyHint("group")})` : ""} or edited together. Drag a plot or a group, or use its arrows, to change the drawing order: lower in the list draws on top; the legend follows this order unless its entries are reordered (Legend ▸ Settings… ▸ Entries).`}>
        <PlotList graph={graph} layer={layer} />
      </Group>
      <Group title="Add plot">
        <AddPlotBlock key={layer.id} graphId={graph.id} layerId={layer.id} />
      </Group>
      <Group>
        <Row label="Legend">
          <CheckField label="Show" checked={layer.legend.visible} onChange={(v) => upd((l) => void (l.legend.visible = v))} />
          <button className="btn small" onClick={() => st.getState().setSelection({ kind: "legend", graphId: graph.id, layerId: layer.id })}>
            Settings…
          </button>
        </Row>
      </Group>
    </InspectorPanel>
  );
}

// ---------------------------------------------------------------- axis

/** The axis inspector in three parts: range and ticks, the texts, and how the axis is drawn. */
const AXIS_TABS = [
  { id: "scale", label: "Scale" },
  { id: "labels", label: "Labels" },
  { id: "style", label: "Style" },
];

function AxisInspector({ graph, layer, which }: { graph: Graph; layer: Layer; which: "x" | "y" | "y2" | "z" }) {
  const st = useStore;
  const sheets = useStore((s) => s.project.sheets);
  const axis = layer.axes[which];
  const ll = useMemo(() => layoutLayer(useStore.getState().project, layer), [sheets, layer]);
  const others = useCoSelected("axis").filter((x) => !(x.layerId === layer.id && x.axis === which));
  if (!axis) return null;
  const scale = which === "x" ? ll.x.scale : which === "y" ? ll.y.scale : which === "y2" ? ll.y2?.scale : ll.zScale;
  const drawn = scale ? { from: scale.from, to: scale.to, step: scale.step } : { from: axis.from, to: axis.to, step: axis.majorStep ?? 1 };
  // the range in the order it is stored: "Reversed" flips it when the scale is built, so the drawn (flipped) ends are
  // put back before they are shown in the fields or stored as manual limits
  const eff = axis.reversed && scale && !scale.categories ? { from: drawn.to, to: drawn.from, step: drawn.step } : drawn;
  /** On a log axis a limit must be above 0: a typed 0 or less is refused (the field then shows the stored value). */
  const setLimit = (end: "from" | "to", v: number) =>
    upd((a) => {
      if (isLogScale(a.scale) && !(v > 0)) return;
      a[end] = v;
    });
  /** A limit of a date axis, typed as a date; an automatic range becomes a fixed one that starts from what is drawn. */
  const setDateLimit = (end: "from" | "to", text: string) => {
    const d = parseDate(text);
    if (d === null) return;
    upd((a) => {
      if (a.auto) Object.assign(a, { auto: false, from: eff.from, to: eff.to });
      a[end] = d;
    });
  };
  // edits apply to every selected axis (any layer) in one undo step
  const upd = (fn: (a: Axis) => void) =>
    others.length === 0
      ? st.getState().updateAxis(graph.id, layer.id, which, fn)
      : st.getState().updateGraph(graph.id, (g) => {
          for (const ref of [{ layerId: layer.id, axis: which }, ...others]) {
            const a = g.layers.find((l) => l.id === ref.layerId)?.axes[ref.axis];
            if (a) fn(a);
          }
        });
  const linked = which !== "x" && axis.sameAsX;
  const setSameAsX = (v: boolean) =>
    st.getState().updateGraph(graph.id, (g) => {
      for (const ref of [{ layerId: layer.id, axis: which }, ...others]) {
        const l = g.layers.find((x) => x.id === ref.layerId);
        const a = l?.axes[ref.axis];
        if (!l || !a || ref.axis === "x") continue;
        // unlinking keeps the look: the axis starts from what it was drawn with
        if (!v && a.sameAsX) Object.assign(a, axisLookOf(l.axes.x));
        a.sameAsX = v;
      }
    });
  const styleSrc = linked ? layer.axes.x : axis;
  const name = which === "x" ? "X axis" : which === "y" ? "Y axis" : which === "z" ? "Z axis" : "Right Y axis";
  // titles and tick labels can be moved by hand on flat axes only (a 3D box places them itself)
  const flat = which !== "z" && !layer.view3d;
  return (
    <InspectorPanel kind="axis" defaultOpen="Scale" tabs={AXIS_TABS}>
      <Head icon="axis" title={name} />
      <Breadcrumb graph={graph} layer={layer} />
      <PanelTabs />
      <MultiHint n={others.length} what="axes" />
      <Group title="Title" tab="labels" info={'Shift+Enter starts a second line. Markup: \\alpha \\mu \\Delta, x^{2}, A_{0}, \\times \\pm \\degree, \\it{...} \\bf{...}'}>
        <TextField value={axis.title} onCommit={(v) => upd((a) => void (a.title = v))} placeholder="Axis title" multiline />
        <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 4 }}>
          <CheckField label="Show" checked={axis.showTitle} onChange={(v) => upd((a) => void (a.showTitle = v))} />
          <SymbolPicker onPick={(s) => upd((a) => void (a.title = a.title + s))} />
        </div>
        {flat && (
          <Row label="Moved X · Y" title="How far the title stands from its usual place, in mm to the right and down. Drag the title on the figure to move it; Reset puts it back.">
            <NumberField value={axis.titleOffsetMm?.x ?? 0} step={0.5} onCommit={(v) => upd((a) => placeAxisPart(a, "title", v, a.titleOffsetMm?.y ?? 0))} />
            <NumberField value={axis.titleOffsetMm?.y ?? 0} step={0.5} onCommit={(v) => upd((a) => placeAxisPart(a, "title", a.titleOffsetMm?.x ?? 0, v))} />
            <button className="btn small" disabled={!axisPartMoved(axis, "title")} onClick={() => upd((a) => resetAxisPart(a, "title"))}>
              Reset
            </button>
          </Row>
        )}
      </Group>
      <Group title="Scale">
        {(which === "x" || which === "y") && axis.linkId && (
          <Row label="Shared" title="This axis shares its range, scale and ticks with other panels (Graph ▸ Panels…): a change here changes all of them.">
            <span className="hint" style={{ flex: 1 }}>
              {((n) => `with ${n} other ${n === 1 ? "panel" : "panels"}`)(graph.layers.filter((l) => l.id !== layer.id && l.axes[which].linkId === axis.linkId).length)}
            </span>
            <button
              className="btn small"
              title="Give this panel an axis of its own again, with its numbers and title"
              onClick={() => {
                const made = withUnlinked(st.getState().project, graph, layer.id, which);
                st.getState().updateGraph(graph.id, (d) => {
                  d.canvas = made.canvas;
                  d.layers = made.layers;
                });
              }}
            >
              Unlink
            </button>
          </Row>
        )}
        <Row label="Type">
          <Segmented
            value={axis.scale}
            options={[
              { value: "linear", label: "Linear" },
              { value: "log", label: "Log₁₀" },
              { value: "log2", label: "Log₂" },
              { value: "ln", label: "ln" },
            ]}
            onChange={(v) => {
              // a manual range that reaches 0 or below cannot be drawn on a log axis: give each such axis positive
              // limits the fields can show (from its data), instead of silently drawing an automatic range
              const project = st.getState().project;
              const g0 = project.graphs.find((x) => x.id === graph.id);
              const fixes = new Map<string, { from: number; to: number } | undefined>();
              for (const ref of [{ layerId: layer.id, axis: which }, ...others]) {
                const l = g0?.layers.find((x) => x.id === ref.layerId);
                if (l) fixes.set(ref.layerId + ":" + ref.axis, limitsForScale(project, l, ref.axis, v));
              }
              st.getState().updateGraph(graph.id, (g) => {
                for (const ref of [{ layerId: layer.id, axis: which }, ...others]) {
                  const a = g.layers.find((l) => l.id === ref.layerId)?.axes[ref.axis];
                  if (a) switchAxisScale(a, v, fixes.get(ref.layerId + ":" + ref.axis));
                }
              });
            }}
          />
        </Row>
        <Row label="">
          <CheckField
            label="Auto range"
            checked={axis.auto}
            onChange={(v) => {
              // each axis keeps the range it is drawn with, in stored order (so Reversed still reverses it)
              const project = st.getState().project;
              const g0 = project.graphs.find((x) => x.id === graph.id);
              const ranges = new Map<string, { from: number; to: number }>();
              for (const ref of [{ layerId: layer.id, axis: which }, ...others]) {
                const l = g0?.layers.find((x) => x.id === ref.layerId);
                const a = l?.axes[ref.axis];
                if (!l || !a) continue;
                const pl = layoutLayer(project, l);
                const s = ref.axis === "x" ? pl.x.scale : ref.axis === "y" ? pl.y.scale : ref.axis === "y2" ? pl.y2?.scale : pl.zScale;
                if (s) ranges.set(ref.layerId + ":" + ref.axis, a.reversed && !s.categories ? { from: s.to, to: s.from } : { from: s.from, to: s.to });
              }
              st.getState().updateGraph(graph.id, (g) => {
                for (const ref of [{ layerId: layer.id, axis: which }, ...others]) {
                  const a = g.layers.find((l) => l.id === ref.layerId)?.axes[ref.axis];
                  if (!a) continue;
                  a.auto = v;
                  const r = ranges.get(ref.layerId + ":" + ref.axis);
                  if (!v && r) Object.assign(a, r);
                }
              });
            }}
          />
        </Row>
        {axis.numberFormat === "date" && !isLogScale(axis.scale) ? (
          <>
            {(["from", "to"] as const).map((end) => (
              <Row key={end} label={end === "from" ? "From" : "To"} title="An end of the date axis, written year first: 2026-01-05, or with a time of day, 2026-01-05 08:30. Typing a date fixes the range.">
                <TextField value={formatDate(axis.auto ? eff[end] : axis[end])} placeholder="2026-01-05" onCommit={(t) => setDateLimit(end, t)} />
              </Row>
            ))}
          </>
        ) : (
          <Row label="From · To" title={isLogScale(axis.scale) ? "A logarithmic axis needs limits above 0" : undefined}>
            <NumberField value={axis.auto ? eff.from : axis.from} placeholder="from" disabled={axis.auto} onCommit={(v) => setLimit("from", v)} />
            <NumberField value={axis.auto ? eff.to : axis.to} placeholder="to" disabled={axis.auto} onCommit={(v) => setLimit("to", v)} />
          </Row>
        )}
        <Row label="">
          <CheckField label="Reversed (high values first)" checked={!!axis.reversed} onChange={(v) => upd((a) => void (a.reversed = v || undefined))} />
        </Row>
        <Row label="Major ticks">
          <Segmented
            value={axis.majorMode ?? "step"}
            options={[
              { value: "step", label: "By step" },
              { value: "count", label: "By count" },
            ]}
            onChange={(v) => upd((a) => void (a.majorMode = v))}
          />
        </Row>
        {(axis.majorMode ?? "step") === "step" ? (
          <Row label="Major step" title={isLogScale(axis.scale) ? "On a log axis the step counts powers of the base: 2 puts a label at every second power (1, 100, 10⁴ …). Empty = every power." : undefined}>
            <NumberField value={axis.majorStep} placeholder={isLogScale(axis.scale) ? "every power" : axis.numberFormat === "date" ? "auto, or days" : `auto (${Number(eff.step.toPrecision(6))})`} allowEmpty onCommit={(v) => upd((a) => void (a.majorStep = v !== null && v > 0 ? v : null))} />
            <button className="btn small" disabled={axis.majorStep === null} onClick={() => upd((a) => void (a.majorStep = null))}>
              Auto
            </button>
          </Row>
        ) : (
          <Row label="Tick count" title="Major ticks spread evenly over the range, with one at each end">
            <NumberField value={axis.majorCount ?? 5} step={1} min={2} max={50} disabled={isLogScale(axis.scale)} onCommit={(v) => upd((a) => void (a.majorCount = Math.max(2, Math.round(v))))} style={{ width: 60 }} />
          </Row>
        )}
        <Row label="Minor ticks" title={isLogScale(axis.scale) ? (axis.scale === "log" ? "Minor ticks between decades (0 = none, 8 = at 2…9)" : "Minor ticks between powers (0 = none)") : "Number of minor ticks between two major ticks"}>
          <NumberField value={axis.minorCount} step={1} min={0} max={20} onCommit={(v) => upd((a) => void (a.minorCount = Math.round(v)))} />
        </Row>
        {which !== "z" && which !== "y2" && (
          <Row label="Crosses at" title={`Draw this axis across the data area at this ${which === "x" ? "Y" : "X"} value instead of on the frame edge`}>
            <NumberField value={axis.crossAt ?? null} placeholder="frame edge" allowEmpty onCommit={(v) => upd((a) => void (a.crossAt = v))} />
            <button className="btn small" disabled={axis.crossAt == null} onClick={() => upd((a) => void (a.crossAt = null))}>
              Edge
            </button>
          </Row>
        )}
      </Group>
      <Group title="Tick labels" tab="labels">
        <Row label="Number format" title={axis.numberFormat === "date" ? "Date: the axis counts days since 1970-01-01 (a date column used as X is read that way) and writes its ticks as dates on calendar steps. A typed major step is in days." : undefined}>
          <SelectField<NumberFormat>
            value={axis.numberFormat}
            options={[
              { value: "auto", label: "Auto" },
              { value: "fixed", label: "Fixed decimals" },
              { value: "scientific", label: "Scientific (×10ⁿ)" },
              { value: "exponent", label: "Exponent (1e3)" },
              { value: "engineering", label: "Engineering (k, M, µ)" },
              { value: "date", label: "Date" },
            ]}
            onChange={(v) => upd((a) => void (a.numberFormat = v))}
          />
          <NumberField value={axis.decimals} step={1} min={0} max={10} disabled={axis.numberFormat === "auto" || axis.numberFormat === "date"} onCommit={(v) => upd((a) => void (a.decimals = Math.round(v)))} style={{ width: 50 }} />
        </Row>
        <Row label="">
          <CheckField label="Show tick labels" checked={axis.showTickLabels} onChange={(v) => upd((a) => void (a.showTickLabels = v))} />
          <CheckField label="Thousands separators" checked={!!axis.thousands} onChange={(v) => upd((a) => void (a.thousands = v || undefined))} />
        </Row>
        <Row label="Gap · every" title="Distance between the tick marks and the labels (mm), and show only every n-th label">
          <NumberField value={axis.labelGapMm ?? 0.8} placeholder="gap mm" step={0.2} min={0} onCommit={(v) => upd((a) => void (a.labelGapMm = v === 0.8 ? undefined : v))} style={{ width: 60 }} />
          <NumberField value={axis.labelEvery ?? 1} placeholder="every" step={1} min={1} max={20} onCommit={(v) => upd((a) => void (a.labelEvery = v > 1 ? Math.round(v) : undefined))} style={{ width: 50 }} />
          <span className="hint">n-th</span>
        </Row>
        <Row label="Prefix · suffix" title="Text added before and after every tick label">
          <TextField value={axis.labelPrefix ?? ""} placeholder="e.g. $" onCommit={(v) => upd((a) => void (a.labelPrefix = v || undefined))} />
          <TextField value={axis.labelSuffix ?? ""} placeholder="e.g. %" onCommit={(v) => upd((a) => void (a.labelSuffix = v || undefined))} />
        </Row>
        <Row label="Label angle">
          <NumberField value={axis.labelRotation ?? 0} step={15} min={-90} max={90} onCommit={(v) => upd((a) => void (a.labelRotation = v || undefined))} style={{ width: 60 }} />
          <span className="hint">degrees</span>
        </Row>
        {flat && (
          <Row
            label="Moved X · Y"
            title={`How far the tick labels stand from their usual place, in mm to the right and down. Drag the labels on the figure to move them together, or with ${ALT_KEY} held to move only the one under the pointer. Reset puts all of them back.`}
          >
            <NumberField value={axis.labelOffsetMm?.x ?? 0} step={0.5} onCommit={(v) => upd((a) => placeAxisPart(a, "labels", v, a.labelOffsetMm?.y ?? 0))} />
            <NumberField value={axis.labelOffsetMm?.y ?? 0} step={0.5} onCommit={(v) => upd((a) => placeAxisPart(a, "labels", a.labelOffsetMm?.x ?? 0, v))} />
            <button className="btn small" disabled={!axisPartMoved(axis, "labels")} onClick={() => upd((a) => resetAxisPart(a, "labels"))}>
              Reset
            </button>
          </Row>
        )}
        {flat && !!axis.labelNudges?.length && <div className="note">{axis.labelNudges.length === 1 ? "1 tick label was moved on its own" : `${axis.labelNudges.length} tick labels were moved on their own`}</div>}
        <Row label="Custom ticks" title="Ticks at the values you list, separated by commas; add =label to give one its own text (markup such as \\pi works)">
          <TextField
            value={formatCustomTicks(axis.customTicks)}
            placeholder="e.g. 0, 3.1416=\pi, 6.2832=2\pi"
            onCommit={(v) =>
              upd((a) => {
                const ticks = parseCustomTicks(v);
                a.customTicks = ticks.length ? ticks : undefined;
              })
            }
          />
        </Row>
        {!!axis.customTicks?.length && (
          <Row label="" title="In addition: the ticks of your own join the regular ticks. Only these: no regular or minor ticks are drawn.">
            <Segmented
              value={axis.customTicksMode ?? "add"}
              options={[
                { value: "add", label: "In addition" },
                { value: "replace", label: "Only these" },
              ]}
              onChange={(v) => upd((a) => void (a.customTicksMode = v))}
            />
          </Row>
        )}
      </Group>
      <BreaksEditor axis={axis} eff={eff} upd={upd} />
      <Group title="Line and ticks" tab="style">
        {which !== "x" && (
          <Row label="" title="This axis takes its look from the X axis: tick direction and length, line width and color, title gap and the two fonts. Range, ticks, labels, mirror and grid stay its own.">
            <CheckField label="Same style as X axis" checked={axis.sameAsX} onChange={setSameAsX} />
          </Row>
        )}
        <div style={{ opacity: linked ? 0.5 : 1, pointerEvents: linked ? "none" : undefined }}>
          <Row label="Ticks">
            <Segmented value={styleSrc.tickDir} options={[{ value: "out", label: "Out" }, { value: "in", label: "In" }, { value: "none", label: "None" }]} onChange={(v) => upd((a) => void (a.tickDir = v))} />
          </Row>
          <Row label="Tick length" title="Major and minor tick length in mm">
            <NumberField value={styleSrc.majorTickMm} step={0.1} min={0} onCommit={(v) => upd((a) => void (a.majorTickMm = v))} />
            <NumberField value={styleSrc.minorTickMm} step={0.1} min={0} onCommit={(v) => upd((a) => void (a.minorTickMm = v))} />
          </Row>
          <Row label="Line (pt)">
            <NumberField value={styleSrc.lineWidthPt} step={0.25} min={0} onCommit={(v) => upd((a) => void (a.lineWidthPt = v))} style={{ width: 60 }} />
            <ColorField value={styleSrc.color} onChange={(v) => upd((a) => void (a.color = v))} />
          </Row>
          <Row label="Title gap">
            <NumberField value={styleSrc.titleGapMm} step={0.5} min={0} onCommit={(v) => upd((a) => void (a.titleGapMm = v))} style={{ width: 60 }} />
            <span className="hint">mm</span>
          </Row>
        </div>
        <Row label="">
          <CheckField label="Mirror (box frame)" checked={axis.mirror} onChange={(v) => upd((a) => void (a.mirror = v))} />
          <CheckField label="Grid" checked={axis.grid} onChange={(v) => upd((a) => void (a.grid = v))} />
        </Row>
      </Group>
      <Group title="Fonts" tab="style" info={linked ? "This axis uses the style of the X axis (Line and ticks ▸ Same style as X axis)." : undefined}>
        <div style={{ opacity: linked ? 0.5 : 1, pointerEvents: linked ? "none" : undefined }}>
          <div className="group-title">Title font</div>
          <FontFields style={styleSrc.titleStyle} onChange={(p) => upd((a) => void Object.assign(a.titleStyle, p))} />
          <div className="group-title">Tick label font</div>
          <FontFields style={styleSrc.tickLabelStyle} onChange={(p) => upd((a) => void Object.assign(a.tickLabelStyle, p))} />
        </div>
      </Group>
      <Group tab="*">
        <CheckField label="Axis visible" checked={axis.visible} onChange={(v) => upd((a) => void (a.visible = v))} />
      </Group>
    </InspectorPanel>
  );
}

function SymbolPicker({ onPick }: { onPick: (s: string) => void }) {
  return (
    <select className="input" style={{ width: 90 }} value="" onChange={(e) => e.target.value && onPick(e.target.value)} title="Insert a symbol">
      <option value="">Symbol…</option>
      {SYMBOL_LIST.map((s) => (
        <option key={s.code} value={s.code}>
          {s.char} {s.code}
        </option>
      ))}
      <option value="^{2}">x² (^{"{2}"})</option>
      <option value="_{0}">x₀ (_{"{0}"})</option>
    </select>
  );
}

// ---------------------------------------------------------------- plot

/** The plot inspector in three parts: how the plot looks, what it shows, and its texts. */
const PLOT_TABS = [
  { id: "style", label: "Style" },
  { id: "data", label: "Data" },
  { id: "labels", label: "Labels" },
];

function PlotInspector({ graph, layer, plot }: { graph: Graph; layer: Layer; plot: Plot }) {
  const st = useStore;
  const sheet = useStore((s) => s.project.sheets.find((x) => x.id === plot.source.sheetId));
  const others = useCoSelected("plot").filter((x) => x.plotId !== plot.id);
  // edits apply to every selected plot (possibly on other layers) in one undo step
  const upd = (fn: (p: Plot) => void) =>
    others.length === 0
      ? st.getState().updatePlot(graph.id, layer.id, plot.id, fn)
      : st.getState().updateGraph(graph.id, (g) => {
          for (const ref of [{ layerId: layer.id, plotId: plot.id }, ...others]) {
            const pl = g.layers.find((l) => l.id === ref.layerId)?.plots.find((x) => x.id === ref.plotId);
            if (pl) fn(pl);
          }
        });
  const [styleWithColor, setStyleWithColor] = useState(false);
  const applyStyle = (scope: "layer" | "graph") =>
    st.getState().updateGraph(graph.id, (g) => {
      const src = g.layers.find((l) => l.id === layer.id)?.plots.find((x) => x.id === plot.id);
      if (!src) return;
      const style = plotStyleOf(src, styleWithColor);
      applyStyleToPlots(scope === "graph" ? g : g.layers.find((l) => l.id === layer.id)!, style, plot.id);
    });

  const colName = (id: string | null | undefined) => {
    if (!sheet || !id) return "–";
    const i = sheet.columns.findIndex((c) => c.id === id);
    return i < 0 ? "(missing)" : sheet.columns[i].longName || String.fromCharCode(65 + i);
  };
  const isHist = plot.type === "histogram";
  const isFit = plot.type === "fitCurve";
  const isMatrix = plot.type === "heatmap" || plot.type === "contour" || plot.type === "surface3d";
  const isBar = plot.type === "bar";
  const isBox = plot.type === "box";
  const is3dScatter = plot.type === "scatter3d";
  const isFunc = plot.type === "function";
  const xyLike = !isHist && !isFit && !isMatrix && !isBar && !isBox && !is3dScatter && !isFunc;
  // a curve group: selected as a whole (its name in the list, "Select all"), or this one curve of it
  const group = groupOf(graph, plot);
  const members = group ? groupMembers(graph, group.id) : [];
  const picked = new Set([plot.id, ...others.map((x) => x.plotId)]);
  const wholeGroup = !!group && members.length > 1 && members.every((m) => picked.has(m.plot.id));
  const groupSection = group ? <PlotGroupSection graph={graph} layer={layer} plot={plot} group={group} whole={wholeGroup} /> : null;
  return (
    <InspectorPanel kind={wholeGroup ? "plotGroup" : "plot"} defaultOpen={wholeGroup ? "Group" : "Plot"} tabs={PLOT_TABS}>
      <Head icon="chart" title={wholeGroup ? `${group!.name} · ${members.length} curves` : markupToPlain(plot.name) || "Plot"} />
      <Breadcrumb graph={graph} layer={layer} />
      <PanelTabs />
      {wholeGroup && (
        <div className="note group-note" title="The whole group is selected. Click one curve to change it alone.">
          Changes apply to all {members.length} curves.
        </div>
      )}
      {wholeGroup && groupSection}
      <Group title="Plot">
        <MultiHint n={others.length} what="plots" />
        <Row label="Name">
          <TextField value={plot.name} onCommit={(v) => st.getState().updatePlot(graph.id, layer.id, plot.id, (p) => void (p.name = v))} />
        </Row>
        {xyLike && (
          <Row label="Type">
            <Segmented
              value={plot.type}
              options={[
                { value: "scatter", label: "Symbol" },
                { value: "line", label: "Line" },
                { value: "lineScatter", label: "Both" },
              ]}
              onChange={(v) =>
                upd((p) => {
                  // only symbol and line plots change; a fit curve, histogram, bar or box selected with them stays what it is
                  if (p.type !== "scatter" && p.type !== "line" && p.type !== "lineScatter") return;
                  p.type = v;
                  p.showMarkers = v !== "line";
                  p.showLine = v !== "scatter";
                })
              }
            />
          </Row>
        )}
        {!isMatrix && !(is3dScatter && plot.colormap) && (
          <Row label="Color" title={group?.colors ? "The group gives its curves their colors. Choose \"Each curve its own\" in the Group section to set them one by one." : undefined}>
            {group?.colors ? (
              <>
                <span className="swatch" style={{ background: plot.color }} />
                <span className="hint">from the group “{group.name}”</span>
              </>
            ) : (
              <ColorField value={plot.color} onChange={(v) => upd((p) => void (p.color = v))} />
            )}
          </Row>
        )}
        {layer.axes.y2 && !layer.view3d && (
          <Row label="Y axis">
            <Segmented value={plot.yAxis} options={[{ value: "y", label: "Left" }, { value: "y2", label: "Right" }]} onChange={(v) => upd((p) => void (p.yAxis = v))} />
          </Row>
        )}
        <Row label="">
          <CheckField
            label="Visible"
            checked={plot.visible}
            onChange={(v) =>
              // with the fit curves made from each plot (they keep their own tick)
              st.getState().updateGraph(graph.id, (g) => {
                for (const ref of [{ layerId: layer.id, plotId: plot.id }, ...others]) {
                  const l = g.layers.find((x) => x.id === ref.layerId);
                  const pl = l?.plots.find((x) => x.id === ref.plotId);
                  if (l && pl) setPlotShown(l, pl, v);
                }
              })
            }
          />
        </Row>
        <Row wrap label="Apply style" title="Give the other plots this plot's symbols, line, error-bar, label and bar settings (not their data or names)">
          <button className="btn small" disabled={layer.plots.length < 2} onClick={() => applyStyle("layer")}>
            To layer
          </button>
          <button className="btn small" disabled={graph.layers.reduce((n, l) => n + l.plots.length, 0) < 2} onClick={() => applyStyle("graph")}>
            To graph
          </button>
          <CheckField label="with color" checked={styleWithColor} onChange={setStyleWithColor} />
        </Row>
        <Row label="">
          <button className="btn small" title="Copy this plot's style; paste it on another plot from its right-click menu or here" onClick={() => copyPlotStyle(plot, true)}>
            Copy style
          </button>
          <button className="btn small" disabled={!pastedPlotStyle()} title="Apply the copied style to this plot (and the other selected plots)" onClick={() => upd((p) => void (pastedPlotStyle() && applyPlotStyle(p, pastedPlotStyle()!)))}>
            Paste style
          </button>
        </Row>
      </Group>
      {!wholeGroup && groupSection}
      {isFunc && plot.func && (
        <Group title="Function" tab="data" info="Without a fixed range the curve follows the x axis, so zooming or rescaling re-samples it.">
          <Row label="y =">
            <TextField value={plot.func.expression} mono onCommit={(v) => upd((p) => void (p.func && (p.func.expression = v)))} />
          </Row>
          {validateFunction(plot.func.expression) && <div style={{ color: "var(--danger)", fontSize: 11.5, marginLeft: 88 }}>{validateFunction(plot.func.expression)}</div>}
          <Row label="">
            <CheckField
              label="Fixed x range"
              checked={plot.func.from !== null || plot.func.to !== null}
              onChange={(v) =>
                upd((p) => {
                  if (!p.func) return;
                  p.func.from = v ? -10 : null;
                  p.func.to = v ? 10 : null;
                })
              }
            />
          </Row>
          {(plot.func.from !== null || plot.func.to !== null) && (
            <Row label="From · To">
              <NumberField value={plot.func.from} onCommit={(v) => upd((p) => void (p.func && (p.func.from = v)))} />
              <NumberField value={plot.func.to} onCommit={(v) => upd((p) => void (p.func && (p.func.to = v)))} />
            </Row>
          )}
          <Row label="Points">
            <NumberField value={plot.func.points} step={100} min={10} max={5000} onCommit={(v) => upd((p) => void (p.func && (p.func.points = Math.round(v))))} style={{ width: 80 }} />
          </Row>
        </Group>
      )}
      <InTab tab="data">{isMatrix && <MatrixSourceFields plot={plot} upd={upd} />}</InTab>
      {(isMatrix || is3dScatter) && <ColormapFields plot={plot} upd={upd} />}
      {plot.type === "contour" && <ContourFields plot={plot} upd={upd} />}
      {plot.type === "surface3d" && <SurfaceFields plot={plot} upd={upd} />}
      {isBar && <BarFields plot={plot} upd={upd} updAllBars={(fn) => st.getState().updateLayer(graph.id, layer.id, (l) => l.plots.filter((p) => p.type === "bar").forEach((p) => p.bar && fn(p.bar)))} setHorizontal={(on) => turnBars(graph.id, layer.id, on)} sheet={sheet} />}
      {isBox && <BoxFields plot={plot} upd={upd} updAllBoxes={(fn) => st.getState().updateLayer(graph.id, layer.id, (l) => l.plots.filter((p) => p.type === "box").forEach((p) => p.box && fn(p.box)))} />}
      {((xyLike && plot.showMarkers) || isFunc || isBox || is3dScatter) && (
        <Group title={isBox ? "Symbols" : "Symbol"}>
          {!xyLike && !isBox && (
            <Row label="">
              <CheckField label="Show symbols" checked={plot.showMarkers} onChange={(v) => upd((p) => void (p.showMarkers = v))} />
            </Row>
          )}
          {isBox && (
            // a box-type plot draws its symbols as plain circles in the plot color: only their size can be set here
            // (which ones are shown is under Box ▸ Show, the fill of the box under Box ▸ Fill)
            <Row label="Size (pt)" title="Size of the outliers, the data points and the mean mark">
              <NumberField value={plot.marker.sizePt} step={0.5} min={0.1} onCommit={(v) => upd((p) => void (p.marker.sizePt = v))} style={{ width: 60 }} />
            </Row>
          )}
          {!isBox && plot.showMarkers && (
          <>
          <Row label="Shape">
            <SelectField<MarkerShape>
              value={plot.marker.shape}
              options={[
                { value: "circle", label: "Circle" },
                { value: "square", label: "Square" },
                { value: "triangle", label: "Triangle" },
                { value: "diamond", label: "Diamond" },
                { value: "cross", label: "Cross" },
                { value: "plus", label: "Plus" },
              ]}
              onChange={(v) => upd((p) => void (p.marker.shape = v))}
            />
          </Row>
          <Row label="Fill color">
            <CheckField label="Plot color" checked={!plot.marker.fillColor} onChange={(v) => upd((p) => void (p.marker.fillColor = v ? null : p.color))} />
            {plot.marker.fillColor && <ColorField value={plot.marker.fillColor} onChange={(v) => upd((p) => void (p.marker.fillColor = v))} />}
          </Row>
          <Row label="Edge">
            <CheckField label="Plot color" checked={!plot.marker.edgeColor} onChange={(v) => upd((p) => void (p.marker.edgeColor = v ? null : "#000000"))} />
            {plot.marker.edgeColor && <ColorField value={plot.marker.edgeColor} onChange={(v) => upd((p) => void (p.marker.edgeColor = v))} />}
            <NumberField value={plot.marker.edgeWidthPt ?? null} placeholder="auto" step={0.25} min={0} allowEmpty onCommit={(v) => upd((p) => void (p.marker.edgeWidthPt = v !== null && v > 0 ? v : null))} style={{ width: 50 }} />
            <span className="hint">pt</span>
          </Row>
          <Row label="Size (pt)">
            <NumberField value={plot.marker.sizePt} step={0.5} min={0.1} onCommit={(v) => upd((p) => void (p.marker.sizePt = v))} style={{ width: 60 }} />
            <CheckField label="Filled" checked={plot.marker.filled} onChange={(v) => upd((p) => void (p.marker.filled = v))} />
          </Row>
          <Row label="Opacity" title="Transparency of the symbols: 100 % is opaque; lower values show overlapping points">
            <OpacityField value={plot.marker.opacity ?? 1} onChange={(v) => upd((p) => void (p.marker.opacity = v >= 1 ? undefined : v))} />
          </Row>
          </>
          )}
        </Group>
      )}
      {((xyLike && plot.showLine) || isFit || isFunc || isHist || isBox || plot.type === "contour" || plot.type === "surface3d" || is3dScatter) && (
      <Group id="line" title={isHist ? "Outline" : plot.type === "contour" ? "Contour lines" : isBox ? "Lines" : plot.type === "surface3d" ? "Mesh lines" : isFit ? "Fit line" : "Line"}>
        {isFunc && (
          <Row label="">
            <CheckField label="Show line" checked={plot.showLine} onChange={(v) => upd((p) => void (p.showLine = v))} />
          </Row>
        )}
        {is3dScatter && (
          <>
            <Row label="" title="Connect each point to the next one in the sheet, e.g. to draw a trajectory">
              <CheckField label="Join points with a line" checked={!!plot.joinPoints} onChange={(v) => upd((p) => void (p.joinPoints = v || undefined))} />
            </Row>
            <Row label="">
              <CheckField label="Drop lines to the floor" checked={plot.showLine} onChange={(v) => upd((p) => void (p.showLine = v))} />
            </Row>
          </>
        )}
        {(!(isFunc || is3dScatter) || plot.showLine || (is3dScatter && plot.joinPoints)) && (
        <>
        <Row label="Width (pt)">
          <NumberField value={plot.line.widthPt} step={0.25} min={0.1} max={50} onCommit={(v) => upd((p) => void (p.line.widthPt = v))} style={{ width: 60 }} />
          {/* a box-type plot draws its lines solid and opaque: only the width applies */}
          {!isBox && (
          <SelectField<LineStyle>
            value={plot.line.style}
            options={[
              { value: "solid", label: "Solid" },
              { value: "dash", label: "Dash" },
              { value: "dot", label: "Dot" },
              { value: "dashdot", label: "Dash-dot" },
              { value: "custom", label: "Custom…" },
            ]}
            onChange={(v) => upd((p) => void (p.line.style = v))}
          />
          )}
        </Row>
        {!isBox && (
        <Row label="Opacity" title="Transparency of the line: 100 % is opaque">
          <OpacityField value={plot.line.opacity ?? 1} onChange={(v) => upd((p) => void (p.line.opacity = v >= 1 ? undefined : v))} />
        </Row>
        )}
        {!isBox && plot.line.style === "custom" && (
          <Row label="Dash · gap (pt)" title="Illustrator-style pattern: dash, gap, dash, gap… in points">
            <TextField
              value={(plot.line.dashPt ?? []).join(" ")}
              mono
              placeholder="4 2 1 2"
              onCommit={(v) =>
                upd((p) => {
                  const arr = parseNumberList(v).filter((x) => x >= 0);
                  p.line.dashPt = arr.length ? arr : [4, 2];
                })
              }
            />
          </Row>
        )}
        {xyLike && (
          <Row label="Connect">
            <SelectField<LineConnect>
              value={plot.line.connect ?? "straight"}
              options={[
                { value: "straight", label: "Straight segments" },
                { value: "spline", label: "Smooth (through points)" },
                { value: "bspline", label: "B-spline (smoothed)" },
                { value: "stepH", label: "Step: horizontal first" },
                { value: "stepV", label: "Step: vertical first" },
              ]}
              onChange={(v) => upd((p) => void (p.line.connect = v))}
            />
          </Row>
        )}
        {is3dScatter && plot.joinPoints && (
          <Row label="Connect" title="How the joining line runs between points (drop lines stay straight)">
            <SelectField<LineConnect>
              value={plot.line.connect === "spline" || plot.line.connect === "bspline" ? plot.line.connect : "straight"}
              options={[
                { value: "straight", label: "Straight segments" },
                { value: "spline", label: "Smooth (through points)" },
                { value: "bspline", label: "B-spline (smoothed)" },
              ]}
              onChange={(v) => upd((p) => void (p.line.connect = v))}
            />
          </Row>
        )}
        {(xyLike || (is3dScatter && plot.joinPoints)) && plot.line.connect === "spline" && (
          <Row label="Smoothing" title="How far the line bends between points: 0 % gives straight segments, 100 % the full smooth curve">
            <RangeInput
              min={0}
              max={100}
              step={5}
              value={Math.round((plot.line.smoothing ?? 1) * 100)}
              onChange={(pct) => {
                const v = pct / 100;
                upd((p) => void (p.line.smoothing = v >= 1 ? undefined : v));
              }}
              style={{ width: 90 }}
            />
            <NumberField
              value={Math.round((plot.line.smoothing ?? 1) * 100)}
              step={5}
              min={0}
              max={100}
              onCommit={(v) => upd((p) => void (p.line.smoothing = v >= 100 ? undefined : Math.max(0, v) / 100))}
              style={{ width: 52 }}
            />
            <span className="hint">%</span>
          </Row>
        )}
        </>
        )}
      </Group>
      )}
      {(xyLike || isBar) && (
        <Group title={isBar ? "Value labels" : "Data labels"} id="Data labels" tab="labels">
          <Row label="">
            <CheckField label={isBar ? "Write the value on every bar" : "Label every point"} checked={!!plot.labels?.show} onChange={(v) => upd((p) => void (p.labels = { ...(p.labels ?? { source: "y", colId: null, decimals: 2, position: "above", offsetMm: 1.2, sizePt: 7 }), show: v }))} />
          </Row>
          {plot.labels?.show && (
            <>
              <Row label="Text">
                <SelectField<DataLabels["source"]>
                  value={plot.labels.source}
                  options={[
                    { value: "y", label: "Y value" },
                    { value: "x", label: "X value" },
                    { value: "xy", label: "X, Y" },
                    { value: "column", label: "A column of the sheet" },
                  ]}
                  onChange={(v) => upd((p) => void (p.labels!.source = v))}
                />
              </Row>
              {plot.labels.source === "column" && sheet && (
                <Row label="Column">
                  <SelectField value={plot.labels.colId ?? ""} options={[{ value: "", label: "—" }, ...sheet.columns.map((c, i) => ({ value: c.id, label: c.longName || String.fromCharCode(65 + i) }))]} onChange={(v) => upd((p) => void (p.labels!.colId = v || null))} />
                </Row>
              )}
              <Row label="Decimals · size">
                <NumberField value={plot.labels.decimals} step={1} min={0} max={8} onCommit={(v) => upd((p) => void (p.labels!.decimals = Math.round(v)))} style={{ width: 50 }} />
                <NumberField value={plot.labels.sizePt} step={0.5} min={3} onCommit={(v) => upd((p) => void (p.labels!.sizePt = v))} style={{ width: 50 }} />
                <span className="hint">pt</span>
              </Row>
              <Row label="Position">
                <SelectField<DataLabels["position"]>
                  value={plot.labels.position}
                  options={[
                    { value: "above", label: "Above" },
                    { value: "below", label: "Below" },
                    { value: "left", label: "Left" },
                    { value: "right", label: "Right" },
                  ]}
                  onChange={(v) => upd((p) => void (p.labels!.position = v))}
                />
                <NumberField value={plot.labels.offsetMm} step={0.2} min={0} onCommit={(v) => upd((p) => void (p.labels!.offsetMm = v))} style={{ width: 50 }} />
                <span className="hint">mm</span>
              </Row>
            </>
          )}
        </Group>
      )}
      {xyLike && (
        <Group title="Drop lines">
          <Row label="">
            <CheckField label="To the X axis" checked={!!plot.dropLines?.toX} onChange={(v) => upd((p) => void (p.dropLines = { toX: v, toY: p.dropLines?.toY ?? false }))} />
            <CheckField label="To the Y axis" checked={!!plot.dropLines?.toY} onChange={(v) => upd((p) => void (p.dropLines = { toX: p.dropLines?.toX ?? false, toY: v }))} />
          </Row>
        </Group>
      )}
      {xyLike && (
        <Group title="Color by column" tab="data" info="Colors every symbol by the value of a column. The layer's color scale shows the mapping (Layer ▸ Axes ▸ Color scale).">
          <Row label="">
            <CheckField
              label="Color the symbols by a column"
              checked={!!plot.colorBy}
              onChange={(v) =>
                upd((p) => {
                  if (v) {
                    p.colorBy = { colId: p.colorBy?.colId ?? null };
                    if (!p.colormap) p.colormap = defaultColormap();
                  } else p.colorBy = undefined;
                })
              }
            />
          </Row>
          {plot.colorBy && sheet && (
            <Row label="Column">
              <SelectField value={plot.colorBy.colId ?? ""} options={[{ value: "", label: "—" }, ...sheet.columns.map((c, i) => ({ value: c.id, label: c.longName || String.fromCharCode(65 + i) }))]} onChange={(v) => upd((p) => void (p.colorBy!.colId = v || null))} />
            </Row>
          )}
        </Group>
      )}
      <InTab tab="data">{plot.colorBy && <ColormapFields plot={plot} upd={upd} />}</InTab>
      {(xyLike || isBar) && (
        <Group title="Error bars" info="A band spans y − error … y + error (Y errors only; X errors are still drawn as bars).">
          {sheet && (
            <Row label="Column" title="The column that holds the errors of this plot (SD, SEM …), drawn above and below each point.">
              <SelectField
                value={plot.source.yErrColId ?? ""}
                options={[{ value: "", label: "None" }, ...sheet.columns.filter((c) => c.id !== plot.source.yColId).map((c) => ({ value: c.id, label: c.longName || columnLetter(sheet.columns.indexOf(c)) }))]}
                onChange={(v) =>
                  upd((p) => {
                    if (p.type === "fitCurve" || p.type === "function" || isMatrixType(p.type)) return;
                    p.source.yErrColId = v || null;
                    if (v) p.errorBars.show = true;
                  })
                }
              />
            </Row>
          )}
          {!plot.source.yErrColId && !plot.source.xErrColId ? (
            <div className="note">No error column yet: choose the column that holds the errors.</div>
          ) : (
          <Row label="">
            <CheckField label="Show errors" checked={plot.errorBars.show} onChange={(v) => upd((p) => void (p.errorBars.show = v))} />
          </Row>
          )}
          {plot.errorBars.show && (plot.source.yErrColId || plot.source.xErrColId) && (
          <>
          {!isBar && (
            <Row label="Style">
              <Segmented
                value={plot.errorBars.style ?? "bars"}
                options={[
                  { value: "bars", label: "Bars" },
                  { value: "band", label: "Shaded band" },
                ]}
                onChange={(v) => upd((p) => void (p.errorBars.style = v))}
              />
            </Row>
          )}
          {(plot.errorBars.style ?? "bars") === "bars" || isBar ? (
            <Row label="Cap (mm)">
              <NumberField value={plot.errorBars.capMm} step={0.2} min={0} onCommit={(v) => upd((p) => void (p.errorBars.capMm = v))} style={{ width: 60 }} />
              <NumberField value={plot.errorBars.widthPt} step={0.25} min={0} onCommit={(v) => upd((p) => void (p.errorBars.widthPt = v))} style={{ width: 60 }} />
              <span className="hint">pt</span>
            </Row>
          ) : (
            <>
              <Row label="Edges">
                <SelectField<BandConnect>
                  value={plot.errorBars.bandConnect ?? "straight"}
                  options={[
                    { value: "straight", label: "Straight segments" },
                    { value: "spline", label: "Smooth (through points)" },
                    { value: "bspline", label: "B-spline (smoothed)" },
                  ]}
                  onChange={(v) => upd((p) => void (p.errorBars.bandConnect = v))}
                />
              </Row>
              <Row label="Opacity">
                <RangeInput min={0.05} max={1} step={0.05} value={plot.errorBars.bandOpacity ?? 0.2} onChange={(v) => upd((p) => void (p.errorBars.bandOpacity = v))} style={{ flex: 1 }} />
                <span className="hint" style={{ width: 36 }}>
                  {Math.round((plot.errorBars.bandOpacity ?? 0.2) * 100)}%
                </span>
              </Row>
              <Row label="Color">
                <CheckField label="Same as plot" checked={!plot.errorBars.bandColor} onChange={(v) => upd((p) => void (p.errorBars.bandColor = v ? null : p.color))} />
                {plot.errorBars.bandColor && <ColorField value={plot.errorBars.bandColor} onChange={(v) => upd((p) => void (p.errorBars.bandColor = v))} />}
              </Row>
              <Row label="">
                <CheckField label="Outline the edges" checked={!!plot.errorBars.bandOutline} onChange={(v) => upd((p) => void (p.errorBars.bandOutline = v))} />
                {plot.errorBars.bandOutline && (
                  <>
                    <NumberField value={plot.errorBars.widthPt} step={0.25} min={0} onCommit={(v) => upd((p) => void (p.errorBars.widthPt = v))} style={{ width: 50 }} />
                    <span className="hint">pt</span>
                  </>
                )}
              </Row>
            </>
          )}
          </>
          )}
        </Group>
      )}
      <InTab tab="data">
        {isHist && <HistogramFields graph={graph} layer={layer} plot={plot} upd={upd} />}
        {isFit && plot.fit && <FitSummary plot={plot} graph={graph} layer={layer} updFits={(fn) => upd((p) => void (p.fit && fn(p.fit)))} />}
      </InTab>
      <Group title="Legend" tab="labels">
        <Row label="Name" title="The text of this plot's entry in the legend">
          <TextField value={plot.name} onCommit={(v) => st.getState().updatePlot(graph.id, layer.id, plot.id, (p) => void (p.name = v))} />
        </Row>
        <Row label="" title={layer.legend.showActive ? "The legend of this layer lists every plot that is shown (Legend ▸ Show active plots)" : "List this plot in the legend of its layer"}>
          <CheckField label="In the legend" checked={layer.legend.showActive ? plot.visible : plot.showInLegend !== false} disabled={!!layer.legend.showActive} onChange={(v) => upd((p) => void (p.showInLegend = v))} />
        </Row>
        <Row label="">
          <button className="btn small" onClick={() => st.getState().setSelection({ kind: "legend", graphId: graph.id, layerId: layer.id })}>
            Legend settings…
          </button>
        </Row>
      </Group>
      <Group title="Source" tab="data">
        {isFit ? (
          <div className="note">Fitted from: {sheet?.name ?? "(missing)"} · {colName(plot.source.yColId)}</div>
        ) : isMatrix ? (
          <div className="note">See "Matrix data".</div>
        ) : isFunc ? (
          <div className="note">Computed from the expression; no sheet data.</div>
        ) : (
          <PlotSourceFields
            source={plot.source}
            type={plot.type}
            onChange={(_next, change) => {
              // only what was picked goes to each selected plot; a new sheet maps each plot's own columns
              const sheetsNow = st.getState().project.sheets;
              // names nobody edited follow the new column: the plot's (and its legend entry), and the axis titles
              const named = automaticNames(st.getState().project, st.getState().project.graphs.find((x) => x.id === graph.id) ?? graph);
              oneUndoStep(() => {
              upd((p) => {
                // fit curves, functions and matrix plots read their data another way
                if (p.type === "fitCurve" || p.type === "function" || isMatrixType(p.type)) return;
                if (change.kind === "column") {
                  if (change.key === "yColId") p.source.yColId = change.colId ?? "";
                  else p.source[change.key] = change.colId;
                } else if (change.kind === "sheet") {
                  const to = sheetsNow.find((s) => s.id === change.sheetId);
                  if (to && p.source.sheetId !== to.id) p.source = remapSourceToSheet(p.source, sheetsNow.find((s) => s.id === p.source.sheetId), to);
                }
              });
              followSourceNames(graph.id, named);
              });
            }}
          />
        )}
        {xyLike && (
          <Row label="">
            <button className="btn small" onClick={() => useDialogs.getState().setFitDialog({ graphId: graph.id, layerId: layer.id, plotId: plot.id })}>
              <Icon name="fit" size={12} /> Fit a curve…
            </button>
          </Row>
        )}
        <Row label="">
          <button
            className="btn small"
            title={others.length ? "Remove all the selected plots from the figure (their data stays in the sheet)" : "Remove this plot from the figure (its data stays in the sheet)"}
            onClick={() => {
              if (!others.length) return st.getState().deletePlot(graph.id, layer.id, plot.id);
              void confirmDialog(`Remove the ${others.length + 1} selected plots from the figure?`).then((ok) => {
                if (!ok) return;
                const ids = new Set([plot.id, ...others.map((x) => x.plotId)]);
                st.getState().updateGraph(graph.id, (g) => g.layers.forEach((l) => l.plots.some((p) => ids.has(p.id)) && (l.plots = l.plots.filter((p) => !ids.has(p.id)))));
                st.getState().setSelection({ kind: "canvas", graphId: graph.id });
              });
            }}
          >
            {others.length ? `Remove ${others.length + 1} plots` : "Remove plot"}
          </button>
        </Row>
      </Group>
    </InspectorPanel>
  );
}

/** The bin range a histogram is drawn with now (its first and last bin edges), or null without bins. */
function binRangeOf(graphId: string, plotId: string): { from: number; to: number } | null {
  const project = useStore.getState().project;
  const l = project.graphs.find((g) => g.id === graphId)?.layers.find((x) => x.plots.some((p) => p.id === plotId));
  const bins = l ? layoutLayer(project, l).bins.get(plotId) : undefined;
  return bins?.length ? { from: bins[0].x0, to: bins[bins.length - 1].x1 } : null;
}

function HistogramFields({ graph, layer, plot, upd }: { graph: Graph; layer: Layer; plot: Plot; upd: (fn: (p: Plot) => void) => void }) {
  const h = plot.histogram ?? defaultHistogramOptions();
  const sheets = useStore((s) => s.project.sheets);
  // the range the bins cover now, shown while the range is automatic
  const shown = useMemo(() => (h.rangeAuto ? binRangeOf(graph.id, plot.id) : null), [h.rangeAuto, sheets, layer, graph.id, plot.id]);
  // the histograms of the layer that share their bins with this one (itself included), when it shares them
  const sharing = h.sharedBins ? layer.plots.filter(sharesBins) : [];
  const others = layer.plots.filter((p) => p.type === "histogram" && p.histogram?.display !== "cdf" && p.id !== plot.id);
  const u = (fn: (o: NonNullable<Plot["histogram"]>) => void, bins = false) =>
    oneUndoStep(() => {
      upd((p) => {
        if (!p.histogram) p.histogram = defaultHistogramOptions();
        fn(p.histogram);
      });
      // a bin setting of histograms that share their bins is set on all of them
      if (bins && sharing.length > 1) {
        const ids = new Set(sharing.map((p) => p.id));
        useStore.getState().updateGraph(graph.id, (g) => {
          for (const p of g.layers.find((l) => l.id === layer.id)?.plots ?? []) if (ids.has(p.id) && p.histogram) fn(p.histogram);
        });
      }
      // "Count" on the axis follows what the bars now show, unless the user gave the axis a title of their own
      useStore.getState().updateGraph(graph.id, (g) => {
        for (const l of g.layers) for (const p of l.plots) if (p.type === "histogram") syncHistogramTitle(l, p);
      });
    });
  const showAs = (
    <Row label="Show as" title="Bars count the values in each bin. Cumulative draws the fraction of values up to each x as a step curve (the CDF).">
      <Segmented
        value={h.display ?? "bars"}
        options={[{ value: "bars", label: "Bars" }, { value: "cdf", label: "Cumulative" }]}
        onChange={(v) =>
          u((o) => {
            o.display = v === "cdf" ? "cdf" : undefined;
            // a cumulative curve reads best as a fraction from 0 to 1
            if (v === "cdf" && o.normalization === "count") o.normalization = "probability";
          })
        }
      />
    </Row>
  );
  if (h.display === "cdf") {
    return (
      <Group id="bins" title="Distribution" info="The curve steps up at every value of the column, so no bins are needed. Line width and style are in the Line section.">
        {showAs}
        <Row label="Scale">
          <Segmented value={h.normalization === "count" ? "count" : "probability"} options={[{ value: "probability", label: "Fraction" }, { value: "count", label: "Count" }]} onChange={(v) => u((o) => void (o.normalization = v))} />
        </Row>
      </Group>
    );
  }
  return (
    <Group id="bins" title="Bins">
      {showAs}
      <Row label="Bin by">
        <Segmented value={h.binMode} options={[{ value: "count", label: "Count" }, { value: "width", label: "Width" }]} onChange={(v) => u((o) => void (o.binMode = v), true)} />
      </Row>
      {h.binMode === "count" ? (
        <Row label="Bins">
          <NumberField value={h.binCount} step={1} min={1} onCommit={(v) => u((o) => void (o.binCount = Math.round(v)), true)} style={{ width: 70 }} />
        </Row>
      ) : (
        <Row label="Bin width">
          <NumberField value={h.binWidth} min={0} onCommit={(v) => u((o) => void (o.binWidth = v), true)} style={{ width: 70 }} />
        </Row>
      )}
      {(others.length > 0 || h.sharedBins) && (
        <Row label="" title="The histograms of this panel get the same bins: one range (that of all their data together) and the bin settings of this one, so their heights can be compared. Untick to give this histogram bins of its own.">
          <CheckField
            label="Same bins for all"
            checked={!!h.sharedBins}
            onChange={(v) =>
              oneUndoStep(() => {
                if (!v) return u((o) => void (o.sharedBins = undefined));
                // every histogram of the panel takes this one's bin settings and an automatic range
                const own = { binMode: h.binMode, binCount: h.binCount, binWidth: h.binWidth };
                useStore.getState().updateGraph(graph.id, (g) => {
                  for (const p of g.layers.find((l) => l.id === layer.id)?.plots ?? []) {
                    if (p.type !== "histogram" || p.histogram?.display === "cdf") continue;
                    if (!p.histogram) p.histogram = defaultHistogramOptions();
                    Object.assign(p.histogram, own, { sharedBins: true, rangeAuto: true });
                  }
                });
              })
            }
          />
        </Row>
      )}
      <Row label="">
        <CheckField
          label="Auto range"
          checked={h.rangeAuto}
          onChange={(v) => {
            // each histogram keeps the range its bins cover now, instead of jumping to the stored default (binRangeOf
            // reads the project as it is before this write)
            upd((p) => {
              if (p.type !== "histogram") return;
              if (!p.histogram) p.histogram = defaultHistogramOptions();
              if (!v && p.histogram.rangeAuto) {
                const r = binRangeOf(graph.id, p.id);
                if (r) Object.assign(p.histogram, r);
              }
              p.histogram.rangeAuto = v;
            });
          }}
        />
      </Row>
      <Row label="From · To">
        <NumberField value={shown ? shown.from : h.from} disabled={h.rangeAuto} onCommit={(v) => u((o) => void (o.from = v))} />
        <NumberField value={shown ? shown.to : h.to} disabled={h.rangeAuto} onCommit={(v) => u((o) => void (o.to = v))} />
      </Row>
      <Row label="Normalize">
        <SelectField
          value={h.normalization}
          options={[
            { value: "count", label: "Counts" },
            { value: "probability", label: "Probability" },
            { value: "density", label: "Density" },
          ]}
          onChange={(v) => u((o) => void (o.normalization = v))}
        />
      </Row>
      <Row label="">
        <CheckField label="Filled bars" checked={h.filled} onChange={(v) => u((o) => void (o.filled = v))} />
      </Row>
      {h.filled && (
        <Row label="Fill opacity" title="Transparency of the bar fill: 100 % is opaque; lower values show the histograms behind this one">
          <OpacityField value={h.fillOpacity ?? 1} onChange={(v) => upd((p) => void ((p.histogram ??= defaultHistogramOptions()).fillOpacity = v >= 1 ? undefined : v))} />
        </Row>
      )}
    </Group>
  );
}

/** `updFits` applies a change to the fit of every selected fit curve (bands and Frozen act on the whole selection). */
function FitSummary({ plot, graph, layer, updFits }: { plot: Plot; graph: Graph; layer: Layer; updFits: (fn: (f: NonNullable<Plot["fit"]>) => void) => void }) {
  const fit = plot.fit!;
  const f = (x: number) => (Number.isFinite(x) ? Number(x.toPrecision(5)).toString() : "–");
  return (
    <Group title="Fit">
      <div className="mono" style={{ fontSize: 11, marginBottom: 6, wordBreak: "break-all" }}>
        y = {fit.expression}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "2px 10px", fontVariantNumeric: "tabular-nums" }}>
        {fit.paramNames.map((n, i) => (
          <span key={n} style={{ display: "contents" }}>
            <span style={{ color: "var(--text-2)" }}>{n}</span>
            <span>
              {f(fit.params[i])} ± {fit.stats?.undetermined?.includes(i) ? "not determined" : f(fit.errors[i])}
            </span>
          </span>
        ))}
        {fit.stats && (
          <>
            <span style={{ color: "var(--text-2)" }}>R²{fit.scale === "log" ? " (log y)" : ""}</span>
            <span>{f(fit.stats.rSquared)}</span>
            <span style={{ color: "var(--text-2)" }}>Red. χ²</span>
            <span>{f(fit.stats.reducedChiSquared)}</span>
          </>
        )}
      </div>
      {fit.scale === "log" && (
        <div className="note" title="This fit made the differences of log y small, so every decade of the data counts alike. R² and χ² refer to log y. Change it under Refit… ▸ Fit on.">
          Fitted on the log scale
        </div>
      )}
      {fit.stats?.note && (
        <div className="note" style={{ color: "var(--danger)" }}>
          {fit.stats.note}
        </div>
      )}
      <Row label="">
        <CheckField label="95% confidence band" checked={fit.showBand} onChange={(v) => updFits((f) => void (f.showBand = v))} />
      </Row>
      <Row label="">
        <CheckField label="95% prediction band" checked={!!fit.showPredBand} onChange={(v) => updFits((f) => void (f.showPredBand = v))} />
      </Row>
      {fit.functionId.startsWith("peaks:") && (
        <Row label="">
          <CheckField label="Draw each peak" checked={!!fit.showPeaks} onChange={(v) => updFits((f) => void (f.showPeaks = v || undefined))} />
        </Row>
      )}
      <StoredFitLabelFields graphId={graph.id} layer={layer} plot={plot} />
      <Row label="">
        <button
          className="btn small"
          title="Copy the parameters and statistics as a tab-separated table"
          onClick={() => {
            const rows: string[] = [`Fit of ${layer.plots.find((p) => p.id === fit.sourcePlotId)?.name ?? "data"}: y = ${fit.expression}`, "Parameter\tValue\tStd. error"];
            fit.paramNames.forEach((n, i) => rows.push(`${n}\t${f(fit.params[i])}\t${fit.stats?.undetermined?.includes(i) ? "not determined" : f(fit.errors[i])}`));
            if (fit.stats) rows.push(`R²\t${f(fit.stats.rSquared)}`, `Adj. R²\t${f(fit.stats.adjRSquared)}`, `χ²\t${f(fit.stats.chiSquared)}`, `Reduced χ²\t${f(fit.stats.reducedChiSquared)}`, `N\t${fit.stats.n}`, `DOF\t${fit.stats.dof}`);
            void navigator.clipboard.writeText(rows.join("\n")).then(() => useDialogs.getState().showToast("Fit results copied"));
          }}
        >
          Copy results
        </button>
      </Row>
      <Row label="">
        <CheckField label="Frozen (don't refit on data change)" checked={fit.frozen} onChange={(v) => updFits((f) => void (f.frozen = v))} />
      </Row>
      <Row label="">
        <button className="btn small" onClick={() => useDialogs.getState().setFitDialog({ graphId: graph.id, layerId: layer.id, plotId: fit.sourcePlotId })}>
          Refit…
        </button>
      </Row>
    </Group>
  );
}

// ---------------------------------------------------------------- legend

function LegendInspector({ graph, layer }: { graph: Graph; layer: Layer }) {
  const st = useStore;
  const lg = layer.legend;
  const others = useCoSelected("legend").filter((x) => x.layerId !== layer.id);
  const upd = (fn: (l: Layer) => void) =>
    st.getState().updateGraph(graph.id, (g) => {
      for (const id of [layer.id, ...others.map((x) => x.layerId)]) {
        const l = g.layers.find((x) => x.id === id);
        if (l) fn(l);
      }
    });
  const entries = legendOrder(layer.plots);
  const customOrder = hasLegendOrder(layer);
  const moveEntry = (plotId: string, delta: 1 | -1) => st.getState().updateLayer(graph.id, layer.id, (l) => moveLegendEntry(l, plotId, delta));
  return (
    <InspectorPanel kind="legend" defaultOpen="Legend">
      <Head icon="legend" title="Legend" />
      <Breadcrumb graph={graph} layer={layer} />
      <Group title="Legend">
        <MultiHint n={others.length} what="legends" />
        <Row label="">
          <CheckField label="Visible" checked={lg.visible} onChange={(v) => upd((l) => void (l.legend.visible = v))} />
        </Row>
        <Row label="Position (mm)" title="Relative to the top-left corner of the data area">
          <NumberField value={lg.xMm} step={0.5} onCommit={(v) => upd((l) => void (l.legend.xMm = v))} />
          <NumberField value={lg.yMm} step={0.5} onCommit={(v) => upd((l) => void (l.legend.yMm = v))} />
        </Row>
        <Row label="Symbol width">
          <NumberField value={lg.symbolWidthMm} step={0.5} min={0} onCommit={(v) => upd((l) => void (l.legend.symbolWidthMm = v))} style={{ width: 60 }} />
          <span className="hint">mm</span>
        </Row>
        <Row label="Columns · padding">
          <NumberField value={lg.columns ?? 1} step={1} min={1} max={10} onCommit={(v) => upd((l) => void (l.legend.columns = Math.max(1, Math.round(v))))} style={{ width: 50 }} />
          <NumberField value={lg.paddingMm ?? 1} step={0.5} min={0} onCommit={(v) => upd((l) => void (l.legend.paddingMm = v))} style={{ width: 50 }} />
          <span className="hint">mm</span>
        </Row>
        <Row label="">
          <CheckField label="Border" checked={lg.border} onChange={(v) => upd((l) => void (l.legend.border = v))} />
          <CheckField label="White background" checked={lg.background} onChange={(v) => upd((l) => void (l.legend.background = v))} />
        </Row>
        <FontFields style={lg.style} onChange={(p) => upd((l) => void Object.assign(l.legend.style, p))} />
      </Group>
      <Group title="Entries" info={'Untick an entry to leave it out of the legend, or tick "Show active plots" to list every plot that is shown on the graph: hiding a plot then removes its entry and showing it brings the entry back. Drag an entry, or use its arrows, to move it up or down in the legend without changing which plot is drawn on top. Double-click an entry on the graph to rename it in place.'}>
        <Row label="">
          <CheckField label="Show active plots" checked={!!lg.showActive} onChange={(v) => upd((l) => void (l.legend.showActive = v || undefined))} />
        </Row>
        {entries.map((p, i) => (
          <div key={p.id} className="reorder-row" {...reorderRow(`legend:${layer.id}`, p.id, (_from, to) => st.getState().updateLayer(graph.id, layer.id, (l) => placeLegendEntry(l, p.id, to)))}>
          <Row
            label={
              <span className="reorder-grip" title="Drag to move this entry up or down in the legend">
                <Icon name="grip" size={11} />
                <span className="swatch" style={{ background: p.color, opacity: p.visible ? 1 : 0.35 }} />
              </span>
            }
          >
            <CheckField label="" checked={lg.showActive ? p.visible : p.showInLegend !== false} disabled={!!lg.showActive} onChange={(v) => st.getState().updatePlot(graph.id, layer.id, p.id, (pl) => void (pl.showInLegend = v))} />
            <TextField value={p.name} onCommit={(v) => st.getState().updatePlot(graph.id, layer.id, p.id, (pl) => void (pl.name = v))} />
            <button className="icon-btn tiny" title="Later in the legend (the drawing order stays)" disabled={i === entries.length - 1} onClick={() => moveEntry(p.id, 1)}>
              <Icon name="chevron" size={11} style={{ transform: "rotate(90deg)" }} />
            </button>
            <button className="icon-btn tiny" title="Earlier in the legend (the drawing order stays)" disabled={i === 0} onClick={() => moveEntry(p.id, -1)}>
              <Icon name="chevron" size={11} style={{ transform: "rotate(-90deg)" }} />
            </button>
          </Row>
          </div>
        ))}
        {customOrder && (
          <Row label="" title="List the entries in the order the plots are drawn again">
            <button className="btn small" onClick={() => st.getState().updateLayer(graph.id, layer.id, resetLegendOrder)}>
              Same order as the plots
            </button>
          </Row>
        )}
      </Group>
    </InspectorPanel>
  );
}

// ---------------------------------------------------------------- shape

function ShapeInspector({ graph, layer, shape }: { graph: Graph; layer: Layer; shape: Shape }) {
  const st = useStore;
  const coShapes = useCoSelected("shape").filter((x) => x.shapeId !== shape.id);
  // style edits apply to every selected shape of the same kind, in one undo step
  const sameKind = coShapes.filter((x) => graph.layers.find((l) => l.id === x.layerId)?.shapes?.find((sh) => sh.id === x.shapeId)?.kind === shape.kind);
  const upd = (fn: (s: Shape) => void) =>
    sameKind.length
      ? st.getState().updateGraph(graph.id, (g) => {
          for (const t of [{ layerId: layer.id, shapeId: shape.id }, ...sameKind]) {
            const sh = g.layers.find((l) => l.id === t.layerId)?.shapes?.find((x) => x.id === t.shapeId);
            if (sh) fn(sh);
          }
        })
      : st.getState().updateShape(graph.id, layer.id, shape.id, fn);
  // order, "Behind the data" and Delete apply to every selected shape, whatever its kind
  const allShapes = [{ layerId: layer.id, shapeId: shape.id }, ...coShapes];
  const updAll = (fn: (s: Shape) => void) =>
    st.getState().updateGraph(graph.id, (g) => {
      for (const t of allShapes) {
        const sh = g.layers.find((l) => l.id === t.layerId)?.shapes?.find((x) => x.id === t.shapeId);
        if (sh) fn(sh);
      }
    });
  // stroke edits go to every selected shape, fill edits to every selected shape that has an inside (rule: a command acts on the whole selection)
  const FILLABLE = ["rect", "ellipse", "polygon"];
  const updFill = (fn: (s: Shape) => void) => updAll((s) => void (FILLABLE.includes(s.kind) && fn(s)));
  const order = (delta: 1 | -1 | "front" | "back") => (coShapes.length ? st.getState().moveShapes(graph.id, allShapes, delta) : st.getState().moveShape(graph.id, layer.id, shape.id, delta));
  const removeAll = () => {
    if (!coShapes.length) return st.getState().deleteShape(graph.id, layer.id, shape.id);
    const keys = new Set(allShapes.map((t) => t.layerId + ":" + t.shapeId));
    st.getState().updateGraph(graph.id, (g) => g.layers.forEach((l) => l.shapes?.some((x) => keys.has(l.id + ":" + x.id)) && (l.shapes = l.shapes.filter((x) => !keys.has(l.id + ":" + x.id)))));
    st.getState().setSelection({ kind: "canvas", graphId: graph.id });
  };
  const isBracket = shape.kind === "bracket";
  const isLine = shape.kind === "line" || shape.kind === "arrow" || isBracket;
  const isImage = shape.kind === "image";
  const refLine = shape.kind === "line" && shape.coord === "data" ? shape.span : undefined;
  const title = refLine === "h" ? "Horizontal line" : refLine === "v" ? "Vertical line" : { line: "Line", arrow: "Arrow", rect: "Rectangle", ellipse: "Ellipse", image: "Image", polyline: "Polyline", polygon: "Polygon", freehand: "Free-form line", bracket: "Bracket" }[shape.kind];
  const labelStyle: TextStyle = shape.labelStyle ?? { font: "Arial", sizePt: 8, bold: false, italic: false, color: "#000000" };
  const isPoints = !!shape.points;
  const mode: CoordMode = shape.coord ?? "mm";
  const unit = mode === "mm" ? "mm" : "axis units";
  // image size in mm (bounds may be in axis units; convert through the layer layout)
  const ll = useMemo(() => layoutLayer(useStore.getState().project, layer), [layer]);
  const mmBounds = ll.shapeMm.get(shape.id) ?? { x1: shape.x1, y1: shape.y1, x2: shape.x2, y2: shape.y2 };
  const wMm = Math.abs(mmBounds.x2 - mmBounds.x1);
  const hMm = Math.abs(mmBounds.y2 - mmBounds.y1);
  const cropMode = useDialogs((s) => s.cropShapeId);
  /**
   * An edit measured on each selected shape itself (size, crop): every picture keeps its own position and is resized
   * or cropped relative to its own bounds, in mm through the layout of its own layer.
   */
  const updEach = (fn: (s: Shape, mm: { x1: number; y1: number; x2: number; y2: number }, ll: LayerLayout) => void) => {
    const project = st.getState().project;
    const g0 = project.graphs.find((x) => x.id === graph.id);
    const targets = [{ layerId: layer.id, shapeId: shape.id }, ...sameKind];
    const geo = new Map<string, { mm: { x1: number; y1: number; x2: number; y2: number }; ll: LayerLayout }>();
    for (const t of targets) {
      const l = g0?.layers.find((x) => x.id === t.layerId);
      const sh = l?.shapes?.find((x) => x.id === t.shapeId);
      if (!l || !sh) continue;
      const lay = layoutLayer(project, l);
      geo.set(t.layerId + ":" + t.shapeId, { mm: lay.shapeMm.get(sh.id) ?? { x1: sh.x1, y1: sh.y1, x2: sh.x2, y2: sh.y2 }, ll: lay });
    }
    st.getState().updateGraph(graph.id, (g) => {
      for (const t of targets) {
        const sh = g.layers.find((l) => l.id === t.layerId)?.shapes?.find((x) => x.id === t.shapeId);
        const ge = geo.get(t.layerId + ":" + t.shapeId);
        if (sh && ge) fn(sh, ge.mm, ge.ll);
      }
    });
  };
  /** Change one crop edge by a percentage of the full picture; the visible part shrinks/grows on that side. */
  const setCropPct = (side: "l" | "r" | "t" | "b", pct: number) =>
    updEach((s, mm, sll) => {
      const c = { ...(s.crop ?? { x: 0, y: 0, w: 1, h: 1 }) };
      const f = Math.min(0.98, Math.max(0, pct / 100));
      const x0 = Math.min(mm.x1, mm.x2);
      const y0 = Math.min(mm.y1, mm.y2);
      const w0 = Math.abs(mm.x2 - mm.x1);
      const h0 = Math.abs(mm.y2 - mm.y1);
      const fullW = w0 / c.w;
      const fullH = h0 / c.h;
      let nx0 = x0;
      let ny0 = y0;
      let nx1 = x0 + w0;
      let ny1 = y0 + h0;
      if (side === "l") {
        const nf = Math.min(f, c.x + c.w - 0.02);
        nx0 = x0 + (nf - c.x) * fullW;
        c.w = c.x + c.w - nf;
        c.x = nf;
      } else if (side === "r") {
        const right = Math.max(c.x + 0.02, 1 - f);
        nx1 = x0 + (right - c.x) * fullW;
        c.w = right - c.x;
      } else if (side === "t") {
        const nf = Math.min(f, c.y + c.h - 0.02);
        ny0 = y0 + (nf - c.y) * fullH;
        c.h = c.y + c.h - nf;
        c.y = nf;
      } else {
        const bottom = Math.max(c.y + 0.02, 1 - f);
        ny1 = y0 + (bottom - c.y) * fullH;
        c.h = bottom - c.y;
      }
      const a = s.coord === "data" ? sll.toData(nx0, ny0) : { x: nx0, y: ny0 };
      const b = s.coord === "data" ? sll.toData(nx1, ny1) : { x: nx1, y: ny1 };
      Object.assign(s, { x1: a.x, y1: a.y, x2: b.x, y2: b.y, crop: c.x === 0 && c.y === 0 && c.w === 1 && c.h === 1 ? undefined : c });
    });
  const resetCrop = () =>
    updEach((s, mm, sll) => {
      const c = s.crop;
      if (!c) return;
      const x0 = Math.min(mm.x1, mm.x2);
      const y0 = Math.min(mm.y1, mm.y2);
      const fullW = Math.abs(mm.x2 - mm.x1) / c.w;
      const fullH = Math.abs(mm.y2 - mm.y1) / c.h;
      const nx0 = x0 - c.x * fullW;
      const ny0 = y0 - c.y * fullH;
      const a = s.coord === "data" ? sll.toData(nx0, ny0) : { x: nx0, y: ny0 };
      const b = s.coord === "data" ? sll.toData(nx0 + fullW, ny0 + fullH) : { x: nx0 + fullW, y: ny0 + fullH };
      Object.assign(s, { x1: a.x, y1: a.y, x2: b.x, y2: b.y, crop: undefined });
    });
  /** New size per picture from its own width and height (mm); each keeps its top-left corner and grows toward the bottom-right. */
  const setSizeMm = (size: (w: number, h: number, s: Shape) => { w: number; h: number } | null) =>
    updEach((s, mm, sll) => {
      const w0 = Math.abs(mm.x2 - mm.x1);
      const h0 = Math.abs(mm.y2 - mm.y1);
      const n = size(w0, h0, s);
      if (!n) return;
      const x0 = Math.min(mm.x1, mm.x2);
      const y0 = Math.min(mm.y1, mm.y2);
      const a = s.coord === "data" ? sll.toData(x0, y0) : { x: x0, y: y0 };
      const b = s.coord === "data" ? sll.toData(x0 + n.w, y0 + n.h) : { x: x0 + n.w, y: y0 + n.h };
      Object.assign(s, { x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    });
  return (
    <InspectorPanel kind="shape" defaultOpen="bounds">
      <Head icon={isImage ? "image" : "shapes"} title={title} />
      <Breadcrumb graph={graph} layer={layer} />
      {coShapes.length > sameKind.length ? (
        <div className="note">
          {coShapes.length + 1} shapes selected: stroke, fill and order apply to all of them.
        </div>
      ) : (
        <MultiHint n={sameKind.length} what={`${title.toLowerCase()}s`} />
      )}
      {isBracket && (
        <Group>
          <Row label="Label">
            <TextField value={shape.label ?? ""} onCommit={(v) => upd((s) => void (s.label = v))} />
          </Row>
          <Row wrap label="">
            {["ns", "*", "**", "***", "****"].map((t) => (
              <button key={t} className={"btn small" + (shape.label === t ? " primary" : "")} title={t === "ns" ? "Not significant" : `p ≤ ${["0.05", "0.01", "0.001", "0.0001"][t.length - 1]}`} onClick={() => upd((s) => void (s.label = t))}>
                {t}
              </button>
            ))}
          </Row>
          <Row label="Tick length" title="Length of the short lines at the two ends">
            <NumberField value={shape.headSizeMm} step={0.2} min={0} onCommit={(v) => upd((s) => void (s.headSizeMm = v))} style={{ width: 60 }} />
            <span className="hint">mm</span>
          </Row>
          <FontFields style={labelStyle} onChange={(p) => upd((s) => void (s.labelStyle = { ...(s.labelStyle ?? labelStyle), ...p }))} />
        </Group>
      )}
      {refLine && (
        <Group info="A line across the whole data area at one value. It stays at that value when the axis range changes, and the automatic range includes it. Drag it to move it.">
          <Row label={refLine === "h" ? "At Y" : "At X"} title="The axis value the line marks">
            <NumberField value={refLine === "h" ? shape.y1 : shape.x1} onCommit={(v) => upd((s) => void (refLine === "h" ? ((s.y1 = v), (s.y2 = v)) : ((s.x1 = v), (s.x2 = v))))} />
          </Row>
          <Row label="Label" title={refLine === "h" ? "Written above the right end of the line (markup allowed)" : "Written beside the top of the line (markup allowed)"}>
            <TextField value={shape.label ?? ""} placeholder="None" onCommit={(v) => upd((s) => void (s.label = v || undefined))} />
          </Row>
          {shape.label && <FontFields style={labelStyle} onChange={(p) => upd((s) => void (s.labelStyle = { ...(s.labelStyle ?? labelStyle), ...p }))} />}
        </Group>
      )}
      {!refLine && (
      <Group
        id="bounds"
        title={isLine ? `End points (${unit})` : `Bounds (${unit})`}
        info={(mode === "data" ? "Attached to the axes: the shape follows the data when the axis range changes. " : "") + (isImage ? "Drag the picture to move it; drag a corner handle to resize (hold " + ALT_KEY + " to ignore the proportions)." : isBracket ? "Drag the bracket to move it; drag an end to make it longer or shorter." : "Drag the shape to move it; drag its handles to reshape. Hold Shift while drawing for a straight line or a square/circle.")}
      >
        <CoordModeField
          graph={graph}
          layer={layer}
          mode={mode}
          onSwitch={(to, ll) =>
            upd((s) => {
              if (to === "data") {
                const a = ll.toData(s.x1, s.y1);
                const b = ll.toData(s.x2, s.y2);
                Object.assign(s, { x1: a.x, y1: a.y, x2: b.x, y2: b.y, coord: "data" });
              } else {
                const a = ll.toMm(s.x1, s.y1);
                const b = ll.toMm(s.x2, s.y2);
                Object.assign(s, { x1: Math.round(a.x * 10) / 10, y1: Math.round(a.y * 10) / 10, x2: Math.round(b.x * 10) / 10, y2: Math.round(b.y * 10) / 10, coord: "mm" });
              }
            })
          }
        />
        {isPoints && (
          <div className="note">{shape.points!.length} points</div>
        )}
        {!isPoints && (
        <>
        <Row label={isLine ? "Start" : "Corner 1"}>
          <NumberField value={shape.x1} step={0.5} onCommit={(v) => upd((s) => void (s.x1 = v))} />
          <NumberField value={shape.y1} step={0.5} onCommit={(v) => upd((s) => void (s.y1 = v))} />
        </Row>
        <Row label={isLine ? "End" : "Corner 2"}>
          <NumberField value={shape.x2} step={0.5} onCommit={(v) => upd((s) => void (s.x2 = v))} />
          <NumberField value={shape.y2} step={0.5} onCommit={(v) => upd((s) => void (s.y2 = v))} />
        </Row>
        </>
        )}
        {isPoints && (
          <Row label="Smoothing" title="0 % joins the points with straight segments, 100 % draws a spline through them">
            <RangeInput
              min={0}
              max={100}
              step={5}
              value={Math.round(shapeSmoothing(shape) * 100)}
              onChange={(pct) => {
                const v = pct / 100;
                upd((s) => {
                  s.smoothing = v;
                  delete s.smooth;
                });
              }}
              style={{ width: 90 }}
            />
            <NumberField
              value={Math.round(shapeSmoothing(shape) * 100)}
              step={5}
              min={0}
              max={100}
              onCommit={(v) =>
                upd((s) => {
                  s.smoothing = Math.min(100, Math.max(0, v)) / 100;
                  delete s.smooth;
                })
              }
              style={{ width: 52 }}
            />
            <span className="hint">%</span>
          </Row>
        )}
        {shape.kind === "rect" && (
          <Row label="Rounded corners" title="Radius of the corners; 0 gives square corners">
            <RangeInput min={0} max={20} step={0.5} value={shape.cornerRadiusMm ?? 0} onChange={(v) => upd((s) => void (s.cornerRadiusMm = v > 0 ? v : undefined))} style={{ flex: 1, minWidth: 30 }} />
            <NumberField value={shape.cornerRadiusMm ?? 0} step={0.5} min={0} onCommit={(v) => upd((s) => void (s.cornerRadiusMm = v > 0 ? v : undefined))} style={{ width: 52 }} />
            <span className="hint">mm</span>
          </Row>
        )}
      </Group>
      )}
      {isImage && (
        <Group title="Picture">
          {shape.name && (
            <Row label="File">
              <span className="hint" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={shape.name}>
                {shape.name}
              </span>
            </Row>
          )}
          <Row label="Size (mm)">
            <NumberField value={Number(wMm.toFixed(2))} step={1} min={0.1} onCommit={(v) => v > 0 && setSizeMm((w, h, s) => ({ w: v, h: s.lockAspect !== false && w > 0 ? (v * h) / w : h }))} />
            <NumberField value={Number(hMm.toFixed(2))} step={1} min={0.1} onCommit={(v) => v > 0 && setSizeMm((w, h, s) => ({ w: s.lockAspect !== false && h > 0 ? (v * w) / h : w, h: v }))} />
          </Row>
          <Row label="">
            <CheckField label="Keep proportions" checked={shape.lockAspect !== false} onChange={(v) => upd((s) => void (s.lockAspect = v))} />
          </Row>
          <Row label="">
            <button
              className="btn small"
              title="Width and height from the pixel size at 96 dpi"
              disabled={!shape.naturalW || !shape.naturalH}
              onClick={() => setSizeMm((_w, _h, s) => (s.naturalW && s.naturalH ? { w: (s.naturalW * (s.crop?.w ?? 1)) / (96 / 25.4), h: (s.naturalH * (s.crop?.h ?? 1)) / (96 / 25.4) } : null))}
            >
              Natural size
            </button>
            <button
              className="btn small"
              onClick={() => {
                void pickImageFile().then(async (img) => {
                  if (!img) return;
                  const size = await loadImageSize(img.dataUrl);
                  upd((s) => {
                    s.href = img.dataUrl;
                    s.naturalW = size.w;
                    s.naturalH = size.h;
                    s.name = img.name;
                  });
                });
              }}
            >
              Replace…
            </button>
          </Row>
          {shape.naturalW && shape.naturalH ? (
            <div className="note">
              {shape.naturalW} × {shape.naturalH} px · {Math.round(((shape.naturalW * (shape.crop?.w ?? 1)) / wMm) * 25.4)} dpi at this size
            </div>
          ) : null}
          <Row label="Crop">
            <CheckField
              label="Trim edges on the canvas"
              checked={useDialogs.getState().cropShapeId === shape.id && cropMode === shape.id}
              onChange={(v) => useDialogs.getState().setCropShapeId(v ? shape.id : null)}
            />
          </Row>
          <Row label="Left · Right" title="Percent of the picture cut away on each side">
            <NumberField value={Number((((shape.crop?.x ?? 0) * 100)).toFixed(1))} min={0} max={98} step={1} onCommit={(v) => setCropPct("l", v)} style={{ width: 56 }} />
            <NumberField value={Number((((1 - (shape.crop?.x ?? 0) - (shape.crop?.w ?? 1)) * 100)).toFixed(1))} min={0} max={98} step={1} onCommit={(v) => setCropPct("r", v)} style={{ width: 56 }} />
            <span className="hint">%</span>
          </Row>
          <Row label="Top · Bottom">
            <NumberField value={Number((((shape.crop?.y ?? 0) * 100)).toFixed(1))} min={0} max={98} step={1} onCommit={(v) => setCropPct("t", v)} style={{ width: 56 }} />
            <NumberField value={Number((((1 - (shape.crop?.y ?? 0) - (shape.crop?.h ?? 1)) * 100)).toFixed(1))} min={0} max={98} step={1} onCommit={(v) => setCropPct("b", v)} style={{ width: 56 }} />
            <button className="btn small" disabled={!shape.crop} onClick={() => resetCrop()}>
              Uncrop
            </button>
          </Row>
          <Row label="Opacity">
            <RangeInput min={0} max={1} step={0.05} value={shape.opacity ?? 1} onChange={(v) => upd((s) => void (s.opacity = v))} style={{ flex: 1 }} />
            <span className="hint" style={{ width: 36 }}>
              {Math.round((shape.opacity ?? 1) * 100)}%
            </span>
          </Row>
        </Group>
      )}
      <Group id="stroke" title={isImage ? "Border" : "Stroke"}>
        <Row label="Color">
          <ColorField value={shape.stroke} onChange={(v) => updAll((s) => void (s.stroke = v))} />
        </Row>
        <Row label="Width (pt)">
          <NumberField value={shape.strokeWidthPt} step={0.25} min={0} onCommit={(v) => updAll((s) => void (s.strokeWidthPt = v))} style={{ width: 60 }} />
          <SelectField<LineStyle>
            value={shape.dash}
            options={[
              { value: "solid", label: "Solid" },
              { value: "dash", label: "Dash" },
              { value: "dot", label: "Dot" },
              { value: "dashdot", label: "Dash-dot" },
              { value: "custom", label: "Custom…" },
            ]}
            onChange={(v) => updAll((s) => void (s.dash = v))}
          />
        </Row>
        {shape.dash === "custom" && (
          <Row label="Dash · gap (pt)">
            <TextField
              value={shape.dashPt.join(" ")}
              mono
              onCommit={(v) =>
                updAll((s) => {
                  const arr = parseNumberList(v).filter((x) => x >= 0);
                  s.dashPt = arr.length ? arr : [4, 2];
                })
              }
            />
          </Row>
        )}
      </Group>
      {isImage || isBracket || refLine ? null : isLine || shape.kind === "polyline" || shape.kind === "freehand" ? (
        <Group title="Ends" info="What is drawn at the start and at the end of the line: an arrow head, a symbol centered on the end point, or a bar across it.">
          {(["start", "end"] as const).map((which) => (
            <Row key={which} label={which === "start" ? "Start" : "End"}>
              <SelectField<LineEnd | "none">
                value={lineEndOf(shape, which) ?? "none"}
                options={[
                  { value: "none", label: "None" },
                  { value: "arrow", label: "Arrow" },
                  { value: "circle", label: "Circle" },
                  { value: "square", label: "Square" },
                  { value: "diamond", label: "Diamond" },
                  { value: "bar", label: "Bar" },
                ]}
                onChange={(v) =>
                  upd((s) => {
                    if (which === "start") s.headStart = v !== "none";
                    else s.headEnd = v !== "none";
                    if (v !== "none") s[which === "start" ? "headStartShape" : "headEndShape"] = v;
                  })
                }
              />
            </Row>
          ))}
          <Row label="Size">
            <NumberField value={shape.headSizeMm} step={0.5} min={0.5} onCommit={(v) => upd((s) => void (s.headSizeMm = v))} style={{ width: 60 }} />
            <span className="hint">mm</span>
          </Row>
        </Group>
      ) : (
        <Group title="Fill">
          <Row label="">
            <CheckField label="Filled" checked={shape.fill !== null} onChange={(v) => updFill((s) => void (s.fill = v ? (s.fill ?? "#0072B2") : null))} />
          </Row>
          {shape.fill !== null && (
            <>
              <Row label="Color">
                <ColorField value={shape.fill} onChange={(v) => updFill((s) => void (s.fill = v))} />
              </Row>
              <Row label="Opacity">
                <RangeInput min={0} max={1} step={0.05} value={shape.fillOpacity} onChange={(v) => updFill((s) => void (s.fillOpacity = v))} style={{ flex: 1 }} />
                <span className="hint" style={{ width: 36 }}>
                  {Math.round(shape.fillOpacity * 100)}%
                </span>
              </Row>
            </>
          )}
        </Group>
      )}
      <Group title="Order">
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          <button className="btn small" onClick={() => order(1)}>Bring forward</button>
          <button className="btn small" onClick={() => order(-1)}>Send backward</button>
          <button className="btn small" onClick={() => order("front")}>To front</button>
          <button className="btn small" onClick={() => order("back")}>To back</button>
        </div>
        <Row label="">
          <CheckField label="Behind the data (under the plots)" checked={!!shape.behindData} onChange={(v) => updAll((s) => void (s.behindData = v))} />
        </Row>
      </Group>
      <Group>
        <button className="btn small" onClick={removeAll}>
          {coShapes.length ? `Delete the ${coShapes.length + 1} shapes` : `Delete ${title.toLowerCase()}`}
        </button>
      </Group>
    </InspectorPanel>
  );
}

// ---------------------------------------------------------------- text

function TextInspector({ graph, layer, text }: { graph: Graph; layer: Layer; text: TextItem }) {
  const st = useStore;
  const coTexts = useCoSelected("text").filter((x) => x.textId !== text.id);
  const upd = (fn: (t: TextItem) => void) =>
    st.getState().updateGraph(graph.id, (g) => {
      for (const tg of [{ layerId: layer.id, textId: text.id }, ...coTexts]) {
        const t = g.layers.find((l) => l.id === tg.layerId)?.texts.find((x) => x.id === tg.textId);
        if (t) fn(t);
      }
    });
  return (
    <InspectorPanel kind="text" defaultOpen="Text">
      <Head icon="text" title="Text" />
      <Breadcrumb graph={graph} layer={layer} />
      <MultiHint n={coTexts.length} what="texts" />
      <Group title="Text">
        <TextField value={text.text} onCommit={(v) => upd((t) => void (t.text = v))} multiline />
        <div style={{ marginTop: 4 }}>
          <SymbolPicker onPick={(s) => upd((t) => void (t.text = t.text + s))} />
        </div>
      </Group>
      <Group title="Position">
        <CoordModeField
          graph={graph}
          layer={layer}
          mode={text.coord ?? "mm"}
          onSwitch={(to, ll) =>
            upd((t) => {
              if (to === "data") {
                const p = ll.toData(t.xMm, t.yMm);
                Object.assign(t, { xMm: p.x, yMm: p.y, coord: "data" });
              } else {
                const p = ll.toMm(t.xMm, t.yMm);
                Object.assign(t, { xMm: Math.round(p.x * 10) / 10, yMm: Math.round(p.y * 10) / 10, coord: "mm" });
              }
            })
          }
        />
        <Row label={`X · Y (${(text.coord ?? "mm") === "mm" ? "mm" : "axis units"})`}>
          <NumberField value={text.xMm} step={0.5} onCommit={(v) => upd((t) => void (t.xMm = v))} />
          <NumberField value={text.yMm} step={0.5} onCommit={(v) => upd((t) => void (t.yMm = v))} />
        </Row>
        <Row label="Align">
          <Segmented value={text.anchor} options={[{ value: "start", label: "Left" }, { value: "middle", label: "Center" }, { value: "end", label: "Right" }]} onChange={(v) => upd((t) => void (t.anchor = v))} />
        </Row>
        <Row label="Rotation">
          <NumberField value={text.rotation} step={15} onCommit={(v) => upd((t) => void (t.rotation = v))} style={{ width: 60 }} />
          <span className="hint">degrees</span>
        </Row>
      </Group>
      <Group title="Font">
        <FontFields style={text.style} onChange={(p) => upd((t) => void Object.assign(t.style, p))} />
      </Group>
      <Group>
        <button
          className="btn small"
          onClick={() => {
            const keys = new Set([{ layerId: layer.id, textId: text.id }, ...coTexts].map((t) => t.layerId + ":" + t.textId));
            st.getState().updateGraph(graph.id, (g) => g.layers.forEach((l) => l.texts.some((x) => keys.has(l.id + ":" + x.id)) && (l.texts = l.texts.filter((x) => !keys.has(l.id + ":" + x.id)))));
            if (coTexts.length) st.getState().setSelection({ kind: "canvas", graphId: graph.id });
          }}
        >
          {coTexts.length ? `Delete the ${coTexts.length + 1} texts` : "Delete text"}
        </button>
      </Group>
    </InspectorPanel>
  );
}

/** Horizontal or vertical bars for a whole layer: the axis titles change places with the axes. One undo step. */
function turnBars(graphId: string, layerId: string, horizontal: boolean): void {
  const layerNow = () => useStore.getState().project.graphs.find((g) => g.id === graphId)?.layers.find((l) => l.id === layerId);
  const lg = layerNow()?.legend;
  const untouched = !!lg?.auto && lg.auto.xMm === lg.xMm && lg.auto.yMm === lg.yMm;
  oneUndoStep(() => {
    useStore.getState().updateLayer(graphId, layerId, (l) => {
      const bars = l.plots.filter((p) => p.type === "bar" && p.bar);
      if (!bars.length || !!(bars.find((p) => p.visible) ?? bars[0]).bar!.horizontal === horizontal) return;
      for (const p of bars) p.bar!.horizontal = horizontal;
      // each title stays with what it names
      [l.axes.x.title, l.axes.y.title] = [l.axes.y.title, l.axes.x.title];
    });
    // a legend still where the app put it looks for a free place again; one the user moved stays
    if (untouched) useStore.getState().settleLegend(graphId, layerId, true);
  });
}
