import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useInspectorSections } from "../ui/Fields";
import { markupToPlain } from "./textMarkup";
import { flushSync } from "react-dom";
import type { Axis, Graph, Layer, Plot, Selection, Shape, ShapeKind, TextItem } from "../model/types";
import type { InteractiveProps } from "./render/GraphSvg";
import { legendEntryAt, textItemBBox, type BBox, type LayerLayout } from "./layout";
import { oneUndoStep, pauseHistory, resumeHistory, useStore } from "../model/store";
import { canExclude, isExcludedPlot, type ExcludeResult } from "../model/exclude";
import { getPlotData, plotRowIndices } from "./data";
import { newShape, uid, uniqueName } from "../model/defaults";
import { addAxisBreak, drawnRange, limitsForScale, roundAt, switchAxisScale } from "./axisEdits";
import { showInspectorTab } from "../ui/Fields";
import { isLogScale as isLogScaleType } from "./ticks";
import { CANVAS_MARGIN_MM, layoutGraph } from "./layout";
import { fitCanvasToContent, movePanel, withPanelsArranged, withUnlinked } from "./panels";
import { GraphSvg } from "./render/GraphSvg";
import { smoothPath } from "./paths";
import { PX_PER_MM_96, ptToMm } from "./units";
import { Icon } from "../ui/Icon";
import { useContextMenu, type MenuItem } from "../ui/ContextMenu";
import { useDialogs } from "../app/dialogs";
import { exportGraphAs } from "../export/exportGraph";
import { FitPanel } from "../fit/FitDialog";
import { FitPreviewOverlay } from "../fit/FitPreview";
import { keyHint, keyHintSuffix, useShortcuts } from "../app/shortcuts";
import { ALT_KEY, formatKeys, IS_MAC } from "../app/menuModel";
import { animationFrame, frameSchedule, isAnimated } from "./animation";
import { AnimationBar } from "./AnimationBar";
import { shownFrame, stepFrame, toggleAnimationFromUi, usePlayback } from "./animationPlayback";
import { Group, Panel, Separator, type PanelImperativeHandle } from "react-resizable-panels";
import { confirmDialog } from "../ui/confirm";
import { applyMarkupShortcut } from "../ui/markupKeys";
import { fileToDataUrl, insertImageIntoGraph, pickImageFile } from "../io/images";
import { importViaDialog } from "../io/importFiles";
import { goToDataSheet } from "../sheet/SheetView";
import { applyPlotStyle, axisPartMoved, copyPlotStyle, defaultLayer, pastedPlotStyle, placeAxisPart, plotColumnIds, renewPlotIds, resetAxisPart, setLayerShown, shownLayers, type AxisPart } from "../model/figure";
import { createGroup, groupMembers, groupOf, ungroup } from "../model/plotGroups";
import { ANALYSIS_LABELS } from "../analysis/ops";
import { GRAPH_OPS, opFits, startCompare, startCurveAnalysis, startStatistics } from "../analysis/start";
import { dataCurves } from "../analysis/graphCurves";
import { axisLock, resizeFrame, snapDirection, wheelZoom, zoomedRange } from "./constrain";
import { targetLayer } from "./addData";
import { dialogOpen } from "../ui/Dialog";

/** A data point of a symbol or line plot on the canvas: its panel and plot, its place among the plot's points, its values. */
interface PointHit {
  ll: LayerLayout;
  plot: Plot;
  i: number;
  x: number;
  y: number;
  /** position on the canvas, mm */
  px: number;
  py: number;
  d: number;
}

/**
 * The data point nearest to a position on the canvas, within `tol` mm (2D symbol and line plots, and fitted curves
 * when asked for). A point of the plot `prefer` wins over a nearer point of another plot.
 */
function pointNear(layers: LayerLayout[], mx: number, my: number, opts: { fits?: boolean; prefer?: string; tol?: number } = {}): PointHit | null {
  const tol = opts.tol ?? 2.5;
  let best: PointHit | null = null;
  for (const ll of layers) {
    if (ll.is3d) continue;
    const f = ll.layer.frame;
    if (mx < f.xMm - 2 || mx > f.xMm + f.wMm + 2 || my < f.yMm - 2 || my > f.yMm + f.hMm + 2) continue;
    for (const p of ll.layer.plots) {
      if (!p.visible || !(["scatter", "line", "lineScatter"].includes(p.type) || (opts.fits && p.type === "fitCurve"))) continue;
      const d = ll.data.get(p.id);
      if (!d) continue;
      const ys = p.yAxis === "y2" && ll.y2 ? ll.y2.scale : ll.y.scale;
      for (let i = 0; i < d.x.length; i++) {
        const px = ll.x.scale.map(d.x[i]);
        const py = ys.map(d.y[i]);
        if (px === null || py === null) continue;
        const dist = Math.hypot(px - mx, py - my);
        if (dist >= tol) continue;
        const preferred = p.id === opts.prefer;
        const bestPreferred = best?.plot.id === opts.prefer;
        if (!best || (preferred && !bestPreferred) || (preferred === bestPreferred && dist < best.d)) best = { ll, plot: p, i, x: d.x[i], y: d.y[i], px, py, d: dist };
      }
    }
  }
  return best;
}

type ShapeMm = { x1: number; y1: number; x2: number; y2: number };
/** Absolute start position of an object in canvas mm, for group moves (written back as start + delta). */
type ObjectSnap = { shape?: ShapeMm; text?: { x: number; y: number }; xy?: { x: number; y: number } };

type AxisRange = { auto: boolean; from: number; to: number };
/** the ranges of a layer's axes; y2 only when the layer has a right-hand Y axis */
type ZoomRanges = { x: AxisRange; y: AxisRange; y2?: AxisRange };
type ZoomStep = { before: ZoomRanges; after: ZoomRanges };
/**
 * The ⌥-drag zooms of each layer (key: graph id / layer id), for the "Undo zoom" button on the plot. Kept for the
 * session only. A step is offered while the layer's axes still show the range that zoom produced, so editing the
 * axes or pressing ⌘Z simply hides the button (or brings back the step before).
 */
const zoomSteps = new Map<string, ZoomStep[]>();
const axisRange = (a: AxisRange): AxisRange => ({ auto: a.auto, from: a.from, to: a.to });
const sameRange = (a: AxisRange, b: AxisRange) => a.auto === b.auto && (a.auto || (a.from === b.from && a.to === b.to));
/** Index of the zoom step whose result the layer shows now, or -1. */
function zoomStepIndex(graphId: string, layer: Layer): number {
  const steps = zoomSteps.get(`${graphId}/${layer.id}`);
  if (!steps) return -1;
  for (let i = steps.length - 1; i >= 0; i--) {
    const a = steps[i].after;
    if (sameRange(a.x, layer.axes.x) && sameRange(a.y, layer.axes.y) && (!a.y2 || (!!layer.axes.y2 && sameRange(a.y2, layer.axes.y2)))) return i;
  }
  return -1;
}

/** An object on the clipboard; `layerId` (the layer it is on) only while duplicating. */
type ClipItem = NonNullable<ReturnType<typeof useStore.getState>["ui"]["objectClipboard"]>[number] & { layerId?: string };
const withoutLayer = (it: ClipItem): ClipItem => {
  const c = { ...it };
  delete c.layerId;
  return c;
};
/**
 * The last paste on each figure (key: graph id): which clipboard it was and how many times it has been pasted in a
 * row, so that the next paste of the same clipboard lands one step further.
 */
const lastPaste = new Map<string, { layers: unknown; objects: unknown; step: number }>();

const ZOOM_MIN = 0.3;
const ZOOM_MAX = 10;
// overflow: what stands outside the page (drafts, supporting data) is drawn on the desk around it; it is not exported
const SVG_STYLE = { display: "block", touchAction: "none", overflow: "visible" } as const;

/** Stable key of a movable object for groups: "layer:<id>", "shape:<layerId>:<id>", … (null for others). */
export function memberKey(sel: Selection): string | null {
  if (!("layerId" in sel)) return null;
  switch (sel.kind) {
    case "layer":
      return `layer:${sel.layerId}`;
    case "shape":
      return `shape:${sel.layerId}:${sel.shapeId}`;
    case "text":
      return `text:${sel.layerId}:${sel.textId}`;
    case "legend":
      return `legend:${sel.layerId}`;
    case "colorScale":
      return `colorScale:${sel.layerId}`;
    default:
      return null;
  }
}
function memberToSelection(key: string, graph: Graph): Selection | null {
  const [kind, layerId, objId] = key.split(":");
  const l = graph.layers.find((x) => x.id === layerId);
  if (!l) return null;
  const graphId = graph.id;
  if (kind === "layer") return { kind: "layer", graphId, layerId };
  if (kind === "shape") return l.shapes?.some((x) => x.id === objId) ? { kind: "shape", graphId, layerId, shapeId: objId } : null;
  if (kind === "text") return l.texts.some((x) => x.id === objId) ? { kind: "text", graphId, layerId, textId: objId } : null;
  if (kind === "legend") return { kind: "legend", graphId, layerId };
  if (kind === "colorScale") return l.colorScale ? { kind: "colorScale", graphId, layerId } : null;
  return null;
}
/** Pointer travel (screen px) below which a press counts as a click. */
const CLICK_PX = 3;
/** Drag kinds that only move things: previewed with an SVG transform, committed in one store write at release. */
const MOVE_KINDS = new Set(["layer", "legend", "colorScale", "text", "shape", "group", "axisPart"]);
/** setPointerCapture throws for synthetic events (benchmarks); capture is a nicety, not a requirement. */
function capturePointer(el: Element, pointerId: number) {
  try {
    (el as Element & { setPointerCapture?: (id: number) => void }).setPointerCapture?.(pointerId);
  } catch {
    /* ignore */
  }
}

interface InlineEdit {
  value: string;
  xPx: number;
  yPx: number;
  widthPx: number;
  fontPx: number;
  rotate?: number;
  commit: (v: string) => void;
}

type DragState =
  | { kind: "layer"; layerId: string; startX: number; startY: number; frame: Layer["frame"]; clickSelect?: Selection }
  | { kind: "resize"; layerId: string; corner: "nw" | "ne" | "sw" | "se"; startX: number; startY: number; frame: Layer["frame"] }
  | { kind: "legend"; layerId: string; startX: number; startY: number; x: number; y: number }
  | { kind: "colorScale"; layerId: string; startX: number; startY: number; x: number; y: number }
  | { kind: "text"; layerId: string; textId: string; startX: number; startY: number; x: number; y: number }
  /** an axis title, its tick labels together, or one tick label (`tick` = its value); x, y = how far it was moved before */
  | { kind: "axisPart"; layerId: string; axis: "x" | "y" | "y2"; part: AxisPart; tick?: number; startX: number; startY: number; x: number; y: number }
  | { kind: "zoomRect"; layerId: string; startX: number; startY: number; x1: number; y1: number }
  | { kind: "rotate"; layerId: string; startX: number; startY: number; az: number; el: number }
  | { kind: "shape"; layerId: string; shapeId: string; startX: number; startY: number; s: ShapeMm; shapeKind: ShapeKind }
  /** `orig`: the stored geometry at the press, put back exactly (history paused) before the one recorded write */
  | { kind: "shapeHandle"; layerId: string; shapeId: string; handle: number; startX: number; startY: number; s: ShapeMm; shapeKind: ShapeKind; lockAspect?: boolean; pts?: { x: number; y: number }[]; orig: Pick<Shape, "x1" | "y1" | "x2" | "y2" | "points"> }
  /** `orig`: the stored box and crop at the press (axis values for a picture attached to the axes), put back before the one recorded write */
  | { kind: "cropHandle"; layerId: string; shapeId: string; side: "n" | "e" | "s" | "w"; startX: number; startY: number; s: ShapeMm; crop: { x: number; y: number; w: number; h: number }; orig: Pick<Shape, "x1" | "y1" | "x2" | "y2" | "crop"> }
  | { kind: "draw"; tool: ShapeKind; layerId: string; startX: number; startY: number; x: number; y: number; trail?: { x: number; y: number }[] }
  | { kind: "group"; startX: number; startY: number; items: Selection[]; snaps: Map<string, ObjectSnap>; box: BBox | null; clickSelect?: Selection }
  | { kind: "marquee"; startX: number; startY: number; clickSel?: Selection };

export function GraphView({ graph }: { graph: Graph }) {
  const sheets = useStore((s) => s.project.sheets); // layout depends on the graph and the sheets only
  const selection = useStore((s) => s.ui.selection);
  const zoomStored = useStore((s) => s.ui.zoom[graph.id]);
  const st = useStore;
  const scrollRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [edit, setEdit] = useState<InlineEdit | null>(null);
  const editInputRef = useRef<HTMLTextAreaElement | null>(null);
  const editRef = useRef<InlineEdit | null>(null);
  editRef.current = edit;
  /** Close the inline editor, saving the typed text unless `discard` (clicking elsewhere must not lose edits). */
  const closeEditor = useCallback((discard = false) => {
    const cur = editRef.current;
    if (cur && !discard && editInputRef.current) cur.commit(editInputRef.current.value);
    setEdit(null);
  }, []);
  const drag = useRef<DragState | null>(null);
  const [menu, openMenu] = useContextMenu();
  const rangePick = useDialogs((s) => s.rangePick);
  const cropShapeId = useDialogs((s) => s.cropShapeId);
  useEffect(() => {
    // crop mode belongs to one picture: leave it when the selection moves on
    if (cropShapeId && !(selection.kind === "shape" && selection.shapeId === cropShapeId)) useDialogs.getState().setCropShapeId(null);
  }, [selection, cropShapeId]);
  const fitDialog = useDialogs((s) => s.fitDialog);
  useShortcuts((s) => s.overrides); // shortcut labels in menus, tooltips and the status bar follow the user's choices
  // the fit panel opens tall enough to show all its options (they stack in one column when the window is narrow)
  const fitPanelRef = useRef<PanelImperativeHandle>(null);
  const fitOpenFor = fitDialog && fitDialog.graphId === graph.id ? fitDialog.layerId : null;
  useEffect(() => {
    if (!fitOpenFor) return;
    const t = setTimeout(() => {
      const el = scrollRef.current?.closest(".graph-view")?.querySelector<HTMLElement>(".fit-panel");
      if (el && fitPanelRef.current && el.scrollHeight > el.clientHeight + 1) fitPanelRef.current.resize(Math.min(520, el.scrollHeight + 2));
    }, 0);
    return () => clearTimeout(t);
  }, [fitOpenFor]);
  const [reader, setReader] = useState<{ xPx: number; yPx: number; text: string } | null>(null);
  const [zoomRect, setZoomRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [drawTool, setDrawTool] = useState<ShapeKind | null>(null);
  /** options applied to the next drawn shape: smoothing (0…1) of polylines/polygons, of the pen, and corner radius (mm) of rectangles */
  const [drawOpts, setDrawOpts] = useState({ smoothing: 0, freehand: 1, cornerMm: 0 });
  const drawOptsRef = useRef(drawOpts);
  drawOptsRef.current = drawOpts;
  const [drawPreview, setDrawPreview] = useState<{ tool: ShapeKind; x1: number; y1: number; x2: number; y2: number; trail?: { x: number; y: number }[] } | null>(null);
  /** polyline / polygon being placed click by click (double-click or Enter finishes, Esc cancels) */
  const [polyDraft, setPolyDraft] = useState<{ tool: "polyline" | "polygon"; layerId: string; points: { x: number; y: number }[]; cursor: { x: number; y: number } | null } | null>(null);
  const polyDraftRef = useRef(polyDraft);
  polyDraftRef.current = polyDraft;
  const finishPoly = useCallback(
    (commit: boolean) => {
      const d = polyDraftRef.current;
      if (d && commit && d.points.length >= (d.tool === "polygon" ? 3 : 2)) {
        const r1 = (v: number) => Math.round(v * 100) / 100;
        const pts = d.points.map((p) => ({ x: r1(p.x), y: r1(p.y) }));
        const xs = pts.map((p) => p.x);
        const ys = pts.map((p) => p.y);
        const sm = drawOptsRef.current.smoothing;
        const id = st.getState().addShape(graph.id, d.layerId, d.tool, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), { points: pts, smoothing: sm > 0 ? sm : undefined });
        st.getState().setSelection({ kind: "shape", graphId: graph.id, layerId: d.layerId, shapeId: id });
      }
      polyDraftRef.current = null;
      setPolyDraft(null);
      setDrawTool(null);
    },
    [graph.id, st],
  );
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  /** This graph as the store holds it now (for handlers that run later than the render that made them). */
  const currentGraph = () => st.getState().project.graphs.find((g) => g.id === graph.id) ?? graph;
  /** Import > Image…: pick a picture and place it on this graph (on the selected layer when there is one and it is shown). */
  const importImageHere = useCallback(async () => {
    const img = await pickImageFile();
    if (!img) return;
    const g = st.getState().project.graphs.find((x) => x.id === graph.id);
    await insertImageIntoGraph(graph.id, img.dataUrl, { layerId: g ? targetLayer(g, st.getState().ui.selection)?.id : undefined, name: img.name });
  }, [graph.id, st]);
  /** L held: highlight layers and make clicks inside a frame pick the layer rather than objects on it */
  const [layerMode, setLayerMode] = useState(false);
  useEffect(() => {
    const typing = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
    };
    const down = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "l" && !e.metaKey && !e.ctrlKey && !e.altKey && !typing(e.target) && !dialogOpen() && st.getState().ui.activeTab?.id === graph.id) {
        e.preventDefault();
        setLayerMode(true);
      }
    };
    // macOS sends no key-up for a key released while ⌘ is held (L + ⌘-lasso, L let go first): layer mode also
    // ends when ⌘ / Ctrl is released. If L is still held, its repeating key-down turns layer mode back on.
    const up = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (k === "l" || k === "meta" || k === "control" || k === "os") setLayerMode(false);
    };
    const blur = () => setLayerMode(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [graph.id, st]);
  /** additional objects selected with shift+click (the primary one is ui.selection) */
  /** additional selected objects: kept in the store so the inspector can edit all of them at once */
  const multi = useStore((s) => s.ui.multi);
  const setMulti = useCallback((v: Selection[] | ((m: Selection[]) => Selection[])) => st.getState().setMulti(typeof v === "function" ? v(st.getState().ui.multi) : v), [st]);
  const prevSelection = useRef<Selection>(selection);
  const prevMulti = useRef<Selection[]>(multi);
  useEffect(() => {
    // a plain selection change (not via shift) clears the multi-selection; one that came with a multi-selection of
    // its own (store.selectMany: a curve group picked in the inspector) keeps it
    if (prevSelection.current !== selection && !shiftSelecting.current && prevMulti.current === multi) setMulti([]);
    prevSelection.current = selection;
    prevMulti.current = multi;
    shiftSelecting.current = false;
  }, [selection, multi]);
  const shiftSelecting = useRef(false);
  const [pickDrag, setPickDrag] = useState<{ x0: number; x1: number } | null>(null);

  const layout = useMemo(() => layoutGraph(st.getState().project, graph), [sheets, graph, st]);
  // what is drawn: the layout itself, or the frame of the figure's animation that the timeline is on.
  // Derived here from the cached layout, so playing never writes the document; hit-testing keeps the full layout.
  const anim = graph.animation;
  const animFrame = usePlayback((s) => (s.graphId === graph.id ? s.frame : null));
  const shownLayout = useMemo(() => (isAnimated(anim) ? animationFrame(layout, anim, frameSchedule(anim).tAt(shownFrame(anim, animFrame))) : layout), [layout, anim, animFrame]);
  const frozenSize = useRef<{ w: number; h: number } | null>(null);
  const zoom = zoomStored ?? 0;
  const pxPerMm = PX_PER_MM_96 * (zoom || 1);
  const pxPerMmRef = useRef(pxPerMm);
  pxPerMmRef.current = pxPerMm;

  // initial zoom: fit the canvas into the viewport
  useLayoutEffect(() => {
    if (zoomStored) return;
    const el = scrollRef.current;
    if (!el) return;
    const z = Math.min((el.clientWidth - 48) / (layout.widthMm * PX_PER_MM_96), (el.clientHeight - 48) / (layout.heightMm * PX_PER_MM_96));
    st.getState().setZoom(graph.id, Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.floor(z * 10) / 10)));
  }, [zoomStored, graph.id, layout.widthMm, layout.heightMm, st]);

  const setZoom = useCallback(
    (z: number) => st.getState().setZoom(graph.id, Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Number(z.toFixed(2))))),
    [graph.id, st],
  );
  /** Scroll a part of the canvas (mm) to the middle of the view, once a new zoom is drawn. */
  const centerOn = useCallback((b: BBox) => {
    window.setTimeout(() => {
      const el = scrollRef.current;
      const svg = svgRef.current;
      const m = svg?.getScreenCTM();
      if (!el || !m) return;
      const v = el.getBoundingClientRect();
      el.scrollLeft += m.a * ((b.x0 + b.x1) / 2) + m.e - (v.left + el.clientWidth / 2);
      el.scrollTop += m.d * ((b.y0 + b.y1) / 2) + m.f - (v.top + el.clientHeight / 2);
    }, 30);
  }, []);
  const zoomFit = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const z = Math.min((el.clientWidth - 48) / (layout.widthMm * PX_PER_MM_96), (el.clientHeight - 48) / (layout.heightMm * PX_PER_MM_96));
    setZoom(Math.floor(z * 20) / 20);
    centerOn({ x0: 0, y0: 0, x1: layout.widthMm, y1: layout.heightMm });
  }, [layout.widthMm, layout.heightMm, setZoom, centerOn]);

  /** Show a text that stands beside the page together with the page, by zooming out; when that would make the figure tiny, the view stays. */
  const revealText = (textId: string) => {
    const el = scrollRef.current;
    const ll = layout.layers.find((l) => l.textMm.has(textId));
    const t = ll?.layer.texts.find((x) => x.id === textId);
    if (!el || !ll || !t) return;
    const at = ll.textMm.get(textId)!;
    const b = textItemBBox({ ...t, xMm: at.x, yMm: at.y });
    const all = { x0: Math.min(0, b.x0), y0: Math.min(0, b.y0), x1: Math.max(layout.widthMm, b.x1), y1: Math.max(layout.heightMm, b.y1) };
    const now = st.getState().ui.zoom[graph.id] || zoom || 1;
    const z = Math.floor(Math.min((el.clientWidth - 48) / ((all.x1 - all.x0) * PX_PER_MM_96), (el.clientHeight - 48) / ((all.y1 - all.y0) * PX_PER_MM_96)) * 20) / 20;
    if (z < now * 0.5) return;
    if (z < now) setZoom(z);
    centerOn(all);
  };

  /**
   * Inverse screen matrix of the SVG, cached between pointer events. During a gesture it is kept from the
   * press, so a layout shift elsewhere (a panel or the inspector changing size) is not mistaken for pointer
   * movement. It is refreshed on scroll, zoom and when the view resizes while no gesture is active.
   */
  const ctmRef = useRef<DOMMatrix | null>(null);
  const toMm = useCallback((e: { clientX: number; clientY: number }): [number, number] => {
    const svg = svgRef.current;
    if (!svg) return [0, 0];
    let inv = ctmRef.current;
    if (!inv) {
      const ctm = svg.getScreenCTM();
      if (!ctm) return [0, 0];
      inv = ctm.inverse();
      ctmRef.current = inv;
    }
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(inv);
    return [p.x, p.y];
  }, []);
  useEffect(() => {
    ctmRef.current = null;
  }, [pxPerMm]);
  // a new layout can change the canvas size (⌘Z, ⌘V, Delete on a figure with an automatic height) and with it where
  // the paper sits on screen: measure again at the next pointer event, unless a gesture keeps its own measure
  useLayoutEffect(() => {
    if (!drag.current) ctmRef.current = null;
  }, [layout]);
  useEffect(() => {
    const el = scrollRef.current;
    const clear = () => void (ctmRef.current = null);
    const clearIfIdle = () => {
      if (!drag.current) ctmRef.current = null;
    };
    el?.addEventListener("scroll", clear);
    window.addEventListener("resize", clear);
    const ro = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(clearIfIdle) : null;
    if (el) ro?.observe(el);
    return () => {
      el?.removeEventListener("scroll", clear);
      window.removeEventListener("resize", clear);
      ro?.disconnect();
    };
  }, []);

  // Drag preview: during a move drag the affected SVG groups get a translate() transform and nothing is
  // written to the store, so no layout or React render happens per pointer move.
  const previewRef = useRef<Element[] | null>(null);
  const layerHandlesRef = useRef<SVGGElement>(null);
  const shapeHandlesRef = useRef<SVGGElement>(null);
  const applyPreview = (dx: number, dy: number) => {
    const t = dx || dy ? `translate(${dx} ${dy})` : null;
    for (const el of previewRef.current ?? []) {
      if (t) el.setAttribute("transform", t);
      else el.removeAttribute("transform");
    }
  };
  const clearPreview = () => {
    for (const el of previewRef.current ?? []) el.removeAttribute("transform");
    previewRef.current = null;
  };

  const select = useCallback((sel: Selection) => st.getState().setSelection(sel), [st]);

  /** Write a shape's position given in canvas mm, converting to axis units when the shape is attached to the axes. */
  const writeShape = useCallback(
    (layerId: string, shapeId: string, mm: ShapeMm) => {
      const ll = layout.layers.find((x) => x.layer.id === layerId);
      const r1 = (v: number) => Math.round(v * 10) / 10;
      st.getState().updateShape(graph.id, layerId, shapeId, (sh) => {
        if (sh.points) {
          // vertices follow the box: moved, or stretched when the box changed size
          const old = ll?.shapeMm.get(shapeId);
          const pts = ll?.shapePointsMm.get(shapeId);
          if (!old || !pts) return;
          const ow = old.x2 - old.x1 || 1;
          const oh = old.y2 - old.y1 || 1;
          const sx = (mm.x2 - mm.x1) / ow;
          const sy = (mm.y2 - mm.y1) / oh;
          const moved = pts.map((p) => ({ x: mm.x1 + (p.x - old.x1) * sx, y: mm.y1 + (p.y - old.y1) * sy }));
          setPoints(sh, moved, ll);
          return;
        }
        if (sh.coord === "data" && ll) {
          const a = ll.toData(mm.x1, mm.y1);
          const b = ll.toData(mm.x2, mm.y2);
          sh.x1 = a.x;
          sh.y1 = a.y;
          sh.x2 = b.x;
          sh.y2 = b.y;
        } else {
          sh.x1 = r1(mm.x1);
          sh.y1 = r1(mm.y1);
          sh.x2 = r1(mm.x2);
          sh.y2 = r1(mm.y2);
        }
      });
    },
    [graph.id, layout, st],
  );
  const writeText = useCallback(
    (layerId: string, textId: string, xMm: number, yMm: number) => {
      const ll = layout.layers.find((x) => x.layer.id === layerId);
      const r1 = (v: number) => Math.round(v * 10) / 10;
      st.getState().updateLayer(graph.id, layerId, (l) => {
        const t = l.texts.find((x) => x.id === textId);
        if (!t) return;
        if (t.coord === "data" && ll) {
          const p = ll.toData(xMm, yMm);
          t.xMm = p.x;
          t.yMm = p.y;
        } else {
          t.xMm = r1(xMm);
          t.yMm = r1(yMm);
        }
      });
    },
    [graph.id, layout, st],
  );
  /** Store vertices given in canvas mm (converted to axis units for attached shapes) and refresh the box. */
  const setPoints = (sh: Shape, ptsMm: { x: number; y: number }[], ll?: { toData: (x: number, y: number) => { x: number; y: number } }) => {
    const r1 = (v: number) => Math.round(v * 100) / 100;
    const conv = (p: { x: number; y: number }) => (sh.coord === "data" && ll ? ll.toData(p.x, p.y) : { x: r1(p.x), y: r1(p.y) });
    sh.points = ptsMm.map(conv);
    const xs = sh.points.map((p) => p.x);
    const ys = sh.points.map((p) => p.y);
    sh.x1 = Math.min(...xs);
    sh.y1 = Math.min(...ys);
    sh.x2 = Math.max(...xs);
    sh.y2 = Math.max(...ys);
  };
  const writeShapePoints = useCallback(
    (layerId: string, shapeId: string, ptsMm: { x: number; y: number }[]) => {
      const ll = layout.layers.find((x) => x.layer.id === layerId);
      st.getState().updateShape(graph.id, layerId, shapeId, (sh) => setPoints(sh, ptsMm, ll));
    },
    [graph.id, layout, st],
  );
  const shapeMmOf = useCallback(
    (layerId: string, shapeId: string): ShapeMm | undefined => layout.layers.find((x) => x.layer.id === layerId)?.shapeMm.get(shapeId),
    [layout],
  );
  const textMmOf = useCallback(
    (layerId: string, textId: string): { x: number; y: number } | undefined => layout.layers.find((x) => x.layer.id === layerId)?.textMm.get(textId),
    [layout],
  );

  /** Bounding box (canvas mm) of a movable object. */
  const bboxOf = useCallback(
    (it: Selection): BBox | null => {
      if (!("layerId" in it)) return null;
      const ll = layout.layers.find((x) => x.layer.id === it.layerId);
      if (!ll) return null;
      const f = ll.layer.frame;
      if (it.kind === "layer") return { x0: f.xMm, y0: f.yMm, x1: f.xMm + f.wMm, y1: f.yMm + f.hMm };
      if (it.kind === "shape") {
        const sh = ll.shapeMm.get(it.shapeId);
        return sh ? { x0: Math.min(sh.x1, sh.x2), y0: Math.min(sh.y1, sh.y2), x1: Math.max(sh.x1, sh.x2), y1: Math.max(sh.y1, sh.y2) } : null;
      }
      if (it.kind === "text") {
        const t = ll.layer.texts.find((x) => x.id === it.textId);
        const pos = ll.textMm.get(it.textId);
        return t && pos ? textItemBBox({ ...t, xMm: pos.x, yMm: pos.y }) : null;
      }
      if (it.kind === "legend") return { x0: ll.legend.x, y0: ll.legend.y, x1: ll.legend.x + ll.legend.w, y1: ll.legend.y + ll.legend.h };
      if (it.kind === "colorScale" && ll.colorScale) return { x0: ll.colorScale.x, y0: ll.colorScale.y, x1: ll.colorScale.x + ll.colorScale.w, y1: ll.colorScale.y + ll.colorScale.h };
      return null;
    },
    [layout],
  );

  /** Move an object so that its bounding box's top-left lands at (x0, y0). */
  const moveObjectTo = useCallback(
    (it: Selection, x0: number, y0: number) => {
      const b = bboxOf(it);
      if (!b || !("layerId" in it)) return;
      const dx = Math.round((x0 - b.x0) * 10) / 10;
      const dy = Math.round((y0 - b.y0) * 10) / 10;
      if (!dx && !dy) return;
      if (it.kind === "shape") {
        const m = shapeMmOf(it.layerId, it.shapeId);
        if (m) writeShape(it.layerId, it.shapeId, { x1: m.x1 + dx, y1: m.y1 + dy, x2: m.x2 + dx, y2: m.y2 + dy });
        return;
      }
      if (it.kind === "text") {
        const m = textMmOf(it.layerId, it.textId);
        if (m) writeText(it.layerId, it.textId, m.x + dx, m.y + dy);
        return;
      }
      st.getState().updateLayer(graph.id, it.layerId, (l) => {
        if (it.kind === "layer") {
          l.frame.xMm += dx;
          l.frame.yMm += dy;
        } else if (it.kind === "legend") {
          l.legend.xMm += dx;
          l.legend.yMm += dy;
        } else if (it.kind === "colorScale" && l.colorScale) {
          l.colorScale.xMm += dx;
          l.colorScale.yMm += dy;
        }
      });
    },
    [bboxOf, graph.id, st, shapeMmOf, textMmOf, writeShape, writeText],
  );

  /** Snapshot an object's position (canvas mm) at the start of a group drag. */
  const snapshotObject = useCallback(
    (it: Selection): ObjectSnap | null => {
      if (!("layerId" in it)) return null;
      const l = layerById(it.layerId);
      if (!l) return null;
      if (it.kind === "shape") {
        const m = shapeMmOf(it.layerId, it.shapeId);
        return m ? { shape: { ...m } } : null;
      }
      if (it.kind === "text") {
        const m = textMmOf(it.layerId, it.textId);
        return m ? { text: { ...m } } : null;
      }
      if (it.kind === "layer") return { xy: { x: l.frame.xMm, y: l.frame.yMm } };
      if (it.kind === "legend") return { xy: { x: l.legend.xMm, y: l.legend.yMm } };
      if (it.kind === "colorScale" && l.colorScale) return { xy: { x: l.colorScale.xMm, y: l.colorScale.yMm } };
      return null;
    },
    [graph.layers, shapeMmOf, textMmOf],
  );

  /** Place several objects in ONE store update (so a group move is a single undo step). */
  const placeObjects = useCallback(
    (items: Selection[], snaps: Map<string, ObjectSnap>, dx0: number, dy0: number, perItem?: Map<string, { dx: number; dy: number }>) => {
      const r1 = (v: number) => Math.round(v * 10) / 10;
      const groupLayers = new Set(items.filter((i) => i.kind === "layer").map((i) => (i as { layerId: string }).layerId));
      st.getState().updateGraph(graph.id, (g) => {
        for (const it of items) {
          const key = JSON.stringify(it);
          const sn = snaps.get(key);
          if (!sn || !("layerId" in it)) continue;
          const { dx, dy } = perItem?.get(key) ?? { dx: dx0, dy: dy0 };
          const l = g.layers.find((x) => x.id === it.layerId);
          const ll = layout.layers.find((x) => x.layer.id === it.layerId);
          if (!l) continue;
          if (it.kind === "shape" && sn.shape) {
            const sh = l.shapes?.find((x) => x.id === it.shapeId);
            if (!sh) continue;
            if (sh.coord === "data" && groupLayers.has(it.layerId)) continue; // follows its layer's axes
            const mm = { x1: sn.shape.x1 + dx, y1: sn.shape.y1 + dy, x2: sn.shape.x2 + dx, y2: sn.shape.y2 + dy };
            if (sh.points) {
              const pts = ll?.shapePointsMm.get(sh.id);
              if (pts) setPoints(sh, pts.map((p) => ({ x: p.x + dx, y: p.y + dy })), ll);
              continue;
            }
            if (sh.coord === "data" && ll) {
              const a = ll.toData(mm.x1, mm.y1);
              const b = ll.toData(mm.x2, mm.y2);
              Object.assign(sh, { x1: a.x, y1: a.y, x2: b.x, y2: b.y });
            } else Object.assign(sh, { x1: r1(mm.x1), y1: r1(mm.y1), x2: r1(mm.x2), y2: r1(mm.y2) });
          } else if (it.kind === "text" && sn.text) {
            const t = l.texts.find((x) => x.id === it.textId);
            if (!t) continue;
            if (t.coord === "data" && groupLayers.has(it.layerId)) continue;
            if (t.coord === "data" && ll) {
              const p = ll.toData(sn.text.x + dx, sn.text.y + dy);
              t.xMm = p.x;
              t.yMm = p.y;
            } else {
              t.xMm = r1(sn.text.x + dx);
              t.yMm = r1(sn.text.y + dy);
            }
          } else if (sn.xy) {
            if ((it.kind === "legend" || it.kind === "colorScale") && groupLayers.has(it.layerId)) continue; // moves with its layer's frame
            const x = r1(sn.xy.x + dx);
            const y = r1(sn.xy.y + dy);
            if (it.kind === "layer") {
              l.frame.xMm = x;
              l.frame.yMm = y;
            } else if (it.kind === "legend") {
              l.legend.xMm = x;
              l.legend.yMm = y;
            } else if (it.kind === "colorScale" && l.colorScale) {
              l.colorScale.xMm = x;
              l.colorScale.yMm = y;
            }
          }
        }
      });
    },
    [graph.id, st, layout],
  );

  const [gridCols, setGridCols] = useState(2);
  const [gridGap, setGridGap] = useState(5);
  /** Lay the selection out on a grid (reading order), starting at the selection's top-left corner, in one undo step. */
  const arrangeGrid = () => {
    const all = [st.getState().ui.selection, ...multi];
    const selLayers = new Set(all.filter((x) => x.kind === "layer").map((x) => (x as { layerId: string }).layerId));
    const follows = (it: Selection) => {
      if (!("layerId" in it) || !selLayers.has(it.layerId)) return false;
      if (it.kind === "legend" || it.kind === "colorScale") return true;
      const l = layerById(it.layerId);
      if (it.kind === "shape") return l?.shapes?.find((x) => x.id === it.shapeId)?.coord === "data";
      if (it.kind === "text") return l?.texts.find((x) => x.id === it.textId)?.coord === "data";
      return false;
    };
    // with only panels picked besides what stands on them (panel letters, notes, drawings: ⌘A picks those too), the
    // panels are arranged and take it all along
    const onPanel = (it: Selection) => (it.kind === "text" || it.kind === "shape") && selLayers.has(it.layerId);
    const rest = all.filter((it) => "layerId" in it && !follows(it));
    const items = rest.every((it) => it.kind === "layer" || onPanel(it)) ? rest.filter((it) => !onPanel(it)) : rest;
    const boxes = items.map((it) => ({ it, b: bboxOf(it) })).filter((x): x is { it: Selection; b: BBox } => !!x.b);
    if (boxes.length < 2) return;
    if (items.every((it) => it.kind === "layer")) {
      // panels: measured with their tick labels and titles, and the page widens when the grid needs it (panels.ts)
      const state = st.getState();
      const g = state.project.graphs.find((x) => x.id === graph.id);
      if (!g) return;
      const made = withPanelsArranged(state.project, g, items.map((it) => (it as { layerId: string }).layerId), gridCols, gridGap);
      const wider = made.canvas.widthMm !== g.canvas.widthMm || made.canvas.heightMm !== g.canvas.heightMm;
      state.updateGraph(graph.id, (d) => {
        d.canvas = made.canvas;
        d.layers = made.layers;
      });
      if (wider) window.setTimeout(() => zoomFit(), 60);
      return;
    }
    const cols = Math.max(1, Math.min(boxes.length, Math.round(gridCols)));
    const sorted = [...boxes].sort((a, b) => a.b.y0 - b.b.y0 || a.b.x0 - b.b.x0);
    const x0 = Math.min(...sorted.map((x) => x.b.x0));
    const y0 = Math.min(...sorted.map((x) => x.b.y0));
    const rows = Math.ceil(sorted.length / cols);
    const colW = Array.from({ length: cols }, (_, c) => Math.max(...sorted.filter((_, i) => i % cols === c).map((x) => x.b.x1 - x.b.x0)));
    const rowH = Array.from({ length: rows }, (_, rI) => Math.max(...sorted.filter((_, i) => Math.floor(i / cols) === rI).map((x) => x.b.y1 - x.b.y0)));
    const snaps = new Map<string, ObjectSnap>();
    const deltas = new Map<string, { dx: number; dy: number }>();
    sorted.forEach(({ it, b }, i) => {
      const c = i % cols;
      const rI = Math.floor(i / cols);
      const tx = x0 + colW.slice(0, c).reduce((s, w) => s + w + gridGap, 0);
      const ty = y0 + rowH.slice(0, rI).reduce((s, h) => s + h + gridGap, 0);
      const sn = snapshotObject(it);
      if (!sn) return;
      const key = JSON.stringify(it);
      snaps.set(key, sn);
      deltas.set(key, { dx: Math.round((tx - b.x0) * 10) / 10, dy: Math.round((ty - b.y0) * 10) / 10 });
    });
    placeObjects(items, snaps, 0, 0, deltas);
  };

  type AlignOp = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom" | "distributeH" | "distributeV" | "sameSize";
  /** Align, distribute or size the selection alike: every object is written on its own, recorded as one undo step. */
  const alignSelected = (op: AlignOp) => oneUndoStep(() => alignEach(op));
  const alignEach = (op: AlignOp) => {
    const picked = [st.getState().ui.selection, ...multi];
    const selLayers = new Set(picked.filter((x) => x.kind === "layer").map((x) => (x as { layerId: string }).layerId));
    const followsLayer = (it: Selection) => {
      if (!("layerId" in it) || !selLayers.has(it.layerId)) return false;
      if (it.kind === "legend" || it.kind === "colorScale") return true;
      const l = layerById(it.layerId);
      if (it.kind === "shape") return l?.shapes?.find((x) => x.id === it.shapeId)?.coord === "data";
      if (it.kind === "text") return l?.texts.find((x) => x.id === it.textId)?.coord === "data";
      return false;
    };
    const items = picked.filter((it) => !followsLayer(it));
    const boxes = items.map((it) => ({ it, b: bboxOf(it) })).filter((x): x is { it: Selection; b: BBox } => !!x.b);
    if (boxes.length < 2) return;
    const all = { x0: Math.min(...boxes.map((x) => x.b.x0)), y0: Math.min(...boxes.map((x) => x.b.y0)), x1: Math.max(...boxes.map((x) => x.b.x1)), y1: Math.max(...boxes.map((x) => x.b.y1)) };
    if (op === "sameSize") {
      const ref = boxes[0];
      const w = ref.b.x1 - ref.b.x0;
      const h = ref.b.y1 - ref.b.y0;
      for (const { it } of boxes.slice(1)) {
        if (!("layerId" in it)) continue;
        st.getState().updateLayer(graph.id, it.layerId, (l) => {
          if (it.kind === "layer") {
            l.frame.wMm = w;
            l.frame.hMm = h;
          }
        });
        if (it.kind === "shape") {
          const m = shapeMmOf(it.layerId, it.shapeId);
          if (m) writeShape(it.layerId, it.shapeId, { x1: m.x1, y1: m.y1, x2: m.x1 + Math.sign(m.x2 - m.x1 || 1) * w, y2: m.y1 + Math.sign(m.y2 - m.y1 || 1) * h });
        }
      }
      return;
    }
    if (op === "distributeH" || op === "distributeV") {
      const horiz = op === "distributeH";
      const sorted = [...boxes].sort((a, b) => (horiz ? a.b.x0 - b.b.x0 : a.b.y0 - b.b.y0));
      const total = horiz ? all.x1 - all.x0 : all.y1 - all.y0;
      const sizes = sorted.reduce((s, x) => s + (horiz ? x.b.x1 - x.b.x0 : x.b.y1 - x.b.y0), 0);
      const gap = (total - sizes) / (sorted.length - 1);
      let pos = horiz ? all.x0 : all.y0;
      for (const { it, b } of sorted) {
        if (horiz) moveObjectTo(it, pos, b.y0);
        else moveObjectTo(it, b.x0, pos);
        pos += (horiz ? b.x1 - b.x0 : b.y1 - b.y0) + gap;
      }
      return;
    }
    // anchor: the first selected object (the primary selection) stays put; the others align to it
    const ref = boxes[0].b;
    const cx = (ref.x0 + ref.x1) / 2;
    const cy = (ref.y0 + ref.y1) / 2;
    for (const { it, b } of boxes.slice(1)) {
      const w = b.x1 - b.x0;
      const h = b.y1 - b.y0;
      switch (op) {
        case "left":
          moveObjectTo(it, ref.x0, b.y0);
          break;
        case "right":
          moveObjectTo(it, ref.x1 - w, b.y0);
          break;
        case "hcenter":
          moveObjectTo(it, cx - w / 2, b.y0);
          break;
        case "top":
          moveObjectTo(it, b.x0, ref.y0);
          break;
        case "bottom":
          moveObjectTo(it, b.x0, ref.y1 - h);
          break;
        case "vcenter":
          moveObjectTo(it, b.x0, cy - h / 2);
          break;
      }
    }
  };

  const layerById = (id: string) => graph.layers.find((l) => l.id === id);

  /** Members of the group an object belongs to, resolved to existing objects (null when not grouped). */
  const groupMembersOf = (sel: Selection): { groupId: string; members: Selection[] } | null => {
    const key = memberKey(sel);
    if (!key) return null;
    const gr = graph.groups?.find((g) => g.members.includes(key));
    if (!gr) return null;
    const members = gr.members.map((m) => memberToSelection(m, graph)).filter((x): x is Selection => !!x);
    return members.length > 1 ? { groupId: gr.id, members } : null;
  };
  /** The selected plots (the primary selection and the multi-selection), when a plot is selected. */
  const selectedPlots = (): Extract<Selection, { kind: "plot" }>[] => {
    const all = [st.getState().ui.selection, ...st.getState().ui.multi];
    return all[0].kind === "plot" ? all.filter((x): x is Extract<Selection, { kind: "plot" }> => x.kind === "plot") : [];
  };
  /** Make the selected curves one group and select it. */
  const groupPlots = () => {
    const plots = selectedPlots();
    if (plots.length < 2) return;
    st.getState().updateGraph(graph.id, (g) => void createGroup(g, plots.map((x) => x.plotId)));
    shiftSelecting.current = true;
    st.getState().selectMany(plots[0], plots.slice(1));
    useDialogs.getState().showToast(`${plots.length} curves grouped`);
  };
  const plotGroupOf = (sel: Selection) => {
    if (sel.kind !== "plot") return undefined;
    const plot = layerById(sel.layerId)?.plots.find((p) => p.id === sel.plotId);
    return plot ? groupOf(graph, plot) : undefined;
  };
  /** Select every curve of a group, with the given one shown in the inspector. */
  const selectPlotGroup = (groupId: string, first?: Selection) => {
    const all: Selection[] = groupMembers(graph, groupId).map((m) => ({ kind: "plot", graphId: graph.id, layerId: m.layer.id, plotId: m.plot.id }));
    const primary = (first && all.find((x) => JSON.stringify(x) === JSON.stringify(first))) ?? all[0];
    if (!primary) return;
    shiftSelecting.current = true;
    st.getState().selectMany(primary, all.filter((x) => x !== primary));
  };
  const groupSelection = () => {
    if (selectedPlots().length) return groupPlots();
    const keys = [st.getState().ui.selection, ...multi].map(memberKey).filter((k): k is string => !!k);
    if (keys.length < 2) return;
    st.getState().groupObjects(graph.id, keys);
    useDialogs.getState().showToast(`${keys.length} objects grouped`);
  };
  const ungroupSelection = () => {
    const pg = plotGroupOf(st.getState().ui.selection);
    if (pg) return st.getState().updateGraph(graph.id, (g) => ungroup(g, pg.id));
    const gr = groupMembersOf(st.getState().ui.selection);
    if (gr) st.getState().ungroupObjects(graph.id, gr.groupId);
  };

  /** SVG elements to translate while previewing a move of these objects (see LayerG's data-drag groups). */
  const previewTargets = (items: Selection[]): Element[] => {
    const svg = svgRef.current;
    const out = new Set<Element>();
    if (!svg) return [];
    const q = (selector: string) => svg.querySelectorAll(selector).forEach((el) => out.add(el));
    const primary = st.getState().ui.selection;
    const groupLayers = new Set(items.filter((i) => i.kind === "layer").map((i) => (i as { layerId: string }).layerId));
    for (const it of items) {
      if (!("layerId" in it)) continue;
      const l = layerById(it.layerId);
      if (it.kind === "layer") {
        q(`[data-drag="frame:${it.layerId}"]`);
        // objects attached to the axes follow the frame; mm-positioned ones stay where they are
        for (const sh of l?.shapes ?? []) if (sh.coord === "data") q(`[data-layer-id="${it.layerId}"] [data-shape-id="${sh.id}"]`);
        for (const t of l?.texts ?? []) if (t.coord === "data") q(`[data-layer-id="${it.layerId}"] [data-text-id="${t.id}"]`);
        if (primary.kind === "layer" && primary.layerId === it.layerId && layerHandlesRef.current) out.add(layerHandlesRef.current);
      } else if (it.kind === "legend") {
        if (!groupLayers.has(it.layerId)) q(`[data-drag="legend:${it.layerId}"]`); // otherwise it moves inside the frame group
      } else if (it.kind === "colorScale") {
        if (!groupLayers.has(it.layerId)) q(`[data-drag="colorScale:${it.layerId}"]`);
      } else if (it.kind === "shape") {
        const sh = l?.shapes?.find((x) => x.id === it.shapeId);
        if (sh?.coord === "data" && groupLayers.has(it.layerId)) continue; // already moves with its layer
        q(`[data-layer-id="${it.layerId}"] [data-shape-id="${it.shapeId}"]`);
        if (primary.kind === "shape" && primary.shapeId === it.shapeId && shapeHandlesRef.current) out.add(shapeHandlesRef.current);
      } else if (it.kind === "text") {
        const t = l?.texts.find((x) => x.id === it.textId);
        if (t?.coord === "data" && groupLayers.has(it.layerId)) continue;
        q(`[data-layer-id="${it.layerId}"] [data-text-id="${it.textId}"]`);
      }
    }
    return [...out];
  };

  /**
   * A press on the empty background of a layer: the object of another layer that lies under the pointer there (a
   * label, a drawn shape, a legend, a color scale, a curve), if any. Layers drawn later would otherwise shield
   * everything under their frame. Plots that fill their frame (heatmaps, bars…) do not count: over those the
   * layer on top wins.
   */
  const objectUnder = (e: { clientX: number; clientY: number; target: EventTarget | null }, layerId: string): Selection | null => {
    const stack = document.elementsFromPoint(e.clientX, e.clientY);
    for (const el of stack.slice(stack.indexOf(e.target as Element) + 1)) {
      const lg = el.closest?.("g.layer[data-layer-id]");
      const lid = lg?.getAttribute("data-layer-id");
      if (!lid || lid === layerId) continue;
      const base = { graphId: graph.id, layerId: lid };
      const text = el.closest("[data-text-id]");
      if (text) return { kind: "text", ...base, textId: text.getAttribute("data-text-id")! };
      const shape = el.closest("[data-shape-id]");
      if (shape) return { kind: "shape", ...base, shapeId: shape.getAttribute("data-shape-id")! };
      if (el.closest("g.legend")) return { kind: "legend", ...base };
      if (el.closest("g.color-scale")) return { kind: "colorScale", ...base };
      const plotId = el.closest("g.plot[data-plot-id]")?.getAttribute("data-plot-id");
      const plot = plotId ? layerById(lid)?.plots.find((p) => p.id === plotId) : undefined;
      if (plot && (plot.type === "line" || plot.type === "scatter" || plot.type === "lineScatter" || plot.type === "function")) return { kind: "plot", ...base, plotId: plot.id };
    }
    return null;
  };

  /** Was the press on the empty background of a layer (not on one of its objects, and not in layer mode)? */
  const onLayerBackground = (e: unknown): e is { clientX: number; clientY: number; target: Element } => {
    const t = (e as { target?: unknown } | null)?.target;
    return t instanceof Element && t.classList.contains("layer-hit") && !t.closest(".ui-layer-mode");
  };

  const onPointerDown = useCallback(
    (sel: Selection, e: React.PointerEvent<SVGElement>) => {
      if (sel.kind === "layer" && onLayerBackground(e)) sel = objectUnder(e, sel.layerId) ?? sel;
      if (e.button !== 0) {
        ctmRef.current = null; // the context menu measures the click against the paper where it is now
        // a right-click on one of several selected objects keeps them all selected: its menu acts on the selection
        const ui = st.getState().ui;
        const key = JSON.stringify(sel);
        if (![ui.selection, ...ui.multi].some((x) => JSON.stringify(x) === key)) select(sel);
        return;
      }
      e.stopPropagation();
      closeEditor();
      ctmRef.current = null; // measure the press against the current paper position, then keep it for the gesture
      const [mx, my] = toMm(e);
      const l = "layerId" in sel ? layerById(sel.layerId) : undefined;
      if (sel.kind === "canvas" || ((IS_MAC ? e.metaKey : e.ctrlKey) && !e.altKey)) {
        // rubber-band selection: on empty canvas, or anywhere with ⌘ (Ctrl on Windows) held
        if (sel.kind === "canvas") {
          select(sel);
          setMulti([]);
        }
        drag.current = { kind: "marquee", startX: mx, startY: my, clickSel: sel.kind === "canvas" ? undefined : sel };
        frozenSize.current = { w: layout.widthMm, h: layout.heightMm };
        capturePointer(e.currentTarget, e.pointerId);
        return;
      }
      const movable = (x: Selection) => x.kind === "layer" || x.kind === "shape" || x.kind === "text" || x.kind === "legend" || x.kind === "colorScale";
      if (layerMode && sel.kind === "layer" && !e.shiftKey) {
        // layer mode: plain clicks accumulate layers; clicking an already selected layer drags the selection
        const cur = st.getState().ui.selection;
        const keys = new Set([cur, ...multi].map((x) => JSON.stringify(x)));
        if (!keys.has(JSON.stringify(sel))) {
          if (cur.kind === "layer") {
            shiftSelecting.current = true;
            setMulti((m) => [...m, sel]);
          } else select(sel);
          return;
        }
      }
      const bothPlots = sel.kind === "plot" && st.getState().ui.selection.kind === "plot";
      if (e.shiftKey && (bothPlots || (movable(sel) && movable(st.getState().ui.selection)))) {
        // shift+click: toggle in the multi-selection
        const cur = st.getState().ui.selection;
        const key = (x: Selection) => JSON.stringify(x);
        if (key(cur) === key(sel)) return;
        shiftSelecting.current = true;
        setMulti((m) => (m.some((x) => key(x) === key(sel)) ? m.filter((x) => key(x) !== key(sel)) : [...m, sel]));
        return;
      }
      let curMulti = multi;
      const grp = !e.shiftKey && !layerMode && movable(sel) ? groupMembersOf(sel) : null;
      if (grp) {
        // a grouped object: the whole group is selected and moves together
        const k = JSON.stringify(sel);
        const others = grp.members.filter((m) => JSON.stringify(m) !== k);
        shiftSelecting.current = true;
        select(sel);
        setMulti(others);
        curMulti = others;
      }
      const picked = [grp ? sel : st.getState().ui.selection, ...curMulti];
      const groupKeys = new Set(picked.map((x) => JSON.stringify(x)));
      const isMember = groupKeys.has(JSON.stringify(sel)) && movable(sel);
      // anything that belongs to a selected layer (a curve, bars, a heatmap, an axis, a label on it) also takes the
      // whole selection along, unless a modifier asks for something else (⌥: zoom or turn; Shift: pick)
      const onPickedLayer = !isMember && !e.altKey && !e.shiftKey && "layerId" in sel && picked.some((x) => x.kind === "layer" && x.layerId === sel.layerId);
      if (curMulti.length > 0 && (isMember || onPickedLayer)) {
        // drag the whole multi-selection together
        const items = picked;
        const snaps = new Map<string, ObjectSnap>();
        for (const it of items) {
          const sn = snapshotObject(it);
          if (sn) snaps.set(JSON.stringify(it), sn);
        }
        const boxes = items.map((it) => bboxOf(it)).filter((b): b is BBox => !!b);
        const box = boxes.length ? { x0: Math.min(...boxes.map((b) => b.x0)), y0: Math.min(...boxes.map((b) => b.y0)), x1: Math.max(...boxes.map((b) => b.x1)), y1: Math.max(...boxes.map((b) => b.y1)) } : null;
        // a press on a part of a selected layer that does not move selects that part, as with one layer selected
        drag.current = { kind: "group", startX: mx, startY: my, items, snaps, box, clickSelect: onPickedLayer ? sel : undefined };
        frozenSize.current = { w: layout.widthMm, h: layout.heightMm };
        capturePointer(e.currentTarget, e.pointerId);
        previewRef.current = previewTargets(items);
        return;
      }
      if (sel.kind === "shape" && l) {
        const shp = l.shapes?.find((x) => x.id === sel.shapeId);
        const mm = shapeMmOf(l.id, sel.shapeId);
        if (shp && mm) {
          select(sel);
          drag.current = { kind: "shape", layerId: l.id, shapeId: shp.id, startX: mx, startY: my, s: { ...mm }, shapeKind: shp.kind };
          frozenSize.current = { w: layout.widthMm, h: layout.heightMm };
          capturePointer(e.currentTarget, e.pointerId);
          // the handles are rendered after this selection change; resolve the targets once that happened
          const items: Selection[] = [sel];
          queueMicrotask(() => void (drag.current?.kind === "shape" && (previewRef.current = previewTargets(items))));
          return;
        }
      }
      const axisPart = sel.kind === "axis" && e.target instanceof Element ? e.target.getAttribute("data-axis-part") : null;
      if (sel.kind === "axis" && sel.axis !== "z" && l && (axisPart === "title" || axisPart === "labels" || axisPart === "label")) {
        // an axis title or its tick labels: a drag moves them (a press that does not move just selects the axis).
        // With ⌥ / Alt on the tick labels, only the label under the pointer moves.
        const which = sel.axis;
        const ag = layout.layers.find((x) => x.layer.id === l.id)?.[which];
        const a = l.axes[which];
        if (ag && a) {
          const horizontal = which === "x";
          const along = (t: (typeof ag.labels)[number]) => t.r + (horizontal ? ag.labelDx + (t.dx ?? 0) : ag.labelDy + (t.dy ?? 0));
          const at = horizontal ? mx : my;
          const tick =
            axisPart === "label"
              ? ag.labels[Number((e.target as Element).getAttribute("data-tick"))]
              : axisPart === "labels" && e.altKey
                ? ag.labels.reduce<(typeof ag.labels)[number] | undefined>((best, t) => (!best || Math.abs(along(t) - at) < Math.abs(along(best) - at) ? t : best), undefined)
                : undefined;
          const part: AxisPart = axisPart === "title" ? "title" : tick ? "label" : "labels";
          const from = part === "title" ? a.titleOffsetMm : part === "labels" ? a.labelOffsetMm : { x: tick!.dx ?? 0, y: tick!.dy ?? 0 };
          select(sel);
          const started: DragState = { kind: "axisPart", layerId: l.id, axis: which, part, tick: tick?.value, startX: mx, startY: my, x: from?.x ?? 0, y: from?.y ?? 0 };
          drag.current = started;
          frozenSize.current = { w: layout.widthMm, h: layout.heightMm };
          capturePointer(e.currentTarget, e.pointerId);
          const tickIndex = tick ? ag.labels.indexOf(tick) : -1;
          queueMicrotask(() => {
            if (drag.current !== started) return;
            const g = svgRef.current?.querySelector(`g.layer[data-layer-id="${l.id}"] g.axis-${which}`);
            const el = part === "title" ? g?.querySelector("g.axis-title") : part === "labels" ? g?.querySelector("g.tick-labels") : g?.querySelector(`g.tick-labels > [data-tick="${tickIndex}"]`);
            previewRef.current = el ? [el] : [];
          });
          return;
        }
      }
      if (e.altKey && l) {
        // ⌥-drag: rubber-band zoom on 2D layers, rotate on 3D layers
        if (l.view3d) drag.current = { kind: "rotate", layerId: l.id, startX: mx, startY: my, az: l.view3d.azimuth, el: l.view3d.elevation };
        else drag.current = { kind: "zoomRect", layerId: l.id, startX: mx, startY: my, x1: mx, y1: my };
        frozenSize.current = { w: layout.widthMm, h: layout.heightMm };
        capturePointer(e.currentTarget, e.pointerId);
        pauseHistory();
        return;
      }
      const cur = st.getState().ui.selection;
      // With the layer already selected, dragging on its plots or axes moves the layer; a plain click still selects the element.
      if (l && (sel.kind === "plot" || sel.kind === "axis") && cur.kind === "layer" && cur.layerId === l.id) {
        drag.current = { kind: "layer", layerId: l.id, startX: mx, startY: my, frame: { ...l.frame }, clickSelect: sel };
        frozenSize.current = { w: layout.widthMm, h: layout.heightMm };
        capturePointer(e.currentTarget, e.pointerId);
        previewRef.current = previewTargets([{ kind: "layer", graphId: graph.id, layerId: l.id }]);
        return;
      }
      select(sel);
      if (sel.kind === "layer" && l) drag.current = { kind: "layer", layerId: l.id, startX: mx, startY: my, frame: { ...l.frame } };
      else if (sel.kind === "legend" && l) drag.current = { kind: "legend", layerId: l.id, startX: mx, startY: my, x: l.legend.xMm, y: l.legend.yMm };
      else if (sel.kind === "colorScale" && l && l.colorScale) drag.current = { kind: "colorScale", layerId: l.id, startX: mx, startY: my, x: l.colorScale.xMm, y: l.colorScale.yMm };
      else if (sel.kind === "text" && l) {
        const t = l.texts.find((x) => x.id === sel.textId);
        const pos = textMmOf(l.id, sel.textId);
        if (t && pos) drag.current = { kind: "text", layerId: l.id, textId: t.id, startX: mx, startY: my, x: pos.x, y: pos.y };
      } else return;
      frozenSize.current = { w: layout.widthMm, h: layout.heightMm };
      capturePointer(e.currentTarget, e.pointerId);
      // targets are resolved after React has rendered the new selection (handles, outline)
      const started = drag.current;
      queueMicrotask(() => void (drag.current === started && (previewRef.current = previewTargets([sel]))));
    },
    [select, toMm, graph.layers, st, layout.layers, layout.widthMm, layout.heightMm, multi, snapshotObject, shapeMmOf, textMmOf, layerMode],
  );

  const startShapeHandle = useCallback(
    (layerId: string, shapeId: string, handle: number, e: React.PointerEvent<SVGElement>) => {
      e.stopPropagation();
      const shp = layerById(layerId)?.shapes?.find((x) => x.id === shapeId);
      const mm = shapeMmOf(layerId, shapeId);
      if (!shp || !mm) return;
      ctmRef.current = null;
      const [mx, my] = toMm(e);
      const pts = shp.points ? layout.layers.find((x) => x.layer.id === layerId)?.shapePointsMm.get(shapeId)?.map((p) => ({ ...p })) : undefined;
      // pictures keep their proportions unless ⌥ is held
      drag.current = { kind: "shapeHandle", layerId, shapeId, handle, startX: mx, startY: my, s: { ...mm }, shapeKind: shp.kind, lockAspect: shp.kind === "image" && shp.lockAspect !== false && !e.altKey, pts, orig: { x1: shp.x1, y1: shp.y1, x2: shp.x2, y2: shp.y2, points: shp.points?.map((q) => ({ ...q })) } };
      frozenSize.current = { w: layout.widthMm, h: layout.heightMm };
      capturePointer(e.currentTarget, e.pointerId);
      pauseHistory();
    },
    [toMm, graph.layers, layout, shapeMmOf],
  );

  /** Crop mode: dragging an edge of a picture trims it; the rest of the picture stays where it is. */
  const startCropHandle = useCallback(
    (layerId: string, shapeId: string, side: "n" | "e" | "s" | "w", e: React.PointerEvent<SVGElement>) => {
      e.stopPropagation();
      const shp = layerById(layerId)?.shapes?.find((x) => x.id === shapeId);
      const mm = shapeMmOf(layerId, shapeId);
      if (!shp || !mm) return;
      ctmRef.current = null;
      const [mx, my] = toMm(e);
      drag.current = { kind: "cropHandle", layerId, shapeId, side, startX: mx, startY: my, s: { ...mm }, crop: { ...(shp.crop ?? { x: 0, y: 0, w: 1, h: 1 }) }, orig: { x1: shp.x1, y1: shp.y1, x2: shp.x2, y2: shp.y2, crop: shp.crop } };
      frozenSize.current = { w: layout.widthMm, h: layout.heightMm };
      capturePointer(e.currentTarget, e.pointerId);
      pauseHistory();
    },
    [toMm, graph.layers, layout.widthMm, layout.heightMm, shapeMmOf],
  );

  const startDraw = useCallback(
    (e: React.PointerEvent) => {
      if (!drawTool) return;
      e.stopPropagation();
      ctmRef.current = null;
      const [mx, my] = toMm(e);
      // the selected layer, unless it is hidden: what is drawn into a hidden layer would not appear
      const layerId = targetLayer(graph, st.getState().ui.selection)?.id;
      if (!layerId) return;
      if (drawTool === "polyline" || drawTool === "polygon") {
        // click by click; a click back on the first point closes a polygon
        if (e.detail > 1) return; // the double-click handler finishes
        const d = polyDraftRef.current;
        if (!d) {
          const nd = { tool: drawTool, layerId, points: [{ x: mx, y: my }], cursor: { x: mx, y: my } };
          polyDraftRef.current = nd;
          setPolyDraft(nd);
          return;
        }
        const first = d.points[0];
        if (d.tool === "polygon" && d.points.length >= 3 && Math.hypot(mx - first.x, my - first.y) * pxPerMm < 8) {
          finishPoly(true);
          return;
        }
        // Shift: the new segment keeps to 45° steps from the last point
        const lastPt = d.points[d.points.length - 1];
        const [px, py] = e.shiftKey ? snapDirection(lastPt.x, lastPt.y, mx, my) : [mx, my];
        const nd = { ...d, points: [...d.points, { x: px, y: py }] };
        polyDraftRef.current = nd;
        setPolyDraft(nd);
        return;
      }
      drag.current = { kind: "draw", tool: drawTool, layerId, startX: mx, startY: my, x: mx, y: my, trail: drawTool === "freehand" ? [{ x: mx, y: my }] : undefined };
      frozenSize.current = { w: layout.widthMm, h: layout.heightMm };
      capturePointer(e.currentTarget, e.pointerId);
    },
    [drawTool, toMm, graph.layers, st, layout.widthMm, layout.heightMm, pxPerMm, finishPoly],
  );

  const startResize = useCallback(
    (layerId: string, corner: "nw" | "ne" | "sw" | "se", e: React.PointerEvent<SVGElement>) => {
      e.stopPropagation();
      const l = layerById(layerId);
      if (!l) return;
      ctmRef.current = null;
      const [mx, my] = toMm(e);
      drag.current = { kind: "resize", layerId, corner, startX: mx, startY: my, frame: { ...l.frame } };
      frozenSize.current = { w: layout.widthMm, h: layout.heightMm };
      capturePointer(e.currentTarget, e.pointerId);
      pauseHistory();
    },
    [toMm, graph.layers, layout.widthMm, layout.heightMm],
  );

  /** Alignment guides shown while something is dragged (canvas mm). */
  const [guides, setGuides] = useState<{ xs: number[]; ys: number[] } | null>(null);
  const guidesKey = useRef("");
  const showGuides = (g: { xs: number[]; ys: number[] } | null) => {
    const key = g ? `${g.xs.join(",")}|${g.ys.join(",")}` : "";
    if (key === guidesKey.current) return;
    guidesKey.current = key;
    setGuides(g);
  };
  /**
   * Smart snapping: the box's edges and center snap to the edges and centers of the other layers and of
   * the canvas (within 0.8 mm). Returns the correction and the guide lines to show.
   */
  const smartSnap = useCallback(
    (box: BBox, excludeLayers: Set<string>, tol = 0.8): { dx: number; dy: number; xs: number[]; ys: number[] } => {
      const cx: number[] = [2, layout.widthMm / 2, layout.widthMm - 2];
      const cy: number[] = [2, layout.heightMm / 2, layout.heightMm - 2];
      for (const l of shownLayers(graph)) {
        if (excludeLayers.has(l.id)) continue;
        const f = l.frame;
        cx.push(f.xMm, f.xMm + f.wMm / 2, f.xMm + f.wMm);
        cy.push(f.yMm, f.yMm + f.hMm / 2, f.yMm + f.hMm);
      }
      const bx = [box.x0, (box.x0 + box.x1) / 2, box.x1];
      const by = [box.y0, (box.y0 + box.y1) / 2, box.y1];
      let bestX: { d: number; line: number } | null = null;
      let bestY: { d: number; line: number } | null = null;
      for (const c of cx) for (const b of bx) if (Math.abs(c - b) < tol && (!bestX || Math.abs(c - b) < Math.abs(bestX.d))) bestX = { d: c - b, line: c };
      for (const c of cy) for (const b of by) if (Math.abs(c - b) < tol && (!bestY || Math.abs(c - b) < Math.abs(bestY.d))) bestY = { d: c - b, line: c };
      return { dx: bestX?.d ?? 0, dy: bestY?.d ?? 0, xs: bestX ? [bestX.line] : [], ys: bestY ? [bestY.line] : [] };
    },
    [graph.layers, layout.widthMm, layout.heightMm],
  );

  const applyDrag = useCallback(
    (e: { clientX: number; clientY: number; shiftKey: boolean }, final: boolean) => {
      const d = drag.current;
      if (!d) return;
      const [mx, my] = toMm(e);
      const dx = mx - d.startX;
      const dy = my - d.startY;
      const state = st.getState();
      const r = (v: number) => Math.round(v * 10) / 10;
      // A press that wobbles by a few screen pixels is a click, not a drag: nothing moves until the
      // pointer has traveled CLICK_PX, whatever the zoom.
      const moved = Math.hypot(dx, dy) * pxPerMmRef.current >= CLICK_PX;
      if (d.kind === "marquee") {
        const rect = { x0: Math.min(d.startX, mx), y0: Math.min(d.startY, my), x1: Math.max(d.startX, mx), y1: Math.max(d.startY, my) };
        if (!final) {
          setMarquee(rect);
          return;
        }
        setMarquee(null);
        drag.current = null;
        frozenSize.current = null;
        if (!moved) {
          if (d.clickSel) select(d.clickSel); // ⌘-click without dragging: plain selection
          return;
        }
        // objects count when they overlap the box; layers when at least half of their frame is covered
        const overlap = (b: BBox) => Math.max(0, Math.min(b.x1, rect.x1) - Math.max(b.x0, rect.x0)) * Math.max(0, Math.min(b.y1, rect.y1) - Math.max(b.y0, rect.y0));
        const inside = (b: BBox) => overlap(b) > 0;
        const mostlyInside = (b: BBox) => overlap(b) >= 0.5 * (b.x1 - b.x0) * (b.y1 - b.y0);
        const found: Selection[] = [];
        for (const ll of layout.layers) {
          const lid = ll.layer.id;
          if (layerMode) {
            // L held: the lasso picks layers only (any overlap counts)
            const lb = bboxOf({ kind: "layer", graphId: graph.id, layerId: lid });
            if (lb && inside(lb)) found.push({ kind: "layer", graphId: graph.id, layerId: lid });
            continue;
          }
          for (const sh of ll.layer.shapes ?? []) {
            const it: Selection = { kind: "shape", graphId: graph.id, layerId: lid, shapeId: sh.id };
            const b = bboxOf(it);
            if (b && inside(b)) found.push(it);
          }
          for (const t of ll.layer.texts) {
            const it: Selection = { kind: "text", graphId: graph.id, layerId: lid, textId: t.id };
            const b = bboxOf(it);
            if (b && inside(b)) found.push(it);
          }
          if (ll.layer.legend.visible && ll.legend.entries.length) {
            const it: Selection = { kind: "legend", graphId: graph.id, layerId: lid };
            const b = bboxOf(it);
            if (b && inside(b)) found.push(it);
          }
          if (ll.colorScale) {
            const it: Selection = { kind: "colorScale", graphId: graph.id, layerId: lid };
            const b = bboxOf(it);
            if (b && inside(b)) found.push(it);
          }
          const lb = bboxOf({ kind: "layer", graphId: graph.id, layerId: lid });
          if (lb && mostlyInside(lb)) found.push({ kind: "layer", graphId: graph.id, layerId: lid });
        }
        if (found.length) {
          shiftSelecting.current = true;
          state.setSelection(found[0]);
          setMulti(found.slice(1));
        }
        return;
      }
      if (d.kind === "draw" && d.tool === "freehand") {
        // the pen: collect the trail, keep points at least 0.3 mm apart
        const trail = d.trail ?? [];
        const lastP = trail[trail.length - 1];
        if (!lastP || Math.hypot(mx - lastP.x, my - lastP.y) >= 0.3) trail.push({ x: mx, y: my });
        d.trail = trail;
        if (!final) {
          setDrawPreview({ tool: d.tool, x1: d.startX, y1: d.startY, x2: mx, y2: my, trail: [...trail] });
          return;
        }
        setDrawPreview(null);
        drag.current = null;
        frozenSize.current = null;
        if (trail.length >= 2) {
          const r1 = (v: number) => Math.round(v * 100) / 100;
          const pts = trail.map((p) => ({ x: r1(p.x), y: r1(p.y) }));
          const xs = pts.map((p) => p.x);
          const ys = pts.map((p) => p.y);
          const id = state.addShape(graph.id, d.layerId, "freehand", Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), { points: pts, smoothing: drawOptsRef.current.freehand });
          state.setSelection({ kind: "shape", graphId: graph.id, layerId: d.layerId, shapeId: id });
        }
        setDrawTool(null);
        return;
      }
      if (d.kind === "draw") {
        let x2 = mx;
        let y2 = my;
        if (d.tool === "bracket") {
          // a bracket is level or upright
          if (Math.abs(mx - d.startX) >= Math.abs(my - d.startY)) y2 = d.startY;
          else x2 = d.startX;
        } else if (e.shiftKey) {
          // constrain: 45° steps for lines, square for rect/ellipse
          const ddx = mx - d.startX;
          const ddy = my - d.startY;
          if (d.tool === "line" || d.tool === "arrow") {
            const ang = Math.round(Math.atan2(ddy, ddx) / (Math.PI / 4)) * (Math.PI / 4);
            const len = Math.hypot(ddx, ddy);
            x2 = d.startX + Math.cos(ang) * len;
            y2 = d.startY + Math.sin(ang) * len;
          } else {
            const sz = Math.max(Math.abs(ddx), Math.abs(ddy));
            x2 = d.startX + Math.sign(ddx || 1) * sz;
            y2 = d.startY + Math.sign(ddy || 1) * sz;
          }
        }
        if (!final) {
          setDrawPreview({ tool: d.tool, x1: d.startX, y1: d.startY, x2, y2 });
          return;
        }
        setDrawPreview(null);
        drag.current = null;
        frozenSize.current = null;
        // a press that moved less than a click draws nothing (screen pixels, whatever the zoom)
        if (Math.hypot(x2 - d.startX, y2 - d.startY) * pxPerMmRef.current >= CLICK_PX) {
          const r1 = (v: number) => Math.round(v * 10) / 10;
          const corner = drawOptsRef.current.cornerMm;
          const id = state.addShape(graph.id, d.layerId, d.tool, r1(d.startX), r1(d.startY), r1(x2), r1(y2), d.tool === "rect" && corner > 0 ? { cornerRadiusMm: corner } : undefined);
          state.setSelection({ kind: "shape", graphId: graph.id, layerId: d.layerId, shapeId: id });
        }
        setDrawTool(null);
        return;
      }
      if (d.kind === "shape") {
        // move: preview with a transform, commit once at release
        let sdx = moved ? r(dx) : 0;
        let sdy = moved ? r(dy) : 0;
        if (e.shiftKey) [sdx, sdy] = axisLock(sdx, sdy); // Shift: level or upright, and no snapping
        if (moved && !e.shiftKey) {
          const b = { x0: Math.min(d.s.x1, d.s.x2) + sdx, y0: Math.min(d.s.y1, d.s.y2) + sdy, x1: Math.max(d.s.x1, d.s.x2) + sdx, y1: Math.max(d.s.y1, d.s.y2) + sdy };
          const sn = smartSnap(b, new Set());
          sdx = r(sdx + sn.dx);
          sdy = r(sdy + sn.dy);
          showGuides(final ? null : sn);
        } else showGuides(null);
        if (!final) {
          applyPreview(sdx, sdy);
          return;
        }
        clearPreview();
        drag.current = null;
        frozenSize.current = null;
        ctmRef.current = null;
        if (!moved) return;
        const s0 = d.s;
        flushSync(() => writeShape(d.layerId, d.shapeId, { x1: s0.x1 + sdx, y1: s0.y1 + sdy, x2: s0.x2 + sdx, y2: s0.y2 + sdy }));
        return;
      }
      if (d.kind === "shapeHandle" && d.pts) {
        // a vertex of a polyline / polygon / freehand shape
        if (!final && !moved) return;
        if (final) {
          // put the shape back exactly as it was (history is paused), then record the result as one step
          const o = d.orig;
          st.getState().updateShape(graph.id, d.layerId, d.shapeId, (sh) => {
            Object.assign(sh, { x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2 });
            if (o.points) sh.points = o.points.map((q) => ({ ...q }));
          });
          resumeHistory();
          if (!moved) {
            drag.current = null;
            frozenSize.current = null;
            return;
          }
        }
        const p0 = d.pts[d.handle];
        let nx = p0.x + dx;
        let ny = p0.y + dy;
        if (e.shiftKey) {
          // Shift: an end of an open path turns about its neighbor in 45° steps (or slides along its own
          // direction); any other vertex moves level or upright
          const last = d.pts.length - 1;
          const nb = d.shapeKind === "polygon" ? undefined : d.handle === 0 ? d.pts[1] : d.handle === last ? d.pts[last - 1] : undefined;
          if (nb) [nx, ny] = snapDirection(nb.x, nb.y, nx, ny, Math.atan2(p0.y - nb.y, p0.x - nb.x));
          else {
            const [ldx, ldy] = axisLock(dx, dy);
            nx = p0.x + ldx;
            ny = p0.y + ldy;
          }
        }
        const pts = d.pts.map((p, i) => (i === d.handle ? { x: nx, y: ny } : p));
        writeShapePoints(d.layerId, d.shapeId, pts);
        if (final) {
          drag.current = null;
          frozenSize.current = null;
        }
        return;
      }
      if (d.kind === "shapeHandle") {
        const s0 = d.s;
        if (!final && !moved) return;
        if (final) {
          // put the shape back exactly as it was (history is paused), then record the result as one step
          const o = d.orig;
          st.getState().updateShape(graph.id, d.layerId, d.shapeId, (sh) => {
            Object.assign(sh, { x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2 });
            if (o.points) sh.points = o.points.map((q) => ({ ...q }));
          });
          resumeHistory();
          if (!moved) {
            drag.current = null;
            frozenSize.current = null;
            return;
          }
        }
        const n: ShapeMm = { ...s0 };
        if (d.shapeKind === "line" || d.shapeKind === "arrow" || d.shapeKind === "bracket") {
          // a level (or upright) bracket stays that way: its ends slide along it; drag the bracket itself to shift it
          const level = d.shapeKind === "bracket" && Math.abs(s0.y2 - s0.y1) < 0.01;
          const upright = d.shapeKind === "bracket" && !level && Math.abs(s0.x2 - s0.x1) < 0.01;
          if (d.handle === 0) {
            if (!upright) n.x1 = s0.x1 + dx;
            if (!level) n.y1 = s0.y1 + dy;
          } else {
            if (!upright) n.x2 = s0.x2 + dx;
            if (!level) n.y2 = s0.y2 + dy;
          }
          if (e.shiftKey && d.shapeKind !== "bracket") {
            // Shift: the dragged end turns about the other one in 45° steps, or slides along the line as it was
            if (d.handle === 0) [n.x1, n.y1] = snapDirection(s0.x2, s0.y2, n.x1, n.y1, Math.atan2(s0.y1 - s0.y2, s0.x1 - s0.x2));
            else [n.x2, n.y2] = snapDirection(s0.x1, s0.y1, n.x2, n.y2, Math.atan2(s0.y2 - s0.y1, s0.x2 - s0.x1));
          }
        } else if ((d.lockAspect || e.shiftKey) && Math.abs(s0.x2 - s0.x1) > 0.01 && Math.abs(s0.y2 - s0.y1) > 0.01) {
          // scale about the opposite corner, keeping the proportions (the larger of the two pulls wins)
          const left = d.handle === 0 || d.handle === 2;
          const top = d.handle === 0 || d.handle === 1;
          const ax = left ? s0.x2 : s0.x1;
          const ay = top ? s0.y2 : s0.y1;
          const mx0 = left ? s0.x1 : s0.x2;
          const my0 = top ? s0.y1 : s0.y2;
          const w0 = mx0 - ax;
          const h0 = my0 - ay;
          const sc = Math.max(0.02, Math.max((mx0 + dx - ax) / w0, (my0 + dy - ay) / h0));
          if (left) n.x1 = ax + w0 * sc;
          else n.x2 = ax + w0 * sc;
          if (top) n.y1 = ay + h0 * sc;
          else n.y2 = ay + h0 * sc;
        } else {
          // corners: 0 = (x1,y1) 1 = (x2,y1) 2 = (x1,y2) 3 = (x2,y2)
          if (d.handle === 0 || d.handle === 2) n.x1 = s0.x1 + dx;
          else n.x2 = s0.x2 + dx;
          if (d.handle === 0 || d.handle === 1) n.y1 = s0.y1 + dy;
          else n.y2 = s0.y2 + dy;
        }
        writeShape(d.layerId, d.shapeId, n);
        if (final) {
          drag.current = null;
          frozenSize.current = null;
        }
        return;
      }
      if (d.kind === "cropHandle") {
        if (!final && !moved) return;
        const s0 = d.s;
        const c0 = d.crop;
        // the box is in canvas mm; a picture attached to the axes stores axis values
        const cll = layout.layers.find((x) => x.layer.id === d.layerId);
        const writeCrop = (mm: ShapeMm, crop: typeof c0) =>
          st.getState().updateShape(graph.id, d.layerId, d.shapeId, (sh) => {
            const r1 = (v: number) => Math.round(v * 10) / 10;
            if (sh.coord === "data" && cll) {
              const a = cll.toData(mm.x1, mm.y1);
              const b = cll.toData(mm.x2, mm.y2);
              Object.assign(sh, { x1: a.x, y1: a.y, x2: b.x, y2: b.y });
            } else Object.assign(sh, { x1: r1(mm.x1), y1: r1(mm.y1), x2: r1(mm.x2), y2: r1(mm.y2) });
            sh.crop = { x: +crop.x.toFixed(4), y: +crop.y.toFixed(4), w: +crop.w.toFixed(4), h: +crop.h.toFixed(4) };
          });
        if (final) {
          // put the picture back exactly as it was (history is paused), then record the crop as one step;
          // a press that did not move leaves no step
          const o = d.orig;
          st.getState().updateShape(graph.id, d.layerId, d.shapeId, (sh) => {
            Object.assign(sh, { x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2 });
            if (JSON.stringify(sh.crop ?? null) === JSON.stringify(o.crop ?? null)) return;
            if (o.crop) sh.crop = { ...o.crop };
            else delete sh.crop;
          });
          resumeHistory();
          if (!moved) {
            drag.current = null;
            frozenSize.current = null;
            return;
          }
        }
        // the full (uncropped) picture size in mm, from the visible part and its crop fractions
        const left = Math.min(s0.x1, s0.x2);
        const right = Math.max(s0.x1, s0.x2);
        const top = Math.min(s0.y1, s0.y2);
        const bottom = Math.max(s0.y1, s0.y2);
        const fullW = (right - left) / c0.w;
        const fullH = (bottom - top) / c0.h;
        const n = { x1: left, y1: top, x2: right, y2: bottom };
        const c = { ...c0 };
        const MIN = 0.02;
        if (d.side === "w") {
          const nx = Math.min(right - fullW * MIN, Math.max(left - c0.x * fullW, left + dx));
          c.x = c0.x + (nx - left) / fullW;
          c.w = c0.w - (nx - left) / fullW;
          n.x1 = nx;
        } else if (d.side === "e") {
          const nx = Math.max(left + fullW * MIN, Math.min(left + (1 - c0.x) * fullW, right + dx));
          c.w = (nx - left) / fullW;
          n.x2 = nx;
        } else if (d.side === "n") {
          const ny = Math.min(bottom - fullH * MIN, Math.max(top - c0.y * fullH, top + dy));
          c.y = c0.y + (ny - top) / fullH;
          c.h = c0.h - (ny - top) / fullH;
          n.y1 = ny;
        } else {
          const ny = Math.max(top + fullH * MIN, Math.min(top + (1 - c0.y) * fullH, bottom + dy));
          c.h = (ny - top) / fullH;
          n.y2 = ny;
        }
        writeCrop(n, c);
        if (final) {
          drag.current = null;
          frozenSize.current = null;
        }
        return;
      }
      if (d.kind === "group") {
        let gdx = moved ? r(dx) : 0;
        let gdy = moved ? r(dy) : 0;
        if (e.shiftKey) [gdx, gdy] = axisLock(gdx, gdy);
        if (moved && d.box && !e.shiftKey) {
          const exclude = new Set(d.items.filter((i) => i.kind === "layer").map((i) => (i as { layerId: string }).layerId));
          const sn = smartSnap({ x0: d.box.x0 + gdx, y0: d.box.y0 + gdy, x1: d.box.x1 + gdx, y1: d.box.y1 + gdy }, exclude);
          gdx = r(gdx + sn.dx);
          gdy = r(gdy + sn.dy);
          showGuides(final ? null : sn);
        } else showGuides(null);
        if (!final) {
          applyPreview(gdx, gdy);
          return;
        }
        clearPreview();
        drag.current = null;
        frozenSize.current = null;
        ctmRef.current = null;
        // one store write = one undo step for the whole group
        if (moved) flushSync(() => placeObjects(d.items, d.snaps, gdx, gdy));
        else if (d.clickSelect) select(d.clickSelect);
        return;
      }
      if (d.kind === "zoomRect") {
        if (!final) {
          setZoomRect({ x0: d.startX, y0: d.startY, x1: mx, y1: my });
          return;
        }
        setZoomRect(null);
        resumeHistory();
        drag.current = null;
        frozenSize.current = null;
        const ll = layout.layers.find((x) => x.layer.id === d.layerId);
        // a press that moved less than a click is not a zoom (screen pixels, whatever the zoom of the view)
        if (!ll || !moved) return;
        const lay = graph.layers.find((x) => x.id === d.layerId);
        if (!lay) return;
        // the rectangle's edges: left and right for X; bottom and top for the Y axes (each through its own scale).
        // Every axis keeps the direction it is shown in (reversed, or a range typed high to low).
        const left = Math.min(d.startX, mx);
        const right = Math.max(d.startX, mx);
        const bottom = Math.max(d.startY, my);
        const top = Math.min(d.startY, my);
        const zoomed = (a: Layer["axes"]["x"], g: LayerLayout["x"], near: number, far: number): AxisRange =>
          g.scale.categories ? axisRange(a) : { auto: false, ...zoomedRange(g.scale.invert, near, far, !!a.reversed) };
        const before: ZoomRanges = { x: axisRange(lay.axes.x), y: axisRange(lay.axes.y) };
        const after: ZoomRanges = { x: zoomed(lay.axes.x, ll.x, left, right), y: zoomed(lay.axes.y, ll.y, bottom, top) };
        if (lay.axes.y2 && ll.y2) {
          before.y2 = axisRange(lay.axes.y2);
          after.y2 = zoomed(lay.axes.y2, ll.y2, bottom, top);
        }
        const same = (a?: AxisRange, b?: AxisRange) => !a || !b || sameRange(a, b);
        if (same(after.x, before.x) && same(after.y, before.y) && same(after.y2, before.y2)) return;
        // remember the step for the "Undo zoom" button; steps that were undone another way are dropped
        const key = `${graph.id}/${lay.id}`;
        const kept = (zoomSteps.get(key) ?? []).slice(0, zoomStepIndex(graph.id, lay) + 1);
        zoomSteps.set(key, [...kept, { before, after }].slice(-30));
        state.updateLayer(graph.id, d.layerId, (l) => {
          Object.assign(l.axes.x, after.x);
          Object.assign(l.axes.y, after.y);
          if (after.y2 && l.axes.y2) Object.assign(l.axes.y2, after.y2);
        });
        return;
      }
      if (d.kind === "rotate") {
        if (final) {
          state.updateLayer(graph.id, d.layerId, (l) => {
            if (l.view3d) {
              l.view3d.azimuth = d.az;
              l.view3d.elevation = d.el;
            }
          });
          resumeHistory();
        }
        const az = ((d.az + dx * 2 + 540) % 360) - 180; // drag right → box turns to the right
        const el = Math.max(-89, Math.min(89, d.el + dy * 2));
        state.updateLayer(graph.id, d.layerId, (l) => {
          if (l.view3d) {
            l.view3d.azimuth = Math.round(az);
            l.view3d.elevation = Math.round(el);
          }
        });
        if (final) {
          drag.current = null;
          frozenSize.current = null;
        }
        return;
      }
      if (d.kind === "resize") {
        if (!final && !moved) return;
        if (final) {
          // restore the pre-drag value with history paused, then record a single undoable change
          state.updateLayer(graph.id, d.layerId, (l) => void (l.frame = { ...d.frame }));
          resumeHistory();
          if (!moved) {
            drag.current = null;
            frozenSize.current = null;
            return;
          }
        }
        // the opposite corner stays put, also when Shift makes the frame square
        const f = resizeFrame(d.frame, d.corner, dx, dy, e.shiftKey);
        state.updateLayer(graph.id, d.layerId, (l) => void (l.frame = f));
        if (final) {
          drag.current = null;
          frozenSize.current = null;
          ctmRef.current = null;
        }
        return;
      }
      // move drags: layer, legend, color scale, text — previewed with a transform, one store write at release
      let mdx = moved ? r(dx) : 0;
      let mdy = moved ? r(dy) : 0;
      if (e.shiftKey) [mdx, mdy] = axisLock(mdx, mdy); // Shift: level or upright, and no snapping
      let frame: Layer["frame"] | null = null;
      if (d.kind === "layer" && moved) {
        const f = { ...d.frame, xMm: r(d.frame.xMm + mdx), yMm: r(d.frame.yMm + mdy) };
        if (!e.shiftKey) {
          const sn = smartSnap({ x0: f.xMm, y0: f.yMm, x1: f.xMm + f.wMm, y1: f.yMm + f.hMm }, new Set([d.layerId]));
          f.xMm = r(f.xMm + sn.dx);
          f.yMm = r(f.yMm + sn.dy);
          showGuides(final ? null : sn);
        } else showGuides(null);
        frame = f;
        mdx = r(f.xMm - d.frame.xMm);
        mdy = r(f.yMm - d.frame.yMm);
      } else if (moved && d.kind === "text" && !e.shiftKey) {
        const b = bboxOf({ kind: "text", graphId: graph.id, layerId: d.layerId, textId: d.textId });
        if (b) {
          const sn = smartSnap({ x0: b.x0 + mdx, y0: b.y0 + mdy, x1: b.x1 + mdx, y1: b.y1 + mdy }, new Set());
          mdx = r(mdx + sn.dx);
          mdy = r(mdy + sn.dy);
          showGuides(final ? null : sn);
        }
      } else showGuides(null);
      if (!final) {
        applyPreview(mdx, mdy);
        return;
      }
      showGuides(null);
      clearPreview();
      drag.current = null;
      frozenSize.current = null;
      ctmRef.current = null;
      if (!moved) {
        if (d.kind === "layer" && d.clickSelect) state.setSelection(d.clickSelect);
        return;
      }
      flushSync(() => {
        if (d.kind === "layer" && frame) {
          const f = frame;
          state.updateLayer(graph.id, d.layerId, (l) => void (l.frame = f));
        } else if (d.kind === "legend") {
          state.updateLayer(graph.id, d.layerId, (l) => {
            l.legend.xMm = r(d.x + mdx);
            l.legend.yMm = r(d.y + mdy);
          });
        } else if (d.kind === "colorScale") {
          state.updateLayer(graph.id, d.layerId, (l) => {
            if (l.colorScale) {
              l.colorScale.xMm = r(d.x + mdx);
              l.colorScale.yMm = r(d.y + mdy);
            }
          });
        } else if (d.kind === "text") {
          writeText(d.layerId, d.textId, d.x + mdx, d.y + mdy);
        } else if (d.kind === "axisPart") {
          state.updateAxis(graph.id, d.layerId, d.axis, (a) => placeAxisPart(a, d.part, r(d.x + mdx), r(d.y + mdy), d.tick));
        }
      });
    },
    [graph.id, smartSnap, st, toMm, layout.widthMm, bboxOf, moveObjectTo, placeObjects, writeShape, writeText, select, layerMode],
  );

  // Move drags preview immediately (a transform write is cheap). Drags that write the store (resize,
  // handles, rotate) and state previews are coalesced to one update per animation frame.
  const applyDragRef = useRef(applyDrag);
  applyDragRef.current = applyDrag;
  const pendingMove = useRef<{ clientX: number; clientY: number; shiftKey: boolean } | null>(null);
  const rafId = useRef<number | null>(null);
  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (MOVE_KINDS.has(d.kind)) {
      applyDragRef.current(e, false);
      return;
    }
    pendingMove.current = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey };
    if (rafId.current === null)
      rafId.current = requestAnimationFrame(() => {
        rafId.current = null;
        const ev = pendingMove.current;
        pendingMove.current = null;
        if (ev && drag.current) applyDragRef.current(ev, false);
      });
  }, []);

  const onHover = useCallback(
    (e: React.PointerEvent) => {
      if (drag.current || rangePick) {
        setReader(null);
        return;
      }
      const [mx, my] = toMm(e);
      const hit = pointNear(layout.layers, mx, my, { fits: true });
      const fmt = (v: number) => Number(v.toPrecision(6)).toString();
      const yErr = hit ? hit.ll.data.get(hit.plot.id)?.yErr : undefined;
      setReader(hit ? { xPx: hit.px * pxPerMm, yPx: hit.py * pxPerMm, text: `${markupToPlain(hit.plot.name)}: x = ${fmt(hit.x)}, y = ${fmt(hit.y)}${yErr ? ` ± ${fmt(yErr[hit.i])}` : ""}` } : null);
    },
    [layout, pxPerMm, rangePick, toMm],
  );
  const onPointerUp = useCallback((e: React.PointerEvent) => {
    if (rafId.current !== null) {
      cancelAnimationFrame(rafId.current);
      rafId.current = null;
    }
    pendingMove.current = null;
    if (drag.current) applyDragRef.current(e, true);
    ctmRef.current = null;
    showGuides(null);
  }, []);

  // inline editing ---------------------------------------------------------
  /**
   * The text typed into a label. A label left empty would be invisible and could not be clicked any more, so it is
   * deleted instead (one undo step: ⌘Z brings it back).
   */
  const commitLabel = useCallback(
    (layerId: string, textId: string, v: string) => {
      const state = st.getState();
      const layer = state.project.graphs.find((g) => g.id === graph.id)?.layers.find((l) => l.id === layerId);
      if (!layer?.texts.some((x) => x.id === textId)) return; // gone already (the editor commits on Enter and on blur)
      if (v.trim()) {
        state.updateLayer(graph.id, layerId, (l) => {
          const tt = l.texts.find((x) => x.id === textId);
          if (tt) tt.text = v;
        });
        return;
      }
      state.updateLayer(graph.id, layerId, (l) => void (l.texts = l.texts.filter((x) => x.id !== textId)));
      const sel = st.getState().ui.selection;
      if (sel.kind === "text" && sel.textId === textId) st.getState().setSelection({ kind: "canvas", graphId: graph.id });
    },
    [graph.id, st],
  );
  const openEditor = useCallback(
    (value: string, xMm: number, yMm: number, widthMm: number, sizePt: number, commit: (v: string) => void, rotate?: number) => {
      setEdit({ value, xPx: xMm * pxPerMm, yPx: yMm * pxPerMm, widthPx: Math.max(60, widthMm * pxPerMm), fontPx: ptToMm(sizePt) * pxPerMm, commit, rotate });
    },
    [pxPerMm],
  );

  const onDoubleClick = useCallback(
    (sel: Selection, _e: unknown, target?: "title" | "legendEntry" | "text", extra?: string) => {
      // like a single press: a label of another layer under this layer's empty background is the one meant
      if (sel.kind === "layer" && onLayerBackground(_e)) sel = objectUnder(_e, sel.layerId) ?? sel;
      const state = st.getState();
      state.setInspectorCollapsed(false);
      const ll = "layerId" in sel ? layout.layers.find((x) => x.layer.id === sel.layerId) : undefined;
      if (!ll) return;
      const f = ll.layer.frame;
      if (sel.kind === "axis" && target === "title") {
        const ag = sel.axis === "x" ? ll.x : sel.axis === "y" ? ll.y : ll.y2;
        if (!ag) return;
        const axis = ag.axis;
        const w = Math.max(f.wMm, f.hMm);
        // the editor opens over the title, also where the title was moved to
        if (sel.axis === "x") openEditor(axis.title, f.xMm + f.wMm / 2 - w / 2 + ag.titleDx, ag.titlePos + ag.titleDy, w, axis.titleStyle.sizePt, (v) => state.updateAxis(graph.id, ll.layer.id, sel.axis, (a) => void (a.title = v)));
        else
          openEditor(axis.title, (ag.side < 0 ? ag.titlePos - ag.titleExtent : ag.titlePos) + ag.titleDx, f.yMm + f.hMm / 2 + w / 2 + ag.titleDy, w, axis.titleStyle.sizePt, (v) => state.updateAxis(graph.id, ll.layer.id, sel.axis, (a) => void (a.title = v)), -90);
      } else if (sel.kind === "legend") {
        // the entry under the pointer (the press captures the pointer on the whole legend, so the event names no entry)
        const lg = ll.legend;
        const at = _e as { clientX?: number; clientY?: number } | null;
        const entry = extra ? lg.entries.find((e) => e.plot.id === extra) : typeof at?.clientX === "number" && typeof at.clientY === "number" ? legendEntryAt(lg, ...toMm({ clientX: at.clientX, clientY: at.clientY })) : undefined;
        if (!entry) return;
        const plotId = entry.plot.id;
        openEditor(entry.plot.name, lg.x + lg.pad + entry.x + ll.layer.legend.symbolWidthMm + 1.2, lg.y + entry.y, Math.max(20, lg.w), ll.layer.legend.style.sizePt, (v) =>
          state.updatePlot(graph.id, ll.layer.id, plotId, (p) => void (p.name = v)),
        );
      } else if (sel.kind === "text") {
        const t = ll.layer.texts.find((x) => x.id === sel.textId);
        const pos = ll.textMm.get(sel.textId);
        if (!t || !pos) return;
        openEditor(t.text, t.anchor === "start" ? pos.x : pos.x - 15, pos.y - ptToMm(t.style.sizePt) * 0.9, 30, t.style.sizePt, (v) => commitLabel(ll.layer.id, sel.textId, v));
      }
    },
    [graph.id, layout.layers, openEditor, commitLabel, st],
  );

  // Stable handler identities so memoized SVG layers are not re-rendered by handler churn.
  const handlersRef = useRef({ onPointerDown, onDoubleClick });
  handlersRef.current = { onPointerDown, onDoubleClick };
  const stablePointerDown = useCallback<InteractiveProps["onPointerDown"]>((sel, e) => handlersRef.current.onPointerDown(sel, e), []);
  const stableDoubleClick = useCallback<InteractiveProps["onDoubleClick"]>((sel, e, target, extra) => handlersRef.current.onDoubleClick(sel, e, target, extra), []);
  const interactive = useMemo<InteractiveProps>(
    () => ({ selection, selections: multi, layerMode, onPointerDown: stablePointerDown, onDoubleClick: stableDoubleClick }),
    [selection, multi, layerMode, stablePointerDown, stableDoubleClick],
  );

  // keyboard -----------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // taken already (Esc that closed a menu), typed into a field, or meant for an open dialog
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (dialogOpen()) return;
      const state = st.getState();
      if (state.ui.activeTab?.kind !== "graph" || state.ui.activeTab.id !== graph.id) return;
      const sel = state.ui.selection;
      const mod = e.metaKey || e.ctrlKey;
      // zoom, group, duplicate and the animation keys can be changed by the user: they arrive as commands
      // (App.tsx looks the key up in shortcuts.ts → handleMenu → the "plotkit:zoom" / "plotkit:graph" listeners below)
      if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        selectAll();
      } else if (mod && e.key.toLowerCase() === "c" && (sel.kind === "shape" || sel.kind === "text" || sel.kind === "layer" || multi.length)) {
        e.preventDefault();
        copySelection();
      } else if (mod && e.key.toLowerCase() === "v" && (state.ui.objectClipboard?.length || state.ui.layerClipboard?.length)) {
        // do not preventDefault: a picture in the system clipboard arrives through the paste event first
        pasteAll();
      } else if ((e.key === "Delete" || e.key === "Backspace") && !mod) {
        e.preventDefault();
        deleteSelection();
      } else if (e.key === "Enter" && polyDraft) {
        e.preventDefault();
        finishPoly(true);
      } else if (e.key === "Escape") {
        if (polyDraft) finishPoly(false);
        else if (drawTool) setDrawTool(null);
        else state.setSelection({ kind: "canvas", graphId: graph.id });
        setMulti([]);
      } else if (e.key.startsWith("Arrow") && "layerId" in sel) {
        e.preventDefault();
        const step = e.shiftKey ? 2 : 0.5;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        if (multi.length) {
          // nudge the whole selection in one store write (one undo step)
          const items = [sel, ...multi];
          const snaps = new Map<string, ObjectSnap>();
          for (const it of items) {
            const sn = snapshotObject(it);
            if (sn) snaps.set(JSON.stringify(it), sn);
          }
          placeObjects(items, snaps, dx, dy);
          return;
        }
        if (sel.kind === "shape" || sel.kind === "text") {
          const b = bboxOf(sel);
          if (b) moveObjectTo(sel, b.x0 + dx, b.y0 + dy);
          return;
        }
        state.updateLayer(graph.id, sel.layerId, (l) => {
          if (sel.kind === "layer") {
            l.frame.xMm += dx;
            l.frame.yMm += dy;
          } else if (sel.kind === "legend") {
            l.legend.xMm += dx;
            l.legend.yMm += dy;
          } else if (sel.kind === "colorScale" && l.colorScale) {
            l.colorScale.xMm += dx;
            l.colorScale.yMm += dy;
          }
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    const onZoom = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (st.getState().ui.activeTab?.id !== graph.id) return;
      if (id === "zoomIn") setZoom((zoom || 1) * 1.25);
      else if (id === "zoomOut") setZoom((zoom || 1) / 1.25);
      else if (id.startsWith("reveal:")) revealText(id.slice(7));
      else zoomFit();
    };
    const onAddText = () => {
      if (st.getState().ui.activeTab?.id === graph.id) addText();
    };
    const onDraw = (e: Event) => {
      if (st.getState().ui.activeTab?.id === graph.id) setDrawTool((e as CustomEvent<ShapeKind>).detail);
    };
    // commands that need the selection of this view (their keys are the user's to choose)
    const onGraphCommand = (e: Event) => {
      const state = st.getState();
      if (state.ui.activeTab?.id !== graph.id || dialogOpen()) return;
      const id = (e as CustomEvent<string>).detail;
      if (id === "group") groupSelection();
      else if (id === "ungroup") ungroupSelection();
      else if (id === "duplicate") duplicateSelection();
      else if (graph.animation?.enabled) {
        if (id === "animStepBack") stepFrame(graph, -1);
        else if (id === "animStepForward") stepFrame(graph, 1);
        else if (id === "animFirst") stepFrame(graph, "first");
        else if (id === "animLast") stepFrame(graph, "last");
      }
    };
    window.addEventListener("plotkit:zoom", onZoom);
    window.addEventListener("plotkit:addText", onAddText);
    window.addEventListener("plotkit:draw", onDraw);
    window.addEventListener("plotkit:graph", onGraphCommand);
    // a picture pasted from the clipboard lands on the selected layer
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (dialogOpen()) return;
      const state = st.getState();
      if (state.ui.activeTab?.kind !== "graph" || state.ui.activeTab.id !== graph.id) return;
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
      if (!files.length) return;
      e.preventDefault();
      const layerId = targetLayer(currentGraph(), state.ui.selection)?.id;
      for (const f of files) void fileToDataUrl(f).then((url) => insertImageIntoGraph(graph.id, url, { layerId, name: f.name || "Pasted image" }));
    };
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("plotkit:zoom", onZoom);
      window.removeEventListener("plotkit:addText", onAddText);
      window.removeEventListener("plotkit:draw", onDraw);
      window.removeEventListener("plotkit:graph", onGraphCommand);
      window.removeEventListener("paste", onPaste);
    };
  });

  /**
   * Copy the whole selection: layers go to the layer clipboard (keeping their relative positions), shapes
   * and texts to the object clipboard. Objects attached to the axes of a copied layer travel with it.
   */
  /**
   * What the selection holds that can be copied: its layers (with everything on them) and the shapes and texts that
   * are not on a selected layer, each with the layer it is on.
   */
  const collectSelection = (): { layers: Layer[]; items: ClipItem[] } => {
    const state = st.getState();
    const all = [state.ui.selection, ...state.ui.multi];
    const layerIds = new Set(all.filter((x) => x.kind === "layer").map((x) => (x as { layerId: string }).layerId));
    const layers = graph.layers.filter((l) => layerIds.has(l.id));
    const items: ClipItem[] = [];
    for (const it of all) {
      if (!("layerId" in it)) continue;
      const l = layerById(it.layerId);
      if (!l) continue;
      if (layerIds.has(l.id)) continue; // the layer copy already carries its own shapes and texts
      if (it.kind === "shape") {
        const sh = l.shapes?.find((x) => x.id === it.shapeId);
        if (sh) items.push({ kind: "shape", shape: sh, layerId: l.id });
      } else if (it.kind === "text") {
        const t = l.texts.find((x) => x.id === it.textId);
        if (t) items.push({ kind: "text", text: t, layerId: l.id });
      }
    }
    return { layers, items };
  };

  const copySelection = () => {
    const state = st.getState();
    const { layers, items } = collectSelection();
    if (!layers.length && !items.length) return;
    state.setLayerClipboard(layers.length ? layers : null);
    state.setObjectClipboard(items.length ? items.map(withoutLayer) : null);
    const parts = [layers.length ? `${layers.length} layer${layers.length > 1 ? "s" : ""}` : "", items.length ? `${items.length} object${items.length > 1 ? "s" : ""}` : ""].filter(Boolean);
    useDialogs.getState().showToast(`${parts.join(" and ")} copied`);
  };

  /** Add copies of layers and objects to the figure (one undo step) and select everything added. */
  const placeCopies = (layers: Layer[], items: ClipItem[], step: number, paste: boolean) => {
    const copies = prepareLayerCopies(layers);
    const pasted: Selection[] = copies.map((l) => ({ kind: "layer", graphId: graph.id, layerId: l.id }));
    // pasted objects go on the first pasted layer (or the selected one); duplicated ones stay on their own layer
    const objects = prepareObjectCopies(items, 3 * step, paste ? copies[0]?.id : undefined);
    pasted.push(...objects.selections);
    if (!pasted.length) return;
    st.getState().addGraphItems(graph.id, copies, objects.shapes, objects.texts);
    shiftSelecting.current = true;
    st.getState().setSelection(pasted[0]);
    setMulti(pasted.slice(1));
  };

  /**
   * Paste the layer clipboard (as a group, one undo step) and the object clipboard, and select everything pasted.
   * Pasted layers go below the figure. Pasting the same object clipboard again on this figure puts each copy one
   * step (3 mm) further, so copies do not land on top of each other.
   */
  const pasteAll = () => {
    const state = st.getState();
    const layers = state.ui.layerClipboard ?? [];
    const objects = state.ui.objectClipboard ?? [];
    const last = lastPaste.get(graph.id);
    const step = last && last.layers === state.ui.layerClipboard && last.objects === state.ui.objectClipboard ? last.step + 1 : 1;
    lastPaste.set(graph.id, { layers: state.ui.layerClipboard, objects: state.ui.objectClipboard, step });
    placeCopies(layers, objects, step, true);
  };

  /**
   * Duplicate: copies of exactly what is selected, one step aside, each object on its own layer; the clipboard is
   * left alone. A selection with nothing to copy (curves, axes) duplicates nothing.
   */
  const duplicateSelection = () => {
    const { layers, items } = collectSelection();
    if (!layers.length && !items.length) {
      useDialogs.getState().showToast("Duplicate copies layers, labels and drawn objects; select one of those");
      return;
    }
    placeCopies(layers, items, 1, false);
  };

  /**
   * Clones of clipboard layers with fresh ids, named uniquely, placed below what the figure holds (as Add Layer
   * does), never on top of the original; their positions relative to each other are kept, and the free labels and
   * drawings of a layer go with it.
   */
  const prepareLayerCopies = (layers: Layer[]): Layer[] => {
    const names = graph.layers.map((x) => x.name);
    const below = layout.layers.reduce((m, ll) => Math.max(m, ll.layer.frame.yMm + ll.layer.frame.hMm), 0);
    const top = layers.reduce((m, l) => Math.min(m, l.frame.yMm), Infinity);
    const dy = layout.layers.length && layers.length ? Math.round((below + 18 - top) * 10) / 10 : 0;
    return layers.map((layer) => {
      const l: Layer = JSON.parse(JSON.stringify(layer));
      l.id = uid();
      renewPlotIds(l, uid);
      l.shapes?.forEach((sh) => (sh.id = uid()));
      l.texts.forEach((t) => (t.id = uid()));
      movePanel(l, 0, dy);
      l.name = uniqueName(l.name, names);
      names.push(l.name);
      return l;
    });
  };

  /** ⌘A: every shown layer plus every free-standing shape and text of those (objects attached to axes follow their layer). */
  const selectAll = () => {
    const found: Selection[] = [];
    const shown = shownLayers(graph);
    for (const l of shown) found.push({ kind: "layer", graphId: graph.id, layerId: l.id });
    for (const l of shown) {
      for (const sh of l.shapes ?? []) if (sh.coord !== "data") found.push({ kind: "shape", graphId: graph.id, layerId: l.id, shapeId: sh.id });
      for (const t of l.texts) if (t.coord !== "data") found.push({ kind: "text", graphId: graph.id, layerId: l.id, textId: t.id });
    }
    if (!found.length) return;
    shiftSelecting.current = true;
    st.getState().setSelection(found[0]);
    setMulti(found.slice(1));
  };

  /**
   * Copies of objects with fresh ids, offset by `off` mm, each on `targetLayerId`, else on the layer it came from
   * (duplicate), else on the first layer pasted with it, else on the selected (shown) layer. Objects attached to the
   * axes keep that attachment on the axes of the layer they land on.
   */
  const prepareObjectCopies = (items: ClipItem[], off: number, targetLayerId?: string): { shapes: { layerId: string; shape: Shape }[]; texts: { layerId: string; text: TextItem }[]; selections: Selection[] } => {
    const shapes: { layerId: string; shape: Shape }[] = [];
    const texts: { layerId: string; text: TextItem }[] = [];
    const selections: Selection[] = [];
    const fallback = targetLayer(graph, st.getState().ui.selection)?.id;
    for (const it of items) {
      const layerId = targetLayerId ?? (it.layerId && graph.layers.some((l) => l.id === it.layerId) ? it.layerId : undefined) ?? fallback;
      if (!layerId) continue;
      // (a layer that is only being created now has no layout: objects land in mm coordinates)
      const ll = layout.layers.find((x) => x.layer.id === layerId);
      if (it.kind === "shape") {
        const src = it.shape;
        // work in mm so the offset is visible regardless of the coordinate mode
        const a0 = src.coord === "data" && ll ? ll.toMm(src.x1, src.y1) : { x: src.x1, y: src.y1 };
        const b0 = src.coord === "data" && ll ? ll.toMm(src.x2, src.y2) : { x: src.x2, y: src.y2 };
        const shape: Shape = { ...JSON.parse(JSON.stringify(src)), id: uid(), x1: a0.x + off, y1: a0.y + off, x2: b0.x + off, y2: b0.y + off, coord: "mm" };
        if (src.points) {
          const ptsMm = src.points.map((p) => (src.coord === "data" && ll ? ll.toMm(p.x, p.y) : p)).map((p) => ({ x: p.x + off, y: p.y + off }));
          if (src.coord === "data" && ll) shape.coord = "data";
          setPoints(shape, ptsMm, ll ?? undefined);
          shapes.push({ layerId, shape });
          selections.push({ kind: "shape", graphId: graph.id, layerId, shapeId: shape.id });
          continue;
        }
        if (src.coord === "data" && ll) {
          const a = ll.toData(a0.x + off, a0.y + off);
          const b = ll.toData(b0.x + off, b0.y + off);
          Object.assign(shape, { x1: a.x, y1: a.y, x2: b.x, y2: b.y, coord: "data" });
        }
        shapes.push({ layerId, shape });
        selections.push({ kind: "shape", graphId: graph.id, layerId, shapeId: shape.id });
      } else {
        const src = it.text;
        const pos = src.coord === "data" && ll ? ll.toMm(src.xMm, src.yMm) : { x: src.xMm, y: src.yMm };
        const text: TextItem = { ...src, id: uid(), style: { ...src.style }, xMm: pos.x + off, yMm: pos.y + off, coord: "mm" };
        if (src.coord === "data" && ll) {
          const d = ll.toData(pos.x + off, pos.y + off);
          text.xMm = d.x;
          text.yMm = d.y;
          text.coord = "data";
        }
        texts.push({ layerId, text });
        selections.push({ kind: "text", graphId: graph.id, layerId, textId: text.id });
      }
    }
    return { shapes, texts, selections };
  };

  // ⌘/Ctrl + scroll wheel zooms the canvas
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // the zoom before rounding: slow trackpad scrolling gives steps smaller than the stored precision (1 %),
    // which add up here instead of being rounded away one by one
    let acc: number | null = null;
    const onWheel = (e: WheelEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      const z = st.getState().ui.zoom[graph.id] || 1;
      const next = wheelZoom(acc, z, Math.exp(-e.deltaY * 0.002), ZOOM_MIN, ZOOM_MAX); // one mouse notch ≈ ×1.2, trackpad steps are finer
      acc = next.acc;
      if (next.zoom !== z) st.getState().setZoom(graph.id, next.zoom);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [graph.id, setZoom, st]);

  const deleteSelection = () => {
    const state = st.getState();
    const sel = state.ui.selection;
    if (sel.kind === "plot") {
      const plots = selectedPlots();
      if (plots.length > 1) {
        // several curves (a whole group, or Shift-clicked ones) go in one undo step, after a question
        void confirmDialog(`Remove the ${plots.length} selected plots from the figure?`).then((ok) => {
          if (!ok) return;
          const ids = new Set(plots.map((x) => x.plotId));
          st.getState().updateGraph(graph.id, (g) => g.layers.forEach((l) => l.plots.some((p) => ids.has(p.id)) && (l.plots = l.plots.filter((p) => !ids.has(p.id)))));
          st.getState().setSelection({ kind: "canvas", graphId: graph.id });
        });
        return;
      }
      state.deletePlot(graph.id, sel.layerId, sel.plotId);
    } else if (multi.length) {
      // several objects (lasso, Shift-click, a group): all of them go, in one undo step
      const all = [sel, ...multi];
      const layerIds = all.filter((x) => x.kind === "layer").map((x) => (x as { layerId: string }).layerId);
      const run = () => {
        const s2 = st.getState();
        // keep at least one layer in the graph
        const gone = new Set(layerIds.length >= graph.layers.length ? layerIds.slice(1) : layerIds);
        // a shape or text is known by its layer and its id (a duplicated layer keeps the ids of its objects)
        const shapes = new Set(all.filter((x): x is Extract<Selection, { kind: "shape" }> => x.kind === "shape").map((x) => x.layerId + ":" + x.shapeId));
        const texts = new Set(all.filter((x): x is Extract<Selection, { kind: "text" }> => x.kind === "text").map((x) => x.layerId + ":" + x.textId));
        const legends = new Set(all.filter((x) => x.kind === "legend").map((x) => (x as { layerId: string }).layerId));
        s2.updateGraph(graph.id, (g) => {
          if (gone.size) g.layers = g.layers.filter((l) => !gone.has(l.id));
          for (const l of g.layers) {
            if (l.shapes?.some((x) => shapes.has(l.id + ":" + x.id))) l.shapes = l.shapes.filter((x) => !shapes.has(l.id + ":" + x.id));
            if (l.texts.some((x) => texts.has(l.id + ":" + x.id))) l.texts = l.texts.filter((x) => !texts.has(l.id + ":" + x.id));
            if (legends.has(l.id)) l.legend.visible = false;
          }
        });
        setMulti([]);
        s2.setSelection({ kind: "canvas", graphId: graph.id });
      };
      if (layerIds.length) {
        void confirmDialog(`Delete ${layerIds.length} layer${layerIds.length > 1 ? "s" : ""} with their plots, plus the other selected objects?`).then((ok) => ok && run());
        return;
      }
      run();
      return;
    } else if (sel.kind === "text") state.updateLayer(graph.id, sel.layerId, (l) => void (l.texts = l.texts.filter((t) => t.id !== sel.textId)));
    else if (sel.kind === "shape") state.deleteShape(graph.id, sel.layerId, sel.shapeId);
    else if (sel.kind === "legend") state.updateLayer(graph.id, sel.layerId, (l) => void (l.legend.visible = false));
    else if (sel.kind === "layer") {
      if (graph.layers.length > 1) {
        const layerId = sel.layerId;
        void confirmDialog("Delete this layer and its plots?").then((ok) => {
          if (!ok) return;
          st.getState().deleteLayer(graph.id, layerId);
          st.getState().setSelection({ kind: "canvas", graphId: graph.id });
        });
      }
      return;
    } else return;
    state.setSelection({ kind: "canvas", graphId: graph.id });
  };

  /** Hide the selected layers. The figure is selected afterwards: its Layers list is where they are shown again. */
  const hideSelectedLayers = () => {
    const state = st.getState();
    const ids = new Set([state.ui.selection, ...multi].filter((x): x is Extract<Selection, { kind: "layer" }> => x.kind === "layer").map((x) => x.layerId));
    if (!ids.size) return;
    state.updateGraph(graph.id, (g) => g.layers.forEach((l) => ids.has(l.id) && setLayerShown(l, false)));
    setMulti([]);
    state.setSelection({ kind: "canvas", graphId: graph.id });
  };

  const addText = () => {
    const state = st.getState();
    const layer = targetLayer(graph, state.ui.selection);
    if (!layer) return;
    const t: TextItem = {
      id: uid(),
      text: "Text",
      xMm: layer.frame.xMm + layer.frame.wMm / 2,
      yMm: layer.frame.yMm + layer.frame.hMm / 2,
      style: { ...st.getState().project.defaults.legend, sizePt: 9 },
      rotation: 0,
      anchor: "middle",
    };
    state.updateLayer(graph.id, layer.id, (l) => void l.texts.push(t));
    state.setSelection({ kind: "text", graphId: graph.id, layerId: layer.id, textId: t.id });
    openEditor(t.text, t.xMm - 15, t.yMm - ptToMm(9) * 0.9, 30, 9, (v) => commitLabel(layer.id, t.id, v));
  };

  /**
   * Right-click ▸ Copy to new figure: the selected layers (panels) with everything in them, or — with plots
   * selected — those plots alone in copies of their layers. The new figure opens in its own tab.
   */
  const copyToNewFigure = () => {
    const state = st.getState();
    const all = [state.ui.selection, ...state.ui.multi];
    const plots = selectedPlots();
    const layerIds = plots.length ? plots.map((x) => x.layerId) : all.filter((x) => x.kind === "layer").map((x) => (x as { layerId: string }).layerId);
    if (!layerIds.length) return;
    const id = state.copyToNewGraph(graph.id, [...new Set(layerIds)], plots.length ? plots.map((x) => x.plotId) : undefined);
    const made = st.getState().project.graphs.find((g) => g.id === id);
    if (made) useDialogs.getState().showToast(`Copied to “${made.name}”`);
  };

  /** A reference line across the data area of a layer, horizontal at a Y value or vertical at an X value; selected. */
  const addRefLine = (layerId: string, span: "h" | "v", value: number) => {
    const state = st.getState();
    const g0 = state.project.graphs.find((g) => g.id === graph.id);
    if (!g0) return;
    // the coordinates the line does not use hold the other axis's range, so "Attached to the page" gives a sensible line
    const other = drawnRange(state.project, g0, layerId, span === "h" ? "x" : "y") ?? { from: 0, to: 1 };
    const sh: Shape = {
      ...newShape("line", 0, 0, 0, 0),
      ...(span === "h" ? { x1: other.from, x2: other.to, y1: value, y2: value } : { x1: value, x2: value, y1: other.from, y2: other.to }),
      coord: "data",
      span,
      dash: "dash",
      strokeWidthPt: 0.5,
    };
    state.updateLayer(graph.id, layerId, (l) => void (l.shapes = [...(l.shapes ?? []), sh]));
    state.setInspectorCollapsed(false);
    state.setSelection({ kind: "shape", graphId: graph.id, layerId, shapeId: sh.id });
  };
  /** A reference line in the middle of the target layer's range (Draw menu). */
  const addRefLineMid = (span: "h" | "v") => {
    const state = st.getState();
    const target = targetLayer(graph, state.ui.selection);
    if (!target || target.view3d) return;
    const r = drawnRange(state.project, graph, target.id, span === "h" ? "y" : "x");
    if (!r) return;
    const scale = target.axes[span === "h" ? "y" : "x"].scale;
    const mid = isLogScaleType(scale) && r.from > 0 && r.to > 0 ? Math.sqrt(r.from * r.to) : (r.from + r.to) / 2;
    addRefLine(target.id, span, roundAt(mid, r.to - r.from, isLogScaleType(scale)));
  };

  /** The right-click menu of an axis: the most used axis settings, without opening the inspector. */
  const axisMenu = (sel: Extract<Selection, { kind: "axis" }>): MenuItem[] => {
    const state = st.getState();
    const layer = graph.layers.find((l) => l.id === sel.layerId);
    const a = layer?.axes[sel.axis];
    if (!layer || !a) return [];
    const which = sel.axis;
    const upd = (fn: (x: Axis) => void) => state.updateAxis(graph.id, layer.id, which, (x) => x && fn(x));
    const flat = which !== "z" && !layer.view3d;
    const items: MenuItem[] = [];
    const scales = [
      ["linear", "Linear"],
      ["log", "Log₁₀"],
      ["log2", "Log₂"],
      ["ln", "ln"],
    ] as const;
    items.push({
      type: "submenu",
      label: "Scale",
      items: scales.map(([v, label]) => ({
        label,
        checked: a.scale === v,
        onSelect: () => {
          if (a.scale === v) return;
          const fix = limitsForScale(state.project, layer, which, v);
          upd((x) => switchAxisScale(x, v, fix));
        },
      })),
    });
    items.push(
      { label: "Reversed", checked: !!a.reversed, onSelect: () => upd((x) => void (x.reversed = !a.reversed || undefined)) },
      { label: "Rescale to the data", disabled: a.auto && !a.breaks.length, onSelect: () => upd((x) => void ((x.auto = true), (x.breaks = []))) },
    );
    if (flat) {
      items.push({
        label: "Add break",
        onSelect: () => {
          const eff = drawnRange(state.project, graph, layer.id, which);
          if (!eff) return;
          upd((x) => addAxisBreak(x, eff));
          state.setInspectorCollapsed(false);
          const sec = useInspectorSections.getState();
          sec.setTab("axis", "scale");
          sec.setOpen("axis/scale", "Axis breaks");
        },
      });
    }
    if ((which === "x" || which === "y") && a.linkId)
      items.push({
        label: "Unlink from the shared axis",
        onSelect: () => {
          const made = withUnlinked(state.project, graph, layer.id, which);
          state.updateGraph(graph.id, (d) => {
            d.canvas = made.canvas;
            d.layers = made.layers;
          });
        },
      });
    items.push({ type: "sep" });
    if (flat && (which === "x" || which === "y" || which === "y2"))
      items.push({ label: which === "x" ? "Vertical line at a value" : "Horizontal line at a value", disabled: which === "y2", onSelect: () => addRefLineMid(which === "x" ? "v" : "h") });
    items.push(
      { label: "Grid lines", checked: a.grid, onSelect: () => upd((x) => void (x.grid = !a.grid)) },
      ...(flat ? [{ label: "Line on the opposite side", checked: a.mirror, onSelect: () => upd((x) => void (x.mirror = !a.mirror)) } as MenuItem] : []),
      { type: "sep" },
    );
    if (flat) items.push({ label: "Edit title", onSelect: () => onDoubleClick(sel, null, "title") });
    // a title or tick labels that were dragged away can be put back
    const back = (part: "title" | "labels") => () => upd((x) => resetAxisPart(x, part));
    if (axisPartMoved(a, "title")) items.push({ label: "Put the title back", onSelect: back("title") });
    if (axisPartMoved(a, "labels")) items.push({ label: "Put the tick labels back", onSelect: back("labels") });
    items.push(
      { label: "Hide axis", onSelect: () => upd((x) => void (x.visible = false)) },
      { type: "sep" },
      {
        label: "Axis settings…",
        onSelect: () => {
          state.setInspectorCollapsed(false);
          showInspectorTab("axis", "scale");
        },
      },
    );
    return items;
  };

  const contextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const state = st.getState();
    const sel = state.ui.selection;
    const items: MenuItem[] = [];
    const toast = (msg: string) => useDialogs.getState().showToast(msg);
    const told = (res: ExcludeResult, excluded: boolean) =>
      toast(res.error ?? (!res.moved ? "No points there." : excluded ? `${res.moved === 1 ? "The point is" : `${res.moved} points are`} now in the column “${res.column}”. Right-click ${res.moved === 1 ? "it" : "one"} to bring it back.` : `${res.moved === 1 ? "The point is" : `${res.moved} points are`} back in “${res.column}”.`));
    // the data point under the pointer: exclude it (or bring it back), or show its cell
    if (!drag.current) ctmRef.current = null;
    const [pmx, pmy] = toMm(e);
    const hit = sel.kind === "legend" || sel.kind === "axis" ? null : pointNear(layout.layers, pmx, pmy, { prefer: sel.kind === "plot" ? sel.plotId : undefined });
    if (hit) {
      const row = plotRowIndices(state.project, hit.plot)[hit.i];
      const fmt = (v: number) => Number(v.toPrecision(4)).toString();
      const at = `x = ${fmt(hit.x)}, y = ${fmt(hit.y)}`;
      const ref = [graph.id, hit.ll.layer.id, hit.plot.id] as const;
      if (row !== undefined) {
        if (isExcludedPlot(state.project, hit.plot)) items.push({ label: `Include point again (${at})`, onSelect: () => told(state.includePoints(...ref, [row]), false) });
        else if (canExclude(state.project, hit.plot)) items.push({ label: `Exclude point (${at})`, onSelect: () => told(state.excludePoints(...ref, [row]), true) });
        items.push({ label: "Show this point in the sheet", onSelect: () => goToDataSheet(hit.plot.source.sheetId, [hit.plot.source.yColId], row) }, { type: "sep" });
      }
    }
    const valuePlots = dataCurves(state.project, graph, "values").length;
    if (sel.kind === "layer") {
      items.push(
        { label: multi.length ? "Duplicate selection" : "Duplicate layer", shortcut: keyHint("duplicate"), onSelect: duplicateSelection },
        { label: multi.length ? "Copy selection" : "Copy layer", shortcut: formatKeys("Mod+C"), onSelect: copySelection },
        { label: "Paste", shortcut: formatKeys("Mod+V"), disabled: !state.ui.layerClipboard?.length && !state.ui.objectClipboard?.length, onSelect: pasteAll },
        { label: "Copy to new figure", onSelect: copyToNewFigure },
        { label: "Select all", shortcut: formatKeys("Mod+A"), onSelect: selectAll },
        { label: "Group selection", shortcut: keyHint("group"), disabled: multi.length < 1, onSelect: groupSelection },
        { label: "Ungroup", shortcut: keyHint("ungroup"), disabled: !groupMembersOf(sel), onSelect: ungroupSelection },
        { type: "sep" },
        { label: "Fit a curve…", onSelect: () => useDialogs.getState().setFitDialog({ graphId: graph.id, layerId: sel.layerId, plotId: null }) },
        { label: "Compare groups…", disabled: valuePlots < 2, onSelect: () => startCompare(graph.id, [], sel.layerId) },
        { label: "Statistics", disabled: !valuePlots, onSelect: () => startStatistics(graph.id, [], sel.layerId) },
        { label: "Add text", onSelect: addText },
        { type: "sep" },
        { label: multi.some((m) => m.kind === "layer") ? "Hide layers" : "Hide layer", onSelect: hideSelectedLayers },
        { label: multi.length ? `Delete ${multi.length + 1} objects` : "Delete layer", disabled: !multi.length && graph.layers.length < 2, onSelect: deleteSelection },
      );
    } else if (sel.kind === "plot") {
      const plot = graph.layers.find((l) => l.id === sel.layerId)?.plots.find((p) => p.id === sel.plotId);
      const src = plot && !plot.func ? plotColumnIds(state.project, plot) : null;
      const pasteTargets = [sel, ...multi.filter((m): m is Extract<Selection, { kind: "plot" }> => m.kind === "plot")];
      const pg = plotGroupOf(sel);
      const ids = pasteTargets.map((t) => t.plotId);
      const many = pasteTargets.length > 1;
      // only the commands that can read the selected plots: a histogram is not offered Smooth
      const ops = GRAPH_OPS.filter((op) => opFits(op, graph, ids));
      const analyze: MenuItem[] = ops.map((op) => ({
        label: `${ANALYSIS_LABELS[op]}…`,
        disabled: op === "average" && !many,
        onSelect: () => startCurveAnalysis(op, graph.id, ids),
      }));
      const hasValues = opFits("cdf", graph, ids);
      if (hasValues) analyze.push(...(analyze.length ? [{ type: "sep" } as MenuItem] : []), { label: "Statistics", onSelect: () => startStatistics(graph.id, ids, sel.layerId) });
      // a second quantity on its own axis: the selected plots of this layer go to the right Y axis (made if needed), or back
      const plotLayer = graph.layers.find((l) => l.id === sel.layerId);
      const here = pasteTargets.filter((t) => t.layerId === sel.layerId).map((t) => t.plotId);
      const toSide: "y" | "y2" = plot?.yAxis === "y2" ? "y" : "y2";
      const axisMove: MenuItem | null =
        plot && plotLayer && !plotLayer.view3d && ["scatter", "line", "lineScatter", "bar", "histogram", "fitCurve", "function"].includes(plot.type)
          ? {
              label: `Move ${here.length > 1 ? `${here.length} plots ` : ""}to ${toSide === "y2" ? "right" : "left"} Y axis`,
              // the last plot of the left axis stays: an axis without plots would show 0 to 10
              disabled: toSide === "y2" && plotLayer.plots.filter((p) => p.yAxis !== "y2" && p.type !== "fitCurve").every((p) => here.includes(p.id)),
              onSelect: () => state.movePlotsToAxis(graph.id, sel.layerId, here, toSide),
            }
          : null;
      const excluded = !!plot && isExcludedPlot(state.project, plot);
      // drag an x range on the graph: the points of the selected plots in it are excluded
      const excludeRange = () =>
        useDialogs.getState().setRangePick({
          graphId: graph.id,
          layerId: sel.layerId,
          what: "x range of the points to exclude",
          onPick: (from, to) => {
            useDialogs.getState().setRangePick(null);
            const now = st.getState();
            const total: ExcludeResult = { moved: 0 };
            oneUndoStep(() => {
              for (const t of pasteTargets) {
                const pl = now.project.graphs.find((g) => g.id === graph.id)?.layers.find((l) => l.id === t.layerId)?.plots.find((x) => x.id === t.plotId);
                if (!pl || t.layerId !== sel.layerId || !canExclude(now.project, pl)) continue;
                const d = getPlotData(now.project, pl);
                const rows = plotRowIndices(now.project, pl).filter((_, k) => d.x[k] >= from && d.x[k] <= to);
                const res = st.getState().excludePoints(graph.id, t.layerId, t.plotId, rows);
                total.moved += res.moved;
                total.error ??= res.error;
                total.column = total.column && res.column && total.column !== res.column ? "(excluded)" : (res.column ?? total.column);
              }
            });
            if (total.moved) total.error = undefined;
            told(total, true);
          },
        });
      items.push(
        { label: "Go to data sheet", disabled: !src, onSelect: () => src && goToDataSheet(src.sheetId, src.colIds) },
        { label: "Fit a curve…", onSelect: () => useDialogs.getState().setFitDialog({ graphId: graph.id, layerId: sel.layerId, plotId: sel.plotId }) },
        ...(plot && ["scatter", "line", "lineScatter", "bar"].includes(plot.type)
          ? [
              {
                label: "Error bars…",
                onSelect: () => {
                  // the plot is selected by the right-click: bring its Error bars section forward
                  const sec = useInspectorSections.getState();
                  sec.setTab("plot", "style");
                  sec.setOpen("plot/style", "Error bars");
                },
              } as MenuItem,
            ]
          : []),
        ...(axisMove ? [axisMove] : []),
        { label: many ? `Copy ${pasteTargets.length} plots to new figure` : "Copy to new figure", onSelect: copyToNewFigure },
        ...(analyze.length ? [{ type: "submenu", label: many ? `Analyze ${pasteTargets.length} ${opFits("smooth", graph, ids) ? "curves" : "plots"}` : "Analyze", items: analyze } as MenuItem] : []),
        // one curve of a time series is no group; boxes, histograms and bars are, and so are several selected plots
        ...(hasValues && (many || ["box", "histogram", "bar"].includes(plot?.type ?? "")) ? [{ label: many ? `Compare ${pasteTargets.length} groups…` : "Compare groups…", disabled: valuePlots < 2, onSelect: () => startCompare(graph.id, many ? ids : [], sel.layerId) } as MenuItem] : []),
        ...(excluded
          ? [{ label: "Include all excluded points", onSelect: () => told(state.includePoints(graph.id, sel.layerId, sel.plotId, "all"), false) } as MenuItem]
          : plot && canExclude(state.project, plot)
            ? [{ label: "Exclude points in an x range…", onSelect: excludeRange } as MenuItem]
            : []),
        { type: "sep" },
        { label: pasteTargets.length > 1 ? `Group ${pasteTargets.length} curves` : "Group curves", shortcut: keyHint("group"), disabled: pasteTargets.length < 2, onSelect: groupPlots },
        ...(pg
          ? ([
              { label: `Select group “${pg.name}”`, onSelect: () => selectPlotGroup(pg.id, sel) },
              {
                label: many ? `Remove ${ids.length} curves from their groups` : "Remove from group",
                onSelect: () => state.updateGraph(graph.id, (g) => g.layers.forEach((l) => l.plots.forEach((p) => ids.includes(p.id) && delete p.groupId))),
              },
              { label: "Ungroup", shortcut: keyHint("ungroup"), onSelect: ungroupSelection },
            ] as MenuItem[])
          : []),
        { type: "sep" },
        { label: "Copy style", disabled: !plot, onSelect: () => plot && copyPlotStyle(plot, true) },
        {
          label: pasteTargets.length > 1 ? `Paste style on ${pasteTargets.length} plots` : "Paste style",
          disabled: !pastedPlotStyle(),
          onSelect: () =>
            state.updateGraph(graph.id, (g) => {
              const st = pastedPlotStyle();
              if (!st) return;
              for (const t of pasteTargets) {
                const pl = g.layers.find((l) => l.id === t.layerId)?.plots.find((x) => x.id === t.plotId);
                if (pl) applyPlotStyle(pl, st);
              }
            }),
        },
        { type: "sep" },
        { label: "Bring forward", onSelect: () => (many ? state.movePlots(graph.id, ids, 1) : state.movePlot(graph.id, sel.layerId, sel.plotId, 1)) },
        { label: "Send backward", onSelect: () => (many ? state.movePlots(graph.id, ids, -1) : state.movePlot(graph.id, sel.layerId, sel.plotId, -1)) },
        { label: "Bring to front", onSelect: () => (many ? state.movePlots(graph.id, ids, "front") : state.movePlot(graph.id, sel.layerId, sel.plotId, "front")) },
        { label: "Send to back", onSelect: () => (many ? state.movePlots(graph.id, ids, "back") : state.movePlot(graph.id, sel.layerId, sel.plotId, "back")) },
        { type: "sep" },
        { label: pasteTargets.length > 1 ? `Remove ${pasteTargets.length} plots` : "Remove plot", onSelect: deleteSelection },
      );
    } else if (sel.kind === "text") {
      items.push(
        { label: "Copy", shortcut: formatKeys("Mod+C"), onSelect: copySelection },
        { label: "Duplicate", shortcut: keyHint("duplicate"), onSelect: duplicateSelection },
        { label: "Group selection", shortcut: keyHint("group"), disabled: multi.length < 1, onSelect: groupSelection },
        { label: "Ungroup", shortcut: keyHint("ungroup"), disabled: !groupMembersOf(sel), onSelect: ungroupSelection },
        { type: "sep" },
        { label: multi.length ? `Delete ${multi.length + 1} objects` : "Delete text", onSelect: deleteSelection },
      );
    } else if (sel.kind === "shape") {
      const shp = layerById(sel.layerId)?.shapes?.find((x) => x.id === sel.shapeId);
      // the order commands and "Behind the data" apply to every selected shape
      const shapeIds = [sel, ...multi].filter((x): x is Extract<Selection, { kind: "shape" }> => x.kind === "shape");
      const shapeKeys = new Set(shapeIds.map((x) => x.layerId + ":" + x.shapeId));
      const nObj = multi.length + 1;
      items.push(
        { label: "Copy", shortcut: formatKeys("Mod+C"), onSelect: copySelection },
        { label: "Duplicate", shortcut: keyHint("duplicate"), onSelect: duplicateSelection },
        { label: "Group selection", shortcut: keyHint("group"), disabled: multi.length < 1, onSelect: groupSelection },
        { label: "Ungroup", shortcut: keyHint("ungroup"), disabled: !groupMembersOf(sel), onSelect: ungroupSelection },
        { type: "sep" },
        { label: "Bring forward", onSelect: () => (shapeIds.length > 1 ? state.moveShapes(graph.id, shapeIds, 1) : state.moveShape(graph.id, sel.layerId, sel.shapeId, 1)) },
        { label: "Send backward", onSelect: () => (shapeIds.length > 1 ? state.moveShapes(graph.id, shapeIds, -1) : state.moveShape(graph.id, sel.layerId, sel.shapeId, -1)) },
        { label: "Bring to front", onSelect: () => (shapeIds.length > 1 ? state.moveShapes(graph.id, shapeIds, "front") : state.moveShape(graph.id, sel.layerId, sel.shapeId, "front")) },
        { label: "Send to back", onSelect: () => (shapeIds.length > 1 ? state.moveShapes(graph.id, shapeIds, "back") : state.moveShape(graph.id, sel.layerId, sel.shapeId, "back")) },
        { label: "Behind the data", checked: !!shp?.behindData, onSelect: () => state.updateGraph(graph.id, (g) => g.layers.forEach((l) => l.shapes?.forEach((s) => shapeKeys.has(l.id + ":" + s.id) && (s.behindData = !shp?.behindData)))) },
        { type: "sep" },
        { label: nObj > 1 ? `Delete ${nObj} objects` : shp?.kind === "image" ? "Delete image" : "Delete shape", onSelect: deleteSelection },
      );
    } else if (sel.kind === "legend") {
      const lg = layerById(sel.layerId)?.legend;
      const setLegend = (fn: (l: NonNullable<typeof lg>) => void) => state.updateLayer(graph.id, sel.layerId, (l) => fn(l.legend));
      if (lg && !multi.length)
        items.push(
          { label: "Show active plots", checked: !!lg.showActive, onSelect: () => setLegend((l) => void (l.showActive = !lg.showActive)) },
          { label: "Border", checked: lg.border, onSelect: () => setLegend((l) => void (l.border = !lg.border)) },
          { label: "Background", checked: lg.background, onSelect: () => setLegend((l) => void (l.background = !lg.background)) },
          { type: "submenu", label: "Columns", items: [1, 2, 3, 4].map((n) => ({ label: String(n), checked: (lg.columns ?? 1) === n, onSelect: () => setLegend((l) => void (l.columns = n === 1 ? undefined : n)) })) },
          { type: "sep" },
          { label: "Legend settings…", onSelect: () => state.setInspectorCollapsed(false) },
          { type: "sep" },
        );
      items.push({ label: multi.length ? `Delete ${multi.length + 1} objects` : "Hide legend", onSelect: deleteSelection });
    } else if (sel.kind === "axis" && graph.layers.find((l) => l.id === sel.layerId)?.axes[sel.axis]) {
      items.push(...axisMenu(sel));
    } else {
      const hiddenCount = graph.layers.length - shownLayers(graph).length;
      if (sel.kind === "axis") {
        // a title or tick labels that were dragged away can be put back
        const a = graph.layers.find((l) => l.id === sel.layerId)?.axes[sel.axis];
        const back = (part: "title" | "labels") => () => state.updateAxis(graph.id, sel.layerId, sel.axis, (x) => resetAxisPart(x, part));
        if (a && axisPartMoved(a, "title")) items.push({ label: "Put the title back", onSelect: back("title") });
        if (a && axisPartMoved(a, "labels")) items.push({ label: "Put the tick labels back", onSelect: back("labels") });
        if (a && (axisPartMoved(a, "title") || axisPartMoved(a, "labels"))) items.push({ type: "sep" });
      }
      items.push(
        { label: "Add layer", onSelect: () => state.setSelection({ kind: "layer", graphId: graph.id, layerId: state.addLayer(graph.id) }) },
        { label: "Panels…", onSelect: () => useDialogs.getState().setPanelsDialog({ graphId: graph.id }) },
        ...(hiddenCount ? [{ label: hiddenCount > 1 ? `Show the ${hiddenCount} hidden layers` : "Show the hidden layer", onSelect: () => state.updateGraph(graph.id, (g) => g.layers.forEach((l) => setLayerShown(l, true))) }] : []),
        { label: "Paste", shortcut: formatKeys("Mod+V"), disabled: !state.ui.layerClipboard?.length && !state.ui.objectClipboard?.length, onSelect: pasteAll },
        { label: "Select all", shortcut: formatKeys("Mod+A"), onSelect: selectAll },
        { label: "Group selection", shortcut: keyHint("group"), disabled: multi.length < 1, onSelect: groupSelection },
        { label: "Ungroup", shortcut: keyHint("ungroup"), disabled: !groupMembersOf(sel), onSelect: ungroupSelection },
        { label: "Add text", onSelect: addText },
      );
    }
    // a reference line where the pointer is, on the data area of a flat layer
    const under = sel.kind === "layer" || sel.kind === "plot" || sel.kind === "canvas" ? layout.layers.find((x) => !x.is3d && pmx >= x.layer.frame.xMm && pmx <= x.layer.frame.xMm + x.layer.frame.wMm && pmy >= x.layer.frame.yMm && pmy <= x.layer.frame.yMm + x.layer.frame.hMm) : undefined;
    if (under && !under.x.scale.categories) {
      const xs = under.x.scale;
      const ys = under.y.scale;
      const yv = roundAt(ys.invert(pmy), ys.to - ys.from, isLogScaleType(ys.tickInfo(ys.invert(pmy)).scale));
      const xv = roundAt(xs.invert(pmx), xs.to - xs.from, isLogScaleType(xs.tickInfo(xs.invert(pmx)).scale));
      const fmtV = (v: number) => Number(v.toPrecision(4)).toString();
      items.push(
        { type: "sep" },
        ...(ys.categories ? [] : [{ label: `Horizontal line here (y = ${fmtV(yv)})`, onSelect: () => addRefLine(under.layer.id, "h", yv) } as MenuItem]),
        { label: `Vertical line here (x = ${fmtV(xv)})`, onSelect: () => addRefLine(under.layer.id, "v", xv) },
      );
    }
    items.push({ type: "sep" }, { label: "Export graph…", shortcut: keyHint("exportGraph"), onSelect: () => useDialogs.getState().setExportDialog({ graphId: graph.id }) }, { label: "Copy as SVG", onSelect: () => void exportGraphAs(graph.id, "clipboard-svg") }, { label: "Copy as PNG", onSelect: () => void exportGraphAs(graph.id, "clipboard-png") });
    openMenu(e, items);
  };

  const selLayer = "layerId" in selection && selection.kind === "layer" ? layerById(selection.layerId) : undefined;
  const selShape = selection.kind === "shape" ? (() => {
    const shp = layerById(selection.layerId)?.shapes?.find((x) => x.id === selection.shapeId);
    const mm = shapeMmOf(selection.layerId, selection.shapeId);
    const pointsMm = layout.layers.find((x) => x.layer.id === selection.layerId)?.shapePointsMm.get(selection.shapeId);
    return shp && mm ? { ...shp, ...mm, layerId: selection.layerId, pointsMm } : undefined;
  })() : undefined;
  const shapeHandles = (shp: Shape & { pointsMm?: { x: number; y: number }[] }): [number, number][] =>
    shp.span
      ? [] // a reference line is moved as a whole; its value is typed in the inspector
      : shp.pointsMm
      ? shp.pointsMm.map((p): [number, number] => [p.x, p.y])
      : shp.kind === "line" || shp.kind === "arrow" || shp.kind === "bracket"
      ? [
          [shp.x1, shp.y1],
          [shp.x2, shp.y2],
        ]
      : [
          [shp.x1, shp.y1],
          [shp.x2, shp.y1],
          [shp.x1, shp.y2],
          [shp.x2, shp.y2],
        ];
  const picking = rangePick && rangePick.graphId === graph.id ? rangePick : null;
  const pickLayout = picking ? shownLayout.layers.find((l) => l.layer.id === picking.layerId) : undefined;
  const pickPointer = {
    onPointerDown: (e: React.PointerEvent) => {
      if (!picking) return;
      const [mx] = toMm(e);
      if (picking.point) {
        const f = pickLayout?.layer.frame;
        if (pickLayout && f && mx >= f.xMm && mx <= f.xMm + f.wMm) {
          const x = pickLayout.x.scale.invert(mx);
          picking.onPick(x, x);
        }
        return;
      }
      setPickDrag({ x0: mx, x1: mx });
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (!picking || !pickDrag) return;
      const [mx] = toMm(e);
      setPickDrag({ x0: pickDrag.x0, x1: mx });
    },
    onPointerUp: () => {
      if (!picking || !pickDrag || !pickLayout) return;
      const a = pickLayout.x.scale.invert(Math.min(pickDrag.x0, pickDrag.x1));
      const b = pickLayout.x.scale.invert(Math.max(pickDrag.x0, pickDrag.x1));
      setPickDrag(null);
      picking.onPick(Math.min(a, b), Math.max(a, b));
    },
  };
  // status bar: the gestures that apply to what is selected (the keys follow the user's shortcuts)
  const gestureHint = (() => {
    const alt = ALT_KEY;
    const selLayerObj = "layerId" in selection ? graph.layers.find((l) => l.id === selection.layerId) : undefined;
    const is3d = (l: Layer | undefined) => !!l?.view3d && !!l.axes.z;
    const k = (id: string, text: string) => (keyHint(id) ? ` · ${keyHint(id)} ${text}` : "");
    if (picking) return picking.point ? "Click every peak · Done ends it" : "Drag across the data area to choose the range";
    if (selLayerObj?.hidden) return `${selLayerObj.name} is hidden · "Show" in the inspector brings it back`;
    if (polyDraft || drawTool === "polyline" || drawTool === "polygon") return "Click to add points · Shift keeps a segment at 45° steps · double-click or Enter finishes · Esc cancels";
    if (drawTool) return "Drag to draw · Shift gives a straight line, a square or a circle · Esc stops drawing";
    if (multi.length && selection.kind === "plot") return `${multi.length + 1} curves selected: changes in the inspector apply to all of them${plotGroupOf(selection) ? "" : k("group", "groups them")}`;
    if (multi.length) return `Drag or use the arrow keys to move them together${k("group", "groups them")}`;
    switch (selection.kind) {
      case "layer":
        return is3d(selLayerObj) ? `${alt}-drag to turn the 3D view · drag to move · drag a corner to resize` : `${alt}-drag to zoom into an area · drag to move · drag a corner to resize, Shift keeps it square`;
      case "plot":
        return `Double-click its legend entry to rename it${k("fit", "fits a curve")}`;
      case "axis":
        return `Drag the title or the tick labels to move them · ${alt}-drag moves one label · double-click the title to edit it`;
      case "text":
        return "Double-click to edit · Shift-drag moves it level or upright · arrow keys nudge";
      case "shape":
        return selShape?.kind === "image" ? `Drag a corner to resize, ${alt} ignores the proportions · arrow keys nudge` : "Drag the handles to reshape · Shift keeps a move or a line end on a straight line · arrow keys nudge";
      case "legend":
        return "Drag to move, with Shift level or upright · double-click an entry to rename it";
      case "colorScale":
        return "Drag to move";
      default:
        return `${graph.layers.some(is3d) ? `${alt}-drag a 3D plot to turn it` : `${alt}-drag a plot to zoom into an area`} · hold L to pick a layer${k("shortcuts", "lists every shortcut")}`;
    }
  })();
  const sizeMm = frozenSize.current ?? { w: layout.widthMm, h: layout.heightMm };
  const widthPx = sizeMm.w * pxPerMm;
  const heightPx = sizeMm.h * pxPerMm;
  // the part of the figure's content that lies outside the page, in mm: a pale sheet is laid under it and the
  // scroll area grows to reach it (a 3D layer's box is padded generously, so only its frame counts while that is on the page)
  const desk = (() => {
    const boxes = layout.layers.map((ll) => {
      const f = ll.layer.frame;
      const frame = { x0: f.xMm, y0: f.yMm, x1: f.xMm + f.wMm, y1: f.yMm + f.hMm };
      return ll.is3d && frame.x0 >= 0 && frame.y0 >= 0 && frame.x1 <= sizeMm.w && frame.y1 <= sizeMm.h ? frame : ll.bbox;
    });
    const x0 = Math.min(0, ...boxes.map((b) => b.x0));
    const y0 = Math.min(0, ...boxes.map((b) => b.y0));
    const x1 = Math.max(sizeMm.w, ...boxes.map((b) => b.x1));
    const y1 = Math.max(sizeMm.h, ...boxes.map((b) => b.y1));
    const over = { l: -x0, t: -y0, r: x1 - sizeMm.w, b: y1 - sizeMm.h };
    const any = [over.l, over.t, over.r, over.b].some((v) => Number.isFinite(v) && v > 0.5);
    if (!any) return null;
    const m = 4; // margin of the sheet around the content, mm
    const pad = (v: number) => (Number.isFinite(v) && v > 0.5 ? (v + m) * pxPerMm : 0);
    return { l: pad(over.l), t: pad(over.t), r: pad(over.r), b: pad(over.b) };
  })();
  const handle = 6 / pxPerMm; // handle size in mm so it stays 6px on screen

  // a legend that crosses the right edge of the page is cut off in exports: say so, and offer the room it needs
  // an axis (its title or numbers) that crosses an edge of the page: named in the status bar, never changed silently
  const axisCut = layout.layers.some((ll) =>
    [ll.x, ll.y, ll.y2].some((ag) => {
      if (!ag || ll.is3d || !ag.axis.visible) return false;
      const b = ag.bbox;
      const onPage = b.x1 > 0 && b.y1 > 0 && b.x0 < layout.widthMm && b.y0 < layout.heightMm;
      return onPage && (b.x0 < -0.05 || b.y0 < -0.05 || b.x1 > layout.widthMm + 0.05 || b.y1 > layout.heightMm + 0.05);
    }),
  );
  const legendCutMm = layout.layers.reduce((m, ll) => (ll.layer.legend.visible && ll.legend.entries.length && ll.legend.x < layout.widthMm && ll.legend.x + ll.legend.w > layout.widthMm ? Math.max(m, ll.legend.x + ll.legend.w) : m), 0);

  return (
    <div className="graph-view">
      <div className="graph-toolbar">
        <button className="icon-btn" title={`Zoom out${keyHintSuffix("zoomOut")}`} onClick={() => setZoom((zoom || 1) / 1.25)}>
          <Icon name="zoomOut" />
        </button>
        <span className="zoom-label" onClick={zoomFit} title={`Fit to window${keyHintSuffix("zoomFit")}`}>
          {Math.round((zoom || 1) * 100)}%
        </span>
        <button className="icon-btn" title={`Zoom in${keyHintSuffix("zoomIn")}`} onClick={() => setZoom((zoom || 1) * 1.25)}>
          <Icon name="zoomIn" />
        </button>
        <button className="icon-btn" title={`Fit to window${keyHintSuffix("zoomFit")}`} onClick={zoomFit}>
          <Icon name="zoomFit" />
        </button>
        <div className="toolbar-sep" />
        <button className="btn small" title="Add a text label" onClick={addText}>
          <Icon name="text" size={13} /> Add text
        </button>
        <button
          className="btn small"
          title="Plot a function y = f(x)"
          onClick={() => {
            useDialogs.getState().setFunctionDialog({ graphId: graph.id, layerId: targetLayer(graph, st.getState().ui.selection)?.id ?? "new" });
          }}
        >
          <Icon name="functionF" size={13} /> Function
        </button>
        <button
          className={"btn small" + (drawTool ? " on" : "")}
          title="Draw a line, arrow, rectangle or ellipse (drag on the canvas; Esc cancels)"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            openMenu({ clientX: r.left, clientY: r.bottom + 2 }, [
              { label: "Line", onSelect: () => setDrawTool("line") },
              { label: "Arrow", onSelect: () => setDrawTool("arrow") },
              { label: "Rectangle", onSelect: () => setDrawTool("rect") },
              { label: "Ellipse", onSelect: () => setDrawTool("ellipse") },
              { label: "Bracket (for significance stars)", onSelect: () => setDrawTool("bracket") },
              { type: "sep" },
              { label: "Horizontal line at a value", onSelect: () => addRefLineMid("h") },
              { label: "Vertical line at a value", onSelect: () => addRefLineMid("v") },
              { type: "sep" },
              { label: "Free-form (pen)", onSelect: () => setDrawTool("freehand") },
              { label: "Polyline (click points, double-click to finish)", onSelect: () => setDrawTool("polyline") },
              { label: "Polygon (click points, double-click to close)", onSelect: () => setDrawTool("polygon") },
              ...(drawTool ? [{ type: "sep" } as MenuItem, { label: "Stop drawing", onSelect: () => setDrawTool(null) }] : []),
            ]);
          }}
        >
          <Icon name="shapes" size={13} /> {drawTool ? `Drawing ${drawTool === "rect" ? "rectangle" : drawTool === "freehand" ? "free-form" : drawTool}…` : "Draw"}
        </button>
        {drawTool === "rect" && (
          <>
            <span className="hint">Corners</span>
            <input className="input" type="number" min={0} step={0.5} value={drawOpts.cornerMm} onChange={(e) => setDrawOpts({ ...drawOpts, cornerMm: Math.max(0, Number(e.target.value) || 0) })} style={{ width: 48 }} title="Corner radius of the new rectangle (mm); 0 = square corners" />
            <span className="hint">mm</span>
          </>
        )}
        {(drawTool === "polyline" || drawTool === "polygon" || drawTool === "freehand") && (
          <>
            <span className="hint">Smoothing</span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round((drawTool === "freehand" ? drawOpts.freehand : drawOpts.smoothing) * 100)}
              onChange={(e) => {
                const v = Number(e.target.value) / 100;
                setDrawOpts(drawTool === "freehand" ? { ...drawOpts, freehand: v } : { ...drawOpts, smoothing: v });
              }}
              style={{ width: 80 }}
              title="How much the new curve is smoothed: 0 % = straight segments between the points, 100 % = a spline through them"
            />
            <span className="hint" style={{ minWidth: 34 }}>{Math.round((drawTool === "freehand" ? drawOpts.freehand : drawOpts.smoothing) * 100)} %</span>
          </>
        )}
        <button
          className="btn small"
          title={`Fit a curve to the selected plot${keyHintSuffix("fit")}`}
          onClick={() => {
            const sel = st.getState().ui.selection;
            const layerId = ("layerId" in sel ? sel.layerId : undefined) ?? defaultLayer(graph)?.id;
            if (layerId) useDialogs.getState().setFitDialog({ graphId: graph.id, layerId, plotId: sel.kind === "plot" ? sel.plotId : null });
          }}
        >
          <Icon name="fit" size={13} /> Fit
        </button>
        <button
          className="btn small"
          title={`Import data (CSV, TSV, Excel) into a new sheet, or a picture (PNG, JPEG, SVG…) onto this graph. Pictures can also be pasted with ${formatKeys("Mod+V")} or dropped on the graph.`}
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            openMenu({ clientX: r.left, clientY: r.bottom + 2 }, [
              { label: "Data (CSV, TSV, Excel)…", shortcut: keyHint("import"), onSelect: () => void importViaDialog() },
              { label: "Image…", onSelect: () => void importImageHere() },
            ]);
          }}
        >
          <Icon name="import" size={13} /> Import
        </button>
        <button
          className={"btn small" + (anim?.enabled ? " on" : "")}
          title={anim?.enabled ? "Switch the animation of this figure off" : "Animate this figure: reveal the data over time, turn a 3D view, or let the plots appear one by one"}
          onClick={() => toggleAnimationFromUi(graph.id)}
        >
          <Icon name="film" size={13} /> Animate
        </button>
      </div>
      {/* tools for a multi-selection: a second bar that lies over the top of the canvas, so the toolbar keeps its place and the figure does not jump */}
      {multi.length > 0 && selection.kind !== "plot" && (
        <div className="selection-bar">
          <span className="hint">{multi.length + 1} selected</span>
          {(
            [
              ["alignLeft", "Align left edges", "left"],
              ["alignCenterH", "Align horizontal centers", "hcenter"],
              ["alignRight", "Align right edges", "right"],
              ["alignTop", "Align top edges", "top"],
              ["alignCenterV", "Align vertical centers", "vcenter"],
              ["alignBottom", "Align bottom edges", "bottom"],
            ] as const
          ).map(([icon, title, op]) => (
            <button key={op} className="icon-btn" title={title} onClick={() => alignSelected(op)}>
              <Icon name={icon} size={15} />
            </button>
          ))}
          <button className="icon-btn" title="Distribute horizontally (equal gaps)" disabled={multi.length < 2} onClick={() => alignSelected("distributeH")}>
            <Icon name="distributeH" size={15} />
          </button>
          <button className="icon-btn" title="Distribute vertically (equal gaps)" disabled={multi.length < 2} onClick={() => alignSelected("distributeV")}>
            <Icon name="distributeV" size={15} />
          </button>
          <button className="btn small" title="Give all selected layers the width and height of the first one" onClick={() => alignSelected("sameSize")}>
            Same size
          </button>
          <div className="toolbar-sep" />
          <input className="input" type="number" min={1} max={12} step={1} value={gridCols} onChange={(e) => setGridCols(Number(e.target.value) || 1)} style={{ width: 44 }} title="Columns of the grid" />
          <span className="hint">×</span>
          <input className="input" type="number" min={0} step={1} value={gridGap} onChange={(e) => setGridGap(Number(e.target.value) || 0)} style={{ width: 44 }} title="Gap between cells (mm): for panels, the white space between their labels" />
          <button className="btn small" title="Arrange the selection on a grid with this many columns and gap, starting at the selection's top-left corner. Panels are measured with their tick labels and titles, and the page is widened when the grid needs it." disabled={multi.length < 1} onClick={arrangeGrid}>
            Grid
          </button>
          <div className="toolbar-sep" />
          <button className="btn small" title={`Group the selected objects: they select and move as one${keyHintSuffix("group")}`} onClick={groupSelection}>
            Group
          </button>
          {groupMembersOf(selection) && (
            <button className="btn small" title={`Dissolve the group${keyHintSuffix("ungroup")}`} onClick={ungroupSelection}>
              Ungroup
            </button>
          )}
        </div>
      )}
      <Group orientation="vertical" style={{ flex: 1, minHeight: 0 }}>
      <Panel minSize={120}>
      <div
        ref={scrollRef}
        className="graph-scroll"
        style={{ height: "100%" }}
        onPointerMove={onHover}
        onPointerLeave={() => setReader(null)}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains("graph-paper-wrap") || (e.target as HTMLElement).classList.contains("graph-desk")) {
            st.getState().setSelection({ kind: "canvas", graphId: graph.id });
            closeEditor();
          }
        }}
        onContextMenu={contextMenu}
      >
        <div
          className="graph-paper-wrap"
          style={{
            minWidth: widthPx + 48 + (desk ? desk.l + desk.r : 0),
            minHeight: heightPx + 48 + (desk ? desk.t + desk.b : 0),
            ...(desk ? { paddingLeft: 24 + desk.l, paddingRight: 24 + desk.r, paddingTop: 24 + desk.t, paddingBottom: 24 + desk.b } : null),
          }}
        >
          <div className="graph-paper" style={{ width: widthPx, height: heightPx }}>
            {desk && <div className="graph-desk" style={{ left: -desk.l, top: -desk.t, width: widthPx + desk.l + desk.r, height: heightPx + desk.t + desk.b }} />}
            <GraphSvg
              layout={frozenSize.current ? { ...shownLayout, widthMm: sizeMm.w, heightMm: sizeMm.h } : shownLayout}
              background
              svgRef={svgRef}
              widthCss={`${widthPx}px`}
              heightCss={`${heightPx}px`}
              interactive={interactive}
              style={SVG_STYLE}
            >
              {/* outside the page everything is veiled in the color of the desk: there, but plainly not part of the export */}
              <g className="ui-off-page" pointerEvents="none">
                <path className="veil" fillRule="evenodd" d={`M-3000 -3000H${sizeMm.w + 3000}V${sizeMm.h + 3000}H-3000ZM0 0V${sizeMm.h}H${sizeMm.w}V0Z`} />
                {desk && <rect className="edge" x={0} y={0} width={sizeMm.w} height={sizeMm.h} fill="none" strokeWidth={1 / pxPerMm} />}
              </g>
              <FitPreviewOverlay layout={shownLayout} />
              {selShape && cropShapeId === selShape.id && selShape.kind === "image" && (
                <g className="ui-handles ui-crop" ref={shapeHandlesRef}>
                  <rect x={Math.min(selShape.x1, selShape.x2)} y={Math.min(selShape.y1, selShape.y2)} width={Math.abs(selShape.x2 - selShape.x1)} height={Math.abs(selShape.y2 - selShape.y1)} fill="none" stroke="#ff9500" strokeWidth={1.5 / pxPerMm} strokeDasharray="1 0.6" pointerEvents="none" />
                  {(["n", "e", "s", "w"] as const).map((side) => {
                    const cx = (selShape.x1 + selShape.x2) / 2;
                    const cy = (selShape.y1 + selShape.y2) / 2;
                    const x = side === "w" ? Math.min(selShape.x1, selShape.x2) : side === "e" ? Math.max(selShape.x1, selShape.x2) : cx;
                    const y = side === "n" ? Math.min(selShape.y1, selShape.y2) : side === "s" ? Math.max(selShape.y1, selShape.y2) : cy;
                    const horiz = side === "n" || side === "s";
                    return (
                      <rect
                        key={side}
                        x={x - (horiz ? handle : handle / 2)}
                        y={y - (horiz ? handle / 2 : handle)}
                        width={horiz ? handle * 2 : handle}
                        height={horiz ? handle : handle * 2}
                        fill="#ff9500"
                        stroke="#ffffff"
                        strokeWidth={1 / pxPerMm}
                        style={{ cursor: horiz ? "ns-resize" : "ew-resize" }}
                        onPointerDown={(e) => startCropHandle(selShape.layerId, selShape.id, side, e)}
                      />
                    );
                  })}
                </g>
              )}
              {selShape && !(cropShapeId === selShape.id && selShape.kind === "image") && (
                <g className="ui-handles" ref={shapeHandlesRef}>
                  {shapeHandles(selShape).map((h, i) => (
                    <rect
                      key={i}
                      x={h[0] - handle / 2}
                      y={h[1] - handle / 2}
                      width={handle}
                      height={handle}
                      fill="#ffffff"
                      stroke="#007aff"
                      strokeWidth={1 / pxPerMm}
                      style={{ cursor: "crosshair" }}
                      onPointerDown={(e) => startShapeHandle(selShape.layerId, selShape.id, i, e)}
                    />
                  ))}
                </g>
              )}
              {/* a hidden layer can be selected from the figure's Layers list: nothing of it is on the canvas, so no handles */}
              {selLayer && !selLayer.hidden && (
                <g className="ui-handles" ref={layerHandlesRef}>
                  {(["nw", "ne", "sw", "se"] as const).map((c) => {
                    const x = c.includes("w") ? selLayer.frame.xMm : selLayer.frame.xMm + selLayer.frame.wMm;
                    const y = c.includes("n") ? selLayer.frame.yMm : selLayer.frame.yMm + selLayer.frame.hMm;
                    return (
                      <rect
                        key={c}
                        x={x - handle / 2}
                        y={y - handle / 2}
                        width={handle}
                        height={handle}
                        fill="#ffffff"
                        stroke="#007aff"
                        strokeWidth={1 / pxPerMm}
                        style={{ cursor: c === "nw" || c === "se" ? "nwse-resize" : "nesw-resize" }}
                        onPointerDown={(e) => startResize(selLayer.id, c, e)}
                      />
                    );
                  })}
                </g>
              )}
            </GraphSvg>
            {guides && (guides.xs.length > 0 || guides.ys.length > 0) && (
              <svg viewBox={`0 0 ${layout.widthMm} ${layout.heightMm}`} width={widthPx} height={heightPx} style={{ position: "absolute", left: 0, top: 0, pointerEvents: "none" }}>
                {guides.xs.map((x) => (
                  <line key={`x${x}`} x1={x} x2={x} y1={0} y2={layout.heightMm} stroke="#ff2d55" strokeWidth={1 / pxPerMm} strokeDasharray={`${3 / pxPerMm} ${2 / pxPerMm}`} />
                ))}
                {guides.ys.map((y) => (
                  <line key={`y${y}`} y1={y} y2={y} x1={0} x2={layout.widthMm} stroke="#ff2d55" strokeWidth={1 / pxPerMm} strokeDasharray={`${3 / pxPerMm} ${2 / pxPerMm}`} />
                ))}
              </svg>
            )}
            {drawTool && (
              <svg
                viewBox={`0 0 ${layout.widthMm} ${layout.heightMm}`}
                width={widthPx}
                height={heightPx}
                style={{ position: "absolute", left: 0, top: 0, cursor: "crosshair", touchAction: "none" }}
                onPointerDown={startDraw}
                onPointerMove={(e) => {
                  if (!polyDraft) return;
                  let [mx, my] = toMm(e);
                  // Shift: the segment being placed keeps to 45° steps from the last point
                  const lastPt = polyDraft.points[polyDraft.points.length - 1];
                  if (e.shiftKey && lastPt) [mx, my] = snapDirection(lastPt.x, lastPt.y, mx, my);
                  setPolyDraft((d) => (d ? { ...d, cursor: { x: mx, y: my } } : d));
                }}
                onDoubleClick={() => polyDraft && finishPoly(true)}
              >
                {drawPreview?.trail && drawPreview.trail.length > 1 && (
                  <path d={smoothPath(drawPreview.trail.map((p): [number, number] => [p.x, p.y]), drawOpts.freehand, false)} fill="none" stroke="#007aff" strokeWidth={0.3} />
                )}
                {polyDraft && (
                  <>
                    <path
                      d={smoothPath([...polyDraft.points, ...(polyDraft.cursor ? [polyDraft.cursor] : [])].map((p): [number, number] => [p.x, p.y]), drawOpts.smoothing, polyDraft.tool === "polygon" && polyDraft.points.length >= 2)}
                      fill={polyDraft.tool === "polygon" ? "rgba(0,122,255,0.08)" : "none"}
                      stroke="#007aff"
                      strokeWidth={0.3}
                      strokeDasharray="1 0.6"
                    />
                    {polyDraft.points.map((p, i) => (
                      <circle key={i} cx={p.x} cy={p.y} r={i === 0 && polyDraft.tool === "polygon" ? 1.2 : 0.7} fill="#ffffff" stroke="#007aff" strokeWidth={0.3} />
                    ))}
                  </>
                )}
                {drawPreview && (drawPreview.tool === "line" || drawPreview.tool === "arrow" || drawPreview.tool === "bracket") && (
                  <line x1={drawPreview.x1} y1={drawPreview.y1} x2={drawPreview.x2} y2={drawPreview.y2} stroke="#007aff" strokeWidth={0.3} strokeDasharray="1 0.6" />
                )}
                {drawPreview && drawPreview.tool === "rect" && (
                  <rect x={Math.min(drawPreview.x1, drawPreview.x2)} y={Math.min(drawPreview.y1, drawPreview.y2)} width={Math.abs(drawPreview.x2 - drawPreview.x1)} height={Math.abs(drawPreview.y2 - drawPreview.y1)} fill="rgba(0,122,255,0.08)" stroke="#007aff" strokeWidth={0.3} strokeDasharray="1 0.6" />
                )}
                {drawPreview && drawPreview.tool === "ellipse" && (
                  <ellipse cx={(drawPreview.x1 + drawPreview.x2) / 2} cy={(drawPreview.y1 + drawPreview.y2) / 2} rx={Math.abs(drawPreview.x2 - drawPreview.x1) / 2} ry={Math.abs(drawPreview.y2 - drawPreview.y1) / 2} fill="rgba(0,122,255,0.08)" stroke="#007aff" strokeWidth={0.3} strokeDasharray="1 0.6" />
                )}
              </svg>
            )}
            {picking && pickLayout && (
              <svg
                viewBox={`0 0 ${layout.widthMm} ${layout.heightMm}`}
                width={widthPx}
                height={heightPx}
                style={{ position: "absolute", left: 0, top: 0, cursor: picking.point ? "crosshair" : "col-resize", touchAction: "none" }}
                {...pickPointer}
              >
                <rect x={0} y={0} width={layout.widthMm} height={layout.heightMm} fill="rgba(0,122,255,0.04)" />
                {pickDrag && (
                  <rect
                    x={Math.min(pickDrag.x0, pickDrag.x1)}
                    y={pickLayout.layer.frame.yMm}
                    width={Math.abs(pickDrag.x1 - pickDrag.x0)}
                    height={pickLayout.layer.frame.hMm}
                    fill="rgba(0,122,255,0.18)"
                    stroke="#007aff"
                    strokeWidth={1 / pxPerMm}
                  />
                )}
              </svg>
            )}
            {reader && (
              <div className="reader-tip" style={{ left: reader.xPx, top: reader.yPx }}>
                {reader.text}
              </div>
            )}
            {marquee && (
              <div
                style={{
                  position: "absolute",
                  left: marquee.x0 * pxPerMm,
                  top: marquee.y0 * pxPerMm,
                  width: (marquee.x1 - marquee.x0) * pxPerMm,
                  height: (marquee.y1 - marquee.y0) * pxPerMm,
                  border: "1px dashed var(--accent)",
                  background: "rgba(0,122,255,0.06)",
                  pointerEvents: "none",
                }}
              />
            )}
            {zoomRect && (
              <div
                style={{
                  position: "absolute",
                  left: Math.min(zoomRect.x0, zoomRect.x1) * pxPerMm,
                  top: Math.min(zoomRect.y0, zoomRect.y1) * pxPerMm,
                  width: Math.abs(zoomRect.x1 - zoomRect.x0) * pxPerMm,
                  height: Math.abs(zoomRect.y1 - zoomRect.y0) * pxPerMm,
                  border: "1px solid var(--accent)",
                  background: "rgba(0,122,255,0.12)",
                  pointerEvents: "none",
                }}
              />
            )}
            {!zoomRect &&
              layout.layers.map((ll) => {
                const i = zoomStepIndex(graph.id, ll.layer);
                if (i < 0) return null;
                const f = ll.layer.frame;
                const step = zoomSteps.get(`${graph.id}/${ll.layer.id}`)![i];
                return (
                  <button
                    key={ll.layer.id}
                    className="btn small zoom-undo"
                    style={{ left: (f.xMm + f.wMm) * pxPerMm, top: f.yMm * pxPerMm }}
                    title={`Back to the axis ranges from before this zoom${i > 0 ? ` (${i + 1} zooms to step back through)` : ""}. Rescale Axes to Data${keyHintSuffix("rescale")} fits them to the data instead.`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onClick={() =>
                      st.getState().updateLayer(graph.id, ll.layer.id, (l) => {
                        Object.assign(l.axes.x, step.before.x);
                        Object.assign(l.axes.y, step.before.y);
                        if (step.before.y2 && l.axes.y2) Object.assign(l.axes.y2, step.before.y2);
                      })
                    }
                  >
                    <Icon name="undo" size={11} /> Undo zoom
                  </button>
                );
              })}
            {edit && (
              <textarea
                ref={editInputRef}
                className="inline-editor"
                autoFocus
                defaultValue={edit.value}
                rows={Math.max(1, edit.value.split("\n").length)}
                style={{
                  position: "absolute",
                  left: edit.xPx,
                  top: edit.yPx,
                  width: edit.widthPx,
                  fontSize: edit.fontPx,
                  lineHeight: 1.2,
                  fontFamily: "Arial, Helvetica, sans-serif",
                  resize: "none",
                  overflow: "hidden",
                  transform: edit.rotate ? `rotate(${edit.rotate}deg)` : undefined,
                  transformOrigin: "0 0",
                }}
                onFocus={(e) => e.target.select()}
                onInput={(e) => {
                  const el = e.currentTarget;
                  el.rows = Math.max(1, el.value.split("\n").length);
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (applyMarkupShortcut(e, () => {})) return;
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    edit.commit((e.target as HTMLTextAreaElement).value);
                    setEdit(null);
                  } else if (e.key === "Escape") closeEditor(true);
                }}
                onBlur={(e) => {
                  edit.commit(e.target.value);
                  setEdit(null);
                }}
                onPointerDown={(e) => e.stopPropagation()}
              />
            )}
          </div>
        </div>
      </div>
      </Panel>
      {fitDialog && fitDialog.graphId === graph.id && (
        <>
          <Separator className="separator horizontal" />
          <Panel panelRef={fitPanelRef} defaultSize={260} minSize={120} maxSize={520}>
            <FitPanel key={fitDialog.layerId} graphId={fitDialog.graphId} layerId={fitDialog.layerId} plotId={fitDialog.plotId} />
          </Panel>
        </>
      )}
      </Group>
      {anim?.enabled && <AnimationBar graph={graph} />}
      <div className="statusbar">
        <span>{layerMode ? "Layer mode: click layers to select them (clicks add up), drag a selected layer to move them all, Shift+click removes one" : `Canvas ${layout.widthMm} × ${layout.heightMm} mm${selLayer ? ` · ${selLayer.name}: ${selLayer.frame.wMm} × ${selLayer.frame.hMm} mm` : ""}`}</span>
        {!layerMode && legendCutMm > 0 && (
          <span className="cut-note" title="Part of a legend lies beyond the right edge of the page and would be cut off in an export. Widen the page, drag the legend, or shorten its names.">
            A legend is cut off at the page edge
            <button className="btn small" onClick={() => useStore.getState().updateGraph(graph.id, (g) => void (g.canvas.widthMm = Math.ceil((legendCutMm + CANVAS_MARGIN_MM) * 2) / 2))}>
              Widen the page
            </button>
          </span>
        )}
        {!layerMode && axisCut && (
          <span className="cut-note" title="Part of an axis title or of its numbers lies beyond the edge of the page and would be cut off in an export. Fit the page to the figure, shorten the title, or move the panel.">
            An axis title is cut off at the page edge
            <button className="btn small" onClick={() => useStore.getState().updateGraph(graph.id, (g) => fitCanvasToContent(g, layout.content))}>
              Fit the page
            </button>
          </span>
        )}
        {!layerMode && (
          <span className="gesture-hint" title="What you can do with the mouse and keyboard here. Every shortcut and gesture is listed under Shortcuts and Gestures.">
            {gestureHint}
          </span>
        )}
      </div>
      {picking && (
        <div className="pick-banner">
          {picking.point ? "Click every peak on the figure, in any order" : `Drag across the data area to choose the ${picking.what ?? "fit range"}`}
          <button className="btn small" onClick={() => useDialogs.getState().setRangePick(null)}>
            {picking.point ? "Done" : "Cancel"}
          </button>
        </div>
      )}
      <PointerCapture onMove={onPointerMove} onUp={onPointerUp} />
      {menu}
    </div>
  );
}

/** Window-level move/up listeners so drags keep working when the pointer leaves the SVG. */
function PointerCapture({ onMove, onUp }: { onMove: (e: React.PointerEvent) => void; onUp: (e: React.PointerEvent) => void }) {
  useEffect(() => {
    const mv = (e: PointerEvent) => onMove(e as unknown as React.PointerEvent);
    const up = (e: PointerEvent) => onUp(e as unknown as React.PointerEvent);
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [onMove, onUp]);
  return null;
}
