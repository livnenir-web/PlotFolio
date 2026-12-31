import { describe, expect, it } from "vitest";
import { defaultGraphDefaults, newGraph, newLayer, newProject } from "../model/defaults";
import type { Graph, Project } from "../model/types";
import { panelBox, panelLabel, withPanels, withPanelsArranged, withUnlinked } from "./panels";

function stacked(n: number): { project: Project; graph: Graph } {
  const project = newProject();
  const d = defaultGraphDefaults();
  const graph = newGraph(d, "G");
  for (let i = 1; i < n; i++) graph.layers.push(newLayer(d, `Layer ${i + 1}`, { ...d.frame, yMm: d.frame.yMm + i * 68 }));
  project.graphs.push(graph);
  return { project, graph };
}

const overlap = (project: Project, g: Graph): boolean => {
  const b = g.layers.map((l) => panelBox(project, l));
  for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) if (b[i].x0 < b[j].x1 - 0.05 && b[j].x0 < b[i].x1 - 0.05 && b[i].y0 < b[j].y1 - 0.05 && b[j].y0 < b[i].y1 - 0.05) return true;
  return false;
};

describe("panels", () => {
  it("Grid: panels with their labels do not overlap, keep the gap, and the page is widened to hold them", () => {
    const { project, graph } = stacked(4);
    const before = structuredClone(graph);
    const g = withPanelsArranged(project, graph, graph.layers.map((l) => l.id), 2, 5);
    expect(graph).toEqual(before); // the given graph is not touched
    expect(overlap(project, g)).toBe(false);
    const b = g.layers.map((l) => panelBox(project, l));
    // two columns, two rows, in reading order; 5 mm of white space between the measured boxes
    expect(b[1].x0 - b[0].x1).toBeCloseTo(5, 0);
    expect(b[2].y0 - b[0].y1).toBeCloseTo(5, 0);
    expect(g.layers[0].frame.xMm).toBe(g.layers[2].frame.xMm);
    expect(g.layers[0].frame.yMm).toBe(g.layers[1].frame.yMm);
    expect(g.canvas.widthMm).toBeGreaterThanOrEqual(Math.max(...b.map((x) => x.x1)));
    expect(g.canvas.widthMm).toBeGreaterThan(graph.canvas.widthMm);
  });

  it("free labels of a panel move with it", () => {
    const { project, graph } = stacked(2);
    const l2 = graph.layers[1];
    l2.texts.push({ id: "t", text: "note", xMm: l2.frame.xMm + 3, yMm: l2.frame.yMm + 4, style: { ...project.defaults.tickLabel }, rotation: 0, anchor: "start" });
    const g = withPanelsArranged(project, graph, graph.layers.map((l) => l.id), 2, 5);
    const m = g.layers[1];
    expect(m.texts[0].xMm - m.frame.xMm).toBeCloseTo(3, 5);
    expect(m.texts[0].yMm - m.frame.yMm).toBeCloseTo(4, 5);
  });

  it("Panels…: adds the missing empty panels, labels every panel, and a second run rewrites the labels", () => {
    const { project, graph } = stacked(1);
    const made = withPanels(project, graph, { rows: 2, cols: 2, gapMm: 4, labels: "a" });
    expect(made.added).toHaveLength(3);
    expect(made.graph.layers).toHaveLength(4);
    expect(overlap(project, made.graph)).toBe(false);
    expect(made.graph.layers.map((l) => l.texts.map((t) => t.text))).toEqual([["a"], ["b"], ["c"], ["d"]]);
    // every label lies above its panel's data area and inside the page
    for (const l of made.graph.layers) {
      expect(l.texts[0].yMm).toBeLessThan(l.frame.yMm);
      expect(l.texts[0].xMm).toBeGreaterThan(0);
    }
    const again = withPanels(project, made.graph, { rows: 2, cols: 2, gapMm: 4, labels: "(A)" });
    expect(again.added).toHaveLength(0);
    expect(again.graph.layers.map((l) => l.texts.map((t) => t.text))).toEqual([["(A)"], ["(B)"], ["(C)"], ["(D)"]]);
    // arranging an arranged figure moves nothing
    expect(again.graph.layers.map((l) => l.frame)).toEqual(made.graph.layers.map((l) => l.frame));
  });

  it("names panels a … z, aa, ab", () => {
    expect([0, 1, 25, 26, 27].map((i) => panelLabel(i, "a"))).toEqual(["a", "b", "z", "aa", "ab"]);
    expect(panelLabel(2, "(A)")).toBe("(C)");
    expect(panelLabel(0, "none")).toBe("");
  });
});

describe("unlinking a shared axis", () => {
  it("makes room below for the numbers and title the panel gets back", () => {
    const { project, graph } = stacked(3);
    const shared = withPanels(project, graph, { rows: 3, cols: 1, gapMm: 2, labels: "none", shareX: true }).graph;
    const p2 = { ...project, graphs: [shared] };
    expect(overlap(p2, shared)).toBe(false);
    const top = shared.layers.find((l) => !l.axes.x.showTickLabels)!;
    const g = withUnlinked(p2, shared, top.id, "x");
    const p3 = { ...project, graphs: [g] };
    expect(g.layers.find((l) => l.id === top.id)!.axes.x.showTickLabels).toBe(true);
    expect(overlap(p3, g)).toBe(false);
  });
});
