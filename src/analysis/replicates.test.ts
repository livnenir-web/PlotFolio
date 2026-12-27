import { describe, expect, it } from "vitest";
import { replicateGroups, replicateStem } from "./replicates";

const g = (...n: string[]) => replicateGroups(n);
describe("replicates by name", () => {
  it("reads the group from the usual ways to number a replicate", () => {
    for (const n of ["WT r1", "WT 1", "WT_1", "WT-rep2", "WT (3)", "WT #2", "WT replicate 1", "WT n=1".replace("=", ""), "WT a", "WT_B"]) expect(replicateStem(n)).toBe("WT");
    expect(replicateStem("pBAD-gfp r3")).toBe("pBAD-gfp");
    expect(replicateStem("10 nM r1")).toBe("10 nM");
    expect(replicateStem("Control")).toBe("Control");
    expect(replicateStem("Enzyme1")).toBe("Enzyme");
  });
  it("proposes groups only when the names clearly form them", () => {
    expect(g("WT r1", "WT r2", "ΔrpoS r1", "ΔrpoS r2")).toEqual(["WT", "WT", "ΔrpoS", "ΔrpoS"]);
    expect(g("WT", "WT", "KO", "KO")).toEqual(["WT", "WT", "KO", "KO"]);
    expect(g("WT r1", "WT r2", "WT r3")).toBeNull(); // one group: the ordinary average
    expect(g("Dose 10", "Dose 20", "pH 5", "pH 6")).toBeNull(); // values, not replicates
    expect(g("WT r1", "WT r2", "Blank")).toBeNull();
    expect(g("A", "B", "C")).toBeNull();
    expect(g("Rep 1", "Rep 2")).toBeNull();
  });
});
