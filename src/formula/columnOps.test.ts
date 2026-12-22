import { describe, expect, it } from "vitest";
import { useStore } from "../model/store";
import { DELETED_REF_ERROR } from "./engine";

const st = () => useStore.getState();
const sheet = (id: string) => st().project.sheets.find((s) => s.id === id)!;

/** A sheet A = [1, 2], B = [3, 4], C = formula. */
function setup(formula: string): string {
  const id = st().addSheet("Formulas");
  st().setCells(id, [
    { col: 0, row: 0, value: 1 },
    { col: 0, row: 1, value: 2 },
    { col: 1, row: 0, value: 3 },
    { col: 1, row: 1, value: 4 },
  ]);
  st().ensureColumns(id, 3);
  st().updateColumn(id, sheet(id).columns[2].id, { formula });
  return id;
}

describe("column commands keep formulas on their columns", () => {
  it("Insert column before A", () => {
    const id = setup("A*10");
    expect(sheet(id).columns[2].values).toEqual([10, 20]);
    st().addColumn(id, 0);
    expect(sheet(id).columns[3].formula).toBe("B*10");
    expect(sheet(id).columns[3].values).toEqual([10, 20]);
  });

  it("Delete column A", () => {
    const id = setup("A+B");
    st().deleteColumns(id, [0]);
    const c = sheet(id).columns[1];
    expect(c.formulaError).toBe(DELETED_REF_ERROR);
    expect(c.values).toEqual([]);
  });

  it("Move and duplicate columns", () => {
    const id = setup("A+B");
    st().moveColumn(id, 0, 1); // B, A, C
    expect(sheet(id).columns[2].formula).toBe("B+A");
    expect(sheet(id).columns[2].values).toEqual([4, 6]);
    st().moveColumns(id, 2, 0, [2]); // C, B, A
    expect(sheet(id).columns[0].formula).toBe("C+B");
    st().duplicateColumns(id, [1]); // C, B, B copy, A
    expect(sheet(id).columns[0].formula).toBe("D+B");
    expect(sheet(id).columns[0].values).toEqual([4, 6]);
  });

  it("Rename a column that a formula reads by name", () => {
    const id = setup("A*10");
    st().updateColumn(id, sheet(id).columns[0].id, { longName: "Temperature" });
    st().updateColumn(id, sheet(id).columns[2].id, { formula: "Temperature/10 + B" });
    expect(sheet(id).columns[2].values).toEqual([3.1, 4.2]);
    st().updateColumn(id, sheet(id).columns[0].id, { longName: "T" });
    expect(sheet(id).columns[2].formula).toBe("T/10 + B");
    expect(sheet(id).columns[2].formulaError).toBeUndefined();
    expect(sheet(id).columns[2].values).toEqual([3.1, 4.2]);
    // a name a formula cannot use: the letter takes its place
    st().updateColumn(id, sheet(id).columns[0].id, { longName: "Bath temperature" });
    expect(sheet(id).columns[2].formula).toBe("A/10 + B");
    expect(sheet(id).columns[2].values).toEqual([3.1, 4.2]);
  });
});
