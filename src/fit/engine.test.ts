import { describe, expect, it } from "vitest";
import { fitCurve, predictWithBand, tQuantile } from "./engine";
import { BUILTIN_FUNCTIONS, compileCustom, dominantPeriod, polynomialDef, sineAt } from "./functions";

const byId = (id: string) => BUILTIN_FUNCTIONS.find((f) => f.id === id)!;

describe("fitCurve", () => {
  it("recovers an exact exponential decay", () => {
    const def = byId("expDecay");
    const x = Array.from({ length: 50 }, (_, i) => i * 0.2);
    const y = x.map((v) => 0.5 + 3 * Math.exp(-v / 2.5));
    const r = fitCurve(def, { x, y }, def.guess(x, y));
    expect(r.converged).toBe(true);
    expect(r.params[0]).toBeCloseTo(0.5, 6);
    expect(r.params[1]).toBeCloseTo(3, 6);
    expect(r.params[2]).toBeCloseTo(2.5, 6);
    expect(r.rSquared).toBeCloseTo(1, 8);
  });

  it("matches the closed-form linear regression and its standard errors", () => {
    const def = byId("linear");
    const x = [1, 2, 3, 4, 5];
    const y = [2.1, 3.9, 6.2, 7.8, 10.1];
    const r = fitCurve(def, { x, y }, def.guess(x, y));
    // slope 1.99, intercept 0.05 (from normal equations)
    expect(r.params[0]).toBeCloseTo(1.99, 10);
    expect(r.params[1]).toBeCloseTo(0.05, 10);
    // standard error of slope = sqrt(s² / Sxx), s² = SSres/(n-2)
    const ssRes = r.residuals.reduce((a, b) => a + b * b, 0);
    const s2 = ssRes / 3;
    const sxx = 10;
    expect(r.errors[0]).toBeCloseTo(Math.sqrt(s2 / sxx), 8);
    expect(r.dof).toBe(3);
  });

  it("fits a gaussian with noise reasonably", () => {
    const def = byId("gaussian");
    const x = Array.from({ length: 101 }, (_, i) => -5 + i * 0.1);
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.02;
    const y = x.map((v) => 0.1 + 2 * Math.exp(-((v - 0.7) ** 2) / (2 * 0.8 ** 2)) + rnd());
    const r = fitCurve(def, { x, y }, def.guess(x, y));
    expect(r.params[2]).toBeCloseTo(0.7, 2);
    expect(Math.abs(r.params[3])).toBeCloseTo(0.8, 2);
    expect(r.params[1]).toBeCloseTo(2, 1);
  });

  it("uses weights when requested", () => {
    const def = byId("linear");
    const x = [0, 1, 2, 3];
    const y = [0, 1, 2, 10];
    const sigma = [0.1, 0.1, 0.1, 100];
    const r = fitCurve(def, { x, y, sigma }, [0, 0], { weighted: true });
    expect(r.params[0]).toBeCloseTo(1, 3);
    expect(r.params[1]).toBeCloseTo(0, 3);
  });

  it("supports polynomial and custom expressions", () => {
    const poly = polynomialDef(2);
    const x = [0, 1, 2, 3, 4];
    const y = x.map((v) => 1 + 2 * v + 0.5 * v * v);
    const r = fitCurve(poly, { x, y }, poly.guess(x, y));
    expect(r.params.map((p) => Number(p.toFixed(8)))).toEqual([1, 2, 0.5]);

    const custom = compileCustom("a*exp(-x/t) + y0");
    expect(custom.params).toEqual(["a", "t", "y0"]);
    const yc = x.map((v) => 4 * Math.exp(-v / 1.5) + 1);
    const rc = fitCurve(custom, { x, y: yc }, [1, 1, 0]);
    expect(rc.params[0]).toBeCloseTo(4, 4);
    expect(rc.params[1]).toBeCloseTo(1.5, 4);
    expect(rc.params[2]).toBeCloseTo(1, 4);
  });

  it("keeps fixed parameters fixed", () => {
    const def = byId("linear");
    const r = fitCurve(def, { x: [0, 1, 2], y: [1, 3, 5] }, [0, 0.5], { fixed: [false, true] });
    expect(r.params[1]).toBe(0.5);
    expect(r.errors[1]).toBe(0);
  });
});

describe("statistics helpers", () => {
  it("computes t quantiles", () => {
    expect(tQuantile(0.975, 10)).toBeCloseTo(2.228, 3);
    expect(tQuantile(0.975, 3)).toBeCloseTo(3.182, 3);
    expect(tQuantile(0.975, 1e7)).toBeCloseTo(1.96, 2);
  });

  it("builds a confidence band around the fit", () => {
    const def = byId("linear");
    const x = [1, 2, 3, 4, 5];
    const y = [2.1, 3.9, 6.2, 7.8, 10.1];
    const r = fitCurve(def, { x, y }, def.guess(x, y));
    const b = predictWithBand(def, r.params, r.cov, r.dof, [3]);
    expect(b.y[0]).toBeCloseTo(6.02, 10);
    expect(b.upper[0]).toBeGreaterThan(b.y[0]);
    expect(b.lower[0]).toBeLessThan(b.y[0]);
    // band at the mean x = t * s / sqrt(n)
    const ssRes = r.residuals.reduce((a, c) => a + c * c, 0);
    const s = Math.sqrt(ssRes / 3);
    expect(b.upper[0] - b.y[0]).toBeCloseTo((tQuantile(0.975, 3) * s) / Math.sqrt(5), 6);
  });
});

describe("peak fits from automatic guesses", () => {
  const noisy = (fn: (x: number) => number, n = 120, x0 = -5, x1 = 5) => {
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.05;
    const x = Array.from({ length: n }, (_, i) => x0 + ((x1 - x0) * i) / (n - 1));
    return { x, y: x.map((v) => fn(v) + rnd()) };
  };
  it("fits a Lorentzian peak on a baseline", () => {
    const def = byId("lorentzian");
    const { x, y } = noisy((v) => 1 + (2 * 1.5 / Math.PI) * (0.8 / (4 * (v - 0.6) ** 2 + 0.64)));
    const r = fitCurve(def, { x, y }, def.guess(x, y));
    expect(r.params[2]).toBeCloseTo(0.6, 1);
    expect(Math.abs(r.params[3])).toBeCloseTo(0.8, 1);
    expect(r.rSquared).toBeGreaterThan(0.95);
  });
  it("fits a Gaussian dip (negative amplitude)", () => {
    const def = byId("gaussian");
    const { x, y } = noisy((v) => 3 - 2 * Math.exp(-((v + 1) ** 2) / (2 * 0.5 ** 2)));
    const r = fitCurve(def, { x, y }, def.guess(x, y));
    expect(r.params[1]).toBeCloseTo(-2, 1);
    expect(r.params[2]).toBeCloseTo(-1, 1);
    expect(r.rSquared).toBeGreaterThan(0.95);
  });
});

describe("fit on the log scale", () => {
  const power = BUILTIN_FUNCTIONS.find((f) => f.id === "power")!;
  // multiplicative noise over many decades: plain least squares only sees the largest values
  const x = Array.from({ length: 40 }, (_, i) => Math.pow(10, -2 + (i * 6) / 39));
  const wobble = (i: number) => 1 + 0.12 * Math.sin(i * 12.9898) * Math.cos(i * 4.1);
  const y = x.map((v, i) => 0.0032 * Math.pow(v, -1.7) * wobble(i));

  it("is ordinary least squares of log y against log x for a power law", () => {
    const r = fitCurve(power, { x, y }, power.guess(x, y), { scale: "log" });
    // the reference: a straight line through (ln x, ln y)
    const lx = x.map(Math.log);
    const ly = y.map(Math.log);
    const n = x.length;
    const mx = lx.reduce((a, b) => a + b, 0) / n;
    const my = ly.reduce((a, b) => a + b, 0) / n;
    const sxx = lx.reduce((a, v) => a + (v - mx) ** 2, 0);
    const slope = lx.reduce((a, v, i) => a + (v - mx) * (ly[i] - my), 0) / sxx;
    const ss = lx.reduce((a, v, i) => a + (ly[i] - my - slope * (v - mx)) ** 2, 0);
    expect(r.params[1]).toBeCloseTo(slope, 8);
    expect(r.params[0]).toBeCloseTo(Math.exp(my - slope * mx), 8);
    expect(r.errors[1]).toBeCloseTo(Math.sqrt(ss / (n - 2) / sxx), 8);
    expect(r.scale).toBe("log");
    // R² refers to log y; `fitted` stays in y, `residuals` are differences of logs
    expect(r.rSquared).toBeGreaterThan(0.999);
    expect(r.fitted[0]).toBeCloseTo(r.params[0] * Math.pow(x[0], r.params[1]), 10);
    expect(r.residuals[0]).toBeCloseTo(Math.log(y[0]) - Math.log(r.fitted[0]), 10);
    expect(Math.abs(r.params[1] + 1.7)).toBeLessThan(3 * r.errors[1]);
  });

  it("leaves the plain fit as it was when no scale is asked for", () => {
    const a = fitCurve(power, { x, y }, power.guess(x, y));
    const b = fitCurve(power, { x, y }, power.guess(x, y), { scale: "linear" });
    expect(a.params).toEqual(b.params);
    expect(a.errors).toEqual(b.errors);
    expect(a.scale).toBeUndefined();
  });

  it("leaves out points with y of zero or below and counts them", () => {
    const y2 = [...y];
    y2[3] = 0;
    y2[7] = -1;
    const r = fitCurve(power, { x, y: y2 }, power.guess(x, y), { scale: "log" });
    expect(r.leftOutLog).toBe(2);
    expect(r.n).toBe(38);
    expect(r.params[1]).toBeCloseTo(-1.7, 1);
  });

  it("weights by the relative error (σ / y)", () => {
    const sigma = y.map((v) => 0.12 * v);
    const w = fitCurve(power, { x, y, sigma }, power.guess(x, y), { scale: "log", weighted: true });
    const u = fitCurve(power, { x, y }, power.guess(x, y), { scale: "log" });
    // equal relative errors are equal weights on the log scale
    expect(w.params[1]).toBeCloseTo(u.params[1], 8);
  });

  it("says so when the function is not positive at the start", () => {
    const linear = BUILTIN_FUNCTIONS.find((f) => f.id === "expDecay")!;
    expect(() => fitCurve(linear, { x: [1, 2, 3, 4], y: [4, 3, 2, 1] }, [-5, -1, 1], { scale: "log", fixed: [true, true, true] })).toThrow(/log scale/);
  });
});

describe("parameters the data cannot determine", () => {
  const x = Array.from({ length: 21 }, (_, i) => i * 2.5);
  const noise = (i: number) => 0.03 * Math.sin(i * 7.3 + 1);
  const y = x.map((v, i) => 0.05 + 0.021 * v + noise(i));

  it("a product of two parameters: neither gets an error, the third keeps its true one", () => {
    const def = compileCustom("a*b*x + c");
    const r = fitCurve(def, { x, y }, [1, 1, 1]);
    expect(r.converged).toBe(true);
    expect(r.undetermined).toEqual([0, 1]);
    expect(r.errors[0]).toBeNaN();
    expect(r.errors[1]).toBeNaN();
    expect(r.warning).toBe("a and b cannot be determined separately from these data; simplify the function or fix one of them.");
    // the product and the intercept are what a straight line gives
    const line = fitCurve(BUILTIN_FUNCTIONS[0], { x, y }, [0, 0]);
    expect(r.params[0] * r.params[1]).toBeCloseTo(line.params[0], 6);
    expect(r.params[2]).toBeCloseTo(line.params[1], 6);
    // same error as the line's intercept, but for the one degree of freedom the extra parameter costs
    expect(r.errors[2]).toBeCloseTo(line.errors[1] * Math.sqrt(line.dof / r.dof), 6);
    // fixing one of them makes the other determined
    const fixed = fitCurve(def, { x, y }, [1, 1, 1], { fixed: [false, true, false] });
    expect(fixed.undetermined).toBeUndefined();
    expect(fixed.warning).toBeUndefined();
    expect(fixed.errors[0]).toBeCloseTo(line.errors[0], 8);
  });

  it("a parameter that changes nothing at the data has no error", () => {
    const def = compileCustom("a*x + b + 0*c");
    const r = fitCurve(def, { x, y }, [1, 1, 1]);
    expect(r.undetermined).toEqual([2]);
    expect(r.warning).toMatch(/^c has no effect on the curve/);
    expect(r.errors[0]).toBeGreaterThan(0);
  });

  it("a Gaussian on a straight line is called poorly determined, and keeps its errors", () => {
    const def = BUILTIN_FUNCTIONS.find((f) => f.id === "gaussian")!;
    const r = fitCurve(def, { x, y }, def.guess(x, y));
    expect(r.undetermined).toBeUndefined();
    expect(r.warning).toMatch(/are poorly determined by these data/);
    expect(r.errors.every((e) => Number.isFinite(e))).toBe(true);
  });

  it("well-determined fits get no remark, also when an offset is zero within its error", () => {
    const line = fitCurve(BUILTIN_FUNCTIONS[0], { x, y: x.map((v, i) => 2 * v + noise(i)) }, [0, 0]);
    expect(Math.abs(line.params[1])).toBeLessThan(line.errors[1] * 3);
    expect(line.warning).toBeUndefined();
    const decay = BUILTIN_FUNCTIONS.find((f) => f.id === "expDecay")!;
    const r = fitCurve(decay, { x, y: x.map((v, i) => 15 + 120 * Math.exp(-v / 8.5) + noise(i)) }, [10, 100, 5]);
    expect(r.warning).toBeUndefined();
    expect(r.undetermined).toBeUndefined();
    const quad = fitCurve(polynomialDef(2), { x: x.map((v) => 2000 + v), y: x.map((v, i) => 3 + 0.5 * v + 0.2 * v * v + noise(i)) }, [0, 0, 0]);
    expect(quad.undetermined).toBeUndefined();
  });
});

describe("start values", () => {
  const sine = BUILTIN_FUNCTIONS.find((f) => f.id === "sine")!;
  const damped = BUILTIN_FUNCTIONS.find((f) => f.id === "dampedSine")!;
  const noise = (i: number) => 0.3 * Math.sin(i * 91.7) * Math.cos(i * 13.1 + 2);
  const t = Array.from({ length: 400 }, (_, i) => i * 0.5);

  it("sine: the period comes from the spectrum, not from zero crossings that noise multiplies", () => {
    const y = t.map((v, i) => 0.6 + 0.5 * Math.sin((2 * Math.PI * v) / 40 + 0.5) + noise(i));
    expect(dominantPeriod(t, y)).toBeCloseTo(40, 0);
    const g = sine.guess(t, y);
    expect(g[2]).toBeCloseTo(40, 0);
    expect(g[1]).toBeCloseTo(0.5, 1);
    expect(g[3]).toBeCloseTo(0.5, 1);
    const r = fitCurve(sine, { x: t, y }, g);
    expect(r.params[2]).toBeCloseTo(40, 0);
    expect(r.rSquared).toBeGreaterThan(0.7);
  });

  it("sine: uneven x spacing still finds the period", () => {
    const keep = t.map((_, i) => i).filter((i) => (i * 7919) % 5 !== 0 && i % 7 !== 3);
    const x = keep.map((i) => t[i]);
    const y = keep.map((i) => 0.6 + 0.5 * Math.sin((2 * Math.PI * t[i]) / 40 + 0.5) + noise(i));
    expect(dominantPeriod(x, y)).toBeCloseTo(40, 0);
  });

  it("sineAt returns the amplitude and phase of the best sine at a period", () => {
    const y = t.map((v) => 1 + 2 * Math.sin((2 * Math.PI * v) / 25 - 1));
    const r = sineAt(t, y, 25);
    expect(r.y0).toBeCloseTo(1, 8);
    expect(r.A).toBeCloseTo(2, 8);
    expect(r.phi).toBeCloseTo(-1, 8);
  });

  it("damped sine: decay time, period and phase start near the truth and the fit lands on it", () => {
    const y = t.map((v, i) => 2 * Math.exp(-v / 150) * Math.sin((2 * Math.PI * v) / 40 + 0.5) + 0.25 * noise(i));
    const g = damped.guess(t, y);
    expect(g[3]).toBeCloseTo(40, 0);
    expect(g[2]).toBeGreaterThan(75);
    expect(g[2]).toBeLessThan(300);
    const r = fitCurve(damped, { x: t, y }, g);
    expect(Math.abs(r.params[2] - 150)).toBeLessThan(4 * r.errors[2]);
    expect(Math.abs(r.params[3] - 40)).toBeLessThan(4 * r.errors[3]);
    expect(r.params[1]).toBeCloseTo(2, 1);
  });

  it("dose–response: min, max, the dose at half height and a slope of 1", () => {
    const def = BUILTIN_FUNCTIONS.find((f) => f.id === "doseResponse")!;
    const dose = [0.1, 0.316, 1, 3.16, 10, 31.6, 100, 316, 1000, 3160, 10000];
    const resp = dose.map((d) => 5 + 95 / (1 + Math.pow(32 / d, 1.4)));
    const g = def.guess(dose, resp);
    expect(g[0]).toBeCloseTo(5, 0);
    expect(g[1]).toBeCloseTo(100, 0);
    expect(g[2]).toBeGreaterThan(20);
    expect(g[2]).toBeLessThan(50);
    expect(g[3]).toBe(1);
    const r = fitCurve(def, { x: dose, y: resp }, g);
    expect(r.params[2]).toBeCloseTo(32, 4);
    expect(r.params[3]).toBeCloseTo(1.4, 4);
    // a falling curve starts with a negative slope
    expect(def.guess(dose, [...resp].reverse())[3]).toBe(-1);
  });
});

describe("fits do not depend on the units of the data", () => {
  // the same curve written in other units must give the same parameters times the unit factor (B-0028, 2026-12-23)
  const noise = (i: number) => Math.sin(i * 12.9898) * 0.5 + Math.sin(i * 78.233) * 0.5;
  const xs = Array.from({ length: 121 }, (_, i) => i * 0.5);
  const cases: { id: string; x: number[]; y: number[]; xPow: number[]; yPow: number[] }[] = [
    // xPow / yPow: how each parameter scales with the x and y units
    { id: "expDecay", x: xs, y: xs.map((v, i) => 15 + 120 * Math.exp(-v / 8.5) + 2 * noise(i)), xPow: [0, 0, 1], yPow: [1, 1, 0] },
    { id: "gaussian", x: xs, y: xs.map((v, i) => 5 + 80 * Math.exp(-((v - 30) ** 2) / (2 * 6 ** 2)) + 1.5 * noise(i)), xPow: [], yPow: [] },
    { id: "lorentzian", x: xs, y: xs.map((v, i) => 5 + 80 / (1 + ((v - 30) / 4) ** 2) + 1.5 * noise(i)), xPow: [], yPow: [] },
    { id: "sine", x: xs, y: xs.map((v, i) => 3 + 2 * Math.sin((2 * Math.PI * v) / 11 + 0.4) + 0.2 * noise(i)), xPow: [], yPow: [] },
    { id: "doseResponse", x: xs.slice(1).map((v) => 10 ** (v / 15 - 1)), y: xs.slice(1).map((v, i) => 3 + 97 / (1 + (32 / 10 ** (v / 15 - 1)) ** 1.4) + 1.5 * noise(i)), xPow: [], yPow: [] },
  ];
  const factors = [1e-12, 1e-9, 1e-6, 1e-3, 1e3, 1e6, 1e12];
  for (const c of cases) {
    it(`${c.id}: same result from 1e-12 to 1e12 in x and y, and for y × 1e-30`, () => {
      const def = byId(c.id);
      const ref = fitCurve(def, { x: c.x, y: c.y }, def.guess(c.x, c.y));
      expect(ref.converged).toBe(true);
      expect(ref.rSquared).toBeGreaterThan(0.98);
      const variants: [number, number][] = [...factors.map((k): [number, number] => [k, 1]), ...factors.map((k): [number, number] => [1, k]), [1e-9, 1e-15], [1e6, 1e12], [1, 1e-30]];
      for (const [kx, ky] of variants) {
        const x = c.x.map((v) => v * kx);
        const y = c.y.map((v) => v * ky);
        const r = fitCurve(def, { x, y }, def.guess(x, y));
        const tag = `${c.id} x×${kx} y×${ky}`;
        expect(r.converged, tag).toBe(true);
        expect(r.message, tag).toBeUndefined();
        expect(r.warning, tag).toBeUndefined();
        expect(Math.abs(r.rSquared - ref.rSquared), tag).toBeLessThan(1e-7);
        // the curve itself, in the original units
        const back = r.fitted.map((v) => v / ky);
        for (let i = 0; i < back.length; i += 7) expect(Math.abs(back[i] - ref.fitted[i]), tag).toBeLessThan(1e-5 * Math.max(1, Math.abs(ref.fitted[i])));
        // relative errors of the parameters do not depend on units (skip parameters that are zero within their error)
        r.params.forEach((p, k) => {
          const a = r.errors[k] / Math.abs(p);
          const b = ref.errors[k] / Math.abs(ref.params[k]);
          if (b < 0.2) expect(Math.abs(a - b), `${tag} ${def.params[k]}`).toBeLessThan(0.02 * b + 1e-9);
        });
        if (c.xPow.length) r.params.forEach((p, k) => expect(Math.abs(p / (kx ** c.xPow[k] * ky ** c.yPow[k]) - ref.params[k]), `${tag} ${def.params[k]}`).toBeLessThan(1e-4 * Math.abs(ref.params[k])));
      }
    });
  }
});

describe("linear fits of extreme values", () => {
  it("gives the same relative errors and R² for y × 1e300 and y × 1e-300", () => {
    const def = byId("linear");
    const x = [1, 2, 3, 4, 5, 6];
    const y0 = [2.1, 3.9, 6.2, 7.8, 10.1, 11.7];
    const ref = fitCurve(def, { x, y: y0 }, def.guess(x, y0));
    for (const k of [1e300, 1e-300]) {
      const y = y0.map((v) => v * k);
      const r = fitCurve(def, { x, y }, def.guess(x, y));
      expect(r.rSquared).toBeCloseTo(ref.rSquared, 10);
      r.params.forEach((p, i) => {
        expect(p / k).toBeCloseTo(ref.params[i], 8);
        expect(r.errors[i] / k).toBeCloseTo(ref.errors[i], 8);
        expect(r.errors[i]).toBeGreaterThan(0);
      });
    }
  });
});
