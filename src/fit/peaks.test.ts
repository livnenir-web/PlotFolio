import { describe, expect, it } from "vitest";
import { startBinCount } from "../graph/data";
import { digitsForError, equationText, fitLabelText, formatValueError, syncPeakLabels } from "./label";
import { countPeaks, guessAt, guessPeaks, parsePeaksId, peakAreas, peakComponents, peaksDef, peaksId, type PeaksSetup } from "./peaks";
import { curveXs, refineXs } from "./engine";
import { fitWithRetries } from "./runFit";
import type { FitSpec, Layer, Plot } from "../model/types";

/** A small seeded generator (mulberry32) with Gaussian noise. */
function noise(seed: number) {
  let a = seed;
  const u = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
}
const xs = Array.from({ length: 601 }, (_, i) => 400 + i * 0.5);
const two: PeaksSetup = { shape: "gauss", n: 2, baseline: "line" };
// overlapping, on a slope (like qa's spectrum_two_peaks)
const truth = [520, 800, 28.26, 560, 350, 42.39, 30, 0.05];
const data = (s: PeaksSetup, p: number[], sd: number, seed = 1) => {
  const r = noise(seed);
  return xs.map((x) => peaksDef(s).fn(x, p) + sd * r());
};
const none = (n: number) => new Array(n).fill(false);

describe("peaks", () => {
  it("reads and writes the function id", () => {
    expect(parsePeaksId(peaksId(two))).toEqual(two);
    expect(parsePeaksId("gaussian")).toBeNull();
  });

  it("finds two overlapping peaks on a sloping baseline without start values", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const y = data(two, truth, 10, seed);
      expect(countPeaks(xs, y, "gauss", "line")).toBe(2);
      const def = peaksDef(two);
      const { result } = fitWithRetries(def, { x: xs, y }, def.guess(xs, y), none(8), false);
      expect(result.converged).toBe(true);
      truth.forEach((t, i) => expect(Math.abs(result.params[i] - t)).toBeLessThan(5 * result.errors[i]));
      const [a1] = peakAreas(def.id, result.params, result.cov);
      expect(Math.abs(a1.value - 800 * 28.26 * 1.0644670194312262)).toBeLessThan(5 * a1.error);
      expect(a1.error).toBeGreaterThan(0);
    }
  });

  it("does not see peaks in noise around one, and finds dips and Lorentzians", () => {
    const one: PeaksSetup = { shape: "gauss", n: 1, baseline: "const" };
    expect(countPeaks(xs, data(one, [500, 100, 30, 5], 5), "gauss", "const")).toBe(1);
    expect(countPeaks(xs, data(one, [500, 100, 30, 5], 0), "gauss", "const")).toBe(1);
    const dip = data(one, [600, -40, 20, 100], 2);
    const g = guessPeaks(xs, dip, one);
    expect(g[0]).toBeCloseTo(600, 0);
    expect(g[1]).toBeLessThan(-30);
    const lor: PeaksSetup = { shape: "lorentz", n: 3, baseline: "const" };
    const y = data(lor, [450, 100, 10, 520, 60, 14, 610, 80, 12, 10], 1.5);
    expect(countPeaks(xs, y, "lorentz", "const")).toBe(3);
    const c = guessPeaks(xs, y, lor);
    expect([c[0], c[3], c[6]].map(Math.round)).toEqual([450, 520, 610]);
  });

  it("does not depend on the units of the data", () => {
    const y = data(two, truth, 10);
    for (const [kx, ky] of [[1e-9, 1], [1, 1e-12], [1e6, 1e9]]) {
      const X = xs.map((v) => v * kx);
      const Y = y.map((v) => v * ky);
      expect(countPeaks(X, Y, "gauss", "line")).toBe(2);
      const def = peaksDef(two);
      const { result } = fitWithRetries(def, { x: X, y: Y }, def.guess(X, Y), none(8), false);
      expect(result.params[0] / kx).toBeCloseTo(520, 0);
      expect(result.params[4] / ky / 350).toBeCloseTo(1, 1);
    }
  });

  it("starts from clicked places, and reports a width as positive", () => {
    const y = data(two, truth, 10);
    const g = guessAt(xs, y, two, [563, 518]);
    expect([g[0], g[3]]).toEqual([518, 563]);
    const def = peaksDef(two, [563, 518]);
    const start = def.guess(xs, y);
    start[2] = -start[2];
    const { result } = fitWithRetries(def, { x: xs, y }, start, none(8), false);
    expect(result.params[0]).toBeCloseTo(520, 0);
    expect(result.params[2]).toBeGreaterThan(0);
  });

  it("draws each peak on the baseline: the parts add up to the curve", () => {
    const def = peaksDef(two);
    const fit = { functionId: def.id, params: truth, curveX: xs, curveY: xs.map((x) => def.fn(x, truth)) } as unknown as FitSpec;
    const c = peakComponents(fit)!;
    expect(c.peaks).toHaveLength(2);
    xs.forEach((_, i) => expect(c.peaks[0][i] + c.peaks[1][i] - c.base[i]).toBeCloseTo(fit.curveY![i], 8));
  });

  it("labels: areas in the results, short text for the equation, centers that follow the fit", () => {
    const def = peaksDef(two);
    const cov = Array.from({ length: 8 }, (_, i) => Array.from({ length: 8 }, (_, j) => (i === j ? 0.01 : 0)));
    const fit = { functionId: def.id, expression: def.expression, paramNames: def.params, params: truth, errors: truth.map(() => 0.1), stats: { covariance: cov, rSquared: 0.99 } } as unknown as FitSpec;
    const text = fitLabelText(fit, { equation: true, values: true, r2: false, digits: 3 });
    expect(text).toContain("2 Gaussian peaks on a straight baseline");
    expect(text).toContain("center 1 = 520.0 ± 0.1");
    expect(text).toMatch(/area 2 = \d+ ± \d+/);
    const label = (n: number, t: string, own = t) => ({ id: `${n}${t}`, text: t, peakOf: { id: "f", n, text: own } });
    const layer = { texts: [label(0, "519.0"), label(1, "by hand", "561.0"), label(2, "600.0")] } as unknown as Layer;
    syncPeakLabels(layer, { id: "f", fit } as unknown as Plot);
    expect(layer.texts.map((t) => t.text)).toEqual(["520.0", "by hand"]);
    // a refit that moves the peaks takes the labels tied to the data along, by what center and height moved
    const moved = { ...fit, params: truth.map((v, i) => (i === 0 ? v + 10 : i === 1 ? v + 5 : v)) } as FitSpec;
    const tied = { texts: [{ ...label(0, "520.0"), coord: "data", xMm: 521, yMm: 830 }, { ...label(1, "561.0"), xMm: 40, yMm: 12 }] } as unknown as Layer;
    syncPeakLabels(tied, { id: "f", fit: moved } as unknown as Plot, fit);
    expect([tied.texts[0].xMm, tied.texts[0].yMm]).toEqual([531, 835]);
    expect([tied.texts[1].xMm, tied.texts[1].yMm]).toEqual([40, 12]); // a label in page mm stays
  });
});

describe("values are never rounded coarser than their error", () => {
  it("adds digits when the error is small", () => {
    expect(formatValueError(1583.388, 0.0539, 3)).toBe("1583.39 ± 0.05");
    expect(formatValueError(519.951, 0.079, 3)).toBe("519.95 ± 0.08");
    expect(formatValueError(0.020735, 0.00047, 3)).toBe("0.0207 ± 0.0005");
    expect(formatValueError(2982.04, 10.3, 3)).toBe("2980 ± 10");
    expect(formatValueError(15833, 23, 3)).toBe("15830 ± 23");
    expect(formatValueError(3.2045e-7, 4e-11, 3)).toBe("(3.2045 ± 0.0004)×10^{\u22127}");
    expect(digitsForError(0, 1, 3)).toBe(3);
  });
  it("uses the same digits in the equation", () => {
    const fit = { functionId: "linear", expression: "a*x + b", paramNames: ["a", "b"], params: [1583.388, 2], errors: [0.054, 0.5] } as unknown as FitSpec;
    expect(equationText(fit, 3)).toBe("y = 1583.39 x + 2.00");
  });
});

describe("startBinCount", () => {
  it("grows with the data and stays sensible", () => {
    const r = noise(7);
    const v = Array.from({ length: 5000 }, () => r());
    expect(startBinCount(v)).toBeGreaterThan(25);
    expect(startBinCount(v)).toBeLessThanOrEqual(100);
    expect(startBinCount(v.slice(0, 12))).toBeGreaterThanOrEqual(5);
    expect(startBinCount([3, 3, 3])).toBe(10);
    expect(startBinCount([null, "x"])).toBe(10);
  });
});

describe("peaks on a tilted baseline", () => {
  const x = Array.from({ length: 301 }, (_, i) => i / 3);
  const curve = (s: PeaksSetup, p: number[], sd: number, seed: number, unit = 1) => {
    const r = noise(seed);
    return x.map((v) => unit * (peaksDef(s).fn(v, p) + sd * r()));
  };
  const one: PeaksSetup = { shape: "gauss", n: 1, baseline: "line" };
  it("finds one peak on a rising line, and a dip on a falling one", () => {
    for (const [h, slope] of [[40, 0.5], [40, 2], [-40, -2], [40, -1]]) {
      const y = curve(one, [50, h, 10, 100, slope], 1, 3);
      expect(countPeaks(x, y, "gauss", "line")).toBe(1);
      const g = guessPeaks(x, y, one);
      expect(g[0]).toBeCloseTo(50, 0);
      expect(g[1] / h).toBeCloseTo(1, 1);
    }
  });
  it("finds two peaks on a steep line, in any units", () => {
    for (const unit of [1, 1e-12]) {
      const y = curve(two, [30, 40, 8, 60, 60, 10, 10, 3], 1, 5, unit);
      expect(countPeaks(x, y, "gauss", "line")).toBe(2);
      const g = guessPeaks(x, y, two);
      expect(g[0]).toBeCloseTo(30, 0);
      expect(g[3]).toBeCloseTo(60, 0);
    }
  });
  it("has no areas for the result of another function", () => {
    expect(() => peakAreas("peaks:gauss:3:line", [1, 2, 3], [[1]])).not.toThrow();
  });
});

describe("the drawn curve", () => {
  it("reaches the top of narrow peaks and leaves smooth curves as they were", () => {
    const lor: PeaksSetup = { shape: "lorentz", n: 2, baseline: "none" };
    const p = [28.4404, 1000, 0.15, 56.0989, 350, 0.2];
    const f = (v: number) => peaksDef(lor).fn(v, p);
    const even = curveXs(10, 80);
    const xs = refineXs(even, f, [28.4404, 56.0989]);
    expect(Math.max(...even.map(f))).toBeLessThan(900);
    expect(Math.max(...xs.map(f))).toBeGreaterThan(999);
    expect(xs.length).toBeLessThan(700);
    expect(xs.every((v, i) => i === 0 || v > xs[i - 1])).toBe(true);
    const smooth = curveXs(0, 10);
    expect(refineXs(smooth, (v) => Math.exp(-v / 2), [])).toEqual(smooth);
  });
});
