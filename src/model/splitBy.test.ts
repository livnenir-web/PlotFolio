import { describe, expect, it } from "vitest";
import type { Column, Sheet } from "./types";
import { adoptSplitColumns, hasRepeatedX, splitCandidates, splitDefaults, splitTable } from "./splitBy";

const col = (id: string, longName: string, values: Column["values"], designation: Column["designation"] = "Y", units = ""): Column => ({ id, longName, units, designation, values });
const long = (): Sheet => ({
  id: "s",
  name: "long",
  columns: [
    col("c", "Condition", ["A", "A", "A", "A", "B", "B", "B", "B"], "X"),
    col("t", "Time", [0, 0, 10, 10, 0, 0, 10, 10], "Y", "min"),
    col("r", "Replicate", [1, 2, 1, 2, 1, 2, 1, 2]),
    col("v", "Viability", [10, 12, 20, 24, 1, 3, 5, 5], "Y", "%"),
    col("n", "Note", ["x", null, null, null, null, null, null, null]),
  ],
});

describe("split by a text column", () => {
  it("offers the column of repeating conditions, not a stray comment", () => {
    expect(splitCandidates(long()).map((c) => c.id)).toEqual(["c"]);
    const names: Sheet = { id: "n", name: "n", columns: [col("a", "Subject", ["S1", "S2", "S3", "S4"], "X"), col("b", "Before", [1, 2, 3, 4])] };
    expect(splitCandidates(names)).toEqual([]);
    expect(splitDefaults(names)).toBeNull();
  });

  it("proposes the first measurement as X and the last as Y, passing over the replicate counter", () => {
    expect(splitDefaults(long())).toEqual({ byId: "c", xId: "t", yIds: ["v"] });
  });

  it("averages the rows that share an X value and gives the SD", () => {
    const s = long();
    expect(hasRepeatedX(s, "c", "t")).toBe(true);
    const r = splitTable(s, { byId: "c", xId: "t", yIds: ["v"], repeats: "mean" })!;
    expect(r.columns.map((c) => [c.longName, c.designation, c.values])).toEqual([
      ["Time · by Condition", "X", [0, 10]],
      ["Mean of Viability · A", "Y", [11, 22]],
      ["SD of Viability · A", "yErr", [Number(Math.SQRT2.toPrecision(12)), Number(Math.sqrt(8).toPrecision(12))]],
      ["Mean of Viability · B", "Y", [2, 5]],
      ["SD of Viability · B", "yErr", [Number(Math.SQRT2.toPrecision(12)), 0]],
    ]);
    expect(r.plots.map((p) => p.name)).toEqual(["A", "B"]);
    expect(r.plots[0].xColId).toBe(r.columns[0].id);
    expect(r.plots[1].yErrColId).toBe(r.columns[4].id);
    expect(r.columns[1].units).toBe("%");
  });

  it("keeps every row as a point on request, and gives plain groups without X", () => {
    const s = long();
    const pts = splitTable(s, { byId: "c", xId: "t", yIds: ["v"], repeats: "points" })!;
    expect(pts.columns.map((c) => c.values)).toEqual([[0, 0, 10, 10], [10, 12, 20, 24], [1, 3, 5, 5]]);
    expect(pts.plots.every((p) => p.yErrColId === null)).toBe(true);
    const groups = splitTable(s, { byId: "c", xId: null, yIds: ["v"], repeats: "mean" })!;
    expect(groups.columns.map((c) => [c.longName, c.values])).toEqual([["Viability · A", [10, 12, 20, 24]], ["Viability · B", [1, 3, 5, 5]]]);
    expect(groups.plots.every((p) => p.xColId === null)).toBe(true);
  });

  it("gives each group its own X column when the X values differ", () => {
    const s = long();
    s.columns[1].values = [0, 0, 10, 10, 0, 0, 20, 20];
    const r = splitTable(s, { byId: "c", xId: "t", yIds: ["v"], repeats: "mean" })!;
    expect(r.columns.filter((c) => c.designation === "X").map((c) => c.longName)).toEqual(["Time · A", "Time · B"]);
    expect(r.plots[1].xColId).toBe(r.columns.find((c) => c.longName === "Time · B")!.id);
  });

  it("uses the columns of an earlier identical split again", () => {
    const s = long();
    const first = adoptSplitColumns(s, splitTable(s, { byId: "c", xId: "t", yIds: ["v"], repeats: "mean" })!);
    expect(first.append.length).toBe(5);
    s.columns.push(...first.append);
    const again = adoptSplitColumns(s, splitTable(s, { byId: "c", xId: "t", yIds: ["v"], repeats: "mean" })!);
    expect(again.append).toEqual([]);
    expect(again.plots.map((p) => p.yColId)).toEqual(first.plots.map((p) => p.yColId));
    // another split (every point) has columns of the same names: they get new ones
    const other = adoptSplitColumns(s, splitTable(s, { byId: "c", xId: "t", yIds: ["v"], repeats: "points" })!);
    expect(other.append.map((c) => c.longName)).toEqual(["Time · by Condition 2", "Viability · A", "Viability · B"]);
    s.columns.push(...other.append);
    // the numbered column is found again too
    expect(adoptSplitColumns(s, splitTable(s, { byId: "c", xId: "t", yIds: ["v"], repeats: "points" })!).append).toEqual([]);
  });
});
