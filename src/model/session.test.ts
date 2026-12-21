// Undo history, tabs and folders around opening, saving and copying (the store against its real temporal history).
import { beforeEach, describe, expect, it } from "vitest";
import { axisTitleFor, columnDisplayName, columnPlotName, endEdit, oneUndoStep, redo, resumeHistory, undo, useStore } from "./store";
import { defaultAnimation, newColumn, newProject } from "./defaults";
import { createGroup } from "./plotGroups";
import { escapeMarkup } from "./markupEscape";
import { useDialogs } from "../app/dialogs";
import type { Project } from "./types";

const st = () => useStore.getState();
const steps = () => useStore.temporal.getState().pastStates.length;

/** A project with one sheet of three filled Y columns after an X column. */
function dataProject(): Project {
  const p = newProject("Data");
  const sh = p.sheets[0];
  sh.columns[0].values = [1, 2, 3];
  sh.columns[1].values = [4, 5, 6];
  for (const name of ["b", "c"]) {
    const c = newColumn("Y");
    c.longName = name;
    c.values = [7, 8, 9];
    sh.columns.push(c);
  }
  return p;
}

beforeEach(() => {
  endEdit();
  resumeHistory();
  st().loadProject(dataProject(), null);
});

describe("history across opening a project", () => {
  it("starts empty: undo right after opening keeps the project", () => {
    st().addGraph("Before");
    const p = dataProject();
    st().loadProject(p, "/tmp/x.plotproj");
    expect(steps()).toBe(0);
    undo();
    expect(st().project).toBe(p);
    expect(st().dirty).toBe(false);
    st().resetProject();
    expect(steps()).toBe(0);
  });
});

describe("changes that are no undo step", () => {
  it("the name a save takes from the file: not edited, and undo keeps it", () => {
    st().addGraph();
    expect(steps()).toBe(1);
    st().markSaved("/tmp/a.plotproj");
    st().setProjectName("a");
    expect(steps()).toBe(1);
    expect(st().dirty).toBe(false);
    undo();
    expect(st().project.name).toBe("a");
    expect(st().project.graphs.length).toBe(0);
    redo();
    expect(st().project.name).toBe("a");
    expect(st().dirty).toBe(false); // back at the saved state
  });

  it("folding a folder: no step, not edited, kept through undo", () => {
    const f = st().addFolder("F");
    st().markSaved("/tmp/b.plotproj");
    const before = steps();
    st().toggleFolder(f);
    expect(steps()).toBe(before);
    expect(st().dirty).toBe(false);
    expect(st().project.folders[0].collapsed).toBe(true);
    st().addSheet();
    undo();
    expect(st().project.folders[0].collapsed).toBe(true);
    st().setAllFoldersCollapsed(false);
    expect(st().project.folders[0].collapsed).toBe(false);
    expect(steps()).toBe(before);
  });

  it("a column width: no step, but a change to save; undo keeps it", () => {
    const sid = st().project.sheets[0].id;
    st().addGraph();
    const before = steps();
    st().setColumnWidth(sid, 1, 150);
    expect(steps()).toBe(before);
    expect(st().dirty).toBe(true);
    undo();
    expect(st().project.sheets[0].columns[1].widthPx).toBe(150);
  });
});

describe("folders and tabs after undo", () => {
  it("never files a new item in a folder that undo took away", () => {
    st().addFolder("Gone");
    undo();
    expect(st().project.folders.length).toBe(0);
    const sid = st().addSheet();
    const gid = st().addGraph();
    expect(st().project.sheets.find((s) => s.id === sid)!.folderId).toBeNull();
    expect(st().project.graphs.find((g) => g.id === gid)!.folderId).toBeNull();
    expect(st().ui.currentFolderId).toBeNull();
  });

  it("Plot Columns into a new graph is one step, and undoing it falls back to the sheet's tab", () => {
    const sh = st().project.sheets[0];
    st().openTab({ kind: "sheet", id: sh.id });
    const ys = sh.columns.slice(1).map((c) => c.id);
    for (const type of ["scatter", "box", "bar"] as const) {
      const before = steps();
      const gid = st().plotColumns(sh.id, ys, sh.columns[0].id, null, type);
      expect(steps()).toBe(before + 1);
      expect(st().project.graphs.find((g) => g.id === gid)!.layers[0].plots.length).toBe(3);
      undo();
      expect(st().project.graphs.some((g) => g.id === gid)).toBe(false);
      expect(st().ui.activeTab).toEqual({ kind: "sheet", id: sh.id });
      expect(st().ui.openTabs).toEqual([{ kind: "sheet", id: sh.id }]);
    }
  });

  it("nested one-step commands stay one step", () => {
    const before = steps();
    oneUndoStep(() => {
      st().addGraph();
      oneUndoStep(() => st().addSheet());
      st().addGraph();
    });
    expect(steps()).toBe(before + 1);
  });

  it("a tab switch ends a multi-selection", () => {
    const g1 = st().addGraph();
    const l = st().project.graphs[0].layers[0].id;
    st().selectMany({ kind: "layer", graphId: g1, layerId: l }, [{ kind: "legend", graphId: g1, layerId: l }]);
    st().addGraph();
    expect(st().ui.multi).toEqual([]);
    st().selectMany({ kind: "layer", graphId: g1, layerId: l }, [{ kind: "legend", graphId: g1, layerId: l }]);
    st().setActiveTab({ kind: "graph", id: g1 });
    expect(st().ui.multi).toEqual([]);
  });
});

describe("copies of a figure", () => {
  function figure() {
    const sh = st().project.sheets[0];
    const gid = st().plotColumns(sh.id, sh.columns.slice(1).map((c) => c.id), sh.columns[0].id, null, "line");
    const layerId = st().addLayer(gid);
    const plotIds = st().project.graphs.find((g) => g.id === gid)!.layers[0].plots.map((p) => p.id);
    st().updateGraph(gid, (g) => {
      g.groups = [{ id: "og", members: [`layer:${g.layers[0].id}`, `legend:${layerId}`] }];
      const gr = createGroup(g, plotIds.slice(0, 2), "Pair");
      g.plotGroups!.find((x) => x.id === gr)!.shownIds = [plotIds[0]];
      g.animation = defaultAnimation();
      g.animation.reveal.plotIds = [plotIds[1]];
      g.animation.buildUp.order = [`l:${layerId}`, plotIds[2], `g:${gr}`];
    });
    return { gid, layerId, plotIds };
  }

  it("Duplicate carries object groups, curve groups and the animation to the new ids", () => {
    const { gid, plotIds } = figure();
    st().duplicateGraph(gid);
    const copy = st().project.graphs[st().project.graphs.length - 1];
    const [l0, l1] = copy.layers.map((l) => l.id);
    const newIds = copy.layers[0].plots.map((p) => p.id);
    expect(newIds.some((id) => plotIds.includes(id))).toBe(false);
    expect(copy.groups).toEqual([{ id: "og", members: [`layer:${l0}`, `legend:${l1}`] }]);
    expect(copy.plotGroups![0].shownIds).toEqual([newIds[0]]);
    expect(copy.animation!.reveal.plotIds).toEqual([newIds[1]]);
    expect(copy.animation!.buildUp.order).toEqual([`l:${l1}`, newIds[2], `g:${copy.plotGroups![0].id}`]);
  });

  it("Copy to new figure keeps object groups that lie wholly in the copied layers", () => {
    const { gid } = figure();
    const src = st().project.graphs.find((g) => g.id === gid)!;
    const one = st().copyToNewGraph(gid, [src.layers[0].id]);
    expect(st().project.graphs.find((g) => g.id === one)!.groups).toBeUndefined();
    const both = st().copyToNewGraph(gid, src.layers.map((l) => l.id));
    const copy = st().project.graphs.find((g) => g.id === both)!;
    expect(copy.groups![0].members).toEqual([`layer:${copy.layers[0].id}`, `legend:${copy.layers[1].id}`]);
  });
});

describe("names from data in markup fields", () => {
  it("are escaped where they become plot names and axis titles, and stay plain elsewhere", () => {
    const c = newColumn("Y");
    c.longName = "peak_height";
    c.units = "cm^-2";
    expect(columnDisplayName(c, 1)).toBe("peak_height");
    expect(columnPlotName(c, 1)).toBe("peak\\_height");
    expect(axisTitleFor(c, 1)).toBe("peak\\_height (cm^-2)");
    expect(escapeMarkup("a\\b{c}^d")).toBe("a\\\\b\\{c\\}\\^d");
    const sh = st().project.sheets[0];
    st().updateColumn(sh.id, sh.columns[1].id, { longName: "x_1" });
    const gid = st().plotColumns(sh.id, [sh.columns[1].id], sh.columns[0].id, null, "scatter");
    const l = st().project.graphs.find((g) => g.id === gid)!.layers[0];
    expect(l.plots[0].name).toBe("x\\_1");
    expect(l.axes.y.title).toBe("x\\_1");
    expect(st().project.sheets[0].columns[1].longName).toBe("x_1");
  });
});

describe("import queue", () => {
  it("shows several files one after the other; closing one shows the next", () => {
    const d = () => useDialogs.getState();
    for (const name of ["a", "b", "a"]) d().setImportSource({ name, text: "1,2" });
    expect(d().importSource?.name).toBe("a");
    const first = d().importSource!.seq;
    d().setImportSource(null);
    expect(d().importSource?.name).toBe("b");
    d().setImportSource(null);
    expect(d().importSource?.name).toBe("a");
    expect(d().importSource!.seq).not.toBe(first);
    d().setImportSource(null);
    expect(d().importSource).toBeNull();
  });
});
