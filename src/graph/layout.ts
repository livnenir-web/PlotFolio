import type { Axis, Graph, Layer, Legend, Plot, Project, RevealEffect, Shape, TextStyle } from "../model/types";
import { buildScale, type AxisScale } from "./scales";
import { extent, getPlotData, getScatter3dData, plotBins, pointOfRow, type Bin, type XYData } from "./data";
import { decimalsForStep, formatTickLabels, isLogScale, niceStep, valueDecimals, type TickToFormat } from "./ticks";
import { escapeMarkup } from "../model/markupEscape";
import { isExcludedPlot } from "../model/exclude";
import { fontGeneration, lineHeightMm, measureTextMm, onFontsChanged, ptToMm } from "./units";
import { markupToPlain, measureMarkupMm } from "./textMarkup";
import { getMatrixData, type MatrixData } from "./matrix";
import { makeColorMapper, type ColorMapper } from "./colormaps";
import { makeProjector, type Projector } from "./projection3d";
import { sampleFunction } from "./functionPlot";
import { hasLinks, linkedLayers } from "../model/linkedAxes";
import { legendOrder, shownLayers } from "../model/figure";
import { placeBrackets } from "../model/brackets";

export interface BBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface TickLabel {
  value: number;
  r: number;
  text: string;
  anchor?: "start" | "middle" | "end";
  /** Two labels that meet across an axis break are moved apart by this much along the axis (`partLabelsAtBreaks`). */
  shift?: number;
  /** How far this one label was moved by hand (`axis.labelNudges`), canvas mm. */
  dx?: number;
  dy?: number;
}

export interface AxisGeom {
  which: "x" | "y" | "y2";
  axis: Axis; // effective (after "same as X")
  scale: AxisScale;
  /** Coordinate of the axis line: y for x-axis, x for y-axes (mm). */
  line: number;
  /** +1 if ticks/labels go toward increasing coordinate (down / right), -1 otherwise. */
  side: 1 | -1;
  tickOut: number; // tick length drawn outside the frame (mm)
  tickIn: number; // tick length drawn inside the frame (mm)
  labels: TickLabel[];
  labelPos: number; // coordinate of label anchor (mm)
  labelExtent: number; // size of label block (height for x, width for y)
  titlePos: number; // coordinate of title baseline/anchor
  titleExtent: number;
  /** From where to where the label block reaches along the axis (the frame plus what the end labels stick out), mm. */
  labelSpan: [number, number];
  /** How far the tick labels and the title were moved by hand (`labelOffsetMm`, `titleOffsetMm`); 0 when not. */
  labelDx: number;
  labelDy: number;
  titleDx: number;
  titleDy: number;
  bbox: BBox;
  minorLen: number;
}

export interface LegendGeom {
  x: number;
  y: number;
  w: number;
  h: number;
  rowH: number;
  pad: number;
  entries: { plot: Plot; text: string; x: number; y: number }[];
}

export interface BoxStats {
  q1: number;
  median: number;
  q3: number;
  whiskerLo: number;
  whiskerHi: number;
  mean: number;
  outliers: number[];
  values: number[];
}

export interface ColorScaleGeom {
  x: number;
  y: number;
  w: number;
  h: number;
  mapper: ColorMapper;
  ticks: { value: number; r: number; text: string }[];
  plotId: string;
}

/** The current point of an animated plot, in data units and canvas mm (3D: projected, with its depth). */
export interface AnimMarker {
  plotId: string;
  x: number;
  y: number;
  z?: number;
  xMm: number;
  yMm: number;
  depth?: number;
}

/**
 * What an animation frame adds to a layer (see graph/animation.ts). Absent in static layouts, so the
 * exported markup of a figure without animation is unchanged.
 */
export interface LayerAnim {
  /** plots fading in (build-up): opacity 0…1; missing = opaque */
  plotOpacity: Map<string, number>;
  /** plots whose first / last data point is interpolated at a cutoff: it gets no symbol, label or error bar */
  partial: Map<string, { head: boolean; tail: boolean }>;
  /** fading tail along x: the plot is masked by a gradient from transparent (x0Mm) to opaque (x1Mm) */
  tailMask: Map<string, { x0Mm: number; x1Mm: number }>;
  /** fading tail along the point order: opacity rises from the first to the last point */
  fadeByOrder: Set<string>;
  markers: AnimMarker[];
  /** vertical cursor line at this canvas x (mm) */
  cursorXMm: number | null;
  readout: { text: string; xMm: number; yMm: number; anchor: "start" | "end" }[];
  style: { marker: RevealEffect["marker"]; cursor: RevealEffect["cursor"]; readout: RevealEffect["readout"] };
}

export interface LayerLayout {
  layer: Layer;
  /** present only in animation frames */
  anim?: LayerAnim;
  x: AxisGeom;
  y: AxisGeom;
  y2?: AxisGeom;
  data: Map<string, XYData>;
  bins: Map<string, Bin[]>;
  matrices: Map<string, MatrixData>;
  colors: Map<string, ColorMapper>;
  boxes: Map<string, BoxStats>;
  /** category labels when the layer holds bar/box plots */
  categories?: string[];
  /** bar plots in drawing order (for grouping / stacking) */
  barPlots: Plot[];
  horizontalBars: boolean;
  /** the project's plot color cycle (bars colored per category use it) */
  palette: string[];
  legend: LegendGeom;
  /** the gray "(excluded)" plots of this layer, kept out of the legend (animation frames rebuild the legend with it) */
  excluded: ReadonlySet<string>;
  colorScale?: ColorScaleGeom;
  is3d: boolean;
  projector?: Projector;
  zScale?: AxisScale;
  /** shapes and texts resolved to canvas mm (data-anchored ones converted through the axes) */
  shapeMm: Map<string, { x1: number; y1: number; x2: number; y2: number }>;
  /** vertices of polyline / polygon / freehand shapes in canvas mm */
  shapePointsMm: Map<string, { x: number; y: number }[]>;
  textMm: Map<string, { x: number; y: number }>;
  /** canvas mm → axis units (x, y) */
  toData: (xMm: number, yMm: number) => { x: number; y: number };
  /** axis units → canvas mm */
  toMm: (x: number, y: number) => { x: number; y: number };
  bbox: BBox;
}

export interface GraphLayout {
  graph: Graph;
  layers: LayerLayout[];
  widthMm: number;
  heightMm: number;
  content: BBox;
}

const AXIS_STYLE_KEYS = ["titleStyle", "tickLabelStyle", "tickDir", "majorTickMm", "minorTickMm", "lineWidthPt", "color", "titleGapMm"] as const;

/** The look that "Same style as X axis" shares, as a copy to give an axis of its own (unlinking keeps the look). */
export function axisLookOf(a: Axis): Pick<Axis, (typeof AXIS_STYLE_KEYS)[number]> {
  return { titleStyle: { ...a.titleStyle }, tickLabelStyle: { ...a.tickLabelStyle }, tickDir: a.tickDir, majorTickMm: a.majorTickMm, minorTickMm: a.minorTickMm, lineWidthPt: a.lineWidthPt, color: a.color, titleGapMm: a.titleGapMm };
}

/** Y axes can take their look from the X axis (`sameAsX`): fonts, tick direction and length, line and title gap. Nothing else is shared. */
export function effectiveAxis(layer: Layer, which: "x" | "y" | "y2" | "z"): Axis {
  const a = layer.axes[which];
  if (!a) throw new Error("axis missing");
  if (which === "x" || !a.sameAsX) return a;
  const out: Axis = { ...a };
  for (const k of AXIS_STYLE_KEYS) (out as unknown as Record<string, unknown>)[k] = layer.axes.x[k];
  return out;
}

interface ExtentCtx {
  data: Map<string, XYData>;
  bins: Map<string, Bin[]>;
  matrices: Map<string, MatrixData>;
  boxes: Map<string, BoxStats>;
  barPlots: Plot[];
  horizontalBars: boolean;
}

function matrixEdges(vals: number[]): [number, number] | null {
  if (!vals.length) return null;
  if (vals.length === 1) return [vals[0] - 0.5, vals[0] + 0.5];
  const d0 = (vals[1] - vals[0]) / 2;
  const d1 = (vals[vals.length - 1] - vals[vals.length - 2]) / 2;
  return [Math.min(vals[0] - d0, vals[vals.length - 1] + d1), Math.max(vals[0] - d0, vals[vals.length - 1] + d1)];
}

/** Room a bracket's label takes beyond the bracket line, mm. */
export function bracketLabelMm(sh: Shape): number {
  return ptToMm(sh.labelStyle?.sizePt ?? 8) * 1.1 + 0.8;
}

export function plotAxisExtent(layer: Layer, which: "x" | "y" | "y2" | "z", ctx: ExtentCtx, positiveOnly: boolean): [number, number] | null {
  const ext = withRefLines(layer, which, dataAxisExtent(layer, which, ctx, positiveOnly), positiveOnly);
  // significance brackets attached to the axes count towards the automatic range of the value axis, with room
  // for their labels, so they stay inside the data area
  const valueAxis = ctx.horizontalBars ? "x" : "y";
  const brackets = which === valueAxis ? (layer.shapes ?? []).filter((sh) => sh.kind === "bracket" && sh.coord === "data") : [];
  if (!ext || !brackets.length) return ext;
  let [lo, hi] = ext;
  const size = valueAxis === "y" ? layer.frame.hMm : layer.frame.wMm;
  for (const sh of brackets) {
    for (const v of valueAxis === "y" ? [sh.y1, sh.y2] : [sh.x1, sh.x2]) {
      if (!Number.isFinite(v) || (positiveOnly && v <= 0)) continue;
      lo = Math.min(lo, v);
      const frac = Math.min(0.5, bracketLabelMm(sh) / Math.max(1, size));
      const top = positiveOnly ? v * Math.pow(Math.max(v, hi) / lo, frac / (1 - frac)) : v + ((Math.max(v, hi) - lo) * frac) / (1 - frac);
      hi = Math.max(hi, top);
    }
  }
  return [lo, hi];
}

/** Is the value on the axis as it is drawn: inside its range and not in a gap (nor at 0 or below on a log part)? */
function onScale(scale: AxisScale, v: number): boolean {
  if (!Number.isFinite(v) || scale.map(v) === null) return false;
  const lo = Math.min(scale.from, scale.to);
  const hi = Math.max(scale.from, scale.to);
  const tol = (hi - lo) * 1e-9;
  return v >= lo - tol && v <= hi + tol;
}

/** Reference lines (`shape.span`) count towards the automatic range of their axis, so the line is inside the frame. */
function withRefLines(layer: Layer, which: "x" | "y" | "y2" | "z", ext: [number, number] | null, positiveOnly: boolean): [number, number] | null {
  if (!ext || (which !== "x" && which !== "y")) return ext;
  let [lo, hi] = ext;
  for (const sh of layer.shapes ?? []) {
    if (!sh.span || sh.coord !== "data" || (sh.span === "h") !== (which === "y")) continue;
    const v = sh.span === "h" ? sh.y1 : sh.x1;
    if (!Number.isFinite(v) || (positiveOnly && v <= 0)) continue;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return [lo, hi];
}

/** The axis that carries the values of a bar or box plot: x for horizontal bars, else the plot's own y axis. */
export function valueAxisOf(p: Plot, horizontalBars: boolean): "x" | "y" | "y2" {
  return horizontalBars ? "x" : p.yAxis === "y2" ? "y2" : "y";
}

function dataAxisExtent(layer: Layer, which: "x" | "y" | "y2" | "z", ctx: ExtentCtx, positiveOnly: boolean): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  const push = (a: number, b: number) => {
    if (Number.isFinite(a)) lo = Math.min(lo, a);
    if (Number.isFinite(b)) hi = Math.max(hi, b);
  };
  // on a log axis only positive values count, and bars and histograms start at the bottom of the frame instead of 0
  const pushPos = (a: number, b: number, v: number) => {
    if (!positiveOnly) push(a, b);
    else if (v > 0) push(a > 0 ? a : v, b);
  };
  // value axis for bars: the axis that is not categorical, the plot's own y axis for upright bars
  const bars = ctx.barPlots.filter((p) => valueAxisOf(p, ctx.horizontalBars) === which);
  if (bars.length) {
    if (!positiveOnly) push(0, 0);
    const stacked = ctx.barPlots[0].bar?.stacked;
    // by sheet row (the category), so that an empty cell does not shift the bars after it
    const series = bars.map((p) => {
      const d = ctx.data.get(p.id);
      return { p, d, at: d ? pointOfRow(d) : [] };
    });
    const n = Math.max(0, ...series.map((s) => s.at.length));
    for (let i = 0; i < n; i++) {
      let pos = 0;
      let neg = 0;
      for (const { p, d, at } of series) {
        const k = at[i];
        if (k === undefined || k < 0 || !d) continue;
        const v = d.y[k];
        if (!Number.isFinite(v)) continue;
        const e = p.errorBars.show && d.yErr ? (d.yErr[k] ?? 0) : 0;
        if (stacked) {
          if (v >= 0) {
            pos += v;
            pushPos(pos, pos + e, pos);
          } else {
            neg += v;
            pushPos(neg - e, neg, neg);
          }
        } else pushPos(v - e, v + e, v);
      }
    }
  }
  for (const p of layer.plots) {
    if (!p.visible) continue;
    if ((which === "y" || which === "y2") && p.yAxis !== which && !layer.view3d) continue;
    if (p.type === "bar") continue; // handled above (categories for the other axis)
    if (p.type === "box") {
      if (which === valueAxisOf(p, ctx.horizontalBars)) {
        const st = ctx.boxes.get(p.id);
        if (st) {
          const vals = [st.whiskerLo, st.whiskerHi, ...st.outliers].filter((v) => !positiveOnly || v > 0);
          if (vals.length) push(Math.min(...vals), Math.max(...vals));
        }
      }
      continue;
    }
    if (p.type === "histogram") {
      const b = ctx.bins.get(p.id) ?? [];
      if (!b.length) continue;
      if (which === "x") push(b[0].x0, b[b.length - 1].x1);
      else if (!positiveOnly) push(0, Math.max(...b.map((x) => x.value)));
      else {
        const vals = b.map((x) => x.value).filter((v) => v > 0);
        if (vals.length) push(Math.min(...vals), Math.max(...vals));
      }
      continue;
    }
    if (p.type === "heatmap" || p.type === "contour" || p.type === "surface3d") {
      const m = ctx.matrices.get(p.id);
      if (!m) continue;
      if (which === "x") {
        const e = p.type === "surface3d" ? extent(m.x) : matrixEdges(m.x);
        if (e) push(e[0], e[1]);
      } else if (which === "y") {
        const e = p.type === "surface3d" ? extent(m.y) : matrixEdges(m.y);
        if (e) push(e[0], e[1]);
      } else if (which === "z") push(m.zMin, m.zMax);
      continue;
    }
    const d = ctx.data.get(p.id);
    if (!d) continue;
    if (which === "z") {
      const zs = (d as XYData & { z?: number[] }).z;
      if (zs) {
        const e = extent(zs, positiveOnly);
        if (e) push(e[0], e[1]);
      }
      continue;
    }
    const vals = which === "x" ? d.x : d.y;
    const errs = which === "x" ? d.xErr : d.yErr;
    const ext = extent(vals, positiveOnly);
    if (!ext) continue;
    let [a, b] = ext;
    if (errs && errs.length && p.errorBars.show) {
      for (let i = 0; i < vals.length; i++) {
        const e = errs[i] ?? 0;
        if (!Number.isFinite(vals[i])) continue;
        if (!positiveOnly || vals[i] - e > 0) a = Math.min(a, vals[i] - e);
        b = Math.max(b, vals[i] + e);
      }
    }
    push(a, b);
  }
  return lo <= hi ? [lo, hi] : null;
}

/** The category drawn at value v of a category axis (category k sits at k = 1, 2, …), or null between categories. */
function categoryAt(categories: string[], v: number): string | null {
  return Number.isInteger(v) && v >= 1 && v <= categories.length ? categories[v - 1] : null;
}

function tickLabelTexts(scale: AxisScale, axis: Axis): TickLabel[] {
  if (!axis.showTickLabels) return [];
  const pre = axis.labelPrefix ?? "";
  const suf = axis.labelSuffix ?? "";
  // custom ticks without a label of their own are printed with the decimals they need (2.5, 3.1416 among 0, 2, 4 …);
  // when they replace the regular ticks, all of them with the same decimals
  const custom = scale.customValues;
  const replaceDecimals = custom && scale.customReplace ? Math.max(0, ...[...custom].map(valueDecimals)) : null;
  const toFormat: TickToFormat[] = [];
  const at: number[] = [];
  scale.major.forEach((v, i) => {
    if (scale.customLabels?.get(v) != null || (scale.categories && categoryAt(scale.categories, v) != null)) return;
    const info = scale.tickInfo(v);
    const t: TickToFormat = { value: v, scale: info.scale, step: info.step };
    if (custom?.has(v) && !isLogScale(info.scale)) t.decimals = replaceDecimals ?? Math.max(decimalsForStep(info.step), valueDecimals(v));
    else if (custom?.has(v)) t.decimals = replaceDecimals ?? undefined;
    at[i] = toFormat.length;
    toFormat.push(t);
  });
  // the notation (plain or powers of ten) is chosen once for the whole axis
  const texts = formatTickLabels(toFormat, axis);
  const labels = scale.major
    .map((v, i) => {
      const own = scale.customLabels?.get(v);
      if (own != null) return { value: v, r: scale.map(v), text: own }; // an explicit label is used as typed, without prefix/suffix
      const core = (scale.categories ? categoryAt(scale.categories, v) : null) ?? texts[at[i]] ?? "";
      return { value: v, r: scale.map(v), text: pre || suf ? `${pre}${core}${suf}` : core };
    })
    .filter((t): t is TickLabel => t.r !== null);
  return labels;
}

/**
 * Labels sit at their ticks, also beside an axis break. Only where both edges of a gap carry a tick and the two
 * labels would print over each other are they moved apart, each by half of what is missing and no further.
 */
function partLabelsAtBreaks(labels: TickLabel[], scale: AxisScale, axis: Axis, horizontal: boolean): void {
  if (!scale.gaps.length || axis.labelRotation) return;
  const style = axis.tickLabelStyle;
  for (const [g0, g1] of scale.gaps) {
    const lo = Math.min(g0, g1);
    const hi = Math.max(g0, g1);
    const a = labels.find((t) => Math.abs(t.r - lo) < 1e-6);
    const b = labels.find((t) => Math.abs(t.r - hi) < 1e-6);
    if (!a || !b) continue;
    const needed = horizontal ? (measureMarkupMm(a.text, style).width + measureMarkupMm(b.text, style).width) / 2 + 0.4 : lineHeightMm(style);
    const missing = needed - (hi - lo);
    if (missing <= 0) continue;
    // `shift` counts double on an upright axis (see `AxisG` and `tickLabelBox`)
    const each = horizontal ? missing / 2 : missing / 4;
    a.shift = -each;
    b.shift = each;
  }
}

/**
 * The tick labels of an axis as drawn: none when tick labels are off, explicit labels of custom ticks as typed, the
 * others formatted with prefix and suffix, and only every n-th one when the user asks for that (also for 3D axes).
 */
export function axisTickLabels(scale: AxisScale, axis: Axis): TickLabel[] {
  const labels = tickLabelTexts(scale, axis);
  return axis.labelEvery && axis.labelEvery > 1 ? labels.filter((_, i) => i % axis.labelEvery! === 0) : labels;
}

/** Size of a (possibly rotated) label block across the axis and along it. */
function rotatedExtent(wMm: number, hMm: number, deg: number): { across: number; along: number } {
  const a = (Math.abs(deg) * Math.PI) / 180;
  return { across: wMm * Math.sin(a) + hMm * Math.cos(a), along: wMm * Math.cos(a) + hMm * Math.sin(a) };
}

/** How far a drawn axis title reaches along its axis (it may be longer than the data area); nothing without a title. */
function titleReach(axis: Axis, center: number, shown: boolean): [number, number] {
  if (!shown || !axis.visible) return [Infinity, -Infinity];
  const half = measureMarkupMm(axis.title, axis.titleStyle).width / 2;
  return [center - half, center + half];
}

export function axisGeom(which: "x" | "y" | "y2", layer: Layer, scale: AxisScale, cross?: number | null): AxisGeom {
  const axis = effectiveAxis(layer, which);
  const f = layer.frame;
  const tickOut = axis.tickDir === "out" ? axis.majorTickMm : 0;
  const tickIn = axis.tickDir === "in" ? axis.majorTickMm : 0;
  const minorLen = axis.tickDir === "none" ? 0 : axis.minorTickMm;
  const labels = axisTickLabels(scale, axis);
  partLabelsAtBreaks(labels, scale, axis, which === "x");
  const labelGap = axis.labelGapMm ?? 0.8;
  const lh = lineHeightMm(axis.tickLabelStyle);
  // Every tick has its label, also where labels run into each other: what to do about that (fewer ticks, every
  // n-th label, an angle, a smaller font, moving a label) is the user's choice, never the layout's.
  for (const n of axis.labelNudges ?? []) {
    const t = labels.find((x) => sameTick(x.value, n.value));
    if (t) {
      t.dx = n.x;
      t.dy = n.y;
    }
  }
  const off = { labelDx: axis.labelOffsetMm?.x ?? 0, labelDy: axis.labelOffsetMm?.y ?? 0, titleDx: axis.titleOffsetMm?.x ?? 0, titleDy: axis.titleOffsetMm?.y ?? 0 };
  const movedByHand = axis.visible && (!!off.labelDx || !!off.labelDy || !!off.titleDx || !!off.titleDy || labels.some((t) => t.dx || t.dy));
  const rot = axis.labelRotation ?? 0;
  if (which === "x") {
    const line = cross ?? f.yMm + f.hMm;
    const labelPos = line + tickOut + labelGap;
    const maxW = labels.reduce((m, t) => Math.max(m, measureMarkupMm(t.text, axis.tickLabelStyle).width), 0);
    const labelExtent = labels.length ? (rot ? rotatedExtent(maxW, lh, rot).across : lh) : 0;
    const titleH = axis.showTitle && axis.title ? lineHeightMm(axis.titleStyle) * measureMarkupMm(axis.title, axis.titleStyle).lines : 0;
    const titlePos = labelPos + labelExtent + (titleH ? axis.titleGapMm : 0);
    const bottom = titlePos + titleH;
    const titleSpan = titleReach(axis, f.xMm + f.wMm / 2, titleH > 0);
    // label overhang left/right
    let overL = 0;
    let overR = 0;
    if (labels.length) {
      const first = labels[0];
      const last = labels[labels.length - 1];
      overL = Math.max(0, f.xMm - (first.r - measureMarkupMm(first.text, axis.tickLabelStyle).width / 2));
      overR = Math.max(0, last.r + measureMarkupMm(last.text, axis.tickLabelStyle).width / 2 - (f.xMm + f.wMm));
    }
    return {
      which,
      axis,
      scale,
      line,
      side: 1,
      tickOut,
      tickIn,
      labels,
      labelPos,
      labelExtent,
      titlePos,
      titleExtent: titleH,
      labelSpan: [f.xMm - overL, f.xMm + f.wMm + overR],
      ...off,
      minorLen,
      bbox: movedByHand
        ? movedAxisBBox(
            { x0: f.xMm, y0: f.yMm, x1: f.xMm + f.wMm, y1: f.yMm + f.hMm },
            labels.length ? { x0: f.xMm - overL, y0: labelPos, x1: f.xMm + f.wMm + overR, y1: labelPos + labelExtent } : null,
            titleH ? alongBox(f.xMm + f.wMm / 2, measureMarkupMm(axis.title, axis.titleStyle).width, titlePos, titlePos + titleH, true) : null,
            off,
            labels,
          )
        : { x0: Math.min(f.xMm - overL, titleSpan[0]), y0: f.yMm, x1: Math.max(f.xMm + f.wMm + overR, titleSpan[1]), y1: axis.visible ? Math.max(bottom, f.yMm + f.hMm) : f.yMm + f.hMm },
    };
  }
  const isLeft = which === "y";
  const side: 1 | -1 = isLeft ? -1 : 1;
  const line = cross ?? (isLeft ? f.xMm : f.xMm + f.wMm);
  const rawW = labels.reduce((m, t) => Math.max(m, measureMarkupMm(t.text, axis.tickLabelStyle).width), 0);
  const labelW = rot ? rotatedExtent(rawW, lh, rot).along : rawW;
  const labelPos = line + side * (tickOut + labelGap);
  const titleH = axis.showTitle && axis.title ? lineHeightMm(axis.titleStyle) * measureMarkupMm(axis.title, axis.titleStyle).lines : 0;
  const titlePos = labelPos + side * (labelW + (titleH ? axis.titleGapMm : 0));
  const outer = titlePos + side * titleH;
  const titleSpan = titleReach(axis, f.yMm + f.hMm / 2, titleH > 0);
  let overT = 0;
  let overB = 0;
  if (labels.length) {
    overT = Math.max(0, f.yMm - (Math.min(...labels.map((l) => l.r)) - lh / 2));
    overB = Math.max(0, Math.max(...labels.map((l) => l.r)) + lh / 2 - (f.yMm + f.hMm));
  }
  return {
    which,
    axis,
    scale,
    line,
    side,
    tickOut,
    tickIn,
    labels,
    labelPos,
    labelExtent: labelW,
    titlePos,
    titleExtent: titleH,
    labelSpan: [f.yMm - overT, f.yMm + f.hMm + overB],
    ...off,
    minorLen,
    bbox: movedByHand
      ? movedAxisBBox(
          { x0: isLeft ? f.xMm : f.xMm + f.wMm, y0: f.yMm, x1: isLeft ? f.xMm : f.xMm + f.wMm, y1: f.yMm + f.hMm },
          labels.length ? { x0: Math.min(labelPos, labelPos + side * labelW), y0: f.yMm - overT, x1: Math.max(labelPos, labelPos + side * labelW), y1: f.yMm + f.hMm + overB } : null,
          titleH ? alongBox(f.yMm + f.hMm / 2, measureMarkupMm(axis.title, axis.titleStyle).width, titlePos, titlePos + side * titleH, false) : null,
          off,
          labels,
        )
      : isLeft
        ? { x0: axis.visible ? Math.min(outer, f.xMm) : f.xMm, y0: Math.min(f.yMm - overT, titleSpan[0]), x1: f.xMm, y1: Math.max(f.yMm + f.hMm + overB, titleSpan[1]) }
        : { x0: f.xMm + f.wMm, y0: Math.min(f.yMm - overT, titleSpan[0]), x1: axis.visible ? Math.max(outer, f.xMm + f.wMm) : f.xMm + f.wMm, y1: Math.max(f.yMm + f.hMm + overB, titleSpan[1]) },
  };
}

/**
 * Roughly the box a tick label covers where it is drawn (canvas mm), for pressing on a label that was moved away
 * from the others. Follows how `AxisG` places labels: centered under an x tick, hanging from it when turned,
 * beside a y tick.
 */
export function tickLabelBox(ag: AxisGeom, t: TickLabel): BBox {
  const style = ag.axis.tickLabelStyle;
  const w = measureMarkupMm(t.text, style).width;
  const lh = lineHeightMm(style);
  const rot = ag.axis.labelRotation ?? 0;
  const a = (Math.abs(rot) * Math.PI) / 180;
  const ox = ag.labelDx + (t.dx ?? 0);
  const oy = ag.labelDy + (t.dy ?? 0);
  if (ag.which === "x") {
    const x = t.r + (t.shift ?? 0) + ox;
    const y = ag.labelPos + oy;
    if (rot) {
      const { across, along } = rotatedExtent(w, lh, rot);
      return rot > 0 ? { x0: x - along, y0: y, x1: x + lh / 2, y1: y + across } : { x0: x - lh / 2, y0: y, x1: x + along, y1: y + across };
    }
    const x0 = t.anchor === "start" ? x : t.anchor === "end" ? x - w : x - w / 2;
    return { x0, y0: y, x1: x0 + w, y1: y + lh };
  }
  const x = ag.labelPos + ox;
  const y = t.r + (t.shift ?? 0) * 2 + oy;
  const along = w * Math.cos(a) + (rot ? lh * Math.sin(a) : 0);
  const swing = w * Math.sin(a);
  // turned about its end at the tick: the far end swings up or down
  const up = rot && (ag.side < 0 ? rot > 0 : rot < 0) ? swing : 0;
  const down = rot && !up ? swing : 0;
  return { x0: ag.side < 0 ? x - along : x, y0: y - lh / 2 - up, x1: ag.side < 0 ? x : x + along, y1: y + lh / 2 + down };
}

/** Do two tick values name the same tick? (A label moved by hand is remembered by the value of its tick.) */
export function sameTick(a: number, b: number): boolean {
  // relative to the values themselves, so ticks of 10⁻¹⁰ are told apart
  return a === b || Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
}

/** A box `length` long centered at `center` along an axis, reaching from `a` to `b` across it. */
function alongBox(center: number, length: number, a: number, b: number, horizontal: boolean): BBox {
  const lo = center - length / 2;
  const hi = center + length / 2;
  return horizontal ? { x0: lo, y0: Math.min(a, b), x1: hi, y1: Math.max(a, b) } : { x0: Math.min(a, b), y0: lo, x1: Math.max(a, b), y1: hi };
}

/**
 * The box of an axis whose tick labels or title were moved by hand: its edge of the frame, the label block and
 * the title, each where it stands now. (An axis left alone keeps the box it always had.)
 */
function movedAxisBBox(edge: BBox, labelBox: BBox | null, titleBox: BBox | null, off: { labelDx: number; labelDy: number; titleDx: number; titleDy: number }, labels: TickLabel[]): BBox {
  const boxes = [edge];
  if (labelBox) {
    const dxs = labels.map((t) => t.dx ?? 0);
    const dys = labels.map((t) => t.dy ?? 0);
    boxes.push({
      x0: labelBox.x0 + off.labelDx + Math.min(0, ...dxs),
      y0: labelBox.y0 + off.labelDy + Math.min(0, ...dys),
      x1: labelBox.x1 + off.labelDx + Math.max(0, ...dxs),
      y1: labelBox.y1 + off.labelDy + Math.max(0, ...dys),
    });
  }
  if (titleBox) boxes.push({ x0: titleBox.x0 + off.titleDx, y0: titleBox.y0 + off.titleDy, x1: titleBox.x1 + off.titleDx, y1: titleBox.y1 + off.titleDy });
  return unionBBox(boxes);
}

/**
 * The next round step (1, 2, 5 × a power of ten) from `step` at which neighboring labels of height `labelMm` are
 * clear of each other on a bar drawn at `mmPerUnit`. No longer used by the layout, which never thins labels out
 * (the color scale takes `colorScaleAutoStep`); kept for callers outside it.
 */
export function colorScaleStep(step: number, mmPerUnit: number, labelMm: number): number {
  if (!(step > 0) || !(mmPerUnit > 0)) return step;
  let s = step;
  for (let i = 0; i < 12 && s * mmPerUnit < labelMm; i++) {
    const p = Math.pow(10, Math.floor(Math.log10(s) + 1e-9));
    const m = Math.round(s / p);
    s = Number(((m < 2 ? 2 : m < 5 ? 5 : 10) * p).toPrecision(12));
  }
  return s;
}

/**
 * The automatic tick step of a color scale `lengthMm` long: about one labelled tick per 8 mm (at most five, as on an
 * axis), and a finer step when fewer than two ticks would fall on the bar. Labels are never thinned out.
 */
export function colorScaleAutoStep(min: number, max: number, lengthMm: number): number {
  const span = Math.abs(max - min);
  if (!(span > 0) || !Number.isFinite(span)) return 1;
  const target = Math.min(5, Math.max(2, lengthMm / 8));
  let step = niceStep(span, target);
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const count = (s: number) => Math.floor(hi / s + 1e-9) - Math.ceil(lo / s - 1e-9) + 1;
  for (let i = 0; i < 8 && count(step) < 2; i++) {
    const p = Math.pow(10, Math.floor(Math.log10(step) + 1e-9));
    const m = Math.round(step / p);
    step = Number(((m >= 10 ? 5 : m >= 5 ? 2 : m >= 2 ? 1 : 0.5) * p).toPrecision(12));
  }
  return step;
}

/**
 * Decimals for the labels of color band boundaries: the fewest that print every boundary exactly, at most three
 * significant digits of the band width (0.137, 1.89, 3.65 …; 0, 2, 4 for round boundaries). On a log scale each
 * boundary gets three significant digits of its own.
 */
export function bandDecimals(bounds: number[], step: number, log: boolean): number[] {
  const exact = (v: number, d: number) => {
    const s = v * Math.pow(10, d);
    return Math.abs(s - Math.round(s)) <= 1e-6 * Math.max(1, Math.abs(s));
  };
  const capOf = (x: number) => Math.max(0, Math.min(10, 2 - Math.floor(Math.log10(Math.abs(x)) + 1e-9)));
  if (log) return bounds.map((v) => {
    const cap = v > 0 ? capOf(v) : 0;
    for (let d = 0; d < cap; d++) if (exact(v, d)) return d;
    return cap;
  });
  const cap = step > 0 ? capOf(step) : 0;
  let d = 0;
  while (d < cap && !bounds.every((v) => exact(v, d))) d++;
  return bounds.map(() => d);
}

/**
 * The legend of a layer. `excluded` names the plots that show excluded points: they never have an entry, also when
 * the legend lists every visible plot ("Show active plots").
 */
export function legendGeom(layer: Layer, legend: Legend, style: TextStyle, excluded?: ReadonlySet<string>): LegendGeom {
  const f = layer.frame;
  const plots = legendOrder(layer.plots).filter((p) => p.visible && (legend.showActive ? !excluded?.has(p.id) : p.showInLegend !== false) && !["heatmap", "contour", "surface3d", "box"].includes(p.type));
  const rowH = lineHeightMm(style) * 1.05;
  const pad = legend.paddingMm ?? 1;
  const columns = Math.max(1, Math.min(plots.length || 1, Math.round(legend.columns ?? 1)));
  const rows = Math.ceil(plots.length / columns);
  const textW = plots.reduce((m, p) => Math.max(m, measureMarkupMm(p.name, style).width), 0);
  const colW = legend.symbolWidthMm + 1.2 + textW;
  const colGap = 2;
  const entries = plots.map((p, i) => ({ plot: p, text: p.name, x: Math.floor(i / rows) * (colW + colGap), y: pad + (i % rows) * rowH }));
  const w = pad * 2 + columns * colW + (columns - 1) * colGap;
  const h = pad * 2 + rowH * rows;
  return { x: f.xMm + legend.xMm, y: f.yMm + legend.yMm, w, h, rowH, pad, entries };
}

/** The legend entry at a point of the canvas (mm): the one in the column and row the point falls in, else the nearest. */
export function legendEntryAt(lg: LegendGeom, xMm: number, yMm: number): LegendGeom["entries"][number] | undefined {
  if (!lg.entries.length) return undefined;
  const rx = xMm - lg.x - lg.pad;
  const ry = yMm - lg.y;
  const xs = [...new Set(lg.entries.map((e) => e.x))].sort((a, b) => a - b);
  const col = xs.filter((x) => x <= rx).pop() ?? xs[0];
  const inCol = lg.entries.filter((e) => e.x === col);
  return inCol.reduce((best, e) => (Math.abs(ry - (e.y + lg.rowH / 2)) < Math.abs(ry - (best.y + lg.rowH / 2)) ? e : best));
}

export function textItemBBox(text: { text: string; xMm: number; yMm: number; style: TextStyle; anchor: "start" | "middle" | "end"; rotation: number }): BBox {
  const m = measureMarkupMm(text.text, text.style);
  const h = lineHeightMm(text.style) * m.lines;
  const w = m.width;
  const x0 = text.anchor === "start" ? text.xMm : text.anchor === "middle" ? text.xMm - w / 2 : text.xMm - w;
  // the first line stands on the text's position, the others hang below it
  const lh = lineHeightMm(text.style);
  const box = { x0, y0: text.yMm - lh * 0.8, x1: x0 + w, y1: text.yMm + (h - lh) + lh * 0.25 };
  if (text.rotation % 360 === 0) return box;
  // the text turns about its anchor point (as MarkupText draws it): the box around the turned rectangle
  const a = (text.rotation * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [px, py] of [[box.x0, box.y0], [box.x1, box.y0], [box.x1, box.y1], [box.x0, box.y1]]) {
    const dx = px - text.xMm;
    const dy = py - text.yMm;
    xs.push(text.xMm + dx * cos - dy * sin);
    ys.push(text.yMm + dx * sin + dy * cos);
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

export function unionBBox(boxes: BBox[]): BBox {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const x of boxes) {
    b.x0 = Math.min(b.x0, x.x0);
    b.y0 = Math.min(b.y0, x.y0);
    b.x1 = Math.max(b.x1, x.x1);
    b.y1 = Math.max(b.y1, x.y1);
  }
  return Number.isFinite(b.x0) ? b : { x0: 0, y0: 0, x1: 10, y1: 10 };
}

const boxCache = new WeakMap<number[], Map<string, BoxStats | null>>();
function boxStats(values: number[], whisker: "iqr" | "minmax" | "sd"): BoxStats | null {
  let m = boxCache.get(values);
  if (m?.has(whisker)) return m.get(whisker)!;
  const r = computeBoxStats(values, whisker);
  if (!m) boxCache.set(values, (m = new Map()));
  m.set(whisker, r);
  return r;
}
function computeBoxStats(values: number[], whisker: "iqr" | "minmax" | "sd"): BoxStats | null {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const q = (p: number) => {
    const pos = (v.length - 1) * p;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return v[lo] + (v[hi] - v[lo]) * (pos - lo);
  };
  const q1 = q(0.25);
  const median = q(0.5);
  const q3 = q(0.75);
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = v.length > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length - 1)) : 0;
  let whiskerLo: number;
  let whiskerHi: number;
  let outliers: number[] = [];
  if (whisker === "minmax") {
    whiskerLo = v[0];
    whiskerHi = v[v.length - 1];
  } else if (whisker === "sd") {
    whiskerLo = Math.max(v[0], mean - sd);
    whiskerHi = Math.min(v[v.length - 1], mean + sd);
    outliers = v.filter((x) => x < whiskerLo || x > whiskerHi);
  } else {
    const iqr = q3 - q1;
    const loFence = q1 - 1.5 * iqr;
    const hiFence = q3 + 1.5 * iqr;
    const inside = v.filter((x) => x >= loFence && x <= hiFence);
    whiskerLo = inside.length ? inside[0] : q1;
    whiskerHi = inside.length ? inside[inside.length - 1] : q3;
    outliers = v.filter((x) => x < loFence || x > hiFence);
  }
  return { q1, median, q3, whiskerLo, whiskerHi, mean, outliers, values: v };
}

/** The plots of a layer that show excluded points (kept out of the legend). */
export function excludedPlotIds(project: Project, layer: Layer): Set<string> {
  return new Set(layer.plots.filter((p) => isExcludedPlot(project, p)).map((p) => p.id));
}

function categoryLabels(project: Project, barPlots: Plot[], boxPlots: Plot[]): string[] | undefined {
  if (boxPlots.length && !barPlots.length) return boxPlots.map((p) => p.name);
  if (!barPlots.length) return undefined;
  const first = barPlots[0];
  const sheet = project.sheets.find((s) => s.id === first.source.sheetId);
  const n = Math.max(...barPlots.map((p) => {
    const sh = project.sheets.find((s) => s.id === p.source.sheetId);
    return sh?.columns.find((c) => c.id === p.source.yColId)?.values.length ?? 0;
  }));
  const xc = sheet?.columns.find((c) => c.id === first.source.xColId);
  // the names come from data: drawn as typed, never read as markup (peak_height keeps its underscore)
  return Array.from({ length: n }, (_, i) => {
    const v = xc?.values[i];
    return v === null || v === undefined ? String(i + 1) : escapeMarkup(String(v));
  });
}

// Layout caches. A layer's layout depends only on the layer object and the project's sheets (plus text
// metrics, hence the font generation). Immer keeps untouched objects' identity, so during a drag only the
// moved layer is laid out again; every other layer, and every graph that did not change, is served from here.
const layerLayoutCache = new WeakMap<Layer, { sheets: Project["sheets"]; palette: string[]; gen: number; peers: Layer[]; ll: LayerLayout }>();
const graphLayoutCache = new WeakMap<Graph, { sheets: Project["sheets"]; palette: string[]; gen: number; layout: GraphLayout }>();
let layoutGen = 0;
onFontsChanged(() => layoutGen++);
/** Dev-only counters to verify that caching works (window.__layoutStats). */
export const layoutStats = { layerHits: 0, layerMisses: 0, graphHits: 0, graphMisses: 0 };

export function layoutLayer(project: Project, layer: Layer): LayerLayout {
  const gen = layoutGen + fontGeneration;
  const hit = layerLayoutCache.get(layer);
  const peers = linkPeers(project, layer);
  // the palette is read by bars colored per category: a new palette in Settings lays the layer out again
  if (hit && hit.sheets === project.sheets && hit.palette === project.defaults.colors && hit.gen === gen && hit.peers.length === peers.length && hit.peers.every((p, i) => p === peers[i])) {
    layoutStats.layerHits++;
    return hit.ll;
  }
  layoutStats.layerMisses++;
  const ll = computeLayerLayout(project, layer);
  layerLayoutCache.set(layer, { sheets: project.sheets, palette: project.defaults.colors, gen, peers, ll });
  return ll;
}

/** What the plots of a layer read, and what its axes make of it. */
function collectData(project: Project, layer: Layer) {
  const data = new Map<string, XYData>();
  const bins = new Map<string, Bin[]>();
  const matrices = new Map<string, MatrixData>();
  const colors = new Map<string, ColorMapper>();
  const boxes = new Map<string, BoxStats>();
  for (const p of layer.plots) {
    if (p.type === "heatmap" || p.type === "contour" || p.type === "surface3d") {
      const m = getMatrixData(project, p);
      if (m) {
        matrices.set(p.id, m);
        if (p.colormap) colors.set(p.id, makeColorMapper(p.colormap, m.zMin, m.zMax));
      }
      continue;
    }
    if (p.type === "function") {
      // sampled after the x range is known; an explicit range still counts toward the x extent
      const f = p.func;
      data.set(p.id, { x: f && f.from !== null && f.to !== null ? [f.from, f.to] : [], y: [] });
      continue;
    }
    if (p.type === "scatter3d") {
      const d3 = getScatter3dData(project, p);
      data.set(p.id, d3);
      const e = extent(d3.z);
      if (p.colormap && e) colors.set(p.id, makeColorMapper(p.colormap, e[0], e[1]));
      continue;
    }
    const d = getPlotData(project, p, p.type === "bar" || p.type === "box" ? { ignoreX: true } : undefined);
    data.set(p.id, d);
    if (p.colorBy?.colId && p.colormap && d.colorVals) {
      const e = extent(d.colorVals);
      if (e) colors.set(p.id, makeColorMapper(p.colormap, e[0], e[1]));
    }
    if (p.type === "histogram") bins.set(p.id, plotBins(project, p, layer.plots));
    if (p.type === "box") {
      const st = boxStats(d.y, p.box?.whisker ?? "iqr");
      if (st) boxes.set(p.id, st);
    }
  }
  const barPlots = layer.plots.filter((p) => p.visible && p.type === "bar");
  const boxPlots = layer.plots.filter((p) => p.visible && p.type === "box");
  const horizontalBars = !!(barPlots[0]?.bar?.horizontal ?? boxPlots[0]?.bar?.horizontal);
  const categories = categoryLabels(project, barPlots, boxPlots);
  // matrix plots fill the data area exactly (no "nice" padding) unless the range is set manually
  const matrixOnly = !(layer.view3d && layer.axes.z) && layer.plots.some((p) => p.visible && (p.type === "heatmap" || p.type === "contour")) && !layer.plots.some((p) => p.visible && !["heatmap", "contour"].includes(p.type));
  return { data, bins, matrices, colors, boxes, barPlots, horizontalBars, categories, matrixOnly };
}

type LayerData = ReturnType<typeof collectData>;

const NO_PEERS: Layer[] = [];
/** The other layers of the figure that have linked axes: a layer with one is laid out again when any of them changes. */
function linkPeers(project: Project, layer: Layer): Layer[] {
  if (!hasLinks(layer)) return NO_PEERS;
  return project.graphs.find((g) => g.layers.some((l) => l.id === layer.id))?.layers.filter((l) => l.id !== layer.id && hasLinks(l)) ?? NO_PEERS;
}

/** The data range of an axis; for a linked axis that of every panel it is shared with (`tight`: one of them holds only a map). */
function axisExtent(project: Project, layer: Layer, which: "x" | "y", ctx: LayerData): { ext: [number, number] | null; tight: boolean } {
  const positive = isLogScale(layer.axes[which].scale);
  let ext = plotAxisExtent(layer, which, ctx, positive);
  let tight = ctx.matrixOnly;
  const graph = layer.axes[which].linkId ? project.graphs.find((g) => g.layers.some((l) => l.id === layer.id)) : undefined;
  for (const peer of graph ? linkedLayers(graph, layer, which) : []) {
    const l = placeBrackets(peer);
    const c = collectData(project, l);
    if (which === "y") sampleFunctions(l, c.data, xScaleOf(project, l, c));
    const e = plotAxisExtent(l, which, c, positive);
    if (e) ext = ext ? [Math.min(ext[0], e[0]), Math.max(ext[1], e[1])] : e;
    tight ||= c.matrixOnly;
  }
  return { ext, tight };
}

const tightAxis = (a: Axis, e: { ext: [number, number] | null; tight: boolean }): Axis => (e.tight && a.auto && e.ext ? { ...a, auto: false, from: e.ext[0], to: e.ext[1] } : a);

function xScaleOf(project: Project, layer: Layer, ctx: LayerData): AxisScale {
  const f = layer.frame;
  const e = axisExtent(project, layer, "x", ctx);
  return buildScale(tightAxis(effectiveAxis(layer, "x"), e), [f.xMm, f.xMm + f.wMm], e.ext, ctx.categories && !ctx.horizontalBars ? ctx.categories : undefined);
}

/** Function plots are sampled over the final x range; their values then count towards the y range. */
function sampleFunctions(layer: Layer, data: Map<string, XYData>, xScale: AxisScale): void {
  for (const p of layer.plots) {
    if (p.type !== "function" || !p.func || !p.visible) continue;
    const from = p.func.from ?? Math.min(xScale.from, xScale.to);
    const to = p.func.to ?? Math.max(xScale.from, xScale.to);
    const s = sampleFunction(p.func, from, to, isLogScale(xScale.scale));
    data.set(p.id, { x: s.x, y: s.y });
  }
}

function computeLayerLayout(project: Project, stored: Layer): LayerLayout {
  // brackets that belong to two plots stand where those are now, and are left out while one of them is hidden
  const layer = placeBrackets(stored);
  const ctx = collectData(project, layer);
  const { data, bins, matrices, colors, boxes, barPlots, horizontalBars, categories } = ctx;
  const is3d = !!layer.view3d && !!layer.axes.z;

  const f = layer.frame;
  const xa = effectiveAxis(layer, "x");
  const ya = effectiveAxis(layer, "y");
  const xScale = xScaleOf(project, layer, ctx);
  sampleFunctions(layer, data, xScale);
  const yData = axisExtent(project, layer, "y", ctx);
  const yScale = buildScale(tightAxis(ya, yData), [f.yMm + f.hMm, f.yMm], yData.ext, categories && horizontalBars ? categories : undefined);
  // an axis may cross the other one at a value instead of sitting on the frame edge
  const crossX = xa.crossAt != null && Number.isFinite(xa.crossAt) ? yScale.map(xa.crossAt) : null;
  const crossY = ya.crossAt != null && Number.isFinite(ya.crossAt) ? xScale.map(ya.crossAt) : null;
  const x = axisGeom("x", layer, xScale, crossX);
  const y = axisGeom("y", layer, yScale, crossY);
  let y2: AxisGeom | undefined;
  if (layer.axes.y2 && !is3d) {
    const y2a = effectiveAxis(layer, "y2");
    const y2Scale = buildScale(y2a, [f.yMm + f.hMm, f.yMm], plotAxisExtent(layer, "y2", ctx, isLogScale(y2a.scale)));
    y2 = axisGeom("y2", layer, y2Scale);
  }

  // 3D: unit-cube scales and projector
  let projector: Projector | undefined;
  let zScale: AxisScale | undefined;
  if (is3d) {
    projector = makeProjector(layer.view3d!, f);
    const za = effectiveAxis(layer, "z");
    zScale = buildScale(za, [0, 1], plotAxisExtent(layer, "z", ctx, isLogScale(za.scale)));
  }

  const excluded = excludedPlotIds(project, layer);
  const legend = legendGeom(layer, layer.legend, layer.legend.style, excluded);

  // color scale: first colormapped plot
  let colorScale: ColorScaleGeom | undefined;
  const cs = layer.colorScale;
  const cmPlot = layer.plots.find((p) => p.visible && colors.has(p.id));
  if (cs && cs.visible && cmPlot) {
    const mapper = colors.get(cmPlot.id)!;
    const manualStep = cs.tickStep && cs.tickStep > 0 && !mapper.log ? cs.tickStep : null;
    // the color scale has ticks of its own: nothing of the x axis's custom ticks, breaks or step
    const csAxis: Axis = { ...xa, scale: mapper.log ? "log" : "linear", auto: false, reversed: false, from: mapper.min, to: mapper.max, majorMode: undefined, majorStep: manualStep, breaks: [], customTicks: undefined, customTicksMode: undefined, ...(cs.decimals != null ? { numberFormat: "fixed" as const, decimals: Math.max(0, Math.round(cs.decimals)) } : {}) };
    // automatic ticks: a step that suits the length of the bar, as on an axis (no hiding of labels that touch)
    if (!manualStep && !mapper.log && !mapper.discrete && mapper.max > mapper.min) csAxis.majorStep = colorScaleAutoStep(mapper.min, mapper.max, cs.lengthMm);
    const sc = buildScale(csAxis, [cs.lengthMm, 0], [mapper.min, mapper.max]);
    let specs: TickToFormat[] = sc.major.map((v) => ({ value: v, scale: csAxis.scale, step: sc.step }));
    if (mapper.discrete) {
      // label the band boundaries instead of nice ticks, with the decimals they need
      const n = mapper.discrete;
      const bound = (k: number) => (mapper.log ? Math.pow(10, Math.log10(mapper.min) + ((Math.log10(mapper.max) - Math.log10(mapper.min)) * k) / n) : mapper.min + ((mapper.max - mapper.min) * k) / n);
      const bounds = Array.from({ length: n + 1 }, (_, k) => bound(k));
      const step = (mapper.max - mapper.min) / n;
      const dec = bandDecimals(bounds, step, mapper.log);
      specs = bounds.map((v, k) => ({ value: v, scale: csAxis.scale, step, decimals: dec[k] }));
    }
    const texts = formatTickLabels(specs, csAxis);
    const ticks = specs.map((t, k) => ({ value: t.value, r: sc.map(t.value)!, text: texts[k] })).filter((t) => t.r !== null);
    colorScale = { x: f.xMm + cs.xMm, y: f.yMm + cs.yMm, w: cs.widthMm, h: cs.lengthMm, mapper, ticks, plotId: cmPlot.id };
  }

  const boxesB: BBox[] = [{ x0: f.xMm, y0: f.yMm, x1: f.xMm + f.wMm, y1: f.yMm + f.hMm }];
  if (is3d) boxesB.push({ x0: f.xMm - 10, y0: f.yMm - 3, x1: f.xMm + f.wMm + 10, y1: f.yMm + f.hMm + 10 });
  else {
    boxesB.push(x.bbox, y.bbox);
    if (y2) boxesB.push(y2.bbox);
  }
  if (layer.legend.visible && legend.entries.length) boxesB.push({ x0: legend.x, y0: legend.y, x1: legend.x + legend.w, y1: legend.y + legend.h });
  if (colorScale) {
    const labelW = colorScale.ticks.reduce((m, t) => Math.max(m, measureMarkupMm(t.text, cs!.style).width), 0);
    boxesB.push({ x0: colorScale.x, y0: colorScale.y - 1, x1: colorScale.x + colorScale.w + 1.5 + labelW + (cs!.title ? lineHeightMm(cs!.style) + 1 : 0), y1: colorScale.y + colorScale.h + 1 });
  }
  const toMmFn = (vx: number, vy: number) => ({ x: xScale.map(vx) ?? f.xMm, y: yScale.map(vy) ?? f.yMm + f.hMm });
  const toDataFn = (mx: number, my: number) => ({ x: xScale.invert(mx), y: yScale.invert(my) });
  const shapeMm = new Map<string, { x1: number; y1: number; x2: number; y2: number }>();
  const shapePointsMm = new Map<string, { x: number; y: number }[]>();
  // A reference line whose value the axis does not show now (zoomed past it, inside a break, 0 on a log axis) is not
  // drawn, like data outside the range; the stored shape stays and comes back with its value (`drawn` is then a copy).
  const offAxis = (sh: Shape) => !!sh.span && sh.coord === "data" && !onScale(sh.span === "h" ? yScale : xScale, sh.span === "h" ? sh.y1 : sh.x1);
  const drawn: Layer = layer.shapes?.some(offAxis) ? { ...layer, shapes: layer.shapes.filter((sh) => !offAxis(sh)) } : layer;
  for (const sh of drawn.shapes ?? []) {
    if (sh.points) {
      const pts = sh.points.map((p) => (sh.coord === "data" ? toMmFn(p.x, p.y) : { x: p.x, y: p.y }));
      shapePointsMm.set(sh.id, pts);
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      shapeMm.set(sh.id, { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) });
      continue;
    }
    if (sh.span && sh.coord === "data") {
      // a reference line runs across the whole data area at its one value
      if (sh.span === "h") {
        const y = yScale.map(sh.y1) ?? f.yMm + f.hMm;
        shapeMm.set(sh.id, { x1: f.xMm, y1: y, x2: f.xMm + f.wMm, y2: y });
      } else {
        const xv = xScale.map(sh.x1) ?? f.xMm;
        shapeMm.set(sh.id, { x1: xv, y1: f.yMm, x2: xv, y2: f.yMm + f.hMm });
      }
      continue;
    }
    if (sh.coord === "data") {
      const a = toMmFn(sh.x1, sh.y1);
      const b = toMmFn(sh.x2, sh.y2);
      shapeMm.set(sh.id, { x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    } else shapeMm.set(sh.id, { x1: sh.x1, y1: sh.y1, x2: sh.x2, y2: sh.y2 });
  }
  const textMm = new Map<string, { x: number; y: number }>();
  for (const t of layer.texts) {
    if (t.coord === "data") {
      const p = toMmFn(t.xMm, t.yMm);
      textMm.set(t.id, { x: p.x, y: p.y });
    } else textMm.set(t.id, { x: t.xMm, y: t.yMm });
  }
  for (const t of layer.texts) {
    const p = textMm.get(t.id)!;
    boxesB.push(textItemBBox({ ...t, xMm: p.x, yMm: p.y }));
  }
  for (const sh of drawn.shapes ?? []) {
    const m = shapeMm.get(sh.id)!;
    // a bracket's ticks and label reach beyond its two end points
    const pad = sh.kind === "bracket" ? Math.max(sh.headSizeMm, sh.label ? bracketLabelMm(sh) : 0) : sh.span && sh.label ? bracketLabelMm(sh) : 0;
    boxesB.push({ x0: Math.min(m.x1, m.x2) - pad, y0: Math.min(m.y1, m.y2) - pad, x1: Math.max(m.x1, m.x2) + pad, y1: Math.max(m.y1, m.y2) + pad });
  }
  return { layer: drawn, x, y, y2, data, bins, matrices, colors, boxes, categories, barPlots, horizontalBars, palette: project.defaults.colors, legend, excluded, colorScale, is3d, projector, zScale, shapeMm, shapePointsMm, textMm, toData: toDataFn, toMm: toMmFn, bbox: unionBBox(boxesB) };
}

/**
 * The x axis of a laid-out layer over another range, everything else as laid out (animation "follow" axes).
 * Axis breaks are dropped: a sliding window rarely contains them.
 */
export function xAxisOver(ll: LayerLayout, from: number, to: number): AxisGeom {
  const layer = ll.layer;
  const f = layer.frame;
  const xa = effectiveAxis(layer, "x");
  const scale = buildScale({ ...xa, auto: false, from, to, breaks: [] }, [f.xMm, f.xMm + f.wMm], [from, to], ll.x.scale.categories);
  const crossX = xa.crossAt != null && Number.isFinite(xa.crossAt) ? ll.y.scale.map(xa.crossAt) : null;
  return axisGeom("x", layer, scale, crossX);
}

export const CANVAS_MARGIN_MM = 2;

export function layoutGraph(project: Project, graph: Graph): GraphLayout {
  const gen = layoutGen + fontGeneration;
  const hit = graphLayoutCache.get(graph);
  if (hit && hit.sheets === project.sheets && hit.palette === project.defaults.colors && hit.gen === gen) {
    layoutStats.graphHits++;
    return hit.layout;
  }
  layoutStats.graphMisses++;
  const layout = computeGraphLayout(project, graph);
  graphLayoutCache.set(graph, { sheets: project.sheets, palette: project.defaults.colors, gen, layout });
  return layout;
}

function computeGraphLayout(project: Project, graph: Graph): GraphLayout {
  // hidden layers are left out here, so nothing downstream (drawing, clicking, export, animation) meets them
  const layers = shownLayers(graph).map((l) => layoutLayer(project, l));
  const content = unionBBox(layers.map((l) => l.bbox));
  const widthMm = graph.canvas.widthMm;
  // an automatic height follows what stands on the page: layers parked beside it (drafts, supporting data) do not stretch it
  const beside = (b: BBox) => b.x1 <= 0 || b.x0 >= widthMm;
  const onPage = layers.filter((l) => !beside(l.bbox));
  const bottom = onPage.length ? unionBBox(onPage.map((l) => l.bbox)).y1 : 0;
  const heightMm = graph.canvas.autoHeight ? Math.max(20, Math.ceil((bottom + CANVAS_MARGIN_MM) * 2) / 2) : graph.canvas.heightMm;
  return { graph, layers, widthMm, heightMm, content };
}

/**
 * The layout without what lies wholly outside the canvas (the page): layers with nothing on the page, and single
 * labels, shapes, legends and color scales of the remaining layers. Objects outside the page are kept in the
 * project and shown on screen, but never exported. `left` counts what was taken out.
 */
export function pageContent(layout: GraphLayout): { layout: GraphLayout; left: number } {
  const { widthMm: W, heightMm: H } = layout;
  const out = (b: BBox) => b.x1 <= 0 || b.y1 <= 0 || b.x0 >= W || b.y0 >= H;
  let left = 0;
  const layers: LayerLayout[] = [];
  for (const ll of layout.layers) {
    if (out(ll.bbox)) {
      left++;
      continue;
    }
    const l = ll.layer;
    const texts = l.texts.filter((t) => {
      const p = ll.textMm.get(t.id);
      return !p || !out(textItemBBox({ ...t, xMm: p.x, yMm: p.y }));
    });
    const shapes = (l.shapes ?? []).filter((sh) => {
      const m = ll.shapeMm.get(sh.id);
      return !m || !out({ x0: Math.min(m.x1, m.x2), y0: Math.min(m.y1, m.y2), x1: Math.max(m.x1, m.x2), y1: Math.max(m.y1, m.y2) });
    });
    const lg = ll.legend;
    const legendOut = l.legend.visible && lg.entries.length > 0 && out({ x0: lg.x, y0: lg.y, x1: lg.x + lg.w, y1: lg.y + lg.h });
    const cs = ll.colorScale;
    // the bar and, to its right, its labels and title: generous, so a bar is only dropped when it is clearly off the page
    const csOut = !!cs && out({ x0: cs.x, y0: cs.y - 1, x1: cs.x + cs.w + 25, y1: cs.y + cs.h + 1 });
    const gone = l.texts.length - texts.length + ((l.shapes?.length ?? 0) - shapes.length) + (legendOut ? 1 : 0) + (csOut ? 1 : 0);
    if (!gone) {
      layers.push(ll);
      continue;
    }
    left += gone;
    layers.push({ ...ll, layer: { ...l, texts, shapes: l.shapes ? shapes : l.shapes, legend: legendOut ? { ...l.legend, visible: false } : l.legend }, colorScale: csOut ? undefined : cs });
  }
  return left ? { layout: { ...layout, layers }, left } : { layout, left: 0 };
}

/** Marker radius in mm for a plot. */
export function markerRadiusMm(p: Plot): number {
  return ptToMm(p.marker.sizePt) / 2;
}

export function plainTitle(axis: Axis): string {
  return markupToPlain(axis.title);
}

export { measureTextMm };
