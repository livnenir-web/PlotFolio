// "Journal width" in the canvas inspector: set the page to a column width and let the figure fill it. The data
// areas (layer frames) stretch; what stands around them keeps its size: tick labels, titles, legends, the gaps
// between panels, and every font and line width, which are in points. Pure functions on a graph draft.

import type { Graph, Layer, Project } from "../model/types";
import { shownLayers } from "../model/figure";
import { CANVAS_MARGIN_MM, layoutGraph, layoutLayer, pageContent, type BBox } from "./layout";

/** The usual widths of a figure in a journal, in mm: one column, one and a half, two columns. */
export const JOURNAL_WIDTHS_MM: [number, number, number] = [85, 120, 175];
export const JOURNAL_WIDTH_LABELS = ["1 column", "1.5", "2 columns"] as const;
const MIN_FRAME_MM = 5;

/** The box of what stands on the page: objects parked wholly beside it (a fit's results label, drafts) do not count. */
export function pageBox(project: Project, graph: Graph): BBox | null {
  const layout = layoutGraph(project, graph);
  const on = pageContent(layout).layout.layers;
  if (!on.length) return null;
  let b: BBox | null = null;
  for (const ll of on) {
    // a layer that lost an object to pageContent is a copy: measure it without that object
    const box = layout.layers.includes(ll) ? ll.bbox : layoutLayer(project, ll.layer).bbox;
    b = b ? { x0: Math.min(b.x0, box.x0), y0: Math.min(b.y0, box.y0), x1: Math.max(b.x1, box.x1), y1: Math.max(b.y1, box.y1) } : { ...box };
  }
  return b;
}

type Span = [number, number];

/** The stretches of an axis covered by frames, merged, in order. */
function covered(spans: Span[]): Span[] {
  const s = spans.map((x) => [...x] as Span).sort((a, b) => a[0] - b[0]);
  const out: Span[] = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]);
    else out.push(x);
  }
  return out;
}

/** A map of one canvas axis that stretches the covered spans by `k` and keeps every gap as long as it was. */
function stretcher(spans: Span[], k: number): (v: number) => number {
  const c = covered(spans);
  return (v) => {
    let out = v;
    for (const [a, b] of c) {
      if (v <= a) break;
      out += (Math.min(v, b) - a) * (k - 1);
    }
    return out;
  };
}

/** Where a point given from a frame's left / top edge goes when the frame gets a new size: inside it in proportion, past it at the same distance. */
function along(rel: number, oldSize: number, newSize: number): number {
  if (rel <= 0) return rel;
  if (rel >= oldSize) return rel + (newSize - oldSize);
  return oldSize > 0 ? (rel * newSize) / oldSize : rel;
}

function stretchLayers(graph: Graph, fx: (v: number) => number, fy: (v: number) => number): void {
  for (const l of graph.layers as Layer[]) {
    const f = l.frame;
    const old = { ...f };
    const x1 = fx(old.xMm + old.wMm);
    const y1 = fy(old.yMm + old.hMm);
    f.xMm = round(fx(old.xMm));
    f.yMm = round(fy(old.yMm));
    f.wMm = Math.max(MIN_FRAME_MM, round(x1 - fx(old.xMm)));
    f.hMm = Math.max(MIN_FRAME_MM, round(y1 - fy(old.yMm)));
    // legend and color scale are placed from the frame's corner
    const untouched = !!l.legend.auto && l.legend.auto.xMm === l.legend.xMm && l.legend.auto.yMm === l.legend.yMm;
    l.legend.xMm = round(along(l.legend.xMm, old.wMm, f.wMm));
    l.legend.yMm = round(along(l.legend.yMm, old.hMm, f.hMm));
    // a legend the user never moved stays "where the app put it", so later plots may still place it again
    if (untouched) l.legend.auto = { xMm: l.legend.xMm, yMm: l.legend.yMm };
    if (l.colorScale) {
      l.colorScale.xMm = round(along(l.colorScale.xMm, old.wMm, f.wMm));
      l.colorScale.yMm = round(along(l.colorScale.yMm, old.hMm, f.hMm));
    }
    // labels and shapes on the canvas keep their place relative to the frame; those tied to the axes follow by themselves
    const px = (v: number) => round(f.xMm + along(v - old.xMm, old.wMm, f.wMm));
    const py = (v: number) => round(f.yMm + along(v - old.yMm, old.hMm, f.hMm));
    for (const t of l.texts) {
      if (t.coord === "data") continue;
      t.xMm = px(t.xMm);
      t.yMm = py(t.yMm);
    }
    for (const s of l.shapes ?? []) {
      if (s.coord === "data") continue;
      s.x1 = px(s.x1);
      s.x2 = px(s.x2);
      s.y1 = py(s.y1);
      s.y2 = py(s.y2);
      if (s.points) for (const p of s.points) Object.assign(p, { x: px(p.x), y: py(p.y) });
    }
  }
}

const round = (v: number) => Math.round(v * 100) / 100;

/**
 * The graph with the page set to `widthMm` and the data areas stretched so the figure fills it: the left margin
 * stays, the right one becomes the usual page margin. With `keepShape` the data areas keep their proportions (the
 * figure grows taller too); otherwise heights stay. Returns a new graph; the given one is not changed. The labels
 * of a wider axis differ from those of a narrow one, so the fit is measured again and corrected.
 */
export function fitToPageWidth(project: Project, graph: Graph, widthMm: number, keepShape: boolean): Graph {
  const onPage = new Set(graph.layers.filter((l) => l.frame.xMm < graph.canvas.widthMm && l.frame.xMm + l.frame.wMm > 0).map((l) => l.id));
  let g: Graph = structuredClone(graph);
  g.canvas.widthMm = widthMm;
  for (let pass = 0; pass < 3; pass++) {
    // a fresh object each time: layouts are cached on the graph's identity
    g = structuredClone(g);
    const frames = shownLayers(g)
      .filter((l) => onPage.has(l.id))
      .map((l) => l.frame);
    // the first time against the old page: what stood beside it (a results label, a draft) is not part of the figure
    const box = pageBox(project, pass === 0 ? { ...g, canvas: { ...g.canvas, widthMm: graph.canvas.widthMm } } : g);
    if (!box || !frames.length) break;
    const spans: Span[] = frames.map((f) => [f.xMm, f.xMm + f.wMm]);
    const cov = covered(spans).reduce((s, [a, b]) => s + (b - a), 0);
    const left = Math.max(CANVAS_MARGIN_MM, Math.min(box.x0, widthMm / 4));
    const grow = widthMm - CANVAS_MARGIN_MM - box.x1 + (left - box.x0);
    if (Math.abs(grow) < 0.05 || cov <= 0) break;
    const narrowest = Math.min(...frames.map((f) => f.wMm));
    const k = Math.max(MIN_FRAME_MM / narrowest, (cov + grow) / cov);
    const sx = stretcher(spans, k);
    const fx = (v: number) => sx(v) + (left - box.x0);
    const tall = keepShape && pass === 0;
    const fy = tall ? stretcher(frames.map((f) => [f.yMm, f.yMm + f.hMm] as Span), k) : (v: number) => v;
    stretchLayers(g, fx, fy);
    // a page of fixed height grows with the figure
    if (tall && !g.canvas.autoHeight) g.canvas.heightMm = round(Math.max(10, g.canvas.heightMm + fy(box.y1) - box.y1));
  }
  return g;
}
