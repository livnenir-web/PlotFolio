import { describe, expect, it } from "vitest";
import { comparableHistograms, histogramBins as binsOf, defaultHistogramOptions as histDefaults } from "./data";
import type { Plot as TestPlot } from "../model/types";

describe("histograms that can be compared", () => {
  it("gives histograms that share a range the same bin edges", () => {
    const o = { ...histDefaults(), binCount: 4 };
    const a = binsOf([1, 2, 3], o, [0, 8]);
    const b = binsOf([6, 7, 8], { ...o }, [0, 8]);
    expect(a.map((x) => [x.x0, x.x1])).toEqual(b.map((x) => [x.x0, x.x1]));
    expect(a.map((x) => x.count)).toEqual([1, 2, 0, 0]);
    // without the shared range each keeps the range of its own values
    expect(binsOf([1, 2, 3], { ...o })[0].x0).toBe(1);
  });
  it("starts several histograms with shared bins and see-through bars, and leaves one alone", () => {
    const mk = (): TestPlot => ({ type: "histogram", histogram: histDefaults() }) as unknown as TestPlot;
    const two = [mk(), mk()];
    comparableHistograms(two, [[1, 2, 3, 4, 5, 6, 7, 8], [3, 4, 5, 6, 7, 8, 9, 40]]);
    expect(two.every((p) => p.histogram!.sharedBins && p.histogram!.fillOpacity === 0.5)).toBe(true);
    expect(two[0].histogram!.binCount).toBe(two[1].histogram!.binCount);
    const one = [mk()];
    comparableHistograms(one, [[1, 2, 3]]);
    expect(one[0].histogram!.sharedBins).toBeUndefined();
  });
});
