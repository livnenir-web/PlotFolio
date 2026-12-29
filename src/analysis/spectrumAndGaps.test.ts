import { describe, expect, it } from "vitest";
import { averageCurves, fftSpectrum } from "./signal";

describe("spectrum of a signal with an offset", () => {
  const t = Array.from({ length: 600 }, (_, i) => i / 1000);
  const y = t.map((v) => 5 + Math.sin(2 * Math.PI * 50 * v)); // 30 whole periods
  it("has the offset at 0, the sine at its frequency and nothing else", () => {
    const s = fftSpectrum(t, y);
    expect(s.freq).toHaveLength(301);
    s.freq.forEach((f, k) => expect(s.amplitude[k]).toBeCloseTo(k === 0 ? 5 : Math.abs(f - 50) < 1e-6 ? 1 : 0, 8));
  });
  it("does not leak the offset through a window", () => {
    const s = fftSpectrum(t, y, "hann");
    expect(s.amplitude[0]).toBeCloseTo(5, 8);
    expect(s.amplitude[1]).toBeLessThan(0.01);
    expect(s.amplitude[30]).toBeCloseTo(1, 2);
  });
  it("equals the sum it stands for, also for a prime number of points", () => {
    const n = 101;
    const x = Array.from({ length: n }, (_, i) => i);
    const v = x.map((i) => Math.sin(i * 1.3) + 0.4 * Math.cos(i * i * 0.01) + 2);
    const mean = v.reduce((a, b) => a + b, 0) / n;
    const s = fftSpectrum(x, v);
    expect(s.freq).toHaveLength(51);
    for (const k of [1, 7, 50]) {
      let re = 0;
      let im = 0;
      v.forEach((a, i) => {
        re += (a - mean) * Math.cos((2 * Math.PI * k * i) / n);
        im -= (a - mean) * Math.sin((2 * Math.PI * k * i) / n);
      });
      expect(s.amplitude[k]).toBeCloseTo((2 * Math.hypot(re, im)) / n, 9);
    }
  });
});

describe("averaging replicates with missing cells", () => {
  const x = [0, 1, 2, 3];
  it("leaves an empty cell out of the mean and the count", () => {
    const r = averageCurves([{ x, y: [1, 2, 3, 4] }, { x, y: [3, 4, NaN, 6] }, { x, y: [2, 3, 7, 5] }]);
    expect(r.n).toEqual([3, 3, 2, 3]);
    expect(r.mean[2]).toBe(5);
    expect(r.sd[2]).toBeCloseTo(Math.sqrt(8), 12);
  });
  it("still interpolates between the points of a curve measured elsewhere", () => {
    const r = averageCurves([{ x, y: [0, 1, 2, 3] }, { x: [0.5, 2.5], y: [2.5, 4.5] }]);
    const i = r.x.indexOf(1);
    expect(r.n[i]).toBe(2);
    expect(r.mean[i]).toBe(2);
  });
});
