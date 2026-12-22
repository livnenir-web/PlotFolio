import { describe, expect, it } from "vitest";
import { defaultGraphDefaults, newGraph, newPlot, newProject } from "../model/defaults";
import type { Graph, Project } from "../model/types";
import { fitToPageWidth, pageBox } from "./journalWidth";

function figure(): { project: Project; graph: Graph } {
  const project = newProject();
  const sheet = project.sheets[0];
  sheet.columns[0].values = [0, 1, 2, 3, 4];
  sheet.columns[1].values = [1, 3, 2, 5, 4];
  const d = defaultGraphDefaults();
  const graph = newGraph(d, "G");
  const l = graph.layers[0];
  l.plots.push(newPlot(d, l, { sheetId: sheet.id, xColId: sheet.columns[0].id, yColId: sheet.columns[1].id }, "y", "scatter"));
  project.graphs.push(graph);
  return { project, graph };
}

describe("journal width", () => {
  it("stretches the data area so the figure ends one margin before the page edge", () => {
    const { project, graph } = figure();
    const before = structuredClone(graph);
    const wide = fitToPageWidth(project, graph, 175, false);
    expect(graph).toEqual(before); // the given graph is not touched
    expect(wide.canvas.widthMm).toBe(175);
    expect(wide.layers[0].frame.wMm).toBeGreaterThan(120);
    expect(wide.layers[0].frame.hMm).toBe(graph.layers[0].frame.hMm);
    expect(wide.layers[0].frame.xMm).toBeCloseTo(graph.layers[0].frame.xMm, 1);
    expect(pageBox(project, wide)!.x1).toBeCloseTo(175 - 2, 0);
    // fonts and line widths are in points and stay
    expect(wide.layers[0].axes.x.tickLabelStyle.sizePt).toBe(graph.layers[0].axes.x.tickLabelStyle.sizePt);
    const narrow = fitToPageWidth(project, wide, 85, false);
    expect(pageBox(project, narrow)!.x1).toBeCloseTo(85 - 2, 0);
  });

  it("keeps the proportions of the data area on request", () => {
    const { project, graph } = figure();
    const f = graph.layers[0].frame;
    const wide = fitToPageWidth(project, graph, 175, true);
    const g = wide.layers[0].frame;
    expect(g.hMm / g.wMm).toBeCloseTo(f.hMm / f.wMm, 1);
  });

  it("keeps the gap between two panels and what is parked beside the page", () => {
    const { project, graph } = figure();
    const second = structuredClone(graph.layers[0]);
    second.id = "second";
    second.plots = second.plots.map((p) => ({ ...p, id: p.id + "b" }));
    second.frame.xMm = graph.layers[0].frame.xMm + graph.layers[0].frame.wMm + 20;
    second.legend.visible = false;
    graph.layers[0].legend.visible = false;
    graph.layers.push(second);
    graph.canvas.widthMm = 160;
    graph.layers[0].texts.push({ id: "t", text: "parked", xMm: 170, yMm: 10, style: graph.layers[0].axes.x.titleStyle, rotation: 0, anchor: "start" });
    const out = fitToPageWidth(project, graph, 175, false);
    const [a, b] = out.layers;
    expect(b.frame.xMm - (a.frame.xMm + a.frame.wMm)).toBeCloseTo(20, 1);
    expect(a.frame.wMm).toBeCloseTo(b.frame.wMm, 1);
    expect(pageBox(project, out)!.x1).toBeCloseTo(173, 0);
    expect(out.layers[0].texts[0].xMm).toBeGreaterThan(175);
  });
});
