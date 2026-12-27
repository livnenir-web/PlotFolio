import { create, all } from "mathjs";
import { fftSpectrum } from "../analysis/signal";

const math = create(all, { number: "number" });

export type FitFn = (x: number, p: number[]) => number;

export interface FitFunctionDef {
  id: string;
  name: string;
  /** Human readable formula, using parameter names and x. */
  expression: string;
  params: string[];
  /**
   * Readable names of the parameters, where the function has them ("slope" for a): shown next to the name in the
   * fit panel and used in the results label beside the figure. An empty entry means the parameter name itself.
   */
  labels?: string[];
  fn: FitFn;
  /** Initial parameter guesses from the data. */
  guess: (x: number[], y: number[]) => number[];
  /** Linear in the parameters (solved exactly). */
  linear?: boolean;
  /** Basis functions for linear models: y = Σ p_k · basis_k(x). */
  basis?: (x: number) => number[];
  /** Brings equivalent solutions to one form after the fit (a width of −3 is a width of 3), in place. */
  tidy?: (params: number[], cov: number[][]) => void;
}

/** Smallest and largest value with their indices, by a loop (spreading a large array into Math.min throws). */
export function extent(v: number[]): { min: number; max: number; iMin: number; iMax: number } {
  let min = Infinity;
  let max = -Infinity;
  let iMin = -1;
  let iMax = -1;
  for (let i = 0; i < v.length; i++) {
    const a = v[i];
    if (a < min) {
      min = a;
      iMin = i;
    }
    if (a > max) {
      max = a;
      iMax = i;
    }
  }
  return { min, max, iMin, iMax };
}

function stats(x: number[], y: number[]) {
  const n = x.length;
  const ex = extent(x);
  const ey = extent(y);
  const xmin = ex.min;
  const xmax = ex.max;
  const ymin = ey.min;
  const ymax = ey.max;
  const ymean = y.reduce((a, b) => a + b, 0) / n;
  const iMax = ey.iMax;
  const iMin = ey.iMin;
  return { n, xmin, xmax, ymin, ymax, ymean, iMax, iMin, xspan: xmax - xmin || 1 };
}

function linReg(x: number[], y: number[]): [number, number] {
  const n = x.length;
  const sx = x.reduce((a, b) => a + b, 0);
  const sy = y.reduce((a, b) => a + b, 0);
  const sxx = x.reduce((a, b) => a + b * b, 0);
  const sxy = x.reduce((a, b, i) => a + b * y[i], 0);
  const d = n * sxx - sx * sx || 1e-12;
  const a = (n * sxy - sx * sy) / d;
  return [a, (sy - a * sx) / n];
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Peak (or dip) description: baseline from the median, extremum index, FWHM measured in x. */
function peakGuess(x: number[], y: number[]): { base: number; idx: number; height: number; fwhm: number } {
  const base = median(y);
  let idx = 0;
  let best = -Infinity;
  for (let i = 0; i < y.length; i++) {
    const dev = Math.abs(y[i] - base);
    if (dev > best) {
      best = dev;
      idx = i;
    }
  }
  const height = y[idx] - base;
  const half = base + height / 2;
  const above = (v: number) => (height >= 0 ? v > half : v < half);
  let l = idx;
  let r = idx;
  while (l > 0 && above(y[l])) l--;
  while (r < y.length - 1 && above(y[r])) r++;
  let fwhm = Math.abs(x[r] - x[l]);
  const ex = extent(x);
  const span = ex.max - ex.min || 1;
  if (!(fwhm > 0) || fwhm > span) fwhm = span / 5;
  return { base, idx, height, fwhm };
}

/** Least squares of y = c + p·sin(2πx/T) + q·cos(2πx/T) at a given period: the offset, amplitude and phase of the best sine, and what is left over. */
export function sineAt(x: number[], y: number[], T: number): { y0: number; A: number; phi: number; ss: number } {
  const w = (2 * Math.PI) / T;
  // normal equations of the three basis functions 1, sin, cos
  const M = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const v = [0, 0, 0];
  for (let i = 0; i < x.length; i++) {
    const b = [1, Math.sin(w * x[i]), Math.cos(w * x[i])];
    for (let r = 0; r < 3; r++) {
      v[r] += b[r] * y[i];
      for (let c = 0; c < 3; c++) M[r][c] += b[r] * b[c];
    }
  }
  const sol = solve3(M, v);
  if (!sol) return { y0: 0, A: 0, phi: 0, ss: Infinity };
  const [c, p, q] = sol;
  let ss = 0;
  for (let i = 0; i < x.length; i++) ss += (y[i] - c - p * Math.sin(w * x[i]) - q * Math.cos(w * x[i])) ** 2;
  // p·sin + q·cos = A·sin(wx + φ) with p = A·cos φ, q = A·sin φ
  return { y0: c, A: Math.hypot(p, q), phi: Math.atan2(q, p), ss };
}

function solve3(M: number[][], v: number[]): number[] | null {
  const a = M.map((r, i) => [...r, v[i]]);
  for (let c = 0; c < 3; c++) {
    let piv = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(a[r][c]) > Math.abs(a[piv][c])) piv = r;
    if (!(Math.abs(a[piv][c]) > 1e-300)) return null;
    [a[c], a[piv]] = [a[piv], a[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = a[r][c] / a[c][c];
      for (let k = c; k < 4; k++) a[r][k] -= f * a[c][k];
    }
  }
  const out = [a[0][3] / a[0][0], a[1][3] / a[1][1], a[2][3] / a[2][2]];
  return out.every(Number.isFinite) ? out : null;
}

/** The period from the zero crossings of y − mean: crude, and noise multiplies the crossings (kept as the fallback). */
function crossingPeriod(x: number[], y: number[]): number {
  const s = stats(x, y);
  let crossings = 0;
  for (let i = 1; i < y.length; i++) if ((y[i] - s.ymean) * (y[i - 1] - s.ymean) < 0) crossings++;
  return crossings > 1 ? (2 * s.xspan) / crossings : s.xspan;
}

/**
 * The period of the strongest oscillation in the data. Evenly spaced x: the largest peak of the spectrum of the
 * mean-removed data. Uneven or unsorted x (up to 5000 points): the frequency at which a sine fits best, tried at
 * half-cycle steps over the range. Then the best nearby period by a finer search. Falls back to zero crossings.
 */
export function dominantPeriod(x: number[], y: number[]): number {
  const n = Math.min(x.length, y.length);
  const fallback = () => crossingPeriod(x, y);
  if (n < 4) return fallback();
  const ex = extent(x);
  const span = ex.max - ex.min;
  if (!(span > 0)) return fallback();
  let mean = 0;
  for (let i = 0; i < n; i++) mean += y[i];
  mean /= n;
  const dev = y.map((v) => v - mean);
  const dx = span / (n - 1);
  let even = true;
  for (let i = 1; i < n; i++)
    if (Math.abs(x[i] - x[i - 1] - dx) > 0.01 * dx) {
      even = false;
      break;
    }
  let f = 0;
  let df = 0;
  if (even) {
    const sp = fftSpectrum(x, dev, "hann");
    let k = 0;
    for (let i = 1; i < sp.amplitude.length; i++) if (sp.amplitude[i] > (k ? sp.amplitude[k] : 0)) k = i;
    if (!k) return fallback();
    f = sp.freq[k];
    df = sp.freq[1] - sp.freq[0];
  } else {
    if (n > 5000) return fallback();
    df = 1 / (2 * span);
    const steps = Math.min(n, 1000);
    let best = -Infinity;
    for (let k = 1; k <= steps; k++) {
      const w = 2 * Math.PI * k * df;
      let ys = 0;
      let yc = 0;
      let ss = 0;
      let cc = 0;
      for (let i = 0; i < n; i++) {
        const s = Math.sin(w * x[i]);
        const c = Math.cos(w * x[i]);
        ys += dev[i] * s;
        yc += dev[i] * c;
        ss += s * s;
        cc += c * c;
      }
      const power = (ss > 0 ? (ys * ys) / ss : 0) + (cc > 0 ? (yc * yc) / cc : 0);
      if (power > best) {
        best = power;
        f = k * df;
      }
    }
  }
  if (!(f > 0)) return fallback();
  // between the neighboring frequencies, the one at which a sine leaves the least over
  if (n <= 20000) {
    let bestSs = Infinity;
    let bestF = f;
    for (let j = -10; j <= 10; j++) {
      const fj = f + (j / 10) * df;
      if (!(fj > 0)) continue;
      const r = sineAt(x, y, 1 / fj);
      if (r.ss < bestSs) {
        bestSs = r.ss;
        bestF = fj;
      }
    }
    f = bestF;
  }
  return 1 / f;
}

export function polynomialDef(degree: number): FitFunctionDef {
  const params = Array.from({ length: degree + 1 }, (_, i) => `a${i}`);
  return {
    id: `poly${degree}`,
    name: `Polynomial (degree ${degree})`,
    expression: params.map((p, i) => (i === 0 ? p : i === 1 ? `${p}*x` : `${p}*x^${i}`)).join(" + "),
    params,
    linear: true,
    basis: (x) => params.map((_, i) => Math.pow(x, i)),
    fn: (x, p) => p.reduce((s, c, i) => s + c * Math.pow(x, i), 0),
    guess: () => new Array(degree + 1).fill(0),
  };
}

export const BUILTIN_FUNCTIONS: FitFunctionDef[] = [
  {
    id: "linear",
    name: "Linear",
    expression: "a*x + b",
    params: ["a", "b"],
    labels: ["slope", "intercept"],
    linear: true,
    basis: (x) => [x, 1],
    fn: (x, [a, b]) => a * x + b,
    guess: (x, y) => linReg(x, y),
  },
  polynomialDef(2),
  polynomialDef(3),
  {
    id: "expDecay",
    name: "Exponential decay",
    expression: "y0 + A*exp(-x/t)",
    params: ["y0", "A", "t"],
    fn: (x, [y0, A, t]) => y0 + A * Math.exp(-x / t),
    guess: (x, y) => {
      const s = stats(x, y);
      const decreasing = y[0] > y[y.length - 1];
      const y0 = decreasing ? s.ymin : s.ymax;
      return [y0, y[0] - y0 || s.ymax - s.ymin || 1, s.xspan / 3];
    },
  },
  {
    id: "expGrowth",
    name: "Exponential growth",
    expression: "y0 + A*exp(x/t)",
    params: ["y0", "A", "t"],
    fn: (x, [y0, A, t]) => y0 + A * Math.exp(x / t),
    guess: (x, y) => {
      const s = stats(x, y);
      return [s.ymin, (y[0] - s.ymin) || 1e-3 * Math.abs(s.ymax || 1), s.xspan / 3];
    },
  },
  {
    id: "gaussian",
    name: "Gaussian",
    expression: "y0 + A*exp(-(x-xc)^2/(2*w^2))",
    params: ["y0", "A", "xc", "w"],
    fn: (x, [y0, A, xc, w]) => y0 + A * Math.exp(-((x - xc) ** 2) / (2 * w * w)),
    guess: (x, y) => {
      const p = peakGuess(x, y);
      return [p.base, p.height, x[p.idx], p.fwhm / 2.3548];
    },
  },
  {
    id: "lorentzian",
    name: "Lorentzian",
    expression: "y0 + (2*A/pi)*w/(4*(x-xc)^2 + w^2)",
    params: ["y0", "A", "xc", "w"],
    fn: (x, [y0, A, xc, w]) => y0 + ((2 * A) / Math.PI) * (w / (4 * (x - xc) ** 2 + w * w)),
    guess: (x, y) => {
      const p = peakGuess(x, y);
      return [p.base, (p.height * Math.PI * p.fwhm) / 2, x[p.idx], p.fwhm];
    },
  },
  {
    id: "power",
    name: "Power law",
    expression: "a*x^b",
    params: ["a", "b"],
    fn: (x, [a, b]) => a * Math.pow(x, b),
    guess: (x, y) => {
      const pts = x.map((xv, i) => [xv, y[i]]).filter(([a, b]) => a > 0 && b > 0);
      if (pts.length < 2) return [1, 1];
      const [b, loga] = linReg(pts.map((p) => Math.log(p[0])), pts.map((p) => Math.log(p[1])));
      return [Math.exp(loga), b];
    },
  },
  {
    id: "boltzmann",
    name: "Sigmoid (Boltzmann)",
    expression: "A2 + (A1-A2)/(1+exp((x-x0)/dx))",
    params: ["A1", "A2", "x0", "dx"],
    fn: (x, [A1, A2, x0, dx]) => A2 + (A1 - A2) / (1 + Math.exp((x - x0) / dx)),
    guess: (x, y) => {
      const s = stats(x, y);
      const mid = (y[0] + y[y.length - 1]) / 2;
      let i = 0;
      while (i < y.length - 1 && (y[i] - mid) * (y[0] - mid) > 0) i++;
      return [y[0], y[y.length - 1], x[i], s.xspan / 10];
    },
  },
  {
    id: "hill",
    name: "Hill",
    expression: "Vmax*x^n/(k^n + x^n)",
    params: ["Vmax", "k", "n"],
    fn: (x, [Vmax, k, n]) => (Vmax * Math.pow(x, n)) / (Math.pow(k, n) + Math.pow(x, n)),
    guess: (x, y) => {
      const s = stats(x, y);
      const half = s.ymax / 2;
      let i = 0;
      while (i < y.length - 1 && y[i] < half) i++;
      return [s.ymax, x[i] || s.xspan / 2, 1];
    },
  },
  {
    id: "sine",
    name: "Sine",
    expression: "y0 + A*sin(2*pi*x/T + phi)",
    params: ["y0", "A", "T", "phi"],
    fn: (x, [y0, A, T, phi]) => y0 + A * Math.sin((2 * Math.PI * x) / T + phi),
    labels: ["offset", "amplitude", "period", "phase"],
    guess: (x, y) => {
      const s = stats(x, y);
      // the period of the strongest oscillation, then the sine of that period that fits best
      const T = dominantPeriod(x, y);
      const at = sineAt(x, y, T);
      if (!(at.A > 0) || !Number.isFinite(at.ss)) return [s.ymean, (s.ymax - s.ymin) / 2, T, 0];
      return [at.y0, at.A, T, at.phi];
    },
  },
  {
    id: "dampedSine",
    name: "Damped sine",
    expression: "y0 + A*exp(-x/tau)*sin(2*pi*x/T + phi)",
    params: ["y0", "A", "tau", "T", "phi"],
    labels: ["offset", "amplitude at x = 0", "decay time", "period", "phase"],
    fn: (x, [y0, A, tau, T, phi]) => y0 + A * Math.exp(-x / tau) * Math.sin((2 * Math.PI * x) / T + phi),
    guess: (x, y) => {
      const s = stats(x, y);
      const T = dominantPeriod(x, y);
      const all = sineAt(x, y, T);
      if (!(all.A > 0) || !Number.isFinite(all.ss)) return [s.ymean, (s.ymax - s.ymin) / 2, s.xspan, T, 0];
      // the decay time from the amplitudes of the first and the second half of the range
      const mid = (s.xmin + s.xmax) / 2;
      const half = (first: boolean) => {
        const hx: number[] = [];
        const hy: number[] = [];
        for (let i = 0; i < x.length; i++)
          if (x[i] < mid === first) {
            hx.push(x[i]);
            hy.push(y[i]);
          }
        return hx.length >= 4 ? sineAt(hx, hy, T) : null;
      };
      const h1 = half(true);
      const h2 = half(false);
      let tau = s.xspan;
      let A = all.A;
      let phi = all.phi;
      if (h1 && h2 && h1.A > 0 && h2.A > 0 && h1.A !== h2.A) {
        tau = s.xspan / 2 / Math.log(h1.A / h2.A); // negative for a growing oscillation
        // the amplitude of the first half belongs to its middle; taken back to x = 0
        const back = (s.xmin + s.xspan / 4) / tau;
        if (Number.isFinite(tau) && Math.abs(back) < 50) {
          A = h1.A * Math.exp(back);
          phi = h1.phi;
        } else tau = s.xspan;
      }
      return [all.y0, A, tau, T, phi];
    },
  },
  {
    id: "doseResponse",
    name: "Dose–response (EC50)",
    expression: "Bottom + (Top - Bottom)/(1 + (EC50/x)^n)",
    params: ["Bottom", "Top", "EC50", "n"],
    labels: ["", "", "", "Hill slope"],
    fn: (x, [bottom, top, ec50, n]) => bottom + (top - bottom) / (1 + Math.pow(ec50 / x, n)),
    guess: (x, y) => {
      const s = stats(x, y);
      // the dose at which the response is halfway between the lowest and the highest value
      const order = x.map((_, i) => i).sort((a, b) => x[a] - x[b]);
      const half = (s.ymin + s.ymax) / 2;
      const rising = y[order[order.length - 1]] >= y[order[0]];
      let ec50 = NaN;
      for (let k = 1; k < order.length; k++) {
        const a = order[k - 1];
        const b = order[k];
        if ((y[a] - half) * (y[b] - half) > 0 || y[a] === y[b]) continue;
        const t = (half - y[a]) / (y[b] - y[a]);
        // doses are usually spaced by a factor: read the crossing on the log of the dose
        ec50 = x[a] > 0 && x[b] > 0 ? Math.exp(Math.log(x[a]) + t * (Math.log(x[b]) - Math.log(x[a]))) : x[a] + t * (x[b] - x[a]);
        break;
      }
      if (!(ec50 > 0)) {
        const pos = x.filter((v) => v > 0);
        ec50 = pos.length ? Math.exp(pos.reduce((acc, v) => acc + Math.log(v), 0) / pos.length) : 1;
      }
      return [s.ymin, s.ymax, ec50, rising ? 1 : -1];
    },
  },
];

const RESERVED = new Set(["x", "pi", "e", "E", "PI", "i", "Infinity", "NaN", "true", "false"]);

/** Compile a user expression such as "a*exp(-x/t) + y0" into a fit function; parameters are the free symbols. */
export function compileCustom(expression: string): FitFunctionDef {
  const node = math.parse(expression);
  const params: string[] = [];
  node.traverse((n, _path, parent) => {
    if (n.type !== "SymbolNode") return;
    const name = (n as unknown as { name: string }).name;
    if (RESERVED.has(name)) return;
    // skip function names (FunctionNode.fn is a SymbolNode)
    if (parent && parent.type === "FunctionNode" && (parent as unknown as { fn: unknown }).fn === n) return;
    if (!params.includes(name)) params.push(name);
  });
  if (params.length === 0) throw new Error("The expression has no parameters (use names like a, b, t besides x)");
  const compiled = node.compile();
  const scope: Record<string, number> = {};
  const fn: FitFn = (x, p) => {
    scope.x = x;
    params.forEach((name, i) => (scope[name] = p[i]));
    const v = compiled.evaluate(scope);
    return typeof v === "number" ? v : NaN;
  };
  return {
    id: "custom",
    name: "Custom",
    expression,
    params,
    fn,
    guess: () => params.map(() => 1),
  };
}
