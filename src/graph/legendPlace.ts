// Where the legend of a newly made layer goes. Used once, when the first plots of a layer are created: afterwards
// the legend stays where it is until the user drags it (rule: the app never moves figure content by itself).

import type { Layer, Project } from "../model/types";
import { CANVAS_MARGIN_MM, layoutLayer } from "./layout";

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

/**
 * The place for the legend of a layer whose first plots were just made: the corner of the frame that holds no data
 * (top right first, then top left, bottom right, bottom left); when every corner holds data, beside the frame on
 * the right, with the page width that takes. null when the layer has no legend entries or is not a flat x–y layer.
 */
export function legendSpotAtCreation(project: Project, layer: Layer, canvasWidthMm: number): LegendSpot | null {
  if (!layer.legend.visible || layer.view3d) return null;
  if (layer.plots.some((p) => p.type === "bar" || p.type === "box" || p.type === "heatmap" || p.type === "contour" || p.type === "surface3d" || p.type === "scatter3d")) return null;
  const ll = layoutLayer(project, layer);
  const { w, h } = ll.legend;
  if (!ll.legend.entries.length) return null;
  const f = layer.frame;

  // what is drawn, in canvas mm: points, the segments between them, histogram bars
  const pts: { x: Float64Array; y: Float64Array; line: boolean }[] = [];
  const bars: Rect[] = [];
  for (const p of layer.plots) {
    if (!p.visible || p.yAxis === "y2") continue;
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
      y[i] = m.y;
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
  const xMm = f.wMm + 2;
  const need = Math.ceil((f.xMm + xMm + w + CANVAS_MARGIN_MM) * 2) / 2;
  return { xMm, yMm: 0, ...(need > canvasWidthMm ? { canvasWidthMm: need } : {}) };
}
