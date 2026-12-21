// Add sheet columns to an existing graph without changing its axis limits.
import { oneUndoStep, useStore } from "../model/store";
import type { Graph, Layer, Selection, Sheet } from "../model/types";
import { defaultLayer } from "../model/figure";
import { layoutLayer } from "./layout";

/** Origin convention: a Y column's X is the nearest X-designated column to its left (else the first X column). */
export function xColumnFor(sheet: Sheet, yIdx: number): string | null {
  for (let i = yIdx; i >= 0; i--) if (sheet.columns[i].designation === "X") return sheet.columns[i].id;
  return sheet.columns.find((c) => c.designation === "X")?.id ?? null;
}

/**
 * Where a new object of a graph goes (a plot, a label, a drawn shape, a picture, pasted objects): the layer of the
 * selected object when it belongs to this graph and is shown, else the default layer. A hidden layer is never the
 * target, since nothing put there would appear.
 */
export function targetLayer(graph: Graph, sel: Selection): Layer | undefined {
  const l = "layerId" in sel && sel.graphId === graph.id ? graph.layers.find((x) => x.id === sel.layerId) : undefined;
  return l && !l.hidden ? l : defaultLayer(graph);
}

/**
 * Freeze a layer's automatic axes at their current range so new data does not rescale them. A layer that shows no
 * plot yet is left alone: its automatic range is a placeholder, and the new data should set it.
 */
export function freezeLayerAxes(graphId: string, layerId: string): void {
  const st = useStore.getState();
  const graph = st.project.graphs.find((g) => g.id === graphId);
  const layer = graph?.layers.find((l) => l.id === layerId);
  if (!layer || !layer.plots.some((p) => p.visible)) return;
  const ll = layoutLayer(st.project, layer);
  st.updateLayer(graphId, layerId, (l) => {
    const pin = (which: "x" | "y" | "y2") => {
      const a = l.axes[which];
      const g = which === "x" ? ll.x : which === "y" ? ll.y : ll.y2;
      if (!a || !g || !a.auto || g.scale.categories) return;
      a.auto = false;
      a.from = g.scale.from;
      a.to = g.scale.to;
    };
    pin("x");
    pin("y");
    pin("y2");
  });
}

/**
 * Plot the given columns (sheet column indices; X/error columns are skipped) into a layer of a graph,
 * keeping the axis limits where they are (unless the layer had no plots). One undo step.
 */
export function addColumnsToGraph(sheetId: string, cols: number[], graphId: string, layerId?: string): number {
  const st = useStore.getState();
  const sheet = st.project.sheets.find((s) => s.id === sheetId);
  const graph = st.project.graphs.find((g) => g.id === graphId);
  if (!sheet || !graph) return 0;
  const target = layerId ?? targetLayer(graph, st.ui.selection)?.id;
  if (!target) return 0;
  const ys = cols.filter((i) => sheet.columns[i] && !["X", "xErr", "yErr", "label"].includes(sheet.columns[i].designation));
  if (!ys.length) return 0;
  // group by X column so each series keeps its own X
  const groups = new Map<string | null, string[]>();
  for (const i of ys) {
    const x = xColumnFor(sheet, i);
    groups.set(x, [...(groups.get(x) ?? []), sheet.columns[i].id]);
  }
  oneUndoStep(() => {
    freezeLayerAxes(graphId, target);
    for (const [x, yIds] of groups) useStore.getState().plotColumns(sheetId, yIds, x, { graphId, layerId: target }, "scatter");
  });
  return ys.length;
}
