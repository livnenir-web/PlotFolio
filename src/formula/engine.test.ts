import { describe, expect, it } from "vitest";
import { DELETED_REF_ERROR, buildNameMap, evaluateFormula, recalculateSheet, remapFormulaReferences, rewriteFormulaRefs } from "./engine";
import { newColumn, newSheet } from "../model/defaults";
import type { Sheet } from "../model/types";

function sheetWith(values: Record<string, (number | string | null)[]>, longNames: string[] = []): Sheet {
  const s = newSheet("t");
  s.columns = Object.values(values).map((v, i) => {
    const c = newColumn("Y");
    c.values = v;
    c.longName = longNames[i] ?? "";
    return c;
  });
  return s;
}

describe("evaluateFormula", () => {
  it("evaluates per-row arithmetic on column letters", () => {
    const s = sheetWith({ A: [1, 2, 3], B: [10, 20, 30] });
    expect(evaluateFormula("A*2 + B", s.columns, 3).values).toEqual([12, 24, 36]);
  });

  it("supports long names, row index i and row count n", () => {
    const s = sheetWith({ A: [60, 120, 180] }, ["Time"]);
    expect(evaluateFormula("Time/60", s.columns, 3).values).toEqual([1, 2, 3]);
    expect(evaluateFormula("i", s.columns, 3).values).toEqual([1, 2, 3]);
    expect(evaluateFormula("n", s.columns, 3).values).toEqual([3, 3, 3]);
  });

  it("folds aggregates over whole columns", () => {
    const s = sheetWith({ A: [1, 2, 3, 4] });
    expect(evaluateFormula("A/max(A)", s.columns, 4).values).toEqual([0.25, 0.5, 0.75, 1]);
    expect(evaluateFormula("A - mean(A)", s.columns, 4).values).toEqual([-1.5, -0.5, 0.5, 1.5]);
    expect(evaluateFormula("mean(A*2)", s.columns, 4).values).toEqual([5, 5, 5, 5]);
  });

  it("handles nested aggregates and std", () => {
    const s = sheetWith({ A: [2, 4, 4, 4, 5, 5, 7, 9] });
    const r = evaluateFormula("(A - mean(A))/std(A)", s.columns, 8).values as number[];
    expect(r[0]).toBeCloseTo((2 - 5) / Math.sqrt(32 / 7), 10);
  });

  it("returns null for missing cells and reports syntax errors", () => {
    const s = sheetWith({ A: [1, null, 3] });
    expect(evaluateFormula("A*2", s.columns, 3).values).toEqual([2, null, 6]);
    const bad = evaluateFormula("A*(2", s.columns, 3);
    expect(bad.error).toBeTruthy();
    expect(bad.values).toEqual([null, null, null]);
  });

  it("applies math functions", () => {
    const s = sheetWith({ A: [1, 10, 100] });
    expect(evaluateFormula("log10(A)", s.columns, 3).values).toEqual([0, 1, 2]);
    expect(evaluateFormula("sqrt(A)", s.columns, 3).values).toEqual([1, Math.sqrt(10), 10]);
  });
});

describe("recalculateSheet", () => {
  it("recalculates dependent formula columns in order", () => {
    const s = sheetWith({ A: [1, 2, 3], B: [], C: [] });
    s.columns[1].formula = "A*10";
    s.columns[2].formula = "B+1";
    recalculateSheet(s);
    expect(s.columns[1].values).toEqual([10, 20, 30]);
    expect(s.columns[2].values).toEqual([11, 21, 31]);
  });

  it("flags circular references", () => {
    const s = sheetWith({ A: [1], B: [], C: [] });
    s.columns[1].formula = "C+1";
    s.columns[2].formula = "B+1";
    recalculateSheet(s);
    expect(s.columns[1].formulaError).toBe("Circular reference");
    expect(s.columns[2].formulaError).toBe("Circular reference");
  });

  it("uses sheet row count when no columns are referenced", () => {
    const s = sheetWith({ A: [1, 2, 3, 4], B: [] });
    s.columns[1].formula = "i^2";
    recalculateSheet(s);
    expect(s.columns[1].values).toEqual([1, 4, 9, 16]);
  });
});

describe("recalculateSheet errors", () => {
  it("keeps the error of a formula that is not re-evaluated", () => {
    const s = sheetWith({ A: [1, 2], B: [], C: [1], D: [] });
    s.columns[1].formula = "A*foo";
    s.columns[3].formula = "C*2";
    recalculateSheet(s);
    expect(s.columns[1].formulaError).toBeTruthy();
    // an edit of C re-evaluates D only; B keeps its message
    s.columns[2].values = [5];
    recalculateSheet(s, new Set([2]));
    expect(s.columns[3].values).toEqual([10]);
    expect(s.columns[1].formulaError).toBeTruthy();
  });

  it("leaves no stale values in a circular reference", () => {
    const s = sheetWith({ A: [1], B: [7], C: [8] });
    s.columns[1].formula = "C+1";
    s.columns[2].formula = "B+1";
    recalculateSheet(s);
    expect(s.columns[1].values).toEqual([]);
  });
});

describe("formula references when columns move", () => {
  it("rewrites column letters but not function names, strings or numbers", () => {
    const s = sheetWith({ A: [1], B: [2] });
    const names = buildNameMap(s.columns);
    const swap = (n: string) => (n === "A" ? "B" : n === "B" ? "A" : undefined);
    expect(rewriteFormulaRefs("A*10 + log10(B)", names, swap)).toBe("B*10 + log10(A)");
    expect(rewriteFormulaRefs('A + "A" + 2e3*B', names, swap)).toBe('B + "A" + 2e3*A');
    expect(rewriteFormulaRefs("mean(A)/max(B)", names, swap)).toBe("mean(B)/max(A)");
    // a syntax error: identifiers naming columns are still followed
    expect(rewriteFormulaRefs("A*(B", names, swap)).toBe("B*(A");
  });

  /** Applies a column change to the sheet the way the store does: remap, then recalculate everything. */
  function change(s: Sheet, edit: (cols: Sheet["columns"]) => Sheet["columns"]) {
    const before = s.columns.slice();
    s.columns = edit(s.columns.slice());
    remapFormulaReferences(before, s.columns);
    recalculateSheet(s);
  }

  it("keeps a formula on its column when a column is inserted before it", () => {
    const s = sheetWith({ A: [1, 2], B: [], C: [] });
    s.columns[2].formula = "A*10";
    recalculateSheet(s);
    change(s, (c) => [newColumn("Y"), ...c]);
    expect(s.columns[3].formula).toBe("B*10");
    expect(s.columns[3].values).toEqual([10, 20]);
  });

  it("reports a formula that read a deleted column", () => {
    const s = sheetWith({ A: [1, 2], B: [3, 4], C: [] });
    s.columns[2].formula = "A+B";
    recalculateSheet(s);
    expect(s.columns[2].values).toEqual([4, 6]);
    change(s, (c) => c.slice(1));
    expect(s.columns[1].formula).toBe("deleted_column+A");
    expect(s.columns[1].formulaError).toBe(DELETED_REF_ERROR);
    expect(s.columns[1].values).toEqual([]);
  });

  it("follows moved columns and keeps long names", () => {
    const s = sheetWith({ A: [1, 2], B: [10, 20], C: [] }, ["Time", "", ""]);
    s.columns[2].formula = "Time + B";
    recalculateSheet(s);
    change(s, (c) => [c[1], c[2], c[0]]);
    expect(s.columns[1].formula).toBe("Time + A");
    expect(s.columns[1].values).toEqual([11, 22]);
  });

  it("gives a duplicated formula column the same references", () => {
    const s = sheetWith({ A: [1], B: [2], C: [] });
    s.columns[2].formula = "B*2";
    recalculateSheet(s);
    const copy = { ...s.columns[0], id: "copy" };
    change(s, (c) => [c[0], copy, ...c.slice(1)]);
    expect(s.columns[3].formula).toBe("C*2");
    expect(s.columns[3].values).toEqual([4]);
  });
});
