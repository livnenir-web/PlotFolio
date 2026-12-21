// Seeded random numbers and the statistics the sample data's "known answers" are computed with.
// Nothing here uses PlotFolio's own code: the answers must not share a bug with the app they check.

/** mulberry32: the same seed always gives the same numbers. */
export function makeRng(seed) {
  let a = seed >>> 0;
  const uniform = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = (mean = 0, sd = 1) => {
    let u = 0;
    while (u === 0) u = uniform();
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * uniform());
  };
  return {
    uniform,
    normal,
    range: (lo, hi) => lo + (hi - lo) * uniform(),
    lognormal: (median, sigma) => median * Math.exp(normal(0, sigma)),
    /** Poisson-like counting noise: normal with variance = the mean (fine above ~20 counts) */
    counts: (mean) => Math.max(0, Math.round(normal(mean, Math.sqrt(Math.max(mean, 1))))),
  };
}

export const sum = (v) => v.reduce((s, x) => s + x, 0);
export const mean = (v) => sum(v) / v.length;
/** sample variance (n − 1) */
export const variance = (v) => {
  const m = mean(v);
  return sum(v.map((x) => (x - m) ** 2)) / (v.length - 1);
};
export const sd = (v) => Math.sqrt(variance(v));

/** quantile with linear interpolation between order statistics (R type 7, NumPy's default, Excel's QUARTILE.INC) */
export function quantile(v, p) {
  const s = [...v].sort((a, b) => a - b);
  const h = (s.length - 1) * p;
  const lo = Math.floor(h);
  return s[lo] + (h - lo) * ((s[Math.min(lo + 1, s.length - 1)] ?? s[lo]) - s[lo]);
}

export function describe(v) {
  return {
    n: v.length,
    mean: mean(v),
    sd: v.length > 1 ? sd(v) : null,
    sem: v.length > 1 ? sd(v) / Math.sqrt(v.length) : null,
    min: v.reduce((a, b) => (a < b ? a : b)),
    max: v.reduce((a, b) => (a > b ? a : b)),
    median: quantile(v, 0.5),
    q1: quantile(v, 0.25),
    q3: quantile(v, 0.75),
  };
}

/** ordinary least squares y = intercept + slope·x, with standard errors */
export function ols(x, y) {
  const n = x.length;
  const mx = mean(x);
  const my = mean(y);
  const sxx = sum(x.map((v) => (v - mx) ** 2));
  const sxy = sum(x.map((v, i) => (v - mx) * (y[i] - my)));
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const ssRes = sum(y.map((v, i) => (v - intercept - slope * x[i]) ** 2));
  const ssTot = sum(y.map((v) => (v - my) ** 2));
  const s2 = ssRes / (n - 2);
  return {
    n,
    slope,
    intercept,
    r2: 1 - ssRes / ssTot,
    seSlope: Math.sqrt(s2 / sxx),
    seIntercept: Math.sqrt(s2 * (1 / n + (mx * mx) / sxx)),
    residualSd: Math.sqrt(s2),
  };
}

// --- distributions (for p values) ---------------------------------------------------------------------------

function lgamma(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  let t = x + 5.5;
  t -= (x + 0.5) * Math.log(t);
  let s = 1.000000000190015;
  for (const k of c) s += k / ++y;
  return -t + Math.log((2.5066282746310005 * s) / x);
}

/** regularized incomplete beta function I_x(a, b) (continued fraction, Lentz) */
export function betainc(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  const cf = (xx, aa, bb) => {
    const TINY = 1e-300;
    let c = 1;
    let d = 1 - ((aa + bb) * xx) / (aa + 1);
    if (Math.abs(d) < TINY) d = TINY;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= 500; m++) {
      const m2 = 2 * m;
      let num = (m * (bb - m) * xx) / ((aa + m2 - 1) * (aa + m2));
      d = 1 + num * d;
      if (Math.abs(d) < TINY) d = TINY;
      c = 1 + num / c;
      if (Math.abs(c) < TINY) c = TINY;
      d = 1 / d;
      h *= d * c;
      num = (-(aa + m) * (aa + bb + m) * xx) / ((aa + m2) * (aa + m2 + 1));
      d = 1 + num * d;
      if (Math.abs(d) < TINY) d = TINY;
      c = 1 + num / c;
      if (Math.abs(c) < TINY) c = TINY;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < 1e-15) break;
    }
    return h;
  };
  return x < (a + 1) / (a + b + 2) ? (front * cf(x, a, b)) / a : 1 - (front * cf(1 - x, b, a)) / b;
}

/** two-sided p value of Student's t */
export const tTwoSided = (t, df) => betainc(df / (df + t * t), df / 2, 0.5);
/** upper-tail p value of F */
export const fUpper = (f, d1, d2) => betainc(d2 / (d2 + d1 * f), d2 / 2, d1 / 2);

export function welchT(a, b) {
  const va = variance(a) / a.length;
  const vb = variance(b) / b.length;
  const t = (mean(a) - mean(b)) / Math.sqrt(va + vb);
  const df = (va + vb) ** 2 / (va ** 2 / (a.length - 1) + vb ** 2 / (b.length - 1));
  return { t, df, p: tTwoSided(t, df) };
}

export function studentT(a, b) {
  const df = a.length + b.length - 2;
  const sp2 = ((a.length - 1) * variance(a) + (b.length - 1) * variance(b)) / df;
  const t = (mean(a) - mean(b)) / Math.sqrt(sp2 * (1 / a.length + 1 / b.length));
  return { t, df, p: tTwoSided(t, df) };
}

export function pairedT(a, b) {
  const d = a.map((v, i) => v - b[i]);
  const t = mean(d) / (sd(d) / Math.sqrt(d.length));
  return { t, df: d.length - 1, p: tTwoSided(t, d.length - 1), meanDifference: mean(d), sdDifference: sd(d) };
}

export function anova(groups) {
  const all = groups.flat();
  const grand = mean(all);
  const ssBetween = sum(groups.map((g) => g.length * (mean(g) - grand) ** 2));
  const ssWithin = sum(groups.map((g) => sum(g.map((v) => (v - mean(g)) ** 2))));
  const d1 = groups.length - 1;
  const d2 = all.length - groups.length;
  const f = ssBetween / d1 / (ssWithin / d2);
  return { f, df1: d1, df2: d2, p: fUpper(f, d1, d2) };
}
