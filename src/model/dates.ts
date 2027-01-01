// Dates on an axis. A date column stays text in the sheet (2026-01-05, 2026-01-05 08:30); where it is the X of a
// plot its cells are read as days since 1970-01-01 (UTC, with the time of day as a fraction), so the points stand
// by elapsed time and fits, derivatives and integrals run in days. An axis with `numberFormat: "date"` puts its
// ticks on calendar steps and writes them as dates. Pure functions.

import type { Column } from "./types";

const MS_DAY = 86400000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DATE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?Z?$/;

/**
 * Days since 1970-01-01 for a date written year first (2026-01-05, 2026/1/5, 2026-01-05 08:30, 2026-01-05T08:30:15),
 * or null. Day-first and month-first spellings (05/01/2026) are not read: they cannot be told apart.
 */
export function parseDate(text: unknown): number | null {
  if (typeof text !== "string") return null;
  const m = DATE.exec(text.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4] ?? "0", m[5] ?? "0", m[6] ?? "0"].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 24 || mi > 59 || s > 59) return null;
  const t = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(t);
  // 2026-02-30 is not a date
  if (h < 24 && (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d)) return null;
  return t / MS_DAY;
}

const dateColumns = new WeakMap<Column, boolean>();

/** A column of dates kept as text: no numbers, and every filled cell reads as a date. Cached on the column. */
export function isDateColumn(c: Column | undefined | null): boolean {
  if (!c) return false;
  const hit = dateColumns.get(c);
  if (hit !== undefined) return hit;
  let filled = 0;
  let ok = true;
  for (const v of c.values) {
    if (v == null || (typeof v === "string" && v.trim() === "")) continue;
    filled++;
    if (parseDate(v) === null) {
      ok = false;
      break;
    }
  }
  const r = ok && filled > 0;
  dateColumns.set(c, r);
  return r;
}

const pad = (n: number) => String(n).padStart(2, "0");
const partsOf = (days: number) => {
  // to the nearest second, so 08:30 does not become 08:29:59.999
  const t = new Date(Math.round((days * MS_DAY) / 1000) * 1000);
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth(), d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes(), s: t.getUTCSeconds() };
};

/** A day count written as the sheet would hold it: 2026-01-05, or 2026-01-05 08:30 when it has a time of day. */
export function formatDate(days: number): string {
  if (!Number.isFinite(days)) return "";
  const p = partsOf(days);
  const date = `${p.y}-${pad(p.mo + 1)}-${pad(p.d)}`;
  return p.h || p.mi || p.s ? `${date} ${pad(p.h)}:${pad(p.mi)}${p.s ? `:${pad(p.s)}` : ""}` : date;
}

export interface DateStep {
  unit: "minute" | "hour" | "day" | "month" | "year";
  n: number;
  /** about how many days one step is */
  days: number;
}

const STEPS: DateStep[] = [
  ...[1, 5, 10, 15, 30].map((n): DateStep => ({ unit: "minute", n, days: n / 1440 })),
  ...[1, 2, 3, 6, 12].map((n): DateStep => ({ unit: "hour", n, days: n / 24 })),
  ...[1, 2, 7, 14].map((n): DateStep => ({ unit: "day", n, days: n })),
  ...[1, 2, 3, 6].map((n): DateStep => ({ unit: "month", n, days: n * 30.4375 })),
  ...[1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].map((n): DateStep => ({ unit: "year", n, days: n * 365.25 })),
];

/** The finest calendar step that gives at most `target` intervals over `span` days. */
export function dateStepFor(span: number, target = 6): DateStep {
  const t = Math.max(1, target);
  for (const s of STEPS) if (span / s.days <= t + 1e-9) return s;
  return STEPS[STEPS.length - 1];
}

const monthStart = (index: number) => Date.UTC(Math.floor(index / 12), ((index % 12) + 12) % 12, 1) / MS_DAY;

/** The last step boundary at or before `v` (`up`: the first at or after it). Weeks start on Monday. */
function snap(v: number, s: DateStep, up: boolean): number {
  const round = up ? Math.ceil : Math.floor;
  const eps = up ? -1e-7 : 1e-7;
  if (s.unit === "year" || s.unit === "month") {
    const p = partsOf(v);
    const n = s.unit === "year" ? s.n * 12 : s.n;
    const at = p.y * 12 + p.mo;
    let lo = Math.floor(at / n) * n;
    if (monthStart(lo) > v + 1e-7) lo -= n;
    return up && monthStart(lo) < v - 1e-7 ? monthStart(lo + n) : monthStart(lo);
  }
  if (s.unit === "day") {
    const off = s.n >= 7 ? 4 : 0; // 1970-01-05 was a Monday
    return round((v - off) / s.n + eps) * s.n + off;
  }
  const minutes = s.unit === "hour" ? s.n * 60 : s.n;
  return (round((v * 1440) / minutes + eps) * minutes) / 1440;
}

function next(v: number, s: DateStep): number {
  if (s.unit === "year" || s.unit === "month") {
    const p = partsOf(v);
    return monthStart(p.y * 12 + p.mo + (s.unit === "year" ? s.n * 12 : s.n));
  }
  if (s.unit === "day") return v + s.n;
  const minutes = s.unit === "hour" ? s.n * 60 : s.n;
  return (Math.round(v * 1440) + minutes) / 1440;
}

/** The step boundaries between two day counts, ends included. */
export function dateTicks(from: number, to: number, s: DateStep): number[] {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [];
  const out: number[] = [];
  for (let v = snap(lo, s, true), i = 0; v <= hi + 1e-7 && i < 1000; v = next(v, s), i++) out.push(v);
  return out;
}

/** An automatic range for dates: out to the step boundaries around the data, as numbers get round limits. */
export function dateDomain(min: number, max: number, target = 6): { from: number; to: number; step: number } {
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const s = dateStepFor(max - min, target);
  return { from: snap(min, s, false), to: snap(max, s, true), step: s.days };
}

/**
 * The tick labels of a date axis, as fine as the ticks need: years (2026), months (Feb; the first tick and every
 * January carry the year), days (Jan 5; the first tick and the first of a year carry the year) or times of day
 * (08:30; the first tick and every midnight carry the day).
 */
export function formatDateTicks(values: number[]): string[] {
  const ps = values.map(partsOf);
  const time = ps.some((p) => p.h || p.mi || p.s);
  const midnight = ps.some((p) => !p.h && !p.mi && !p.s);
  const day = time || ps.some((p) => p.d !== 1);
  const month = day || ps.some((p) => p.mo !== 0);
  return ps.map((p, i) => {
    const prev = i > 0 ? ps[i - 1] : null;
    const md = `${MONTHS[p.mo]} ${p.d}`;
    if (time) {
      const hm = `${pad(p.h)}:${pad(p.mi)}`;
      if (!p.h && !p.mi) return md;
      // the day is named at midnight; an axis that holds no midnight names it on its first tick
      return !midnight && !prev ? `${md} ${hm}` : hm;
    }
    if (day) return !prev || prev.y !== p.y ? `${md}, ${p.y}` : md;
    if (month) return !prev || p.mo === 0 ? `${MONTHS[p.mo]} ${p.y}` : MONTHS[p.mo];
    return String(p.y);
  });
}
