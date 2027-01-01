// Axis edits shared by the axis inspector and the axis's right-click menu, so both do exactly the same thing.

import type { Axis, AxisScale, Graph, Layer, Project } from "../model/types";
import { uid } from "../model/defaults";
import { layoutLayer } from "./layout";
import { isLogScale } from "./ticks";
import { positiveLogLimits } from "./inspector/edits";

export type AxisWhich = "x" | "y" | "y2" | "z";

/** The automatic range an axis would have as `sc` (unflipped): what a log axis falls back to. */
export function autoRangeAs(project: Project, l: Layer, w: AxisWhich, sc: AxisScale): { from: number; to: number } {
  const a = l.axes[w];
  if (!a) return { from: 1, to: 1000 };
  const probe: Layer = { ...l, axes: { ...l.axes, [w]: { ...a, scale: sc, auto: true, reversed: undefined, breaks: [] } } };
  const pl = layoutLayer(project, probe);
  const s = w === "x" ? pl.x.scale : w === "y" ? pl.y.scale : w === "y2" ? pl.y2?.scale : pl.zScale;
  return s ? { from: Math.min(s.from, s.to), to: Math.max(s.from, s.to) } : { from: 1, to: 1000 };
}

/**
 * The limits an axis needs when it switches to `v`: a manual range that reaches 0 or below cannot be drawn on a log
 * axis, so it gets positive limits from its data instead of silently drawing an automatic range. Undefined = keep.
 */
export function limitsForScale(project: Project, l: Layer, w: AxisWhich, v: AxisScale): { from: number; to: number } | undefined {
  const a = l.axes[w];
  if (!a || !isLogScale(v) || a.auto || (a.from > 0 && a.to > 0)) return undefined;
  return positiveLogLimits(a.from, a.to, autoRangeAs(project, l, w, v));
}

/** Switch an axis (inside a store update) to another scale type, with the limits worked out by `limitsForScale`. */
export function switchAxisScale(a: Axis, v: AxisScale, fix?: { from: number; to: number }): void {
  const wasLog = isLogScale(a.scale);
  a.scale = v;
  // a step means different things on linear and log axes (values vs. powers), so it starts over
  if (isLogScale(v) !== wasLog) a.majorStep = null;
  // sensible default minor ticks when switching families
  if (isLogScale(v) && !wasLog) a.minorCount = v === "log" ? 8 : 1;
  if (!isLogScale(v) && wasLog) a.minorCount = 1;
  if (fix) Object.assign(a, fix);
}

/**
 * A new axis break in the middle of the last segment (inside a store update). `eff` is the range the axis is drawn
 * with now, unflipped: an automatic axis takes it as its manual range first, so nothing moves.
 */
export function addAxisBreak(a: Axis, eff: { from: number; to: number }): void {
  if (a.auto) {
    a.auto = false;
    a.from = eff.from;
    a.to = eff.to;
  }
  const lo = Math.min(a.from, a.to);
  const hi = Math.max(a.from, a.to);
  const last = [...a.breaks].sort((x, y) => x.from - y.from).pop();
  const s0 = last ? Math.max(last.from, last.to) : lo;
  const mid = (s0 + hi) / 2;
  const w = (hi - s0) * 0.1;
  a.breaks.push({ id: uid(), from: mid - w, to: mid + w, gapMm: 2, position: null, after: {} });
}

/** The range an axis of a laid-out layer is drawn with, unflipped (what the fields show). */
export function drawnRange(project: Project, graph: Graph, layerId: string, w: AxisWhich): { from: number; to: number } | undefined {
  const l = graph.layers.find((x) => x.id === layerId);
  const a = l?.axes[w];
  if (!l || !a) return undefined;
  const ll = layoutLayer(project, l);
  const s = w === "x" ? ll.x.scale : w === "y" ? ll.y.scale : w === "y2" ? ll.y2?.scale : ll.zScale;
  if (!s) return { from: a.from, to: a.to };
  return a.reversed && !s.categories ? { from: s.to, to: s.from } : { from: s.from, to: s.to };
}

/** A round value near `v` for a line placed by pointing: three significant digits of the visible range. */
export function roundAt(v: number, span: number, log = false): number {
  if (!Number.isFinite(v)) return 0;
  // on a log axis the range says nothing about the size of a value: two digits of the value itself
  if (log) return Number(v.toPrecision(2));
  const step = Math.pow(10, Math.floor(Math.log10(Math.abs(span) || 1)) - 2);
  return Number((Math.round(v / step) * step).toPrecision(12));
}
