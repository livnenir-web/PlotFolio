import { describe, expect, it } from "vitest";
import { newGraph, newProject } from "../model/defaults";
import { layoutLayer, tickLabelBox } from "./layout";
import { axisPartMoved, placeAxisPart, resetAxisPart } from "../model/figure";
import { graphToSvg } from "../export/exportGraph";

/** A layer with a fixed x range, so the ticks are known. */
function setup(wMm = 60) {
  const p = newProject("labels");
  const g = newGraph(p.defaults, "G");
  const l = g.layers[0];
  l.frame = { xMm: 20, yMm: 10, wMm, hMm: 40 };
  Object.assign(l.axes.x, { auto: false, from: 0, to: 100000, majorStep: 10000 });
  p.graphs.push(g);
  return { p, g, l };
}

describe("tick labels", () => {
  it("are all drawn, however little room there is", () => {
    for (const w of [200, 60, 12]) {
      const { p, l } = setup(w);
      const ll = layoutLayer(p, l);
      expect(ll.x.scale.major).toHaveLength(11);
      expect(ll.x.labels).toHaveLength(11);
    }
  });
  it("still show only every n-th one when the user asks for that", () => {
    const { p, l } = setup();
    l.axes.x.labelEvery = 2;
    expect(layoutLayer(p, l).x.labels.map((t) => t.value)).toEqual([0, 20000, 40000, 60000, 80000, 100000]);
  });
});

describe("labels and titles moved by hand", () => {
  it("draw where they were moved to, and the axis box follows", () => {
    const { p, g, l } = setup();
    l.axes.x.title = "Time";
    const before = layoutLayer(p, l).x;
    // layouts are cached on the identity of the graph, and this test edits it in place: draw copies
    const draw = () => graphToSvg(p, structuredClone(g));
    const svg0 = draw();
    placeAxisPart(l.axes.x, "title", 5, 12);
    placeAxisPart(l.axes.x, "labels", -2, 1.5);
    placeAxisPart(l.axes.x, "label", 0.5, -3, 30000);
    const ag = layoutLayer(p, { ...l }).x;
    expect([ag.titleDx, ag.titleDy, ag.labelDx, ag.labelDy]).toEqual([5, 12, -2, 1.5]);
    expect(ag.labels.filter((t) => t.dx || t.dy).map((t) => [t.value, t.dx, t.dy])).toEqual([[30000, 0.5, -3]]);
    // where the layout itself puts things has not changed
    expect(ag.titlePos).toBe(before.titlePos);
    expect(ag.labelPos).toBe(before.labelPos);
    expect(ag.bbox.y1).toBeCloseTo(before.titlePos + before.titleExtent + 12, 6);
    expect(ag.bbox.x0).toBeLessThanOrEqual(before.bbox.x0 - 2 + 1e-9);
    // the one label stands 0.5 right and 3 up of the others, which stand 2 left and 1.5 down of the layout
    const moved = tickLabelBox(ag, ag.labels[3]);
    const other = tickLabelBox(ag, ag.labels[4]);
    expect(moved.y0 - other.y0).toBeCloseTo(-3, 6);
    expect(other.y0).toBeCloseTo(before.labelPos + 1.5, 6);
    expect(draw()).not.toBe(svg0);
    // putting everything back gives the same picture as before
    resetAxisPart(l.axes.x, "title");
    resetAxisPart(l.axes.x, "labels");
    expect(axisPartMoved(l.axes.x, "title") || axisPartMoved(l.axes.x, "labels")).toBe(false);
    expect(draw()).toBe(svg0);
  });
  it("forget a single label that is moved back to its place", () => {
    const { l } = setup();
    placeAxisPart(l.axes.x, "label", 1, 1, 20000);
    placeAxisPart(l.axes.x, "label", 2, 0, 40000);
    placeAxisPart(l.axes.x, "label", 3, 3, 20000); // moved again: one entry per tick
    expect(l.axes.x.labelNudges).toEqual([
      { value: 40000, x: 2, y: 0 },
      { value: 20000, x: 3, y: 3 },
    ]);
    placeAxisPart(l.axes.x, "label", 0, 0, 20000);
    placeAxisPart(l.axes.x, "label", 0, 0, 40000);
    expect(l.axes.x.labelNudges).toBeUndefined();
  });
});
