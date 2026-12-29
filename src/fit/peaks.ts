// Several peaks in one fit: a sum of Gaussians or Lorentzians on a baseline. The function is named by its id
// ("peaks:gauss:2:line"), so a stored fit needs nothing else to run again. Every peak has a center, a height and a
// full width at half maximum; the area follows from the two. Start values are found from the data.

import type { FitSpec } from "../model/types";
import type { FitFunctionDef } from "./functions";
import { fitCurve } from "./engine";

export type PeakShape = "gauss" | "lorentz";
export type PeakBaseline = "none" | "const" | "line";
export interface PeaksSetup {
  shape: PeakShape;
  n: number;
  baseline: PeakBaseline;
}
export const MAX_PEAKS = 8;

export const peaksId = (s: PeaksSetup): string => `peaks:${s.shape}:${s.n}:${s.baseline}`;
export function parsePeaksId(id: string): PeaksSetup | null {
  const m = /^peaks:(gauss|lorentz):(\d+):(none|const|line)$/.exec(id);
  if (!m) return null;
  return { shape: m[1] as PeakShape, n: Math.min(MAX_PEAKS, Math.max(1, Number(m[2]))), baseline: m[3] as PeakBaseline };
}

const LN2 = Math.log(2);
/** One peak of height 1 at a distance `d` from its center. */
const unitPeak = (shape: PeakShape, d: number, w: number) => (shape === "gauss" ? Math.exp((-4 * LN2 * d * d) / (w * w)) : 1 / (1 + (4 * d * d) / (w * w)));
/** Area of a peak of height 1 and width 1. */
const unitArea = (shape: PeakShape) => (shape === "gauss" ? Math.sqrt(Math.PI / (4 * LN2)) : Math.PI / 2);

const baseAt = (s: PeaksSetup, p: number[], x: number) => (s.baseline === "none" ? 0 : p[3 * s.n] + (s.baseline === "line" ? p[3 * s.n + 1] * x : 0));

export function peaksDef(s: PeaksSetup, centers?: number[]): FitFunctionDef {
  const params: string[] = [];
  const labels: string[] = [];
  const terms: string[] = [];
  for (let i = 1; i <= s.n; i++) {
    params.push(`c${i}`, `h${i}`, `w${i}`);
    labels.push(`center ${i}`, `height ${i}`, `FWHM ${i}`);
    terms.push(s.shape === "gauss" ? `h${i}*exp(-4*ln(2)*(x-c${i})^2/w${i}^2)` : `h${i}/(1+4*(x-c${i})^2/w${i}^2)`);
  }
  if (s.baseline !== "none") {
    params.push("b0");
    labels.push(s.baseline === "line" ? "baseline at x = 0" : "baseline");
    terms.push("b0");
  }
  if (s.baseline === "line") {
    params.push("b1");
    labels.push("baseline slope");
    terms.push("b1*x");
  }
  return {
    id: peaksId(s),
    name: "Peaks",
    expression: terms.join(" + "),
    params,
    labels,
    fn: (x, p) => {
      let y = baseAt(s, p, x);
      for (let i = 0; i < s.n; i++) y += p[3 * i + 1] * unitPeak(s.shape, x - p[3 * i], p[3 * i + 2]);
      return y;
    },
    guess: (x, y) => (centers?.length === s.n ? guessAt(x, y, s, centers) : guessPeaks(x, y, s)),
    // the width enters squared: a fit may end at −w, which is the same curve
    tidy: (p, cov) => {
      for (let i = 0; i < s.n; i++) {
        const k = 3 * i + 2;
        if (!(p[k] < 0)) continue;
        p[k] = -p[k];
        for (let j = 0; j < cov.length; j++) {
          if (j === k) continue;
          cov[k][j] = -cov[k][j];
          cov[j][k] = -cov[j][k];
        }
      }
    },
  };
}

// ---- start values ---------------------------------------------------------

interface Prepared {
  x: number[];
  y: number[];
  /** +1 for peaks that stand up, −1 for dips */
  sign: 1 | -1;
  /** noise of `y` (after averaging) */
  noise: number;
  dx: number;
  span: number;
}

const quantile = (v: number[], q: number) => {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
};

/** Sorted by x and averaged to at most 400 points: enough to find peaks in, and quick. */
function prepare(xIn: number[], yIn: number[]): Prepared {
  const order = xIn.map((_, i) => i).sort((a, b) => xIn[a] - xIn[b]);
  const per = Math.max(1, Math.ceil(order.length / 400));
  const x: number[] = [];
  const y: number[] = [];
  for (let i = 0; i < order.length; i += per) {
    const part = order.slice(i, i + per);
    x.push(part.reduce((s, k) => s + xIn[k], 0) / part.length);
    y.push(part.reduce((s, k) => s + yIn[k], 0) / part.length);
  }
  // second differences leave the noise and hardly any of the curve
  const diffs: number[] = [];
  for (let i = 1; i < y.length - 1; i++) diffs.push(Math.abs(y[i] - (y[i - 1] + y[i + 1]) / 2));
  const noise = diffs.length ? (1.4826 * quantile(diffs, 0.5)) / Math.sqrt(1.5) : 0;
  const mid = quantile(y, 0.5);
  const sign = quantile(y, 1) - mid >= mid - quantile(y, 0) ? 1 : -1;
  const span = x[x.length - 1] - x[0] || 1;
  return { x, y, sign, noise, dx: span / Math.max(1, x.length - 1), span };
}

function smoothed(y: number[]): number[] {
  const h = Math.max(1, Math.round(y.length / 100));
  return y.map((_, i) => {
    let s = 0;
    let n = 0;
    for (let j = Math.max(0, i - h); j <= Math.min(y.length - 1, i + h); j++) {
      s += y[j];
      n++;
    }
    return s / n;
  });
}

const baseStart = (d: Prepared, b: PeakBaseline): number[] => (b === "none" ? [] : [quantile(d.y, d.sign > 0 ? 0.1 : 0.9), ...(b === "line" ? [0] : [])]);

/**
 * The line most of the data stands on (sign +1: peaks rise above it, −1: dips hang below it): least squares in which
 * points on the side of the peaks hardly count, repeated until it settles. Works in units of its own, so the size of
 * x and y does not matter.
 */
function floorLine(d: Prepared, sign: 1 | -1): number[] {
  const mid = (d.x[0] + d.x[d.x.length - 1]) / 2;
  const u = d.x.map((v) => (v - mid) / d.span);
  let a = quantile(d.y, 0.5);
  let b = 0;
  for (let pass = 0; pass < 25; pass++) {
    let sw = 0;
    let su = 0;
    let sy = 0;
    let suu = 0;
    let suy = 0;
    for (let i = 0; i < u.length; i++) {
      const w = sign * (d.y[i] - a - b * u[i]) > 0 ? 0.05 : 1;
      sw += w;
      su += w * u[i];
      sy += w * d.y[i];
      suu += w * u[i] * u[i];
      suy += w * u[i] * d.y[i];
    }
    const det = sw * suu - su * su;
    if (!(det > 0)) break;
    b = (sw * suy - su * sy) / det;
    a = (sy - b * su) / sw;
  }
  return [a - (b * mid) / d.span, b / d.span];
}

interface Start {
  d: Prepared;
  base: number[];
}

/**
 * Where the search for peaks can begin. On a straight baseline a tilt hides which way the peaks point, so besides
 * the level start both directions are tried, each from the line the data then stands on.
 */
function* startsOf(d: Prepared, b: PeakBaseline): Generator<Start> {
  const level: Start = { d, base: baseStart(d, b) };
  if (b !== "line") return yield level;
  // the line the data keeps closest to first: from there the search is short, from the others it adds peak after peak
  const tilted = [d.sign, -d.sign as 1 | -1].map((sign) => ({ d: { ...d, sign }, base: floorLine(d, sign) })).sort((p, q) => distance(p) - distance(q));
  yield* distance(level) <= 1.5 * distance(tilted[0]) ? [level, ...tilted] : [...tilted, level];
}

/** How far the middle of the data is from a start line. */
const distance = ({ d, base }: Start): number => quantile(d.y.map((v, i) => Math.abs(v - (base[0] ?? 0) - (base[1] ?? 0) * d.x[i])), 0.5);

/** How much better a fit is (natural-log units of the likelihood, doubled) before another start or peak is preferred. */
const CLEARLY = 10;
const misfit = (d: Prepared, ss: number) => {
  const m = d.x.length;
  const floor = m * (1e-4 * (quantile(d.y, 1) - quantile(d.y, 0))) ** 2;
  return m * Math.log(Math.max(ss, floor, 1e-300) / m);
};
/** Nothing but noise is left over: no other start can do better. */
const onlyNoiseLeft = (d: Prepared, ss: number) => Math.sqrt(ss / d.x.length) <= 1.25 * d.noise;

/** Width at half height of the bump of `r` around index `i`. */
function widthAt(d: Prepared, r: number[], i: number): number {
  const half = (d.sign * r[i]) / 2;
  let a = i;
  let b = i;
  while (a > 0 && d.sign * r[a] > half) a--;
  while (b < r.length - 1 && d.sign * r[b] > half) b++;
  // one flank may run into a neighbor: the nearer one tells
  const near = Math.min(d.x[i] - d.x[a] || Infinity, d.x[b] - d.x[i] || Infinity);
  return Math.min(d.span / 2, Math.max(2 * d.dx, Number.isFinite(near) ? 2 * near : d.span / 10));
}

interface Step {
  params: number[];
  ss: number;
}

function run(d: Prepared, s: PeaksSetup, start: number[]): Step | null {
  try {
    const r = fitCurve(peaksDef(s), { x: d.x, y: d.y }, start, { maxIterations: 60 });
    if (!Number.isFinite(r.chi2) || !r.params.every(Number.isFinite)) return null;
    for (let i = 0; i < s.n; i++) r.params[3 * i + 2] = Math.abs(r.params[3 * i + 2]);
    return { params: r.params, ss: r.chi2 };
  } catch {
    return null;
  }
}

/** Do the peaks look like peaks: inside the range, of the right sign, neither a spike nor a hill as wide as the data? */
function plausible(d: Prepared, s: PeaksSetup, p: number[]): boolean {
  for (let i = 0; i < s.n; i++) {
    const [c, h, w] = p.slice(3 * i, 3 * i + 3);
    if (c < d.x[0] || c > d.x[d.x.length - 1] || !(d.sign * h > 0) || w < 0.8 * d.dx || w > 1.5 * d.span) return false;
  }
  return true;
}

/** The best fit with one more peak than `prev` has: put where most is left over, or by splitting the widest peak. */
function addPeak(d: Prepared, s: PeaksSetup, prev: number[]): Step | null {
  const was = { ...s, n: s.n - 1 };
  const def = peaksDef(was);
  const left = smoothed(d.y.map((v, i) => v - (was.n ? def.fn(d.x[i], prev) : baseAt(was, prev, d.x[i]))));
  let at = 0;
  for (let i = 1; i < left.length; i++) if (d.sign * left[i] > d.sign * left[at]) at = i;
  const peaks = prev.slice(0, 3 * was.n);
  const base = prev.slice(3 * was.n);
  const starts = [[...peaks, d.x[at], left[at] || d.sign * d.noise || 1, widthAt(d, left, at), ...base]];
  if (was.n) {
    let wide = 0;
    for (let i = 1; i < was.n; i++) if (peaks[3 * i + 2] > peaks[3 * wide + 2]) wide = i;
    const [c, h, w] = peaks.slice(3 * wide, 3 * wide + 3);
    const rest = peaks.filter((_, i) => Math.floor(i / 3) !== wide);
    starts.push([...rest, c - w / 3, h * 0.8, w / 1.8, c + w / 3, h * 0.8, w / 1.8, ...base]);
  }
  let best: Step | null = null;
  for (const start of starts) {
    const r = run(d, s, start);
    if (r && plausible(d, s, r.params) && (!best || r.ss < best.ss)) best = r;
  }
  return best;
}

const byCenter = (p: number[], n: number): number[] => {
  const peaks = Array.from({ length: n }, (_, i) => p.slice(3 * i, 3 * i + 3)).sort((a, b) => a[0] - b[0]);
  return [...peaks.flat(), ...p.slice(3 * n)];
};

/** Start values for `s.n` peaks: found one after another, each time where the fit so far leaves most over. */
export function guessPeaks(x: number[], y: number[], s: PeaksSetup): number[] {
  let best: { p: number[]; score: number } | null = null;
  for (const start of startsOf(prepare(x, y), s.baseline)) {
    const r = climb(start, s);
    const score = misfit(start.d, r.ss);
    if (!best || score < best.score - CLEARLY) best = { p: r.p, score };
    if (onlyNoiseLeft(start.d, r.ss)) break;
  }
  return byCenter(best!.p, s.n);
}

function climb({ d, base }: Start, s: PeaksSetup): { p: number[]; ss: number } {
  let p = base;
  let ss = Infinity;
  for (let n = 1; n <= s.n; n++) {
    const next = addPeak(d, { ...s, n }, p);
    ss = next ? next.ss : Infinity;
    if (next) p = next.params;
    else {
      // no sensible place for another one: spread the missing peaks over the range, for the user to move
      const c = d.x[0] + (d.span * n) / (s.n + 1);
      const size = d.sign * Math.max(d.noise, (quantile(d.y, 1) - quantile(d.y, 0)) / 10) || 1;
      p = [...p.slice(0, 3 * (n - 1)), c, size, d.span / 10, ...p.slice(3 * (n - 1))];
    }
  }
  return { p, ss };
}

/** How many peaks the data shows (1 … 6): another one is added only while it clearly improves the fit. */
export function countPeaks(x: number[], y: number[], shape: PeakShape, baseline: PeakBaseline): number {
  let best: { n: number; bic: number } | null = null;
  for (const start of startsOf(prepare(x, y), baseline)) {
    const r = countFrom(start, shape, baseline);
    if (!best || r.bic < best.bic - CLEARLY) best = r;
    if (onlyNoiseLeft(start.d, r.ss)) break;
  }
  return Math.max(1, best!.n);
}

function countFrom({ d, base }: Start, shape: PeakShape, baseline: PeakBaseline): { n: number; bic: number; ss: number } {
  const m = d.x.length;
  let p = base;
  let bic = Infinity;
  let ss = Infinity;
  let n = 0;
  while (n < 6 && 3 * (n + 1) + 2 < m) {
    const next = addPeak(d, { shape, baseline, n: n + 1 }, p);
    if (!next) break;
    const score = misfit(d, next.ss) + 3 * (n + 1) * Math.log(m);
    const heights = Array.from({ length: n + 1 }, (_, i) => Math.abs(next.params[3 * i + 1]));
    if (n > 0 && (bic - score < CLEARLY || Math.min(...heights) < Math.max(3 * d.noise, 0.02 * Math.max(...heights)))) break;
    bic = score;
    ss = next.ss;
    p = next.params;
    n++;
  }
  return { n, bic, ss };
}

/** Start values for peaks at places the user clicked. */
export function guessAt(x: number[], y: number[], s: PeaksSetup, centers: number[]): number[] {
  let d = prepare(x, y);
  let base = baseStart(d, s.baseline);
  if (s.baseline === "line") {
    // of the two lines the data can stand on, the one it keeps closer to
    const [up, down] = ([1, -1] as const).map((sign): Start => ({ d: { ...d, sign }, base: floorLine(d, sign) }));
    ({ d, base } = distance(up) <= distance(down) ? up : down);
  }
  const above = smoothed(d.y).map((v, i) => v - (base[0] ?? 0) - (base[1] ?? 0) * d.x[i]);
  const cs = [...centers].sort((a, b) => a - b);
  const out: number[] = [];
  cs.forEach((c, k) => {
    let i = 0;
    for (let j = 1; j < d.x.length; j++) if (Math.abs(d.x[j] - c) < Math.abs(d.x[i] - c)) i = j;
    const gap = Math.min(k > 0 ? c - cs[k - 1] : Infinity, k < cs.length - 1 ? cs[k + 1] - c : Infinity);
    out.push(c, above[i] || d.sign * d.noise || 1, Math.max(2 * d.dx, Math.min(widthAt(d, above, i), gap)));
  });
  return [...out, ...base];
}

// ---- results --------------------------------------------------------------

export interface PeakArea {
  value: number;
  error: number;
}

/** The area under each peak (without the baseline) and its standard error, from the height, the width and how the two vary together. */
export function peakAreas(functionId: string, params: number[], cov: number[][] | undefined): PeakArea[] {
  const s = parsePeaksId(functionId);
  if (!s) return [];
  const k = unitArea(s.shape);
  return Array.from({ length: s.n }, (_, i) => {
    const h = params[3 * i + 1];
    const w = params[3 * i + 2];
    const a = 3 * i + 1;
    const b = a + 1;
    const v = cov?.[a] && cov[b] ? w * w * cov[a][a] + h * h * cov[b][b] + 2 * h * w * cov[a][b] : NaN;
    return { value: k * h * w, error: k * Math.sqrt(Math.max(0, v)) };
  });
}

/** "2 Gaussian peaks on a straight baseline": what the results label writes instead of a very long equation. */
export function peaksText(s: PeaksSetup): string {
  const kind = s.shape === "gauss" ? "Gaussian" : "Lorentzian";
  const base = s.baseline === "none" ? "" : s.baseline === "const" ? " on a constant baseline" : " on a straight baseline";
  return `${s.n} ${kind} peak${s.n === 1 ? "" : "s"}${base}`;
}

/** The value of the whole fitted curve at the center of each peak (where a label goes). */
export function peakTops(functionId: string, params: number[]): { x: number; y: number }[] {
  const s = parsePeaksId(functionId);
  if (!s) return [];
  const def = peaksDef(s);
  return Array.from({ length: s.n }, (_, i) => ({ x: params[3 * i], y: def.fn(params[3 * i], params) }));
}

const componentCache = new WeakMap<FitSpec, { base: number[]; peaks: number[][] }>();

/** The single peaks of a stored fit, each drawn on the baseline, at the x values of its curve. */
export function peakComponents(fit: FitSpec): { base: number[]; peaks: number[][] } | null {
  const s = parsePeaksId(fit.functionId);
  if (!s || !fit.curveX) return null;
  const hit = componentCache.get(fit);
  if (hit) return hit;
  const base = fit.curveX.map((x) => baseAt(s, fit.params, x));
  const peaks = Array.from({ length: s.n }, (_, i) => fit.curveX!.map((x, k) => base[k] + fit.params[3 * i + 1] * unitPeak(s.shape, x - fit.params[3 * i], fit.params[3 * i + 2])));
  const r = { base, peaks };
  // a draft of the store is not a stable key
  if (Object.isFrozen(fit)) componentCache.set(fit, r);
  return r;
}
