import type { Axis } from "../model/types";
import { formatDateTicks } from "../model/dates";

/** A "nice" step (1, 2, 5 × 10^n) giving roughly `target` intervals over `span`. */
export function niceStep(span: number, target = 5): number {
  if (!(span > 0) || !Number.isFinite(span)) return 1;
  const raw = span / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const r = raw / mag;
  const nice = r < 1.5 ? 1 : r < 3.5 ? 2 : r < 7.5 ? 5 : 10;
  return nice * mag;
}

/** Expand [min,max] outward to multiples of a nice step (Origin-style auto range). */
export function niceDomain(min: number, max: number, target = 5): { from: number; to: number; step: number } {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { from: 0, to: 10, step: 2 };
  if (min === max) {
    const pad = min === 0 ? 1 : Math.abs(min) * 0.1;
    min -= pad;
    max += pad;
  }
  const step = niceStep(max - min, target);
  const from = Math.floor(min / step + 1e-9) * step;
  const to = Math.ceil(max / step - 1e-9) * step;
  return { from: fix(from), to: fix(to), step };
}

function fix(v: number): number {
  return Number(v.toPrecision(12));
}

export function linearTicks(from: number, to: number, step: number): number[] {
  if (!(step > 0) || !Number.isFinite(step)) return [];
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const start = Math.ceil(lo / step - 1e-9) * step;
  const out: number[] = [];
  for (let v = start, i = 0; v <= hi + step * 1e-9 && i < 1000; i++, v = start + i * step) {
    // a tick that should be 0 but carries float noise (−0.3 + 3 × 0.1) is 0, or it would be printed as a power of ten
    out.push(Math.abs(v) < step * 1e-9 ? 0 : fix(v));
  }
  return out;
}

/** Minor ticks between (and beyond, up to the range ends) the majors. Tolerances follow the step, so tiny magnitudes work. */
export function linearMinorTicks(majors: number[], step: number, minorCount: number, from: number, to: number): number[] {
  if (minorCount <= 0 || majors.length === 0 || !(step > 0)) return [];
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const sub = step / (minorCount + 1);
  const tol = step * 1e-9;
  const out: number[] = [];
  const first = majors[0] - step;
  const n = majors.length + 1;
  for (let j = 0; j <= n; j++) {
    const m = first + j * step;
    for (let k = 1; k <= minorCount; k++) {
      const v = fix(m + k * sub);
      if (v >= lo - tol && v <= hi + tol) out.push(v);
    }
  }
  return out;
}

import type { AxisScale } from "../model/types";

export const isLogScale = (s: AxisScale | undefined): boolean => s === "log" || s === "log2" || s === "ln";
export const logBase = (s: AxisScale | undefined): number => (s === "log2" ? 2 : s === "ln" ? Math.E : 10);
const logB = (v: number, b: number) => Math.log(v) / Math.log(b);

/**
 * Major ticks for a log axis: integer powers of the base. Over a long range (more than 12 decades) every n-th
 * power is labelled, or every `majorStep`-th power when the user typed a step (in decades); the powers in between
 * are then minor ticks. `minorCount` minor ticks between powers: for base 10 the value 8 gives the classic 2…9 marks;
 * otherwise minors are evenly spaced in log space. 0 disables them.
 *
 * A range that does not hold enough powers to read it (2–8, 0.5–30) gets 1-2-5 multiples as majors (base 10), or
 * evenly spaced round values when even those are fewer than two. A range from a power to a power (1–10) keeps
 * just its powers.
 */
export function logTicks(from: number, to: number, base = 10, minorCount = 8, majorStep?: number | null): { major: number[]; minor: number[] } {
  const lo = Math.max(Math.min(from, to), Number.MIN_VALUE);
  const hi = Math.max(from, to);
  const e0 = Math.floor(logB(lo, base) + 1e-9);
  const e1 = Math.ceil(logB(hi, base) - 1e-9);
  const spanE = e1 - e0;
  const maxMajors = base === 10 ? 12 : 16;
  const userEvery = majorStep != null && majorStep >= 1 && Number.isFinite(majorStep) ? Math.round(majorStep) : 0;
  const every = userEvery || (spanE > maxMajors ? Math.ceil(spanE / 8) : 1);
  let major: number[] = [];
  const minor: number[] = [];
  const inRange = (v: number) => v >= lo * (1 - 1e-9) && v <= hi * (1 + 1e-9);
  for (let e = e0; e <= e1; e++) {
    const p = Math.pow(base, e);
    const isMajor = (e - e0) % every === 0;
    if (isMajor && inRange(p)) major.push(p);
    else if (!isMajor && minorCount > 0 && inRange(p)) minor.push(p); // labels spaced: every power still has its tick
    if (every === 1 && minorCount > 0) {
      if (base === 10 && minorCount === 8) {
        for (let k = 2; k <= 9; k++) if (inRange(k * p)) minor.push(k * p);
      } else {
        for (let k = 1; k <= minorCount; k++) {
          const v = Math.pow(base, e + k / (minorCount + 1));
          if (inRange(v)) minor.push(v);
        }
      }
    }
  }
  if (every === 1) {
    const isPow = (v: number) => Math.abs(logB(v, base) - Math.round(logB(v, base))) < 1e-9;
    const powerToPower = major.length >= 2 && isPow(lo) && isPow(hi);
    const few = base === 10 ? major.length < 3 && !powerToPower : major.length < 2;
    if (few) {
      let more: number[] = [];
      if (base === 10) {
        for (let e = e0 - 1; e <= e1; e++) for (const k of [1, 2, 5]) {
          const v = fix(k * Math.pow(10, e));
          if (inRange(v)) more.push(v);
        }
      }
      if (more.length < 2) more = linearTicks(lo, hi, niceStep(hi - lo, 4)).filter((v) => v > 0);
      if (more.length > major.length) {
        major = more;
        const set = new Set(major.map(fix));
        return { major, minor: minor.filter((v) => !set.has(fix(v))) };
      }
    }
  }
  return { major, minor };
}

export function logNiceDomain(min: number, max: number, base = 10): { from: number; to: number } {
  if (!(min > 0)) min = 1;
  if (!(max > 0)) max = min * base;
  return { from: Math.pow(base, Math.floor(logB(min, base) + 1e-9)), to: Math.pow(base, Math.ceil(logB(max, base) - 1e-9)) };
}

/** Decimals that show the multiples of a step without rounding them (0.25 → 2, 2.5 → 1, 20 → 0). */
export function decimalsForStep(step: number): number {
  if (!(step > 0) || !Number.isFinite(step)) return 0;
  const d = Math.max(0, Math.min(10, -Math.floor(Math.log10(step) + 1e-9)));
  // a step such as 0.25 or 2.5 needs one or two more decimals, or its ticks would be printed rounded (0.3, 0.5, 0.8)
  for (let extra = 0; extra <= 2 && d + extra <= 10; extra++) {
    const scaled = step * Math.pow(10, d + extra);
    if (Math.abs(scaled - Math.round(scaled)) < 1e-6 * Math.max(1, scaled)) return d + extra;
  }
  return d;
}

/** Decimals a value needs to be printed as typed (3.1416 → 4, 2.5 → 1, 20 → 0), at most 10. */
export function valueDecimals(v: number): number {
  if (!Number.isFinite(v) || v === 0) return 0;
  for (let d = 0; d <= 10; d++) {
    const s = v * Math.pow(10, d);
    if (Math.abs(s - Math.round(s)) <= 1e-7 * Math.max(1, Math.abs(s))) return d;
  }
  return 10;
}

/** One tick to label: its value, the scale kind and step of its segment, and optionally the decimals it needs. */
export interface TickToFormat {
  value: number;
  scale: AxisScale;
  step: number;
  /** decimals to print in plain notation (instead of those of the step); the mantissa follows in power notation */
  decimals?: number;
}

type FormatAxis = Pick<Axis, "numberFormat" | "decimals" | "scale" | "thousands">;

/**
 * Format a tick value. Returns markup text (so 10^{3} renders as a superscript). For the labels of a whole axis use
 * `formatTickLabels`, which chooses the notation once for all of them.
 */
export function formatTick(v: number, axis: FormatAxis, step: number): string {
  return formatTickLabels([{ value: v, scale: axis.scale, step }], axis)[0];
}

/**
 * The labels of one axis (or one color scale). In the automatic format the notation is chosen once: when any label
 * needs a power of ten (|v| ≥ 10⁶ or < 10⁻⁴; on a log axis a power outside 10⁻³…10³), every nonzero label is
 * written with one, and zero is "0". Otherwise all are plain numbers with the decimals of the step.
 */
export function formatTickLabels(ticks: TickToFormat[], axis: Pick<Axis, "numberFormat" | "decimals" | "thousands">): string[] {
  if (axis.numberFormat === "date") return formatDateTicks(ticks.map((t) => t.value));
  const power = axis.numberFormat === "auto" && ticks.some(needsPower);
  return ticks.map((t) => {
    const s = formatOne(t, axis, power);
    return axis.thousands ? groupThousands(s) : s;
  });
}

const isZeroTick = (t: TickToFormat) => t.value === 0 || (t.step > 0 && Math.abs(t.value) < t.step * 1e-9);

function needsPower(t: TickToFormat): boolean {
  const v = t.value;
  if (!Number.isFinite(v) || isZeroTick(t)) return false;
  const a = Math.abs(v);
  if (isLogScale(t.scale)) {
    const base = logBase(t.scale);
    const e = Math.log(a) / Math.log(base);
    const n = Math.round(e);
    const isPower = Math.abs(e - n) < 1e-9;
    if (t.scale === "log") return isPower ? n < -3 || n > 3 : a >= 1e6 || a < 1e-4;
    return isPower ? a >= 1e4 || a < 1e-3 : a >= 1e6 || a < 1e-4;
  }
  return a >= 1e6 || a < 1e-4;
}

/** Insert thousands separators into the integer part of every plain number in the text (not inside exponents). */
export function groupThousands(text: string): string {
  return text.replace(/(^|[^\d.^{])(-?\d{4,})(?=(?:\.\d+)?(?![\d}]))/g, (_m, pre: string, int: string) => pre + int.replace(/\B(?=(\d{3})+(?!\d))/g, ","));
}

const SI_PREFIXES: Record<number, string> = { [-24]: "y", [-21]: "z", [-18]: "a", [-15]: "f", [-12]: "p", [-9]: "n", [-6]: "µ", [-3]: "m", 0: "", 3: "k", 6: "M", 9: "G", 12: "T", 15: "P", 18: "E" };

/** 1.5e3 style. */
function expo(v: number, decimals: number): string {
  if (v === 0) return "0";
  const e = Math.floor(Math.log10(Math.abs(v)));
  const m = v / Math.pow(10, e);
  return `${Number(m.toFixed(decimals))}e${e}`;
}

/** Engineering notation with an SI prefix: 1500 → 1.5k, 0.002 → 2m. Exponents without a prefix fall back to 1.5e3. */
function engineering(v: number, decimals: number): string {
  if (v === 0) return "0";
  const e3 = Math.floor(Math.log10(Math.abs(v)) / 3) * 3;
  const m = v / Math.pow(10, e3);
  const ms = Number(m.toFixed(decimals));
  const prefix = SI_PREFIXES[e3];
  return prefix === undefined ? `${ms}e${e3}` : `${ms}${prefix}`;
}

/** Mantissa decimals in power notation: those of the step at the value's power, or the asked-for decimals moved along. */
function mantissaDecimals(t: TickToFormat): number {
  const e = Math.floor(Math.log10(Math.abs(t.value)));
  return t.decimals != null ? Math.max(0, t.decimals + e) : Math.max(0, decimalsForStep(t.step / Math.pow(10, e)));
}

function formatOne(t: TickToFormat, axis: Pick<Axis, "numberFormat" | "decimals">, power: boolean): string {
  const v = t.value;
  const nf = axis.numberFormat;
  if (isLogScale(t.scale)) {
    const base = logBase(t.scale);
    const e = Math.log(Math.abs(v)) / Math.log(base);
    const n = Math.round(e);
    const isPower = Math.abs(e - n) < 1e-9;
    const plainDecimals = () => t.decimals ?? Math.max(0, valueDecimals(v), t.scale === "log" ? -Math.floor(e) : 0);
    if (t.scale === "log") {
      if (isPower) {
        if (nf === "fixed" || (nf === "auto" && !power)) return plain(v, n < 0 ? -n : 0);
        return `10^{${n}}`;
      }
      if (nf === "auto" && power) return sci(v, mantissaDecimals(t));
      return plain(v, plainDecimals());
    }
    // log2 / ln: the power notation for large or small values, plain numbers otherwise
    if (isPower && nf !== "fixed" && (nf === "auto" ? power : Math.abs(v) >= 1e4 || Math.abs(v) < 1e-3)) return t.scale === "log2" ? `2^{${n}}` : `e^{${n}}`;
    if (!isPower && nf === "auto" && power) return sci(v, mantissaDecimals(t));
    const decimals = Number.isInteger(v) ? 0 : Math.abs(v) >= 10 ? 1 : Math.abs(v) >= 1 ? 2 : Math.max(2, -Math.floor(Math.log10(Math.abs(v))) + 1);
    return plain(v, nf === "fixed" ? axis.decimals : (t.decimals ?? decimals));
  }
  if (nf === "scientific") return sci(v, axis.decimals);
  if (nf === "exponent") return expo(v, axis.decimals);
  if (nf === "engineering") return engineering(v, axis.decimals);
  if (nf === "fixed") return plain(v, axis.decimals);
  if (power) return isZeroTick(t) ? "0" : sci(v, mantissaDecimals(t));
  return plain(isZeroTick(t) ? 0 : v, t.decimals ?? decimalsForStep(t.step));
}

function plain(v: number, decimals: number): string {
  const s = v.toFixed(decimals);
  return s === "-0" || /^-0\.0*$/.test(s) ? s.slice(1) : s;
}

function sci(v: number, decimals: number): string {
  if (v === 0) return "0";
  const e = Math.floor(Math.log10(Math.abs(v)));
  const m = v / Math.pow(10, e);
  const ms = Number(m.toFixed(decimals));
  return ms === 1 ? `10^{${e}}` : `${ms}×10^{${e}}`;
}
