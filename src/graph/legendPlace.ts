// Where the legend of a newly made layer goes. Used once, when the first plots of a layer are created: afterwards
// the legend stays where it is until the user drags it (rule: the app never moves figure content by itself).

import type { Layer, Project } from "../model/types";
import { CANVAS_MARGIN_MM, layoutLayer } from "./layout";
import { measureMarkupMm } from "./textMarkup";

export interface LegendSpot {
  /** legend position relative to the frame, mm */
  xMm: number;
  yMm: number;
  /** set when the legend stands beside the frame and the page must be this wide to hold it */
  canvasWidthMm?: number;
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const inside = (r: Rect, x: number, y: number) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;

/** Does the segment a–b pass through the rectangle? (Liang–Barsky) */
function crosses(r: Rect, ax: number, ay: number, bx: number, by: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const edges: [number, number][] = [
    [-dx, ax - r.x0],
    [dx, r.x1 - ax],
    [-dy, ay - r.y0],
    [dy, r.y1 - ay],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
  }
  return true;
}

const half = (v: number) => Math.round(v * 2) / 2;

/** The widest data area the app makes by itself so that names fit under a category axis; past it the names are turned. */
const MAX_NAMES_FRAME_MM = 120;

/**
 * Room for the names under the category axis of a layer whose first boxes or bars were just made: the width its
 * data area needs for the names to stand side by side, or, when that would be too wide, an angle for them. null
 * when they fit already. Applied once, at creation; afterwards the layout never changes for the labels' sake.
 */
export function roomForCategoryNames(project: Project, layer: Layer): { wMm: number } | { angle: number } | null {
  if (layer.view3d) return null;
  const ll = layoutLayer(project, layer);
  const names = ll.horizontalBars ? undefined : ll.categories;
  if (!names || names.length < 2) return null;
  let widest = 0;
  for (const n of names) widest = Math.max(widest, measureMarkupMm(n, layer.axes.x.tickLabelStyle).width);
  const need = Math.ceil((widest + 1.5) * names.length);
  if (need <= layer.frame.wMm) return null;
  return need <= MAX_NAMES_FRAME_MM ? { wMm: need } : { angle: 45 };
}

/** Apply `roomForCategoryNames` to a layer (a draft, or a throw-away copy); returns the page width the wider layer needs, if any. */
export function makeRoomForNames(layer: Layer, room: { wMm: number } | { angle: number }): number | null {
  if ("angle" in room) {
    layer.axes.x.labelRotation = room.angle;
    return null;
  }
  const grow = room.wMm - layer.frame.wMm;
  // a legend or color scale beside the frame stays beside it
  if (layer.legend.xMm >= layer.frame.wMm) layer.legend.xMm += grow;
  if (layer.colorScale && layer.colorScale.xMm >= layer.frame.wMm) layer.colorScale.xMm += grow;
  layer.frame.wMm = room.wMm;
  return Math.ceil((layer.frame.xMm + room.wMm + 5) * 2) / 2;
}

/** The value axis of a first box plot: "Value", with the units when every column has the same. */
export function valueTitle(units: string[]): string {
  const u = units[0]?.trim() ?? "";
  return u && units.every((x) => x.trim() === u) ? `Value (${u})` : "Value";
}

/**
 * The place for the legend of a layer whose first plots were just made: the corner of the frame that holds no data
 * (top right first, then top left, bottom right, bottom left); when every corner holds data, beside the frame on
 * the right, with the page width that takes. null when the layer has no legend entries or is not a flat x–y layer.
 */
export function legendSpotAtCreation(project: Project, layer: Layer, canvasWidthMm: number): LegendSpot | null {
  if (!layer.legend.visible || layer.view3d) return null;
  if (layer.plots.some((p) => p.type === "box" || p.type === "heatmap" || p.type === "contour" || p.type === "surface3d" || p.type === "scatter3d")) return null;
  const ll = layoutLayer(project, layer);
  const { w, h } = ll.legend;
  if (!ll.legend.entries.length) return null;
  const f = layer.frame;

  // what is drawn, in canvas mm: points, the segments between them, histogram bars
  const pts: { x: Float64Array; y: Float64Array; line: boolean }[] = [];
  const bars: Rect[] = [];
  // bars: from the base line to the end of the error bar; stacked ones up to the top of the stack
  const stacks = new Map<number, [number, number]>();
  ll.barPlots.forEach((p, k) => {
    const d = ll.data.get(p.id);
    const shared = ll.barPlots[0].bar;
    if (!d || !shared) return;
    const cat = ll.horizontalBars ? ll.y.scale : ll.x.scale;
    const val = ll.horizontalBars ? ll.x.scale : p.yAxis === "y2" && ll.y2 ? ll.y2.scale : ll.y.scale;
    const zero = val.map(0) ?? val.map(Math.min(val.from, val.to));
    const wide = shared.stacked ? shared.width : shared.width / ll.barPlots.length;
    d.x.forEach((c, i) => {
      const v = d.y[i];
      const e = p.errorBars.show && d.yErr ? d.yErr[i] : 0;
      const sum = stacks.get(c) ?? [0, 0];
      const base = shared.stacked ? sum[v < 0 ? 1 : 0] : 0;
      if (shared.stacked) stacks.set(c, v < 0 ? [sum[0], sum[1] + v] : [sum[0] + v, sum[1]]);
      const left = c - shared.width / 2 + (shared.stacked ? 0 : k * wide);
      const a = cat.map(left);
      const b = cat.map(left + wide);
      const ends = [zero, val.map(base + v - e), val.map(base + v + e)].filter((r): r is number => r !== null);
      if (a === null || b === null || !ends.length) return;
      const [c0, c1, v0, v1] = [Math.min(a, b), Math.max(a, b), Math.min(...ends), Math.max(...ends)];
      bars.push(ll.horizontalBars ? { x0: v0, x1: v1, y0: c0, y1: c1 } : { x0: c0, x1: c1, y0: v0, y1: v1 });
    });
  });
  for (const p of layer.plots) {
    if (!p.visible || p.type === "bar") continue;
    // a plot on the right axis is drawn against that axis's scale
    const onRight = p.yAxis === "y2" && !!ll.y2;
    const bins = ll.bins.get(p.id);
    if (p.type === "histogram" && bins) {
      for (const b of bins) {
        const a = ll.toMm(b.x0, b.value);
        const c = ll.toMm(b.x1, 0);
        bars.push({ x0: Math.min(a.x, c.x), x1: Math.max(a.x, c.x), y0: Math.min(a.y, c.y), y1: Math.min(Math.max(a.y, c.y), f.yMm + f.hMm) });
      }
      continue;
    }
    const d = ll.data.get(p.id);
    if (!d || !d.x.length) continue;
    const n = d.x.length;
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const m = ll.toMm(d.x[i], d.y[i]);
      x[i] = m.x;
      y[i] = onRight ? (ll.y2!.scale.map(d.y[i]) ?? NaN) : m.y;
    }
    pts.push({ x, y, line: p.showLine });
  }

  const pad = 0.8;
  const hits = (r0: Rect): number => {
    const r = { x0: r0.x0 - pad, y0: r0.y0 - pad, x1: r0.x1 + pad, y1: r0.y1 + pad };
    let n = 0;
    for (const b of bars) if (b.x0 < r.x1 && b.x1 > r.x0 && b.y0 < r.y1 && b.y1 > r.y0) n++;
    for (const s of pts) {
      for (let i = 0; i < s.x.length; i++) {
        if (!Number.isFinite(s.x[i]) || !Number.isFinite(s.y[i])) continue;
        if (inside(r, s.x[i], s.y[i])) n++;
        else if (s.line && i > 0 && Number.isFinite(s.x[i - 1]) && Number.isFinite(s.y[i - 1]) && crosses(r, s.x[i - 1], s.y[i - 1], s.x[i], s.y[i])) n++;
      }
    }
    return n;
  };

  const inset = 1.5;
  if (w + 2 * inset <= f.wMm && h + 2 * inset <= f.hMm) {
    const left = inset;
    const right = f.wMm - w - inset;
    const top = inset;
    const bottom = f.hMm - h - inset;
    const corners: [number, number][] = [
      [right, top],
      [left, top],
      [right, bottom],
      [left, bottom],
    ];
    for (const [x, y] of corners) {
      if (hits({ x0: f.xMm + x, y0: f.yMm + y, x1: f.xMm + x + w, y1: f.yMm + y + h }) === 0) return { xMm: half(x), yMm: half(y) };
    }
  }
  // beside the frame: past the numbers and the title of a right Y axis, when there is one
  const xMm = half(Math.max(f.wMm, ll.y2 ? ll.y2.bbox.x1 - f.xMm : 0) + 2);
  const need = Math.ceil((f.xMm + xMm + w + CANVAS_MARGIN_MM) * 2) / 2;
  return { xMm, yMm: 0, ...(need > canvasWidthMm ? { canvasWidthMm: need } : {}) };
}
