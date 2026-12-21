import { describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS, applyCurveOp } from "./ops";
import { SharedAxes, uniqueColumnNames } from "./results";
import { fftSpectrum, finiteExtent, normalize, onValidPoints, savitzkyGolay, validPairs } from "./signal";
import { newColumn } from "../model/defaults";

const o = { ...DEFAULT_OPTIONS };
const x = Array.from({ length: 11 }, (_, i) => i); // 0 … 10
const line = x.map((v) => 3 * v + 1);

/** y with row `row` emptied, as an excluded point leaves it. */
const gap = (y: number[], row: number) => y.map((v, i) => (i === row ? NaN : v));

describe("analysis skips empty cells", () => {
  it("smooths across an excluded point without losing its neighbors", () => {
    const y = gap(line, 5);
    const sg = applyCurveOp("smooth", x, y, { ...o, method: "sg", window: 5, order: 2 });
    expect(sg.length).toBe(11);
    expect(Number.isNaN(sg[5])).toBe(true); // the excluded row stays empty
    // every other row has a value: the smoothing of the points without the gap, each on its own row
    const rows = [0, 1, 2, 3, 4, 6, 7, 8, 9, 10];
    const own = savitzkyGolay(rows.map((i) => line[i]), 5, 2);
    rows.forEach((row, k) => expect(sg[row]).toBe(own[k]));
    // away from the gap and the edges, a straight line stays straight
    for (const i of [2, 8]) expect(sg[i]).toBeCloseTo(line[i], 9);
  });

  it("smooths a column shorter than its sheet up to its last point", () => {
    const y = [...line.slice(0, 8), NaN, NaN, NaN]; // padded with empty cells
    const sg = applyCurveOp("smooth", x, y, { ...o, method: "sg", window: 5, order: 2 });
    for (let i = 0; i < 8; i++) expect(Number.isFinite(sg[i])).toBe(true);
    for (let i = 2; i < 6; i++) expect(sg[i]).toBeCloseTo(line[i], 9);
    expect(sg.slice(8).every(Number.isNaN)).toBe(true);
  });

  it("differentiates with the neighbors of a gap kept", () => {
    const d = applyCurveOp("derivative", x, gap(line, 5), o);
    for (const i of [0, 1, 2, 3, 4, 6, 7, 8, 9, 10]) expect(d[i]).toBeCloseTo(3, 12);
    expect(Number.isNaN(d[5])).toBe(true);
  });

  it("integrates over the gap instead of dropping both intervals", () => {
    const xs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const ones = xs.map(() => 1);
    // y = x: ∫0..10 = 50; with x = 5 excluded the trapezoid 4 → 6 still covers it exactly
    const I = applyCurveOp("integrate", xs, gap(xs, 5), o);
    expect(I[10]).toBeCloseTo(50, 12);
    expect(Number.isNaN(I[5])).toBe(true);
    expect(applyCurveOp("integrate", xs, gap(ones, 3), o)[10]).toBeCloseTo(10, 12);
  });

  it("puts every result back on its own row", () => {
    const out = onValidPoints([1, 2, NaN, 4, 5], [10, NaN, 30, 40, 50], (cx, cy) => cy.map((v, i) => v + cx[i]));
    expect(out.map((v) => (Number.isNaN(v) ? null : v))).toEqual([11, null, null, 44, 55]);
    expect(validPairs([1, 2, NaN, 4], [10, NaN, 30, 40, 50])).toEqual({ x: [1, 4], y: [10, 40] });
  });

  it("normalizes over the points only", () => {
    const n = applyCurveOp("normalize", x, gap(line, 0), { ...o, normMode: "first" });
    expect(Number.isNaN(n[0])).toBe(true);
    expect(n[1]).toBe(1);
  });
});

describe("large data", () => {
  it("finds the extent of a million values without spreading them", () => {
    const big = Array.from({ length: 1_000_000 }, (_, i) => Math.sin(i));
    big[123] = 5;
    big[456] = -5;
    big[789] = NaN;
    expect(finiteExtent(big)).toEqual([-5, 5]);
    expect(normalize(big, "max")[123]).toBe(1);
  });
});

describe("FFT of curves sharing an X column", () => {
  it("gives each spectrum its own frequencies when the lengths differ", () => {
    const t = Array.from({ length: 256 }, (_, i) => i / 1000); // 1 kHz sampling
    const sig = t.map((v) => Math.sin(2 * Math.PI * 50 * v));
    const long = fftSpectrum(t, sig);
    const short = fftSpectrum(t.slice(0, 128), sig.slice(0, 128));
    const axes = new SharedAxes<string>();
    axes.add("sheet:x", long.freq, "freq 1");
    expect(axes.find("sheet:x", short.freq)).toBeUndefined();
    expect(axes.find("sheet:x", [...long.freq])).toBe("freq 1");
    expect(axes.find("other:x", long.freq)).toBeUndefined();
    // each peak sits at 50 Hz on its own frequency axis
    const peak = (s: { freq: number[]; amplitude: number[] }) => s.freq[s.amplitude.indexOf(s.amplitude.reduce((a, b) => Math.max(a, b), 0))];
    expect(Math.abs(peak(long) - 50)).toBeLessThan(4);
    expect(Math.abs(peak(short) - 50)).toBeLessThan(8);
  });
});

describe("result column names", () => {
  it("are unique within the sheet", () => {
    const existing = [{ longName: "V (smoothed)" }, { longName: "V (smoothed) 2" }, { longName: "Time" }];
    const a = newColumn("Y");
    a.longName = "V (smoothed)";
    const b = newColumn("Y");
    b.longName = "V (smoothed)";
    const c = newColumn("Y");
    c.longName = "Signal × 2";
    const added = uniqueColumnNames(existing, [a, b, c]);
    expect([a.longName, b.longName, c.longName]).toEqual(["V (smoothed) 3", "V (smoothed) 4", "Signal × 2"]);
    expect(added).toEqual([" 3", " 4", ""]);
  });
});
