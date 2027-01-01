// Panels in one step: lay the layers of a figure out on a grid that measures each panel with its tick labels,
// axis titles, legend and color scale (the gap is the white space between panels), and widen the page when the
// grid needs it. Used by the Grid button (a selection of layers) and by Graph ▸ Panels… (the whole figure, adding
// the empty panels that are missing). Pure functions on a graph draft.

import type { Graph, GraphDefaults, Layer, Project, TextItem } from "../model/types";
import { MAX_CANVAS_MM, newLayer, uid, uniqueName } from "../model/defaults";
import { linkAxes, unlinkAxis, type LinkableAxis } from "../model/linkedAxes";
import { shownLayers } from "../model/figure";
import { CANVAS_MARGIN_MM, layoutLayer, type BBox } from "./layout";
import { lineHeightMm } from "./units";

const r1 = (v: number) => Math.round(v * 10) / 10;

/**
 * The box of a panel: its data area with axes, tick labels, titles, legend and color scale, and what is tied to its
 * axes. Free labels and drawings on the canvas do not count (they move along with the panel instead).
 */
export function panelBox(project: Project, layer: Layer): BBox {
  const free = layer.texts.some((t) => t.coord !== "data") || (layer.shapes ?? []).some((s) => s.coord !== "data");
  const bare = free ? { ...layer, texts: layer.texts.filter((t) => t.coord === "data"), shapes: (layer.shapes ?? []).filter((s) => s.coord === "data") } : layer;
  return layoutLayer(project, bare).bbox;
}

/**
 * Fit canvas to content (inside a store update): the page ends a margin past the content, and what stands out over
 * the left or top edge (a long title) comes onto the page, everything moving together. `content` is `layout.content`.
 */
export function fitCanvasToContent(g: Graph, content: BBox): void {
  const dx = content.x0 < 0 ? CANVAS_MARGIN_MM - content.x0 : 0;
  const dy = content.y0 < 0 ? CANVAS_MARGIN_MM - content.y0 : 0;
  for (const l of g.layers) movePanel(l, dx, dy);
  g.canvas.widthMm = Math.ceil((content.x1 + dx + CANVAS_MARGIN_MM) * 2) / 2;
  g.canvas.heightMm = Math.ceil((content.y1 + dy + CANVAS_MARGIN_MM) * 2) / 2;
  g.canvas.autoHeight = false;
}

/** Move a panel: its frame and, with it, the free labels and drawings that belong to it. */
export function movePanel(l: Layer, dx: number, dy: number): void {
  if (!dx && !dy) return;
  l.frame.xMm = r1(l.frame.xMm + dx);
  l.frame.yMm = r1(l.frame.yMm + dy);
  for (const t of l.texts) {
    if (t.coord === "data") continue;
    t.xMm = r1(t.xMm + dx);
    t.yMm = r1(t.yMm + dy);
  }
  for (const s of l.shapes ?? []) {
    if (s.coord === "data") continue;
    s.x1 = r1(s.x1 + dx);
    s.x2 = r1(s.x2 + dx);
    s.y1 = r1(s.y1 + dy);
    s.y2 = r1(s.y2 + dy);
    if (s.points) for (const p of s.points) Object.assign(p, { x: r1(p.x + dx), y: r1(p.y + dy) });
  }
}

export interface ArrangeOptions {
  /** Keep the order of `layerIds` (otherwise reading order of where the panels stand now). */
  keepOrder?: boolean;
  /** Room kept free above every data area, in mm (for panel labels). */
  topRoomMm?: number;
}

/** Where each panel went: the cell's left edge and its data area's top, for placing panel labels. */
export interface PanelCell {
  layerId: string;
  cellX: number;
  frameY: number;
  /** the top of the panel's measured box (a long Y title reaches above its data area) */
  boxTop: number;
}

/**
 * Arrange layers on a grid with `cols` columns, starting at the top-left corner of where they stand now. In a
 * column the data areas line up on their left edges, in a row on their top edges; a column is as wide as its widest
 * panel with its labels, and `gapMm` is the white space between panels. The page is widened (and, with a fixed
 * height, made taller) when the grid would run past its edge; it is never made smaller.
 */
export function arrangePanels(project: Project, g: Graph, layerIds: string[], cols: number, gapMm: number, opts: ArrangeOptions = {}): PanelCell[] {
  const picked = layerIds.map((id) => g.layers.find((l) => l.id === id)).filter((l): l is Layer => !!l && !l.hidden);
  if (!picked.length) return [];
  let cells = picked.map((l) => ({ l, b: panelBox(project, l) }));
  if (!opts.keepOrder) cells = [...cells].sort((a, b) => a.b.y0 - b.b.y0 || a.b.x0 - b.b.x0);
  const n = cells.length;
  const nc = Math.max(1, Math.min(n, Math.round(cols) || 1));
  const nr = Math.ceil(n / nc);
  const gap = Math.max(0, gapMm);
  const top = opts.topRoomMm ?? 0;
  // Room above a data area: what the panel itself needs there (tick labels, a title) or the room asked for, whichever
  // is more. A panel that reaches higher than the room asked for (a long Y title) gets that room on top of its own,
  // so a panel label can stand above the title instead of on it.
  const over = (c: (typeof cells)[number]) => c.l.frame.yMm - c.b.y0;
  const above = (c: (typeof cells)[number]) => (top > 0 && over(c) > top ? over(c) + top : Math.max(top, over(c)));
  let x0 = Infinity;
  let y0 = Infinity;
  for (const c of cells) {
    x0 = Math.min(x0, c.b.x0);
    y0 = Math.min(y0, c.l.frame.yMm - above(c));
  }
  // a figure whose labels stick out past the page edge starts at the page margin
  x0 = Math.max(x0, CANVAS_MARGIN_MM);
  y0 = Math.max(y0, CANVAS_MARGIN_MM);
  const most = (idx: number[], f: (c: (typeof cells)[number]) => number) => idx.reduce((m, i) => Math.max(m, f(cells[i])), 0);
  const inCol = (c: number) => cells.map((_, i) => i).filter((i) => i % nc === c);
  const inRow = (r: number) => cells.map((_, i) => i).filter((i) => Math.floor(i / nc) === r);
  // per column: room left of the data area, its width, room right of it; per row the same downwards
  const colL = Array.from({ length: nc }, (_, c) => most(inCol(c), (x) => x.l.frame.xMm - x.b.x0));
  const colW = Array.from({ length: nc }, (_, c) => most(inCol(c), (x) => x.l.frame.wMm));
  const colR = Array.from({ length: nc }, (_, c) => most(inCol(c), (x) => x.b.x1 - (x.l.frame.xMm + x.l.frame.wMm)));
  const rowT = Array.from({ length: nr }, (_, r) => Math.max(top, most(inRow(r), above)));
  const rowH = Array.from({ length: nr }, (_, r) => most(inRow(r), (x) => x.l.frame.hMm));
  const rowB = Array.from({ length: nr }, (_, r) => most(inRow(r), (x) => x.b.y1 - (x.l.frame.yMm + x.l.frame.hMm)));
  const colX: number[] = [];
  const rowY: number[] = [];
  let x = x0;
  for (let c = 0; c < nc; c++) {
    colX.push(x);
    x += colL[c] + colW[c] + colR[c] + gap;
  }
  let y = y0;
  for (let r = 0; r < nr; r++) {
    rowY.push(y);
    y += rowT[r] + rowH[r] + rowB[r] + gap;
  }
  const right = x - gap;
  const bottom = y - gap;
  const out: PanelCell[] = [];
  cells.forEach((cell, i) => {
    const { l } = cell;
    const c = i % nc;
    const r = Math.floor(i / nc);
    const up = over(cell);
    movePanel(l, r1(colX[c] + colL[c]) - l.frame.xMm, r1(rowY[r] + rowT[r]) - l.frame.yMm);
    out.push({ layerId: l.id, cellX: r1(colX[c]), frameY: l.frame.yMm, boxTop: l.frame.yMm - up });
  });
  const half = (v: number) => Math.min(MAX_CANVAS_MM, Math.ceil(v * 2) / 2);
  if (right + CANVAS_MARGIN_MM > g.canvas.widthMm) g.canvas.widthMm = half(right + CANVAS_MARGIN_MM);
  if (!g.canvas.autoHeight && bottom + CANVAS_MARGIN_MM > g.canvas.heightMm) g.canvas.heightMm = half(bottom + CANVAS_MARGIN_MM);
  return out;
}

export type PanelLabels = "none" | "a" | "A" | "(a)" | "(A)";
export const PANEL_LABEL_CHOICES: { value: PanelLabels; label: string }[] = [
  { value: "none", label: "None" },
  { value: "a", label: "a, b, c" },
  { value: "A", label: "A, B, C" },
  { value: "(a)", label: "(a), (b), (c)" },
  { value: "(A)", label: "(A), (B), (C)" },
];

/** The label of the i-th panel (0-based): a … z, then aa, ab … */
export function panelLabel(i: number, style: PanelLabels): string {
  if (style === "none") return "";
  let s = "";
  for (let k = i; k >= 0; k = Math.floor(k / 26) - 1) s = String.fromCharCode(97 + (k % 26)) + s;
  if (style === "A" || style === "(A)") s = s.toUpperCase();
  return style.startsWith("(") ? `(${s})` : s;
}

/** A free label that reads like a panel label: one or two letters, with or without brackets. */
const LOOKS_LIKE_LABEL = /^\(?[A-Za-z]{1,2}\)?$/;

/** The panel labels a figure carries now (read from the letter of its first labelled panel), so Panels… opens with them. */
export function panelLabelsOf(g: Graph): PanelLabels {
  for (const l of g.layers) {
    const t = l.texts.find((x) => x.coord !== "data" && !x.fitId && LOOKS_LIKE_LABEL.test(x.text.trim()))?.text.trim();
    if (!t) continue;
    const upper = /[A-Z]/.test(t);
    return t.startsWith("(") ? (upper ? "(A)" : "(a)") : upper ? "A" : "a";
  }
  return "none";
}

export interface PanelsRequest {
  rows: number;
  cols: number;
  gapMm: number;
  labels: PanelLabels;
  /** one X axis for the panels of each column: a common range, numbers and title on the bottom panel only */
  shareX?: boolean;
  /** one Y axis for the panels of each row: numbers and title on the left panel only */
  shareY?: boolean;
}

/** Link (or free) the axes of the panels `ids`, laid out in reading order on `cols` columns. */
function shareAxes(g: Graph, ids: string[], cols: number, req: Pick<PanelsRequest, "shareX" | "shareY">): void {
  const layers = ids.map((id) => g.layers.find((l) => l.id === id)!);
  for (const l of layers) {
    unlinkAxis(g, l, "x");
    unlinkAxis(g, l, "y");
  }
  const nc = Math.min(cols, layers.length);
  if (req.shareX)
    for (let c = 0; c < nc; c++) {
      const col = layers.filter((_, i) => i % nc === c);
      linkAxes(col, "x", col[col.length - 1], uid);
    }
  if (req.shareY)
    for (let r = 0; r * nc < layers.length; r++) {
      const row = layers.slice(r * nc, (r + 1) * nc);
      linkAxes(row, "y", row[0], uid);
    }
}

/**
 * Make the figure a grid of `rows` × `cols` panels: the shown layers keep their content and take the first cells in
 * reading order, empty panels (the size of the first one) are added for the rest, and everything is arranged with
 * `arrangePanels`. A figure with more panels than cells keeps them all (the grid gets more rows). With `labels`,
 * every panel gets its letter above the top-left corner of its cell; a letter put there before is rewritten.
 * Returns the ids of the layers added.
 */
export function makePanels(project: Project, g: Graph, req: PanelsRequest, d: GraphDefaults = project.defaults): string[] {
  const cols = Math.max(1, Math.round(req.cols) || 1);
  const rows = Math.max(1, Math.round(req.rows) || 1);
  const have = shownLayers(g)
    .map((l) => ({ l, b: panelBox(project, l) }))
    .sort((a, b) => a.b.y0 - b.b.y0 || a.b.x0 - b.b.x0)
    .map((x) => x.l);
  const first = have[0];
  const added: string[] = [];
  const names = g.layers.map((l) => l.name);
  const all = [...have];
  for (let i = have.length; i < rows * cols; i++) {
    const f = first ? { ...first.frame } : { ...d.frame };
    const l = newLayer(d, uniqueName(`Layer ${g.layers.length + 1}`, names), f);
    names.push(l.name);
    g.layers.push(l);
    // the layer inside the draft, so later edits reach it
    all.push(g.layers[g.layers.length - 1]);
    added.push(l.id);
  }
  shareAxes(g, all.map((l) => l.id), cols, req);
  // measured before the axes changed: copies, so that no layout cached for those objects is met again
  g.layers = copyOf(g).layers;
  const style = { ...d.axisTitle, bold: true };
  const topRoom = req.labels === "none" ? 0 : lineHeightMm(style) + 1;
  const cells = arrangePanels(
    project,
    g,
    all.map((l) => l.id),
    cols,
    req.gapMm,
    { keepOrder: true, topRoomMm: topRoom },
  );
  if (req.labels !== "none") {
    cells.forEach((cell, i) => {
      const l = g.layers.find((x) => x.id === cell.layerId)!;
      const text = panelLabel(i, req.labels);
      // above the data area, or above the panel's box where that reaches higher than the label's room (a long Y title)
      const base = cell.frameY - cell.boxTop > topRoom ? cell.boxTop : cell.frameY;
      const at = { xMm: cell.cellX, yMm: r1(base - 1 - lineHeightMm(style) * 0.25) };
      const old = l.texts.find((t) => t.coord !== "data" && !t.fitId && LOOKS_LIKE_LABEL.test(t.text.trim()));
      if (old) Object.assign(old, { text, ...at, anchor: "start", rotation: 0 });
      else {
        const t: TextItem = { id: uid(), text, ...at, style: { ...style }, rotation: 0, anchor: "start" };
        l.texts.push(t);
      }
    });
  }
  return added;
}

const copyOf = (g: Graph): Graph => JSON.parse(JSON.stringify(g));

/** `arrangePanels` on a copy: the graph to store (canvas and layers), the given one is not changed. */
export function withPanelsArranged(project: Project, graph: Graph, layerIds: string[], cols: number, gapMm: number): Graph {
  const g = copyOf(graph);
  arrangePanels(project, g, layerIds, cols, gapMm);
  // the layers were measured and then moved: copy again, so no layout cached for a measured object is met later
  return copyOf(g);
}

/** `makePanels` on a copy: the graph to store and the ids of the layers added. */
export function withPanels(project: Project, graph: Graph, req: PanelsRequest): { graph: Graph; added: string[] } {
  const g = copyOf(graph);
  // linked axes find each other through the project: let it hold the figure being made
  const added = makePanels({ ...project, graphs: project.graphs.map((x) => (x.id === g.id ? g : x)) }, g, req);
  return { graph: copyOf(g), added };
}

/**
 * Unlink one axis of a panel (`unlinkAxis`) on a copy, and make room for the tick labels and title it gets back: an
 * X axis grows downwards, so the panels below it move down; a Y axis grows to the left, so the panel and the panels
 * right of it in its row move right. The page grows with them. Returns the graph to store.
 */
export function withUnlinked(project: Project, graph: Graph, layerId: string, which: LinkableAxis): Graph {
  const g = copyOf(graph);
  const inProject = (x: Graph): Project => ({ ...project, graphs: project.graphs.map((o) => (o.id === x.id ? x : o)) });
  const l = g.layers.find((x) => x.id === layerId);
  if (!l) return g;
  const before = panelBox(inProject(g), l);
  unlinkAxis(g, l, which);
  const g2 = copyOf(g);
  const l2 = g2.layers.find((x) => x.id === layerId)!;
  const after = panelBox(inProject(g2), l2);
  const f = l2.frame;
  const overlapsX = (o: Layer) => o.frame.xMm < f.xMm + f.wMm && o.frame.xMm + o.frame.wMm > f.xMm;
  const overlapsY = (o: Layer) => o.frame.yMm < f.yMm + f.hMm && o.frame.yMm + o.frame.hMm > f.yMm;
  if (which === "x") {
    const grow = after.y1 - before.y1;
    if (grow > 0.05) {
      const below = g2.layers.filter((o) => o !== l2 && !o.hidden && o.frame.yMm >= f.yMm + f.hMm - 0.05 && overlapsX(o));
      for (const o of below) movePanel(o, 0, r1(grow));
      if (below.length && !g2.canvas.autoHeight) {
        const bottom = Math.max(...g2.layers.filter((o) => !o.hidden).map((o) => o.frame.yMm + o.frame.hMm)) + grow;
        if (bottom + CANVAS_MARGIN_MM > g2.canvas.heightMm) g2.canvas.heightMm = Math.min(MAX_CANVAS_MM, Math.ceil((bottom + CANVAS_MARGIN_MM) * 2) / 2);
      }
    }
  } else {
    const grow = before.x0 - after.x0;
    if (grow > 0.05) {
      const left = g2.layers.filter((o) => o !== l2 && !o.hidden && o.frame.xMm + o.frame.wMm <= f.xMm + 0.05 && overlapsY(o));
      if (left.length) {
        const row = g2.layers.filter((o) => !o.hidden && o.frame.xMm >= f.xMm - 0.05 && overlapsY(o));
        for (const o of row) movePanel(o, r1(grow), 0);
        const right = Math.max(...row.map((o) => panelBox(inProject(g2), o).x1)) + grow;
        if (right + CANVAS_MARGIN_MM > g2.canvas.widthMm) g2.canvas.widthMm = Math.min(MAX_CANVAS_MM, Math.ceil((right + CANVAS_MARGIN_MM) * 2) / 2);
      }
    }
  }
  return copyOf(g2);
}
