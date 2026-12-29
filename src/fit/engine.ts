import { EigenvalueDecomposition, Matrix, inverse, pseudoInverse } from "ml-matrix";
import type { FitFunctionDef } from "./functions";

export interface FitData {
  x: number[];
  y: number[];
  /** Standard deviation of each y (used as weights 1/σ² when `weighted`). */
  sigma?: number[];
}

export interface FitOptions {
  weighted?: boolean;
  fixed?: boolean[];
  maxIterations?: number;
  /**
   * "log": least squares on log y (the differences of ln y and ln model are minimized, so every decade of the data
   * counts alike). Points with y ≤ 0 are left out (`leftOutLog`), and the model must be positive at the data.
   * Missing or "linear": plain least squares on y.
   */
  scale?: "linear" | "log";
}

export interface FitResult {
  params: number[];
  errors: number[];
  cov: number[][];
  chi2: number;
  reducedChi2: number;
  rSquared: number;
  adjRSquared: number;
  n: number;
  dof: number;
  residuals: number[];
  fitted: number[];
  iterations: number;
  converged: boolean;
  message?: string;
  /** Points left out of a weighted fit because their error is blank or zero (0 when unweighted). */
  leftOut: number;
  /** Points left out of a log-scale fit because their y is zero or negative (missing when none). */
  leftOutLog?: number;
  /** "log" when the fit minimized differences of log y: χ², R² and `residuals` are then in ln y (`fitted` stays in y). */
  scale?: "log";
  /**
   * Indices of free parameters the data cannot determine (JᵀWJ is singular): their `errors` are NaN, never a
   * made-up number. Missing when every parameter is determined.
   */
  undetermined?: number[];
  /** One plain line when parameters cannot be, or can hardly be, determined from the data. */
  warning?: string;
}

const usableSigma = (s: number | undefined) => typeof s === "number" && s > 0 && Number.isFinite(s);

/**
 * The points a weighted fit can use: those with a positive, finite error. A point with a blank or zero error has
 * no weight, so it is left out rather than counted with weight 1. Returns the data unchanged when nothing is left out.
 */
export function weightablePoints(data: FitData): { data: FitData; leftOut: number } {
  const s = data.sigma;
  if (!s) return { data, leftOut: 0 };
  let leftOut = 0;
  for (let i = 0; i < data.x.length; i++) if (!usableSigma(s[i])) leftOut++;
  if (!leftOut) return { data, leftOut: 0 };
  const x: number[] = [];
  const y: number[] = [];
  const sigma: number[] = [];
  for (let i = 0; i < data.x.length; i++) {
    if (!usableSigma(s[i])) continue;
    x.push(data.x[i]);
    y.push(data.y[i]);
    sigma.push(s[i]);
  }
  return { data: { x, y, sigma }, leftOut };
}

function weightsOf(data: FitData, weighted: boolean | undefined): number[] {
  const n = data.x.length;
  if (!weighted || !data.sigma) return new Array(n).fill(1);
  return data.sigma.map((s) => (usableSigma(s) ? 1 / (s * s) : 0));
}

function evalModel(def: FitFunctionDef, p: number[], x: number[]): number[] {
  return x.map((xv) => def.fn(xv, p));
}

/** Largest absolute value in a list (0 when empty or not finite). */
function maxAbs(v: number[]): number {
  let m = 0;
  for (const a of v) {
    const b = Math.abs(a);
    if (b > m && Number.isFinite(b)) m = b;
  }
  return m;
}

/**
 * Numerical Jacobian ∂f(x_i)/∂p_k (central differences). The step starts at the usual |p|·1e-6 (at least 1e-8) and
 * is then fitted to the data, so the result does not depend on the units the data is written in: a step that moves
 * the curve by more than a thousandth of its size (a lifetime of 7e-9 with a step of 1e-8), or to a value that is not
 * a number, is made smaller; a step too small to change the curve at all (rounding) is made larger. `size` is the
 * size of the y values, when the caller knows it.
 */
function jacobian(def: FitFunctionDef, p: number[], x: number[], free: boolean[], size = 0): Matrix {
  const n = x.length;
  const m = p.length;
  const J = Matrix.zeros(n, m);
  const f0 = evalModel(def, p, x);
  const S = Math.max(maxAbs(f0), size);
  const at = (k: number, v: number) => {
    const q = [...p];
    q[k] = v;
    return evalModel(def, q, x);
  };
  /** Largest change of the curve; Infinity when a value is not a number. */
  const change = (f: number[]) => {
    let c = 0;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(f[i] - f0[i]);
      if (!Number.isFinite(d)) return Number.isFinite(f0[i]) ? Infinity : c;
      if (d > c) c = d;
    }
    return c;
  };
  for (let k = 0; k < m; k++) {
    if (!free[k]) continue;
    const h0 = Math.max(Math.abs(p[k]) * 1e-6, 1e-8);
    let h = h0;
    let fp = at(k, p[k] + h);
    let c = change(fp);
    if (S > 0 && c > 1e-3 * S) {
      // too large for this curve: shrink, but never below what rounding of p allows
      const least = Math.abs(p[k]) * 1e-10;
      for (let i = 0; i < 200 && c > 1e-3 * S && h / 100 >= least && h / 100 > 0; i++) {
        h /= 100;
        fp = at(k, p[k] + h);
        c = change(fp);
      }
    } else if (c === 0) {
      // lost in rounding: grow; a parameter that truly changes nothing keeps the usual step
      for (let i = 0; i < 12 && c === 0; i++) {
        h *= 100;
        fp = at(k, p[k] + h);
        c = change(fp);
      }
      if (c === 0 || (S > 0 && c > 1e-3 * S)) {
        h = h0;
        fp = at(k, p[k] + h);
      }
    }
    const fm = at(k, p[k] - h);
    for (let i = 0; i < n; i++) J.set(i, k, (fp[i] - fm[i]) / (2 * h));
  }
  return J;
}

function chiSquared(y: number[], f: number[], w: number[]): number {
  let s = 0;
  for (let i = 0; i < y.length; i++) {
    const r = y[i] - f[i];
    if (!Number.isFinite(r)) return Infinity;
    s += w[i] * r * r;
  }
  return s;
}

function safeInverse(A: Matrix): Matrix {
  try {
    const inv = inverse(A);
    if (inv.to2DArray().flat().every(Number.isFinite)) return inv;
  } catch {
    /* fall through */
  }
  return pseudoInverse(A);
}

interface Diagnosis {
  undetermined: number[];
  warning?: string;
}

/** "a", "a and b", "a, b and c" */
export function nameList(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

/** Below this ratio of smallest to largest eigenvalue the (scaled) JᵀWJ counts as singular. */
const SINGULAR = 1e-13;
/** Parameters this strongly correlated, with errors this large, are called poorly determined. */
const WEAK_CORRELATION = 0.999;
const WEAK_RELATIVE_ERROR = 0.5;

/**
 * Can the data determine every free parameter? Looks at JᵀWJ with each parameter scaled to unit length (so units do
 * not matter):
 * - a parameter whose column is zero changes nothing in the curve at the data: not determined (`dead`);
 * - a (numerically) zero eigenvalue means a combination of parameters can change without changing the curve:
 *   the parameters in it cannot be determined separately (`tied`).
 * Both get no error. `live` are the positions (among the free parameters) with a non-zero column, `d` their lengths.
 */
function singularity(JtJ: Matrix, freeIdx: number[]): { dead: number[]; tied: number[]; live: number[]; d: number[] } {
  const d = freeIdx.map((_, a) => Math.sqrt(JtJ.get(a, a)));
  const dead = freeIdx.filter((_, a) => !(d[a] > 0) || !Number.isFinite(d[a]));
  const live = freeIdx.map((_, a) => a).filter((a) => d[a] > 0 && Number.isFinite(d[a]));
  const tied = new Set<number>();
  if (live.length > 1) {
    const C = scaled(JtJ, live, d);
    let ok = true;
    for (let i = 0; i < live.length && ok; i++) for (let j = 0; j < live.length; j++) if (!Number.isFinite(C.get(i, j))) ok = false;
    if (ok) {
      const eig = new EigenvalueDecomposition(C, { assumeSymmetric: true });
      const values = eig.realEigenvalues;
      const vectors = eig.eigenvectorMatrix;
      let top = 0;
      for (const v of values) top = Math.max(top, v);
      values.forEach((v, c) => {
        if (v >= SINGULAR * top) return;
        live.forEach((a, i) => {
          if (Math.abs(vectors.get(i, c)) > 0.1) tied.add(freeIdx[a]);
        });
      });
    }
  }
  return { dead, tied: [...tied].sort((a, b) => a - b), live, d };
}

/** JᵀWJ of the live parameters with unit diagonal. */
function scaled(JtJ: Matrix, live: number[], d: number[]): Matrix {
  const C = new Matrix(live.length, live.length);
  live.forEach((a, i) => live.forEach((b, j) => C.set(i, j, JtJ.get(a, b) / (d[a] * d[b]))));
  return C;
}

/**
 * The line shown with a fit whose parameters are not, or hardly, determined. Besides the singular cases, two
 * parameters that are almost perfectly correlated (|r| > 0.999) while each error is more than half its value are
 * called poorly determined; their errors stand, since the matrix could be inverted. The rule is conservative:
 * a large error alone (an offset that is zero within its error) is a normal result and is not remarked on.
 */
function diagnose(sing: { dead: number[]; tied: number[] }, freeIdx: number[], names: string[], p: number[], cov: number[][]): Diagnosis {
  const { dead, tied } = sing;
  const nf = freeIdx.length;
  const undetermined = [...dead, ...tied].sort((a, b) => a - b);
  const parts: string[] = [];
  if (tied.length) {
    const t = tied.map((k) => names[k]);
    parts.push(`${nameList(t)} cannot be determined separately from these data; simplify the function or fix one of them.`);
  }
  if (dead.length) {
    const t = dead.map((k) => names[k]);
    parts.push(`${nameList(t)} ${t.length === 1 ? "has" : "have"} no effect on the curve at these data and cannot be determined; fix ${t.length === 1 ? "it" : "them"} or simplify the function.`);
  }
  if (!undetermined.length && nf > 1) {
    const weakErr = (k: number) => Math.sqrt(Math.max(0, cov[k][k])) > WEAK_RELATIVE_ERROR * Math.abs(p[k]);
    const weak = new Set<number>();
    for (let a = 0; a < nf; a++)
      for (let b = a + 1; b < nf; b++) {
        const k = freeIdx[a];
        const l = freeIdx[b];
        const s = Math.sqrt(cov[k][k] * cov[l][l]);
        if (!(s > 0)) continue;
        if (Math.abs(cov[k][l] / s) > WEAK_CORRELATION && weakErr(k) && weakErr(l)) {
          weak.add(k);
          weak.add(l);
        }
      }
    if (weak.size) {
      const t = [...weak].sort((a, b) => a - b).map((k) => names[k]);
      parts.push(`${nameList(t)} are poorly determined by these data: they can stand in for each other, and their errors are as large as their values. The data may not support this many parameters.`);
    }
  }
  return { undetermined, ...(parts.length ? { warning: parts.join(" ") } : {}) };
}

function finish(def: FitFunctionDef, p: number[], data: FitData, w: number[], free: boolean[], iterations: number, converged: boolean, message?: string): FitResult {
  const n = data.x.length;
  const fitted = evalModel(def, p, data.x);
  const residuals = data.y.map((yv, i) => yv - fitted[i]);
  const nFree = free.filter(Boolean).length;
  const dof = Math.max(1, n - nFree);
  const chi2 = chiSquared(data.y, fitted, w);
  const reducedChi2 = chi2 / dof;

  // covariance = (JᵀWJ)⁻¹ · χ²_red (free parameters only)
  const freeIdx = free.map((f, i) => (f ? i : -1)).filter((i) => i >= 0);
  const m = p.length;
  const cov: number[][] = Array.from({ length: m }, () => new Array(m).fill(0));
  let diagnosis: Diagnosis = { undetermined: [] };
  if (freeIdx.length) {
    const J = jacobian(def, p, data.x, free, maxAbs(data.y));
    const Jf = new Matrix(n, freeIdx.length);
    for (let i = 0; i < n; i++) freeIdx.forEach((k, c) => Jf.set(i, c, J.get(i, k) * Math.sqrt(w[i])));
    const JtJ = Jf.transpose().mmul(Jf);
    const sing = singularity(JtJ, freeIdx);
    if (sing.dead.length || sing.tied.length) {
      // singular: the pseudo-inverse of the scaled matrix gives the determined parameters their true errors
      // (a plain inverse returns noise here); the undetermined ones get none
      if (sing.live.length) {
        const pinv = pseudoInverse(scaled(JtJ, sing.live, sing.d));
        sing.live.forEach((a, i) => sing.live.forEach((b2, j) => (cov[freeIdx[a]][freeIdx[b2]] = (pinv.get(i, j) / (sing.d[a] * sing.d[b2])) * reducedChi2)));
      }
    } else {
      // inverted with unit diagonal, so parameters of very different sizes (1e-9 s beside 100 counts) keep their digits
      const inv = safeInverse(scaled(JtJ, sing.live, sing.d));
      sing.live.forEach((a, i) => sing.live.forEach((b2, j) => (cov[freeIdx[a]][freeIdx[b2]] = (inv.get(i, j) / (sing.d[a] * sing.d[b2])) * reducedChi2)));
    }
    diagnosis = diagnose(sing, freeIdx, def.params, p, cov);
  }
  const lost = new Set(diagnosis.undetermined);
  const errors = p.map((_, k) => (lost.has(k) ? NaN : free[k] ? Math.sqrt(Math.max(0, cov[k][k])) : 0));

  // R² with the fit's own weights (all 1 when unweighted): 1 − Σw·r² / Σw·(y − ȳ_w)²
  let sw = 0;
  let swy = 0;
  for (let i = 0; i < n; i++) {
    sw += w[i];
    swy += w[i] * data.y[i];
  }
  const ymean = sw > 0 ? swy / sw : 0;
  let ssTot = 0;
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    ssTot += w[i] * (data.y[i] - ymean) ** 2;
    ssRes += w[i] * residuals[i] * residuals[i];
  }
  const rSquared = ssTot > 0 ? 1 - ssRes / ssTot : 1;
  const adjRSquared = n - nFree - 1 > 0 ? 1 - ((1 - rSquared) * (n - 1)) / (n - nFree - 1) : rSquared;

  return {
    params: p,
    errors,
    cov,
    chi2,
    reducedChi2,
    rSquared,
    adjRSquared,
    n,
    dof,
    residuals,
    fitted,
    iterations,
    converged,
    message,
    leftOut: 0,
    ...(diagnosis.undetermined.length ? { undetermined: diagnosis.undetermined } : {}),
    ...(diagnosis.warning ? { warning: diagnosis.warning } : {}),
  };
}

/** Exact weighted least squares for models linear in the parameters. */
function fitLinear(def: FitFunctionDef, data: FitData, w: number[], free: boolean[], guess: number[]): FitResult {
  const n = data.x.length;
  const m = def.params.length;
  const freeIdx = free.map((f, i) => (f ? i : -1)).filter((i) => i >= 0);
  if (!freeIdx.length) return finish(def, [...guess], data, w, free, 0, true);
  const X = new Matrix(n, freeIdx.length);
  const Y = new Matrix(n, 1);
  for (let i = 0; i < n; i++) {
    const b = def.basis!(data.x[i]);
    const sw = Math.sqrt(w[i]);
    // subtract fixed contributions
    let fixedPart = 0;
    for (let k = 0; k < m; k++) if (!free[k]) fixedPart += guess[k] * b[k];
    freeIdx.forEach((k, c) => X.set(i, c, b[k] * sw));
    Y.set(i, 0, (data.y[i] - fixedPart) * sw);
  }
  const XtX = X.transpose().mmul(X);
  const beta = safeInverse(XtX).mmul(X.transpose()).mmul(Y);
  const p = [...guess];
  freeIdx.forEach((k, c) => (p[k] = beta.get(c, 0)));
  return finish(def, p, data, w, free, 1, true);
}

/**
 * Least squares fit: exact for models linear in the parameters, Levenberg–Marquardt otherwise. Fixed parameters
 * stay at their value in `guess`. A weighted fit leaves out the points without a usable error (`leftOut`); its
 * `residuals` and `fitted` then follow the points that were used (see `weightablePoints`).
 */
export function fitCurve(def: FitFunctionDef, data: FitData, guess: number[], opts: FitOptions = {}): FitResult {
  let leftOut = 0;
  if (opts.weighted && data.sigma) ({ data, leftOut } = weightablePoints(data));
  if (opts.scale === "log") {
    const pos = positivePoints(data);
    const d = pos.data;
    const logData: FitData = { x: d.x, y: d.y.map(Math.log), ...(d.sigma ? { sigma: d.sigma.map((s, i) => s / d.y[i]) } : {}) };
    const r = fitCurveOn(logOf(def), logData, guess, opts);
    r.fitted = r.fitted.map(Math.exp);
    r.leftOut = leftOut;
    r.scale = "log";
    if (pos.leftOut) r.leftOutLog = pos.leftOut;
    return r;
  }
  const r = fitCurveOn(def, data, guess, opts);
  r.leftOut = leftOut;
  return r;
}

/** The points a log-scale fit can use: those with y > 0. Returns the data unchanged when nothing is left out. */
export function positivePoints(data: FitData): { data: FitData; leftOut: number } {
  let leftOut = 0;
  for (let i = 0; i < data.x.length; i++) if (!(data.y[i] > 0)) leftOut++;
  if (!leftOut) return { data, leftOut: 0 };
  const x: number[] = [];
  const y: number[] = [];
  const sigma: number[] = [];
  for (let i = 0; i < data.x.length; i++) {
    if (!(data.y[i] > 0)) continue;
    x.push(data.x[i]);
    y.push(data.y[i]);
    if (data.sigma) sigma.push(data.sigma[i]);
  }
  return { data: { x, y, ...(data.sigma ? { sigma } : {}) }, leftOut };
}

/** ln of a model, for a fit on the log scale: not a number where the model is zero or negative, so such steps are refused. */
export function logOf(def: FitFunctionDef): FitFunctionDef {
  return {
    ...def,
    linear: false,
    basis: undefined,
    fn: (x, p) => {
      const v = def.fn(x, p);
      return v > 0 ? Math.log(v) : NaN;
    },
  };
}

function fitCurveOn(def: FitFunctionDef, data: FitData, guess: number[], opts: FitOptions): FitResult {
  const n = data.x.length;
  if (n < 2) throw new Error(opts.scale === "log" ? "Need at least two data points with y above zero for a fit on the log scale" : opts.weighted && data.sigma ? "Need at least two data points with a Y error" : "Need at least two data points");
  const free = def.params.map((_, i) => !(opts.fixed?.[i] ?? false));
  const w = weightsOf(data, opts.weighted);
  if (def.linear && def.basis) {
    // values near the ends of what a number can hold (1e300, 1e-300): their squares overflow or vanish, so the fit
    // is made on y divided by its size and converted back (exact for a model linear in its parameters)
    const s = maxAbs(data.y);
    if (s > 1e100 || (s > 0 && s < 1e-100)) {
      const unit: FitData = { x: data.x, y: data.y.map((v) => v / s), ...(data.sigma ? { sigma: data.sigma.map((v) => v / s) } : {}) };
      const r = fitLinear(def, unit, weightsOf(unit, opts.weighted), free, guess.map((g) => g / s));
      const weightedFit = !!(opts.weighted && data.sigma);
      return {
        ...r,
        params: r.params.map((v) => v * s),
        errors: r.errors.map((v) => v * s),
        cov: r.cov.map((row) => row.map((v) => v * s * s)),
        residuals: r.residuals.map((v) => v * s),
        fitted: r.fitted.map((v) => v * s),
        ...(weightedFit ? {} : { chi2: r.chi2 * s * s, reducedChi2: r.reducedChi2 * s * s }),
      };
    }
    return fitLinear(def, data, w, free, guess);
  }

  let p = guess.map((g) => (Number.isFinite(g) ? g : 1));
  let f = evalModel(def, p, data.x);
  let chi2 = chiSquared(data.y, f, w);
  if (!Number.isFinite(chi2)) {
    // try to recover from a bad guess (fixed parameters keep their value)
    p = p.map((g, i) => (free[i] ? 1 : g));
    f = evalModel(def, p, data.x);
    chi2 = chiSquared(data.y, f, w);
    if (!Number.isFinite(chi2)) throw new Error(opts.scale === "log" ? "On the log scale the function must be positive at every point: change the initial values, or fit on the linear scale" : "The function is not finite at the initial parameters");
  }
  let lambda = 1e-3;
  const ySize = maxAbs(data.y);
  const maxIter = opts.maxIterations ?? 300;
  let converged = false;
  let iter = 0;
  const freeIdx = free.map((fr, i) => (fr ? i : -1)).filter((i) => i >= 0);
  const nf = freeIdx.length;
  if (nf === 0) return finish(def, p, data, w, free, 0, true);

  for (iter = 0; iter < maxIter; iter++) {
    const J = jacobian(def, p, data.x, free, ySize);
    // A = JᵀWJ, g = JᵀW r
    const A = Matrix.zeros(nf, nf);
    const g = Matrix.zeros(nf, 1);
    for (let i = 0; i < n; i++) {
      const r = data.y[i] - f[i];
      for (let a = 0; a < nf; a++) {
        const Ja = J.get(i, freeIdx[a]);
        g.set(a, 0, g.get(a, 0) + w[i] * Ja * r);
        for (let b = 0; b < nf; b++) A.set(a, b, A.get(a, b) + w[i] * Ja * J.get(i, freeIdx[b]));
      }
    }
    const dA = Array.from({ length: nf }, (_, a) => {
      const d = Math.sqrt(A.get(a, a));
      return d > 0 && Number.isFinite(d) ? d : 1;
    });
    const gS = Matrix.zeros(nf, 1);
    for (let a = 0; a < nf; a++) gS.set(a, 0, g.get(a, 0) / dA[a]);
    let improved = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      // solved with unit diagonal (Marquardt's scaling), so the step does not depend on the units of the parameters
      const Ad = new Matrix(nf, nf);
      for (let a = 0; a < nf; a++) for (let b = 0; b < nf; b++) Ad.set(a, b, A.get(a, b) / (dA[a] * dA[b]) + (a === b ? lambda : 0));
      let delta: Matrix;
      try {
        delta = safeInverse(Ad).mmul(gS);
        for (let a = 0; a < nf; a++) delta.set(a, 0, delta.get(a, 0) / dA[a]);
      } catch {
        lambda *= 10;
        continue;
      }
      const pNew = [...p];
      freeIdx.forEach((k, a) => (pNew[k] = p[k] + delta.get(a, 0)));
      const fNew = evalModel(def, pNew, data.x);
      const chi2New = chiSquared(data.y, fNew, w);
      if (Number.isFinite(chi2New) && chi2New <= chi2) {
        const rel = (chi2 - chi2New) / Math.max(chi2, 1e-300);
        let step = 0;
        // relative to the parameter itself, whatever its size
        freeIdx.forEach((k, a) => {
          const size = Math.max(Math.abs(p[k]), Math.abs(pNew[k]));
          if (size > 0) step = Math.max(step, Math.abs(delta.get(a, 0)) / size);
        });
        p = pNew;
        f = fNew;
        chi2 = chi2New;
        lambda = Math.max(lambda / 10, 1e-15);
        improved = true;
        if (rel < 1e-12 || step < 1e-10) converged = true;
        break;
      }
      lambda *= 10;
      if (lambda > 1e12) break;
    }
    if (!improved) {
      converged = true; // no further improvement possible
      break;
    }
    if (converged) break;
  }
  return finish(def, p, data, w, free, iter + 1, converged, converged ? undefined : "Did not converge; results may be unreliable");
}

// ---- confidence band -----------------------------------------------------

function lnGamma(z: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let x = z;
  let y = z;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < 6; j++) ser += c[j] / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

function betacf(a: number, b: number, x: number): number {
  const MAXIT = 200;
  const EPS = 3e-14;
  const FPMIN = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/** Regularized incomplete beta I_x(a, b). */
export function ibeta(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a;
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** CDF of Student's t with `dof` degrees of freedom. */
export function tCdf(t: number, dof: number): number {
  const x = dof / (dof + t * t);
  const p = 0.5 * ibeta(dof / 2, 0.5, x);
  return t >= 0 ? 1 - p : p;
}

/** Quantile of Student's t (two-sided level `conf`, e.g. 0.95 → t for 97.5%). */
export function tQuantile(prob: number, dof: number): number {
  if (dof > 1e6) return normalQuantile(prob);
  let lo = 0;
  let hi = 1000;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (tCdf(mid, dof) < prob) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-10) break;
  }
  return (lo + hi) / 2;
}

function normalQuantile(p: number): number {
  // Acklam's approximation
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p <= 1 - pl) {
    const q = p - 0.5;
    const r = q * q;
    return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
}

/** Evaluate the fitted curve and its (1-α) confidence band at xs via the delta method. */
/**
 * Curve with its confidence band (delta method) and, when `residualVariance` is given, the prediction band
 * for new observations: ± t · sqrt(var(fit) + s²).
 */
export function predictWithBand(def: FitFunctionDef, params: number[], cov: number[][], dof: number, xs: number[], conf = 0.95, residualVariance = 0): { y: number[]; lower: number[]; upper: number[]; predLower: number[]; predUpper: number[] } {
  const t = tQuantile(1 - (1 - conf) / 2, dof);
  const m = params.length;
  const y: number[] = [];
  const lower: number[] = [];
  const upper: number[] = [];
  const predLower: number[] = [];
  const predUpper: number[] = [];
  const J = jacobian(def, params, xs, params.map(() => true));
  for (let i = 0; i < xs.length; i++) {
    const fx = def.fn(xs[i], params);
    const grad = J.getRow(i);
    let v = 0;
    for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) v += grad[a] * cov[a][b] * grad[b];
    const half = t * Math.sqrt(Math.max(0, v));
    const halfPred = t * Math.sqrt(Math.max(0, v) + Math.max(0, residualVariance));
    y.push(fx);
    lower.push(fx - half);
    upper.push(fx + half);
    predLower.push(fx - halfPred);
    predUpper.push(fx + halfPred);
  }
  return { y, lower, upper, predLower, predUpper };
}

/** Evenly spaced x values for drawing a fitted curve (log-spaced when requested). */
export function curveXs(from: number, to: number, count = 300, log = false): number[] {
  if (!(to > from)) return [from];
  if (log && from > 0) {
    const l0 = Math.log10(from);
    const l1 = Math.log10(to);
    return Array.from({ length: count }, (_, i) => Math.pow(10, l0 + ((l1 - l0) * i) / (count - 1)));
  }
  return Array.from({ length: count }, (_, i) => from + ((to - from) * i) / (count - 1));
}

/**
 * More x values where a curve bends too sharply for the even ones: straight pieces between the returned values stay
 * within 0.3 % of the curve's height. `seeds` are places a narrow feature may hide between two values (the centers
 * of peaks). A smooth curve comes back with the values it had.
 */
export function refineXs(xs: number[], f: (x: number) => number, seeds: number[] = [], log = false, max = 3000): number[] {
  if (xs.length < 2) return xs;
  const places = seeds.filter((v) => v > xs[0] && v < xs[xs.length - 1]).sort((a, b) => a - b);
  const ys = xs.map(f);
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of [...ys, ...places.map(f)]) {
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!(hi > lo)) return xs;
  const tol = (hi - lo) * 0.003;
  const at = (a: number, b: number, t: number) => (log ? a * Math.pow(b / a, t) : a + (b - a) * t);
  const share = (a: number, b: number, v: number) => (log ? Math.log(v / a) / Math.log(b / a) : (v - a) / (b - a));
  const out: number[] = [xs[0]];
  const bends = (a: number, ya: number, b: number, yb: number, t: number) => Math.abs(f(at(a, b, t)) - (ya + (yb - ya) * t)) > tol;
  const split = (a: number, ya: number, b: number, yb: number, depth: number) => {
    if (depth > 0 && out.length < max && (bends(a, ya, b, yb, 0.5) || bends(a, ya, b, yb, 0.25) || bends(a, ya, b, yb, 0.75))) {
      const m = at(a, b, 0.5);
      const ym = f(m);
      if (m > a && m < b && Number.isFinite(ym)) {
        split(a, ya, m, ym, depth - 1);
        split(m, ym, b, yb, depth - 1);
        return;
      }
    }
    out.push(b);
  };
  let k = 0;
  for (let i = 1; i < xs.length; i++) {
    let a = xs[i - 1];
    let ya = ys[i - 1];
    while (k < places.length && places[k] <= a) k++;
    for (; k < places.length && places[k] < xs[i]; k++) {
      const v = places[k];
      const yv = f(v);
      const line = ya + (ys[i] - ya) * share(a, xs[i], v);
      if (v > a && Math.abs(yv - line) > tol) {
        split(a, ya, v, yv, 12);
        a = v;
        ya = yv;
      }
    }
    split(a, ya, xs[i], ys[i], 12);
  }
  return out;
}

/** The x values at which a fitted curve turns, read off at the data points: where its narrow peaks and dips are. */
export function turningPoints(x: number[], fitted: number[]): number[] {
  const p = x.map((v, i) => [v, fitted[i]]).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b)).sort((a, b) => a[0] - b[0]);
  const out: number[] = [];
  for (let i = 1; i < p.length - 1 && out.length < 200; i++) if ((p[i][1] - p[i - 1][1]) * (p[i + 1][1] - p[i][1]) < 0) out.push(p[i][0]);
  return out;
}
