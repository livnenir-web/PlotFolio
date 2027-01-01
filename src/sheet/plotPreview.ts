// A throw-away graph of the columns chosen in the Plot Columns dialog, for its preview. It is built the way the
// store builds the real one (store.plotColumns / addPlot) but never enters the project.

import { defaultColorScale, make3D, newAxis, newGraph, newPlot } from "../model/defaults";
import { axisTitleFor, columnPlotName, titleOfColumns } from "../model/store";
import { escapeMarkup } from "../model/markupEscape";
import type { Graph, PlotSource, Project, Sheet } from "../model/types";
import { defaultMatrixSource } from "../graph/matrix";
import { comparableHistograms, startBinCount } from "../graph/data";
import type { PlotKind } from "../graph/plotKinds";
import { isDateColumn } from "../model/dates";
import { isTextColumn, sharedAxisTitle, textAxisTicks, xErrorColumnOf, yErrorColumnOf } from "../model/plotSetup";
import { legendSpotAtCreation, makeRoomForNames, roomForCategoryNames, valueTitle } from "../graph/legendPlace";
import type { Column } from "../model/types";

export interface PlotChoice {
  kind: PlotKind;
  yIds: string[];
  xId: string | null;
  zId: string | null;
  matrixMode: "block" | "xyz";
  /** the error column chosen for a Y column (null or "" = none) */
  yErr?: Record<string, string | null>;
  /** set by a split (see model/splitBy.ts): the X column and the name of each plot, and the axis titles */
  xOf?: Record<string, string | null>;
  names?: Record<string, string>;
  titles?: { x?: string; y?: string };
  /** Y columns drawn against a right Y axis */
  rightAxis?: string[];
  /** a date column as X is placed row by row (as text) instead of on a date axis */
  xByRow?: boolean;
}

export function previewGraph(project: Project, sheet: Sheet, c: PlotChoice): Graph | null {
  const d = project.defaults;
  const type = c.kind.type;
  const g = newGraph(d, "Preview");
  const l = g.layers[0];
  const col = (id: string | null) => (id ? sheet.columns.find((x) => x.id === id) : undefined);
  const title = (id: string | null) => {
    const x = col(id);
    return x ? axisTitleFor(x, sheet.columns.indexOf(x)) : "";
  };
  const isMatrix = type === "heatmap" || type === "contour" || type === "surface3d";
  const noXy = type === "histogram" || type === "box";
  const ys = isMatrix && c.matrixMode === "block" ? [c.yIds[0] ?? ""] : isMatrix || type === "scatter3d" ? c.yIds.slice(0, 1) : c.yIds;
  if (!isMatrix && !ys.length) return null;
  if ((type === "scatter3d" || (isMatrix && c.matrixMode === "xyz")) && (!c.zId || !ys.length)) return null;
  const xy = type === "scatter" || type === "line" || type === "lineScatter";
  const xc = col(c.xId);
  const dateX = xy && !!xc && isDateColumn(xc) && !c.xByRow;
  const textX = xy && !!xc && isTextColumn(xc) && !dateX;
  const right = new Set(xy ? (c.rightAxis ?? []).filter((id) => ys.includes(id)) : []);
  if (right.size === ys.length) right.clear();
  if (right.size) l.axes.y2 = newAxis(d, "y2", titleOfColumns(sheet, sheet.columns.filter((x) => right.has(x.id))) ?? "");
  for (const yId of ys) {
    const yc = col(yId);
    const src: PlotSource = { sheetId: sheet.id, xColId: noXy || textX ? null : c.xOf && yId in c.xOf ? c.xOf[yId] : c.xId, yColId: yId, zColId: c.zId };
    if (isMatrix) src.matrix = { ...defaultMatrixSource(sheet), mode: c.matrixMode, zColId: c.zId };
    else if (xy || type === "bar") {
      const e = c.yErr && yId in c.yErr ? c.yErr[yId] || null : yc ? yErrorColumnOf(sheet, sheet.columns.indexOf(yc)) : null;
      if (e) src.yErrColId = e;
      const xe = xy && !textX ? xErrorColumnOf(sheet, c.xId) : null;
      if (xe) src.xErrColId = xe;
    }
    const plot = newPlot(d, l, src, c.names?.[yId] ?? (yc ? columnPlotName(yc, sheet.columns.indexOf(yc)) : escapeMarkup(sheet.name)), type);
    if (plot.histogram) plot.histogram.binCount = startBinCount(yc?.values ?? []);
    c.kind.apply?.(plot);
    if (right.has(yId)) plot.yAxis = "y2";
    if (plot.colormap && !l.colorScale) l.colorScale = defaultColorScale(d, l.frame);
    l.plots.push(plot);
    l.nextColorIndex++;
  }
  if (type === "histogram") comparableHistograms(l.plots, ys.map((id) => col(id)?.values ?? []));
  const first = l.plots[0];
  if (type === "surface3d" || type === "scatter3d") {
    make3D(d, l);
    l.frame.hMm = Math.max(l.frame.hMm, l.frame.wMm);
    const named = type === "scatter3d" || c.matrixMode === "xyz";
    l.axes.x.title = (named && title(c.xId)) || (type === "surface3d" ? "X" : "");
    l.axes.y.title = named ? title(ys[0]) : "Y";
    l.axes.z!.title = named ? title(c.zId) : "Z";
  } else if (isMatrix) {
    const named = c.matrixMode === "xyz";
    l.axes.x.title = (named && title(c.xId)) || "X";
    l.axes.y.title = named ? title(ys[0]) : "Y";
    if (named && l.colorScale) l.colorScale.title = title(c.zId);
  } else if (type === "box") {
    l.axes.x.title = "";
    l.axes.y.title = valueTitle(ys.map((id) => col(id)?.units ?? ""));
  } else if (type === "histogram") {
    l.axes.x.title = ys.length > 1 ? "Value" : title(ys[0]);
    l.axes.y.title = first.histogram?.display === "cdf" ? "Cumulative fraction" : "Count";
    if (first.histogram?.display === "cdf") Object.assign(l.legend, { xMm: Math.round(l.frame.wMm * 0.5), yMm: Math.round((l.frame.hMm - 2.5 - 3.4 * ys.length) * 2) / 2 });
  } else {
    l.axes.x.title = title(c.xId);
    const leftIds = ys.filter((id) => !right.has(id));
    l.axes.y.title = (xy || type === "bar" ? sharedAxisTitle(leftIds.map((id) => col(id)).filter((x): x is Column => !!x)) : null) ?? (type === "bar" && ys.length > 1 ? "Value" : title(leftIds[0] ?? ys[0]));
    if (dateX) l.axes.x.numberFormat = "date";
    if (textX && xc) {
      l.axes.x.customTicks = textAxisTicks(xc, l.frame.wMm, l.axes.x.tickLabelStyle.sizePt);
      l.axes.x.customTicksMode = "replace";
    }
  }
  if (!(type === "surface3d" || type === "scatter3d" || isMatrix)) {
    if (c.titles?.x !== undefined) l.axes.x.title = c.titles.x;
    if (c.titles?.y !== undefined) l.axes.y.title = c.titles.y;
  }
  let placed = l;
  if (type === "box" || type === "bar") {
    const room = roomForCategoryNames(project, l);
    if (room) {
      // a new layer object: the layout made to measure the names is cached on the old one
      placed = structuredClone(l);
      const page = makeRoomForNames(placed, room);
      g.layers[0] = placed;
      if (page && page > g.canvas.widthMm) g.canvas.widthMm = page;
    }
  }
  if (first?.histogram?.display !== "cdf") {
    const spot = legendSpotAtCreation(project, placed, g.canvas.widthMm);
    if (spot) {
      // a new layer object: the layout of the old one (made to find the spot) is cached on its identity
      g.layers[0] = { ...placed, legend: { ...placed.legend, xMm: spot.xMm, yMm: spot.yMm } };
      if (spot.canvasWidthMm) g.canvas.widthMm = spot.canvasWidthMm;
    }
  }
  return g;
}

/** Above this many rows the dialog's preview is drawn from a sample of the rows, and Line is offered first. */
export const PREVIEW_ROWS = 4000;
export const LONG_RECORDING_ROWS = 5000;

/** The longest column of a sheet. */
export const sheetRows = (sheet: Sheet): number => sheet.columns.reduce((m, c) => Math.max(m, c.values.length), 0);

/**
 * The sheet to draw a preview from: a long sheet is sampled evenly (every k-th row, the last one kept), so a
 * 200 000-row recording does not put 200 000 symbols into a picture 300 px wide. Only for the preview: the figure
 * that Plot makes reads every row. Returns the given project and sheet when the sheet is short.
 */
export function previewSample(project: Project, sheet: Sheet): { project: Project; sheet: Sheet } {
  const n = sheetRows(sheet);
  if (n <= PREVIEW_ROWS) return { project, sheet };
  const k = Math.ceil(n / (PREVIEW_ROWS / 2));
  const pick = <T,>(v: T[]): T[] => {
    const out: T[] = [];
    for (let i = 0; i < v.length; i += k) out.push(v[i]);
    if (v.length && (v.length - 1) % k !== 0) out.push(v[v.length - 1]);
    return out;
  };
  const thin: Sheet = { ...sheet, columns: sheet.columns.map((c) => ({ ...c, values: pick(c.values) })) };
  return { project: { ...project, sheets: project.sheets.map((s) => (s.id === sheet.id ? thin : s)) }, sheet: thin };
}
