import { beforeEach, describe, expect, it } from "vitest";
import { layoutGraph, layoutLayer } from "../graph/layout";
import { withPanels, type PanelsRequest } from "../graph/panels";
import { newColumn, newProject } from "./defaults";
import { useStore } from "./store";

const st = () => useStore.getState();
const graph = () => st().project.graphs[0];
const range = (i: number, w: "x" | "y") => {
  const s = layoutLayer(st().project, graph().layers[i])[w].scale;
  return [s.from, s.to];
};
const arrange = (req: Partial<PanelsRequest>) => {
  const made = withPanels(st().project, graph(), { rows: 3, cols: 1, gapMm: 2, labels: "none", ...req });
  st().updateGraph(graph().id, (g) => {
    g.canvas = made.graph.canvas;
    g.layers = made.graph.layers;
  });
};

/** Three panels over different x and y ranges. */
beforeEach(() => {
  const p = newProject();
  const cols = [
    [0, 5, 10],
    [1, 2, 3],
    [8, 20, 40],
    [100, 200, 300],
  ].map((values, i) => ({ ...newColumn(i % 2 ? "Y" : "X"), values, longName: `C${i}`, units: "u" }));
  p.sheets = [{ id: "s", name: "S", columns: cols }];
  st().resetProject(p);
  const g = st().plotColumns("s", [cols[1].id], cols[0].id, null, "line");
  st().plotColumns("s", [cols[3].id], cols[2].id, { graphId: g, layerId: "new" }, "line");
  useStore.temporal.getState().clear();
});

describe("panels that share an axis", () => {
  it("cover the data of all of them, and the empty panel follows", () => {
    expect(range(0, "x")[1]).toBe(10);
    arrange({ shareX: true });
    expect(graph().layers).toHaveLength(3);
    for (const i of [0, 1, 2]) expect(range(i, "x")).toEqual([0, 40]);
    expect(range(0, "y")).not.toEqual(range(1, "y")); // Y stays each panel's own
    // numbers and title under the bottom panel only, with the name of the axis although that panel is empty
    expect(graph().layers.map((l) => [l.axes.x.showTickLabels, l.axes.x.showTitle])).toEqual([[false, false], [false, false], [true, true]]);
    expect(graph().layers[2].axes.x.title).toBe("C0 (u)");
    // nothing overlaps, and the panels stand close
    const ll = layoutGraph(st().project, graph()).layers;
    expect(ll[1].bbox.y0 - ll[0].bbox.y1).toBeCloseTo(2, 0);
  });

  it("a range or scale set on one is set on all, in one undo step", () => {
    arrange({ shareX: true });
    useStore.temporal.getState().clear();
    st().updateAxis(graph().id, graph().layers[1].id, "x", (a) => Object.assign(a, { auto: false, from: 2, to: 6 }));
    for (const i of [0, 1, 2]) expect(range(i, "x")).toEqual([2, 6]);
    expect(useStore.temporal.getState().pastStates).toHaveLength(1);
    useStore.temporal.getState().undo();
    for (const i of [0, 1, 2]) expect(range(i, "x")).toEqual([0, 40]);
    st().updateAxis(graph().id, graph().layers[0].id, "x", (a) => void (a.title = "Mine"));
    expect(graph().layers[1].axes.x.title).not.toBe("Mine");
  });

  it("follows the data of another panel", () => {
    arrange({ shareX: true });
    range(0, "x");
    st().updateColumn("s", st().project.sheets[0].columns[2].id, { values: [8, 20, 90] });
    expect(range(0, "x")).toEqual([0, 100]);
    st().updateLayer(graph().id, graph().layers[1].id, (l) => void (l.plots[0].visible = false));
    expect(range(0, "x")).toEqual([0, 10]);
  });

  it("gives every panel its own axis back when it is unticked", () => {
    arrange({ shareX: true });
    arrange({ shareX: false });
    expect(graph().layers.every((l) => !l.axes.x.linkId && !l.axes.x.linkHid && l.axes.x.showTickLabels && l.axes.x.showTitle)).toBe(true);
    expect(range(0, "x")[1]).toBe(10);
  });

  it("shares Y along rows", () => {
    arrange({ rows: 1, cols: 2, shareY: true });
    expect(range(0, "y")).toEqual(range(1, "y"));
    expect(range(0, "x")).not.toEqual(range(1, "x"));
    expect(graph().layers.map((l) => l.axes.y.showTickLabels)).toEqual([true, false]);
  });

  it("measures titles longer than the data area", () => {
    st().updateGraph(graph().id, (g) => g.layers.forEach((l) => void (l.axes.y.title = "A very long title of a value axis, background subtracted (a.u.)")));
    arrange({ rows: 2 });
    const [a, b] = layoutGraph(st().project, graph()).layers;
    expect(a.bbox.y1 - a.bbox.y0).toBeGreaterThan(a.layer.frame.hMm + 5);
    expect(b.bbox.y0).toBeGreaterThanOrEqual(a.bbox.y1);
    expect(a.bbox.y0).toBeGreaterThanOrEqual(0);
  });
});
