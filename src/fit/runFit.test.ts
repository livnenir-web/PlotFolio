import { beforeEach, describe, expect, it } from "vitest";
import { newGraph, newPlot, newProject } from "../model/defaults";
import { endEdit, redo, resumeHistory, undo, useStore } from "../model/store";
import type { Column, Plot } from "../model/types";
import { fitCurve, weightablePoints } from "./engine";
import { BUILTIN_FUNCTIONS } from "./functions";
import { applyFit, fitWithRetries, installRefitWatcher, refitAll, type FitRequest } from "./runFit";

const byId = (id: string) => BUILTIN_FUNCTIONS.find((f) => f.id === id)!;
const st = () => useStore.getState();
const history = () => useStore.temporal.getState();
const tick = () => new Promise((r) => setTimeout(r, 5));

describe("fixed parameters", () => {
  it("hold their typed value in every attempt of a non-linear fit", () => {
    const def = byId("expDecay");
    const x = Array.from({ length: 40 }, (_, i) => i * 0.25);
    const y = x.map((v) => 1 + 3 * Math.exp(-v / 2));
    const out = fitWithRetries(def, { x, y }, [0, 2, 1], [true, false, false], false);
    expect(out.result.params[0]).toBe(0);
    // the free parameters still move
    expect(out.result.params[1]).not.toBe(2);
    expect(out.result.errors[0]).toBe(0);
    // a typed value other than the guess's is kept as well
    const out2 = fitWithRetries(def, { x, y }, [0.25, 2, 1], [true, false, false], false);
    expect(out2.result.params[0]).toBe(0.25);
    // free, it finds y0 = 1
    const free = fitWithRetries(def, { x, y }, [0, 2, 1], [false, false, false], false);
    expect(free.result.params[0]).toBeCloseTo(1, 6);
  });

  it("keep their value when the start is not finite", () => {
    const def = byId("expDecay");
    const x = [0, 1, 2, 3, 4, 5];
    const y = x.map((v) => 2 + Math.exp(-v));
    // t = 0 makes the function NaN at the start: the free parameters restart from 1, the fixed one stays
    const r = fitCurve(def, { x, y }, [0.5, 1, 0], { fixed: [true, false, false] });
    expect(r.params[0]).toBe(0.5);
  });
});

describe("weighted fits", () => {
  it("leave out points with a blank or zero error, and say how many", () => {
    const def = byId("linear");
    const x = [1, 2, 3, 4, 5, 6];
    const y = [2, 4.1, 5.9, 8.2, 100, 12];
    const sigma = [0.1, 0.1, 0.2, 0.1, 0, 0.1]; // the outlier has no error (blank cells read as 0)
    expect(weightablePoints({ x, y, sigma }).leftOut).toBe(1);
    const r = fitCurve(def, { x, y, sigma }, [1, 0], { weighted: true });
    expect(r.leftOut).toBe(1);
    expect(r.n).toBe(5);
    expect(r.params[0]).toBeCloseTo(2, 0);
    // unweighted, every point counts
    expect(fitCurve(def, { x, y, sigma }, [1, 0]).n).toBe(6);
  });

  it("report the weighted R²", () => {
    const def = byId("linear");
    const x = [1, 2, 3, 4, 5];
    const y = [1.2, 1.9, 3.4, 3.8, 5.3];
    const sigma = [0.1, 0.5, 0.2, 1, 0.3];
    const r = fitCurve(def, { x, y, sigma }, [1, 0], { weighted: true });
    const w = sigma.map((s) => 1 / (s * s));
    const sw = w.reduce((a, b) => a + b, 0);
    const ym = w.reduce((a, wi, i) => a + wi * y[i], 0) / sw;
    const ssTot = w.reduce((a, wi, i) => a + wi * (y[i] - ym) ** 2, 0);
    const ssRes = w.reduce((a, wi, i) => a + wi * r.residuals[i] ** 2, 0);
    expect(r.rSquared).toBeCloseTo(1 - ssRes / ssTot, 12);
  });

  it("need two points with an error", () => {
    expect(() => fitWithRetries(byId("linear"), { x: [1, 2, 3], y: [1, 2, 3], sigma: [0, 0, 1] }, [1, 0], [], true)).toThrow(/with a Y error/);
  });
});

// ---- fits in a project: names, axes, refits and undo -------------------------------------------------------

let gid = "";
let lid = "";
let srcId = "";
let sheetId = "";

function setup(name = "B", yAxis: Plot["yAxis"] = "y") {
  const p = newProject("fits");
  const sh = p.sheets[0];
  sheetId = sh.id;
  const x = Array.from({ length: 12 }, (_, i) => i);
  sh.columns[0].values = x;
  sh.columns[1].values = x.map((v) => 2 * v + 1);
  const extra: Column = { id: "c3", longName: "C", units: "", designation: "Y", values: x.map((v) => -v + 4) };
  sh.columns.push(extra);
  const g = newGraph(p.defaults, "G");
  const l = g.layers[0];
  const src = newPlot(p.defaults, l, { sheetId: sh.id, xColId: sh.columns[0].id, yColId: sh.columns[1].id }, name, "scatter");
  src.yAxis = yAxis;
  l.plots.push(src);
  p.graphs.push(g);
  st().resetProject(p);
  gid = g.id;
  lid = l.id;
  srcId = src.id;
  history().clear();
}

const req = (over: Partial<FitRequest> = {}): FitRequest => ({ graphId: gid, layerId: lid, plotId: srcId, functionId: "linear", expression: "", guess: [1, 0], fixed: [false, false], rangeFrom: null, rangeTo: null, weighted: false, showBand: false, ...over });
const layer = () => st().project.graphs.find((g) => g.id === gid)!.layers.find((l) => l.id === lid)!;
const fitPlot = () => layer().plots.find((p) => p.type === "fitCurve")!;
const cell = (col: number, row: number) => st().project.sheets.find((s) => s.id === sheetId)!.columns[col].values[row];

beforeEach(() => {
  endEdit();
  resumeHistory();
  installRefitWatcher();
});

describe("fits in a project", () => {
  it("get a short name, plain report names, and the axis of their data", () => {
    setup("peak\\_height", "y2");
    applyFit(req());
    const fp = fitPlot();
    expect(fp.name).toBe("peak\\_height fit");
    expect(fp.yAxis).toBe("y2");
    const report = st().project.sheets.find((s) => s.id === fp.fit!.reportSheetId)!;
    expect(report.name).toBe("Fit of peak_height");
    expect(report.columns[1].values[4]).toBe("peak_height");
  });

  it("store the fixed flags and keep them on refit", async () => {
    setup();
    applyFit(req({ guess: [1, 5], fixed: [false, true] }));
    expect(fitPlot().fit!.fixed).toEqual([false, true]);
    expect(fitPlot().fit!.params[1]).toBe(5);
    st().setCell(sheetId, 1, 3, 50);
    await tick();
    expect(fitPlot().fit!.params[1]).toBe(5);
    expect(fitPlot().fit!.fixed).toEqual([false, true]);
  });

  it("follow a data edit within the same undo step, and redo survives", async () => {
    setup();
    applyFit(req());
    const before = fitPlot().fit!;
    history().clear();
    st().setCell(sheetId, 1, 3, 50);
    await tick();
    const after = fitPlot().fit!;
    expect(after).not.toBe(before);
    expect(after.params[0]).not.toBeCloseTo(before.params[0], 6);
    expect(history().pastStates.length).toBe(1);
    // one undo takes back the edit and the refit together
    undo();
    expect(cell(1, 3)).toBe(7);
    expect(fitPlot().fit).toBe(before);
    await tick();
    // the refit after undo found nothing new: no write, redo is still there
    expect(fitPlot().fit).toBe(before);
    expect(history().futureStates.length).toBe(1);
    redo();
    expect(cell(1, 3)).toBe(50);
    expect(fitPlot().fit).toBe(after);
    await tick();
    expect(fitPlot().fit).toBe(after);
  });

  it("follow their plot to another column, and leave a deleted report sheet deleted", async () => {
    setup();
    applyFit(req());
    expect(fitPlot().fit!.params[0]).toBeCloseTo(2, 9);
    const reportId = fitPlot().fit!.reportSheetId!;
    st().updatePlot(gid, lid, srcId, (p) => void (p.source = { ...p.source, yColId: "c3" }));
    await tick();
    expect(fitPlot().fit!.params[0]).toBeCloseTo(-1, 9);
    st().deleteSheet(reportId);
    st().setCell(sheetId, 2, 0, 10);
    await tick();
    expect(st().project.sheets.some((s) => s.id === reportId || s.name.startsWith("Fit of"))).toBe(false);
    expect(fitPlot().fit!.reportSheetId).toBeUndefined();
    // a refit with nothing changed writes nothing
    const p0 = st().project;
    refitAll();
    expect(st().project).toBe(p0);
  });
});
