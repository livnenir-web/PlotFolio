import { beforeEach, describe, expect, it } from "vitest";
import { endEdit, resumeHistory, useStore } from "./store";
import { newColumn, newSheet } from "./defaults";
import type { Column, Designation } from "./types";
import { commonWords, defaultYColumns, groupColumns, looksLikeErrorColumn, sharedAxisTitle, subjectColumn, textAxisTicks, xErrorColumnOf, yErrorColumnOf } from "./plotSetup";
import { legendSpotAtCreation } from "../graph/legendPlace";
import { averageNames } from "../analysis/results";

const col = (name: string, d: Designation, values: Column["values"], units = ""): Column => ({ ...newColumn(d), longName: name, units, values });
const sheetOf = (...columns: Column[]) => ({ ...newSheet("S"), columns });
const st = () => useStore.getState();

beforeEach(() => {
  endEdit();
  resumeHistory();
});

describe("error columns", () => {
  it("recognizes columns named like errors", () => {
    for (const n of ["SD", "sem", "Std dev", "Error", "±", "SD of Mean", "Force error", "y_err", "σ"]) expect(looksLikeErrorColumn(col(n, "Y", [1])), n).toBe(true);
    for (const n of ["Absorbance", "Seed", "Standard", "Used", "Terror rate", "Mean"]) expect(looksLikeErrorColumn(col(n, "Y", [1])), n).toBe(false);
    expect(looksLikeErrorColumn(col("SD", "Y", ["a"]))).toBe(false);
  });
  it("pairs a Y column with the error column after it, past X-error columns, up to the next data column", () => {
    const s = sheetOf(col("Length", "X", [1, 2]), col("Force", "Y", [1, 2]), col("Length error", "xErr", [1, 2]), col("Force error", "yErr", [1, 2]), col("Other", "Y", [1, 2]));
    expect(yErrorColumnOf(s, 1)).toBe(s.columns[3].id);
    expect(yErrorColumnOf(s, 4)).toBeNull();
    expect(xErrorColumnOf(s, s.columns[0].id)).toBe(s.columns[2].id);
    expect(xErrorColumnOf(s, null)).toBeNull();
  });
  it("gives an error column that names its owner to that column (Length, Force, Length error, Force error)", () => {
    const s = sheetOf(col("Length", "X", [1, 2]), col("Force", "Y", [1, 2]), col("Length error", "Y", [0.1, 0.1]), col("Force error", "Y", [0.2, 0.2]));
    expect(yErrorColumnOf(s, 1, true)).toBe(s.columns[3].id);
    // neither error column is a curve of its own
    expect(defaultYColumns(s)).toEqual([s.columns[1].id]);
    // two data columns followed by their errors
    const t = sheetOf(col("t", "X", [1, 2]), col("A", "Y", [1, 2]), col("B", "Y", [1, 2]), col("A error", "Y", [1, 2]), col("B error", "Y", [1, 2]));
    expect(yErrorColumnOf(t, 2, true)).toBe(t.columns[4].id);
    // B stands between A and its errors, but "A error" names A: all the means first, then all their errors
    expect(yErrorColumnOf(t, 1, true)).toBe(t.columns[3].id);
    expect(defaultYColumns(t)).toEqual([t.columns[1].id, t.columns[2].id]);
    // a bare "SD" after two data columns still belongs to the one before it only
    const v = sheetOf(col("t", "X", [1, 2]), col("A", "Y", [1, 2]), col("B", "Y", [1, 2]), col("SD", "Y", [1, 2]));
    expect(yErrorColumnOf(v, 1, true)).toBeNull();
    // an owner that is no column of the sheet: the column before it, as for a bare name
    const u = sheetOf(col("t", "X", [1, 2]), col("Signal", "Y", [1, 2]), col("Fit error", "Y", [1, 2]));
    expect(yErrorColumnOf(u, 1, true)).toBe(u.columns[2].id);
  });
  it("offers a column named SD as the errors of the column before it, and leaves it out of the Y columns", () => {
    const s = sheetOf(col("Dose", "X", [1, 2, 3]), col("Rep 1", "Y", [1, 2, 3]), col("Mean", "Y", [1, 2, 3]), col("SD", "Y", [0.1, 0.2, 0.3]));
    expect(yErrorColumnOf(s, 2)).toBeNull();
    expect(yErrorColumnOf(s, 2, true)).toBe(s.columns[3].id);
    expect(yErrorColumnOf(s, 1, true)).toBeNull();
    expect(defaultYColumns(s)).toEqual([s.columns[1].id, s.columns[2].id]);
  });
  it("plots the only column of a sheet", () => {
    const s = sheetOf(col("Diameter", "X", [3, 1, 2]));
    expect(defaultYColumns(s)).toEqual([s.columns[0].id]);
  });
});

describe("groups", () => {
  it("counts the first column as a group unless it runs in order like an X column", () => {
    const groups = sheetOf(col("Control", "X", [5, 3, 9, 4]), col("A", "Y", [1, 2, 3, 4]), col("Note", "Y", ["a", "b"]));
    expect(groupColumns(groups).map((c) => c.longName)).toEqual(["Control", "A"]);
    const series = sheetOf(col("Time", "X", [0, 1, 2, 3]), col("A", "Y", [1, 2, 3, 4]));
    expect(groupColumns(series).map((c) => c.longName)).toEqual(["A"]);
  });
});

describe("shared names", () => {
  it("finds the words names start with", () => {
    expect(commonWords(["WT r1", "WT r2", "WT r3"])).toBe("WT");
    expect(commonWords(["Rep 1", "Rep 2"])).toBe("Rep");
    expect(commonWords(["WT r1", "ΔrpoS r1"])).toBe("");
    expect(commonWords(["A", "A"])).toBe("");
  });
  it("titles a shared axis by what the columns have in common", () => {
    expect(sharedAxisTitle([col("WT r1", "Y", [], "OD600"), col("ΔrpoS r1", "Y", [], "OD600")])).toBe("OD600");
    expect(sharedAxisTitle([col("Rep 1", "Y", [], "%"), col("Rep 2", "Y", [], "%")])).toBe("Rep (%)");
    expect(sharedAxisTitle([col("Before", "Y", [], "bpm"), col("After", "Y", [], "kg")])).toBeNull();
    expect(sharedAxisTitle([col("Only", "Y", [], "V")])).toBeNull();
  });
  it("names a mean of replicates briefly", () => {
    expect(averageNames(["Rep 1", "Rep 2", "Rep 3"])).toBe("Rep (n = 3)");
    expect(averageNames(["A", "B", "C"])).toBe("A, B, C");
  });
});

describe("a text column as X", () => {
  it("labels the rows, and thins long columns to what fits the axis", () => {
    const names = col("Subject", "X", ["S01", "S02", "S03"]);
    expect(textAxisTicks(names, 50)).toEqual([{ value: 1, label: "S01" }, { value: 2, label: "S02" }, { value: 3, label: "S03" }]);
    const dates = col("Date", "X", Array.from({ length: 365 }, (_, i) => `2026-${String(1 + Math.floor(i / 31)).padStart(2, "0")}-${String(1 + (i % 31)).padStart(2, "0")}`));
    const ticks = textAxisTicks(dates, 50);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    expect(ticks.length).toBeLessThanOrEqual(4);
    expect(ticks[0].value).toBe(1);
  });
  it("plots the points by row and shows the text on the axis", () => {
    const s = sheetOf(col("Subject", "X", ["a", "b", "c"]), col("Before", "Y", [1, 2, 3]));
    st().addSheetObject(s);
    const gid = st().plotColumns(s.id, [s.columns[1].id], s.columns[0].id, null, "line");
    const l = st().project.graphs.find((g) => g.id === gid)!.layers[0];
    expect(l.plots[0].source.xColId).toBeNull();
    expect(l.axes.x.customTicksMode).toBe("replace");
    expect(l.axes.x.customTicks?.map((t) => t.label)).toEqual(["a", "b", "c"]);
  });
});

describe("the first plot of a layer", () => {
  const x = Array.from({ length: 50 }, (_, i) => i);
  const plotOf = (ys: number[][], type: "line" | "scatter" = "line") => {
    const s = sheetOf(col("Time", "X", x, "h"), ...ys.map((v, i) => col(`Y${i + 1} curve`, "Y", v, "AU")));
    st().addSheetObject(s);
    const gid = st().plotColumns(s.id, s.columns.slice(1).map((c) => c.id), s.columns[0].id, null, type);
    return st().project.graphs.find((g) => g.id === gid)!;
  };
  it("puts the legend in a corner without data", () => {
    // rising: the top right is taken, the top left is free
    const up = plotOf([x.map((v) => v)]).layers[0];
    expect(up.legend.xMm).toBe(1.5);
    expect(up.legend.yMm).toBe(1.5);
    // falling: the top right is free
    const down = plotOf([x.map((v) => 50 - v)]).layers[0];
    expect(down.legend.xMm).toBeGreaterThan(10);
    expect(down.legend.yMm).toBe(1.5);
  });
  it("puts the legend beside the frame and widens the page when every corner holds data", () => {
    const g = plotOf([x.map((v) => v), x.map((v) => 50 - v), x.map(() => 49), x.map(() => 1)]);
    const l = g.layers[0];
    expect(l.legend.xMm).toBe(l.frame.wMm + 2);
    expect(g.canvas.widthMm).toBeGreaterThan(87);
    // only at creation: a later call for the same layer is the caller's choice, the function itself changes nothing
    expect(legendSpotAtCreation(st().project, l, g.canvas.widthMm)?.canvasWidthMm).toBeUndefined();
  });
  it("is one undo step with its legend", () => {
    const before = st().project.graphs.length;
    plotOf([x.map((v) => v)]);
    useStore.temporal.getState().undo();
    expect(st().project.graphs.length).toBe(before);
  });
  it("tells the curves of a second round of colors apart", () => {
    const l = plotOf(Array.from({ length: 9 }, (_, k) => x.map((v) => v + k))).layers[0];
    expect(l.plots[8].color).toBe(l.plots[0].color);
    expect(l.plots[0].line.style).toBe("solid");
    expect(l.plots[8].line.style).toBe("dash");
    expect(l.axes.y.title).toBe("AU");
  });
});

describe("columns that look paired", () => {
  const sheetOf = (...cols: [string, (string | number | null)[]][]) => ({ id: "s", name: "s", columns: cols.map(([n, v]) => ({ ...col(n, "Y", v), id: n })) }) as unknown as Parameters<typeof subjectColumn>[0];
  it("needs full rows and a column that names each of them once", () => {
    const names: [string, (string | number | null)[]] = ["Subject", ["S1", "S2", "S3", "S4"]];
    expect(subjectColumn(sheetOf(names, ["Before", [1, 2, 3, 4]], ["After", [2, 3, 4, 5]]), ["Before", "After"])?.longName).toBe("Subject");
    expect(subjectColumn(sheetOf(names, ["Before", [1, 2, 3, null]], ["After", [2, 3, 4, null]]), ["Before", "After"])?.longName).toBe("Subject");
    // one value alone in its row, repeated names, no names at all
    expect(subjectColumn(sheetOf(names, ["Before", [1, 2, 3, null]], ["After", [2, 3, 4, 5]]), ["Before", "After"])).toBeNull();
    expect(subjectColumn(sheetOf(["Group", ["a", "a", "b", "b"]], ["Before", [1, 2, 3, 4]], ["After", [2, 3, 4, 5]]), ["Before", "After"])).toBeNull();
    expect(subjectColumn(sheetOf(["Before", [1, 2, 3, 4]], ["After", [2, 3, 4, 5]]), ["Before", "After"])).toBeNull();
  });
  it("takes running numbers only from a column called like one", () => {
    expect(subjectColumn(sheetOf(["Mouse", [1, 2, 3]], ["A", [1, 2, 3]], ["B", [2, 3, 4]]), ["A", "B"])?.longName).toBe("Mouse");
    expect(subjectColumn(sheetOf(["Dose", [1, 2, 3]], ["A", [1, 2, 3]], ["B", [2, 3, 4]]), ["A", "B"])).toBeNull();
  });
});
