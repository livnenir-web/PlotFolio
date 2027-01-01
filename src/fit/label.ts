import type { FitLabelOptions, FitSpec, Graph, Layer, Plot, TextItem, TextStyle } from "../model/types";
import { escapeMarkup } from "../model/markupEscape";
import { BUILTIN_FUNCTIONS } from "./functions";
import { parsePeaksId, peakAreas, peaksDef, peaksText } from "./peaks";

/**
 * The results label of a fit: an ordinary text item that stands beside the page (so it is seen while working and
 * left out of every export until the user drags it onto the page) and is rewritten whenever its fit re-runs.
 *
 * The link is two fields on the text: `fitId` (the fit curve's plot id) and `fitText` (what was last written).
 * A label whose text is no longer `fitText` was edited by hand: it is plain text from then on and is never
 * rewritten or removed with the fit. What the label shows is `fit.label` (missing = no label).
 */
export const DEFAULT_FIT_LABEL: FitLabelOptions = { equation: true, values: true, r2: true, digits: 3 };

/** Gap between the page and the labels beside it, and between stacked labels (mm). */
const GAP_MM = 4;

const MINUS = "\u2212";

function clampDigits(d: number): number {
  return Number.isFinite(d) ? Math.min(12, Math.max(1, Math.round(d))) : 3;
}

/** A plain decimal string for a number given by toPrecision / toFixed, with a real minus sign. */
function plain(s: string): string {
  return s.replace("-", MINUS);
}

/** 1234.5 → "1.23×10^{3}" pieces: mantissa and exponent of a number in power notation. */
function power(v: number, digits: number): string {
  const [m, e] = v.toExponential(Math.max(0, digits - 1)).split("e");
  return `${plain(m)}×10^{${plain(String(parseInt(e, 10)))}}`;
}

const usesPower = (v: number) => v !== 0 && (Math.abs(v) >= 1e6 || Math.abs(v) < 1e-4);

/** A number with `digits` significant digits, as markup: 0.0207, 1.50, 3.2×10^{−7}. */
export function formatSig(v: number, digits: number): string {
  if (!Number.isFinite(v)) return "–";
  const d = clampDigits(digits);
  if (v === 0) return "0";
  if (usesPower(v)) return power(v, d);
  const s = v.toPrecision(d);
  // toPrecision turns to "1.2e+5" when the digits do not reach the decimal point: write the number out
  return plain(s.includes("e") ? String(Number(s)) : s);
}

/** Decimals that `v` shows when written with `digits` significant digits (negative: rounded left of the point). */
function decimalsOf(v: number, digits: number): number {
  if (v === 0 || !Number.isFinite(v)) return digits - 1;
  return digits - 1 - Math.floor(Math.log10(Math.abs(Number(v.toPrecision(digits)))));
}

/**
 * How many significant digits a value needs so that it is not rounded coarser than its error: at least `digits`, and
 * more when the error is far smaller than the value (1583.39 ± 0.05 needs six, not the 1580 that three would give).
 */
export function digitsForError(v: number, err: number, digits: number): number {
  const d = clampDigits(digits);
  // (an error of rounding size only: the data lies on the curve, and more digits would say nothing)
  if (!v || !Number.isFinite(v) || !(err > 1e-10 * Math.abs(v)) || !Number.isFinite(err)) return d;
  return Math.max(d, clampDigits(Math.floor(Math.log10(Math.abs(v))) - Math.floor(Math.log10(err)) + 1));
}

/**
 * "value ± error": the value with `digits` significant digits and the error to the same decimal place
 * (0.0207 ± 0.0005), and with more digits when the error is smaller than that (1583.39 ± 0.05); in power notation
 * both share the exponent: (3.20 ± 0.04)×10^{−7}.
 */
export function formatValueError(v: number, err: number, digits: number): string {
  const d = digitsForError(v, err, digits);
  if (!Number.isFinite(v)) return "–";
  if (!Number.isFinite(err)) return `${formatSig(v, d)} ± not determined`;
  if (usesPower(v)) {
    const e = Math.floor(Math.log10(Math.abs(Number(v.toPrecision(d)))));
    const scale = Math.pow(10, e);
    const m = (v / scale).toFixed(d - 1);
    const me = err / scale;
    const shown = Number(me.toFixed(d - 1)) === 0 && me !== 0 ? formatSig(me, 1) : plain(me.toFixed(d - 1));
    return `(${plain(m)} ± ${shown})×10^{${plain(String(e))}}`;
  }
  const dec = decimalsOf(v, d);
  if (v === 0) return `0 ± ${formatSig(err, Math.min(d, 2))}`;
  const value = formatSig(v, d);
  if (dec < 0) return `${value} ± ${formatSig(err, Math.min(d, 2))}`;
  const rounded = Number(err.toFixed(dec));
  const error = rounded === 0 && err !== 0 ? formatSig(err, 1) : plain(err.toFixed(dec));
  return `${value} ± ${error}`;
}

/** R² with `digits` decimals; more when it would otherwise read 1 although it is not (0.99996 → 0.9999 6…). */
export function formatR2(r2: number, digits: number): string {
  if (!Number.isFinite(r2)) return "–";
  let d = clampDigits(digits);
  while (d < 8 && r2 < 1 && Number(r2.toFixed(d)) >= 1) d++;
  return plain(r2.toFixed(d));
}

/** Readable names of a built-in function's parameters ("slope"); an empty entry or a missing list means none. */
export function paramLabels(functionId: string): string[] | undefined {
  const peaks = parsePeaksId(functionId);
  if (peaks) return peaksDef(peaks).labels;
  return BUILTIN_FUNCTIONS.find((f) => f.id === functionId)?.labels;
}

/** The name a parameter goes by in the label, escaped for markup: its readable name, else the name in the function. */
function shownName(fit: FitSpec, i: number): string {
  return escapeMarkup(paramLabels(fit.functionId)?.[i] || fit.paramNames[i]);
}

type Tok = { t: string; kind: "id" | "num" | "space" | "op" };

function tokens(expression: string): Tok[] {
  const out: Tok[] = [];
  const re = /[A-Za-z_][A-Za-z0-9_]*|\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+|\s+|./g;
  for (const m of expression.match(re) ?? []) {
    out.push({ t: m, kind: /^[A-Za-z_]/.test(m) ? "id" : /^[\d.]/.test(m) && m !== "." ? "num" : /^\s/.test(m) ? "space" : "op" });
  }
  return out;
}

/**
 * The fitted function with the values in place of the parameters, as markup: "a*x + b" → "0.0207 x + 0.0528".
 * Products are written with a space before a name and a dot before a number, powers are raised, a negative value
 * after + or − folds into the sign. Names that are not parameters are escaped (they are typed by the user).
 */
export function equationText(fit: FitSpec, digits: number): string {
  const peaks = parsePeaksId(fit.functionId);
  if (peaks) return peaksText(peaks);
  // each value as in its "value ± error" line
  const lost = new Set(fit.stats?.undetermined ?? []);
  const digitsOf = (k: number) => (lost.has(k) || fit.fixed?.[k] ? clampDigits(digits) : digitsForError(fit.params[k], fit.errors[k], digits));
  const toks = tokens(fit.expression);
  // "^(…)" raises the whole bracket: turn its parentheses into a markup group
  for (let i = 0; i < toks.length - 1; i++) {
    if (toks[i].t !== "^" || toks[i + 1].t !== "(") continue;
    let depth = 0;
    for (let j = i + 1; j < toks.length; j++) {
      if (toks[j].t === "(") depth++;
      else if (toks[j].t === ")" && --depth === 0) {
        toks[i + 1] = { t: "{", kind: "op" };
        toks[j] = { t: "}", kind: "op" };
        break;
      }
    }
  }
  const valueAt = (i: number): number | null => {
    if (toks[i]?.kind !== "id") return null;
    const k = fit.paramNames.indexOf(toks[i].t);
    return k >= 0 ? fit.params[k] : null;
  };
  const nextSolid = (i: number) => {
    let j = i + 1;
    while (j < toks.length && toks[j].kind === "space") j++;
    return j;
  };
  const out: string[] = [];
  const lastSolid = () => {
    for (let j = out.length - 1; j >= 0; j--) if (out[j].trim() !== "") return j;
    return -1;
  };
  for (let i = 0; i < toks.length; i++) {
    const tk = toks[i];
    const value = valueAt(i);
    if (value !== null) {
      const p = lastSolid();
      const prev = p >= 0 ? out[p] : "";
      const next = toks[nextSolid(i)]?.t ?? "";
      const raised = prev === "^";
      let v = value;
      // + −3 → − 3 and − −3 → + 3
      const before = p > 0 ? out.slice(0, p).join("").trimEnd() : "";
      const binary = before !== "" && !/[(,{*/^·=]$/.test(before);
      if (v < 0 && (prev === "+" || prev === MINUS) && binary) {
        out[p] = prev === "+" ? MINUS : "+";
        v = -v;
      }
      let text = formatSig(v, digitsOf(fit.paramNames.indexOf(tk.t)));
      const tight = prev === "/" || prev === "^" || prev === "·" || prev === "*" || next === "^";
      if (raised) text = `{${text}}`;
      else if ((v < 0 || (usesPower(v) && Number.isFinite(v) && v !== 0)) && tight) text = `(${text})`;
      else if (v < 0 && p >= 0 && !/^[({,=]$/.test(prev)) text = `(${text})`;
      out.push(text);
      continue;
    }
    if (tk.kind === "id") {
      out.push(tk.t === "pi" || tk.t === "PI" ? "π" : escapeMarkup(tk.t));
      continue;
    }
    if (tk.kind === "num") {
      const p = lastSolid();
      out.push(p >= 0 && out[p] === "^" ? `{${tk.t}}` : tk.t);
      continue;
    }
    if (tk.kind === "space") {
      out.push(" ");
      continue;
    }
    if (tk.t === "*") {
      const j = nextSolid(i);
      const numberNext = toks[j]?.kind === "num" || valueAt(j) !== null;
      // drop the spaces typed around the sign: the product has its own
      while (out.length && out[out.length - 1] === " ") out.pop();
      while (toks[i + 1]?.kind === "space") i++;
      out.push(numberNext ? "·" : " ");
      continue;
    }
    if (tk.t === "-") {
      out.push(MINUS);
      continue;
    }
    if (tk.t === "\\" || tk.t === "_") {
      out.push(escapeMarkup(tk.t));
      continue;
    }
    out.push(tk.t);
  }
  return "y = " + out.join("").replace(/ {2,}/g, " ").trim();
}

/** The text of a fit's label for the chosen parts, one per line (markup). Empty when nothing is chosen. */
export function fitLabelText(fit: FitSpec, opts: FitLabelOptions): string {
  const d = clampDigits(opts.digits);
  const lines: string[] = [];
  if (opts.equation) lines.push(equationText(fit, d));
  if (opts.values) {
    const lost = new Set(fit.stats?.undetermined ?? []);
    fit.paramNames.forEach((_, i) => {
      const name = shownName(fit, i);
      if (fit.fixed?.[i]) lines.push(`${name} = ${formatSig(fit.params[i], d)} (fixed)`);
      else lines.push(`${name} = ${formatValueError(fit.params[i], lost.has(i) ? NaN : fit.errors[i], d)}`);
    });
  }
  if (opts.values)
    peakAreas(fit.functionId, fit.params, fit.stats?.covariance).forEach((a, i) => lines.push(`area ${i + 1} = ${formatValueError(a.value, a.error, d)}`));
  if (opts.r2 && fit.stats) lines.push(`R² = ${formatR2(fit.stats.rSquared, d)}${fit.scale === "log" ? " (of log y)" : ""}`);
  return lines.join("\n");
}

/** Is this text still the label of a fit (linked, and not edited by hand since it was written)? */
export function isFitLabel(t: TextItem): boolean {
  return !!t.fitId && t.text === t.fitText;
}

/** The linked label of a fit curve in its layer, if it still has one. */
export function fitLabelOf(layer: Layer, fitPlotId: string): TextItem | undefined {
  return layer.texts.find((t) => t.fitId === fitPlotId && isFitLabel(t));
}

/** Rough size of a block of text in mm (line count and longest line), without measuring fonts: enough for stacking. */
function blockMm(text: string, style: TextStyle): { w: number; h: number } {
  const lines = text.split("\n");
  const pt = 0.3528;
  let longest = 0;
  for (const l of lines) longest = Math.max(longest, l.replace(/[{}^\\]/g, "").length);
  return { w: longest * style.sizePt * pt * 0.55, h: lines.length * style.sizePt * pt * 1.2 };
}

/**
 * Where a new label goes: just right of the page, at the height of its layer's frame, below the fit labels that
 * already stand there. Returns canvas mm for the first baseline (anchor "start").
 */
export function newLabelPosition(graph: Graph, layer: Layer, style: TextStyle): { xMm: number; yMm: number } {
  const pt = 0.3528;
  const lineMm = style.sizePt * pt * 1.2;
  let top = layer.frame.yMm;
  for (const l of graph.layers)
    for (const t of l.texts) {
      if (!isFitLabel(t) || (t.coord ?? "canvas") !== "canvas" || t.xMm < graph.canvas.widthMm) continue;
      const b = blockMm(t.text, t.style);
      top = Math.max(top, t.yMm - t.style.sizePt * pt * 0.8 + b.h + GAP_MM);
    }
  return { xMm: graph.canvas.widthMm + GAP_MM, yMm: top + lineMm * 0.8 };
}

/**
 * Bring the label of one fit curve in line with `fit.label`, inside a store update (the layer is a draft or a copy
 * being built): writes the text of a linked label, makes the label when `fit.label` is set and none is linked
 * (`create`), removes a linked label when `fit.label` is not set. Hand-edited labels are left alone and lose their link.
 * Returns the id of the label, if there is one afterwards.
 */
export function syncFitLabel(graph: Graph, layer: Layer, plot: Plot, style: TextStyle, create: boolean, newId: () => string): string | undefined {
  const fit = plot.fit;
  if (!fit) return undefined;
  // texts that still point at the fit but were edited by hand are plain text now
  for (const t of layer.texts)
    if (t.fitId === plot.id && !isFitLabel(t)) {
      delete t.fitId;
      delete t.fitText;
    }
  const at = layer.texts.findIndex((t) => t.fitId === plot.id);
  if (!fit.label) {
    if (at >= 0) layer.texts.splice(at, 1);
    return undefined;
  }
  const text = fitLabelText(fit, fit.label);
  if (at >= 0) {
    const t = layer.texts[at];
    if (t.text !== text) {
      t.text = text;
      t.fitText = text;
    }
    return t.id;
  }
  if (!create || !text) return undefined;
  const st: TextStyle = { ...style, sizePt: 8 };
  const pos = newLabelPosition(graph, layer, st);
  const t: TextItem = { id: newId(), text, xMm: pos.xMm, yMm: pos.yMm, style: st, rotation: 0, anchor: "start", fitId: plot.id, fitText: text };
  layer.texts.push(t);
  return t.id;
}

/** What the label over a peak says: its center, with the digits its error allows. */
export function peakLabelText(fit: FitSpec, n: number): string {
  const c = fit.params[3 * n];
  return formatSig(c, digitsForError(c, fit.stats?.undetermined?.includes(3 * n) ? NaN : fit.errors[3 * n], 3));
}

/**
 * The labels over the peaks of a fit that ran again (inside a store update, on copies of the texts): each one that
 * was not edited by hand says the new center; those of peaks the fit no longer has go. With the fit as it was
 * (`before`), a label tied to the data goes along with its peak: by as much as the center and the height moved, so
 * it keeps the place the user gave it relative to the peak.
 */
export function syncPeakLabels(layer: Layer, plot: Plot, before?: FitSpec): void {
  const n = parsePeaksId(plot.fit?.functionId ?? "")?.n ?? 0;
  layer.texts = layer.texts.filter((t) => !(t.peakOf?.id === plot.id && t.text === t.peakOf.text && t.peakOf.n >= n));
  if (before && plot.fit && before.functionId === plot.fit.functionId) {
    for (const t of layer.texts) {
      if (t.peakOf?.id !== plot.id || t.coord !== "data" || t.peakOf.n >= n) continue;
      const k = 3 * t.peakOf.n;
      const dx = plot.fit.params[k] - before.params[k];
      const dy = plot.fit.params[k + 1] - before.params[k + 1];
      // not for the rounding noise of a fit that came out the same
      const real = (d: number, v: number) => Number.isFinite(d) && Math.abs(d) > 1e-6 * Math.abs(v);
      if (real(dx, before.params[k])) t.xMm += dx;
      if (real(dy, before.params[k + 1])) t.yMm += dy;
    }
  }
  for (const t of layer.texts) {
    if (t.peakOf?.id !== plot.id || t.text !== t.peakOf.text || t.peakOf.n >= n) continue;
    const text = peakLabelText(plot.fit!, t.peakOf.n);
    t.text = text;
    t.peakOf = { ...t.peakOf, text };
  }
}

/** Remove the labels of fits that are gone (inside a store update). Hand-edited ones stay as plain text. */
export function dropOrphanFitLabels(graph: Graph): void {
  for (const l of graph.layers) {
    if (!l.texts.some((t) => t.fitId)) continue;
    const fits = new Set(l.plots.filter((p) => p.type === "fitCurve").map((p) => p.id));
    if (l.texts.every((t) => !t.fitId || fits.has(t.fitId))) continue;
    const kept: TextItem[] = [];
    for (const t of l.texts) {
      if (!t.fitId || fits.has(t.fitId)) kept.push(t);
      else if (!isFitLabel(t)) {
        // edited by hand: stays, as plain text
        const { fitId: _a, fitText: _b, ...plainText } = t;
        void _a;
        void _b;
        kept.push(plainText);
      }
    }
    l.texts = kept;
  }
}
