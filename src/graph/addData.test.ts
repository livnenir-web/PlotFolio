import { beforeEach, describe, expect, it } from "vitest";
import { endEdit, resumeHistory, undo, useStore } from "../model/store";
import { newColumn, newSheet } from "../model/defaults";
import { addColumnsToGraph, targetLayer } from "./addData";
import { layoutLayer } from "./layout";

const st = () => useStore.getState();
const history = () => useStore.temporal.getState();
const graph = () => st().project.graphs.find((g) => g.id === gid)!;
let gid = "";
let sid = "";

beforeEach(() => {
  endEdit();
  resumeHistory();
  const sheet = newSheet("Data for adding");
  const x = newColumn("X");
  x.values = [100, 200, 300];
  const y = newColumn("Y");
  y.values = [1000, 2000, 3000];
  const x2 = newColumn("X");
  x2.values = [1, 2, 3];
  const y2 = newColumn("Y");
  y2.values = [5, 6, 7];
  sheet.columns = [x, y, x2, y2];
  st().addSheetObject(sheet);
  sid = st().project.sheets[st().project.sheets.length - 1].id;
  gid = st().addGraph("Adding columns");
  history().clear();
});

describe("adding columns to a graph", () => {
  it("lets the data set the axes of a layer without plots, as one undo step", () => {
    const before = graph();
    expect(before.layers[0].plots).toHaveLength(0);
    // two X groups: two plotColumns calls, still one step
    expect(addColumnsToGraph(sid, [1, 3], gid, before.layers[0].id)).toBe(2);
    const layer = graph().layers[0];
    expect(layer.plots).toHaveLength(2);
    expect(layer.axes.x.auto).toBe(true);
    expect(layer.axes.y.auto).toBe(true);
    const ll = layoutLayer(st().project, layer);
    expect(ll.y.scale.to).toBeGreaterThanOrEqual(3000);
    undo();
    expect(graph().layers[0].plots).toHaveLength(0);
    expect(graph().layers[0].axes.y.auto).toBe(true);
  });

  it("keeps the axes of a layer that shows plots", () => {
    const lid = graph().layers[0].id;
    addColumnsToGraph(sid, [3], gid, lid);
    const yTo = layoutLayer(st().project, graph().layers[0]).y.scale.to;
    addColumnsToGraph(sid, [1], gid, lid);
    const layer = graph().layers[0];
    expect(layer.axes.y.auto).toBe(false);
    expect(layer.axes.y.to).toBe(yTo);
    undo();
    expect(graph().layers[0].plots).toHaveLength(1);
    expect(graph().layers[0].axes.y.auto).toBe(true);
  });

  it("never puts new data into a hidden layer that is selected", () => {
    const second = st().addLayer(gid);
    st().updateLayer(gid, second, (l) => void (l.hidden = true));
    st().setSelection({ kind: "layer", graphId: gid, layerId: second });
    expect(targetLayer(graph(), st().ui.selection)?.id).toBe(graph().layers[0].id);
    addColumnsToGraph(sid, [3], gid);
    expect(graph().layers.find((l) => l.id === second)!.plots).toHaveLength(0);
    expect(graph().layers[0].plots).toHaveLength(1);
  });
});
