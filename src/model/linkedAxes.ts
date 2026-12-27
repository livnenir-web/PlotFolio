// Axes that share one range: panels in a column can share their X axis, panels in a row their Y axis (Graph ▸
// Panels…). Axes with the same `linkId` in one figure are one axis as far as the range goes: an automatic range
// covers the data of all of them (graph/layout.ts), and a range, scale or step set on one is set on all (here).
// The link is made and undone by the user only; tick labels and titles stay each axis's own.

import type { Axis, Graph, Layer } from "./types";

/** What linked axes have in common. */
const SHARED: (keyof Axis)[] = ["auto", "from", "to", "scale", "reversed", "majorMode", "majorStep", "majorCount", "minorCount", "breaks"];
export type LinkableAxis = "x" | "y";
const BOTH: LinkableAxis[] = ["x", "y"];

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const copyRange = (from: Axis, to: Axis) => {
  for (const k of SHARED) if (!same(from[k], to[k])) (to as unknown as Record<string, unknown>)[k] = from[k] === undefined ? undefined : JSON.parse(JSON.stringify(from[k]));
};

export const hasLinks = (l: Layer): boolean => !!(l.axes.x.linkId || l.axes.y.linkId);

/** The layers whose axis is linked with this one's (the layer itself left out). */
export function linkedLayers(graph: Graph, layer: Layer, which: LinkableAxis): Layer[] {
  const id = layer.axes[which].linkId;
  return id && !layer.view3d ? graph.layers.filter((l) => l.id !== layer.id && !l.hidden && !l.view3d && l.axes[which].linkId === id) : [];
}

/** After an edit (inside the same store update): what changed on one linked axis is copied to the others. */
export function syncLinkedAxes(before: Graph, now: Graph): void {
  for (const w of BOTH) {
    const done = new Set<string>();
    for (const l of now.layers) {
      const id = l.axes[w].linkId;
      if (!id || done.has(id)) continue;
      const was = before.layers.find((x) => x.id === l.id)?.axes[w];
      if (!was || was.linkId !== id || SHARED.every((k) => same(was[k], l.axes[w][k]))) continue;
      done.add(id);
      for (const o of now.layers) if (o !== l && o.axes[w].linkId === id) copyRange(l.axes[w], o.axes[w]);
    }
  }
}

/** Take one axis out of its link: it has its own range again, and the labels and title that sharing put away. */
export function unlinkAxis(graph: Graph, layer: Layer, which: LinkableAxis): void {
  const a = layer.axes[which];
  const id = a.linkId;
  if (!id) return;
  const release = (x: Axis) => {
    if (x.linkHid?.labels) x.showTickLabels = true;
    if (x.linkHid?.title) x.showTitle = true;
    delete x.linkId;
    delete x.linkHid;
  };
  release(a);
  // an axis cannot share with nobody
  const rest = graph.layers.filter((l) => l.axes[which].linkId === id);
  if (rest.length === 1) release(rest[0].axes[which]);
}

/**
 * Link one axis of these layers (given from the top down, or from left to right). The numbers and the title stay on
 * `outer`; the range starts from the first layer that holds data, automatic where the panels had different ones.
 */
export function linkAxes(layers: Layer[], which: LinkableAxis, outer: Layer, newId: () => string): void {
  const flat = layers.filter((l) => !l.view3d);
  if (flat.length < 2 || !flat.includes(outer)) return;
  const lead = flat.find((l) => l.plots.length) ?? flat[0];
  const a = lead.axes[which];
  const filled = flat.filter((l) => l.plots.length);
  const agree = filled.every((l) => l.axes[which].auto === a.auto && (a.auto || (l.axes[which].from === a.from && l.axes[which].to === a.to)));
  const id = newId();
  for (const l of flat) {
    const x = l.axes[which];
    if (l !== lead) copyRange(a, x);
    if (!agree) x.auto = true;
    x.linkId = id;
    // an empty outer panel would leave the axis without its name
    if (l === outer && !l.plots.length && lead !== l) x.title = a.title;
    if (l === outer) continue;
    const hid = { ...(x.showTickLabels ? { labels: true } : {}), ...(x.showTitle ? { title: true } : {}) };
    if (hid.labels || hid.title) x.linkHid = hid;
    x.showTickLabels = false;
    x.showTitle = false;
  }
}
