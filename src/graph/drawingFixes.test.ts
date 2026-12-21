import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { defaultColorScale, newAxis, newGraph, newPlot, newProject, defaultGraphDefaults } from "../model/defaults";
import type { CellValue, Graph, Layer, Plot, PlotType, Project } from "../model/types";
import { buildScale } from "./scales";
import { formatTickLabels, linearMinorTicks, logTicks, type TickToFormat } from "./ticks";
import { bandDecimals, colorScaleAutoStep, layoutLayer, legendGeom, excludedPlotIds, sameTick, textItemBBox } from "./layout";
import { markupToPlain, parseMarkup, SYMBOL_LIST } from "./textMarkup";
import { escapeMarkup } from "../model/markupEscape";
import { errorArm } from "./paths";
import { cellLocator, evenlySpaced, rasterAxis } from "./render/plots2d";
import { graphToSvg } from "../export/exportGraph";
import { deserializeProject } from "../io/project";

const d = defaultGraphDefaults();

/** A project with one sheet (columns given by their values; the first is X) and one graph. */
function setup(cols: CellValue[][]): { p: Project; g: Graph; l: Layer; ids: string[] } {
  const p = newProject("t");
  const sh = p.sheets[0];
  sh.columns = cols.map((values, i) => ({ id: `c${i}`, longName: "", units: "", designation: i === 0 ? "X" : "Y", values }));
  const g = newGraph(p.defaults, "G");
  p.graphs.push(g);
  return { p, g, l: g.layers[0], ids: sh.columns.map((c) => c.id) };
}
function addPlot(p: Project, l: Layer, y: string, type: PlotType, x: string | null = "c0"): Plot {
  const pl = newPlot(p.defaults, l, { sheetId: p.sheets[0].id, xColId: x, yColId: y }, y, type);
  l.plots.push(pl);
  return pl;
}
const labelTexts = (p: Project, l: Layer, which: "x" | "y" | "y2" = "x") => layoutLayer(p, l)[which]!.labels.map((t) => t.text);
/** x positions and widths of the bars of one plot in the exported SVG */
function barRects(svg: string, plotId: string): { x: number; y: number; w: number; h: number }[] {
  const g = svg.slice(svg.indexOf(`data-plot-id="${plotId}"`));
  const bars = g.slice(g.indexOf('class="bars"'), g.indexOf("</g>", g.indexOf('class="bars"')));
  return [...bars.matchAll(/<rect x="([-\d.]+)" y="([-\d.]+)" width="([-\d.]+)" height="([-\d.]+)"/g)].map((m) => ({ x: +m[1], y: +m[2], w: +m[3], h: +m[4] }));
}

describe("bars by category", () => {
  it("keep their category when a value is missing, also grouped and stacked", () => {
    const { p, g, l } = setup([["a", "b", "c", "d"], [1, null, 3, 4], [2, 2, 2, 2]]);
    const b1 = addPlot(p, l, "c1", "bar");
    const b2 = addPlot(p, l, "c2", "bar");
    const ll = layoutLayer(p, l);
    expect(ll.categories).toEqual(["a", "b", "c", "d"]);
    const svg = graphToSvg(p, g);
    const xs = ll.x.scale;
    const center = (r: { x: number; w: number }) => r.x + r.w / 2;
    const r1 = barRects(svg, b1.id);
    expect(r1).toHaveLength(3);
    // grouped: the first series sits left of each category's center, at categories 1, 3, 4
    const bw = (xs.map(1 + b1.bar!.width / 2)! - xs.map(1 - b1.bar!.width / 2)!) / 2;
    expect(r1.map(center).map((c) => +(c + bw / 2).toFixed(2))).toEqual([1, 3, 4].map((c) => +xs.map(c)!.toFixed(2)));
    // stacked: the second series sits on the value of the first in the same category
    b1.bar!.stacked = true;
    const g2 = structuredClone(g);
    const ll2 = layoutLayer(p, g2.layers[0]);
    expect(ll2.y.scale.to).toBeGreaterThanOrEqual(6); // d: 4 + 2
    const svg2 = graphToSvg(p, g2);
    const r2 = barRects(svg2, b2.id);
    const ys = ll2.y.scale;
    const tops = r2.map((r) => +ys.invert(r.y).toFixed(3));
    expect(tops).toEqual([3, 2, 5, 6]); // b has no first-series value: its bar starts at 0
  });
  it("draw text categories literally", () => {
    const { p, l } = setup([["peak_height", "x^2"], [1, 2]]);
    addPlot(p, l, "c1", "bar");
    const cats = layoutLayer(p, l).categories!;
    expect(cats.map(markupToPlain)).toEqual(["peak_height", "x^2"]);
    expect(escapeMarkup("a\\b{c}")).toBe("a\\\\b\\{c\\}");
  });
  it("on the right axis set the range of the right axis", () => {
    const { p, l } = setup([["a", "b", "c", "d"], [10, 20, 30, 40]]);
    l.axes.y2 = newAxis(p.defaults, "y2");
    addPlot(p, l, "c1", "bar").yAxis = "y2";
    const ll = layoutLayer(p, l);
    expect(ll.y2!.scale.to).toBeGreaterThanOrEqual(40);
    expect(ll.y.scale.to).toBeLessThan(40);
  });
  it("on a log axis start at the frame and set the range from the positive values", () => {
    const { p, g, l } = setup([["a", "b", "c", "d"], [0.74, 1.2, 2.8, 3.5], [0.2, 0.5, 0.3, 0.4]]);
    const b = addPlot(p, l, "c1", "bar");
    l.axes.y.scale = "log";
    let ll = layoutLayer(p, l);
    expect([ll.y.scale.from, ll.y.scale.to]).toEqual([0.1, 10]);
    expect(barRects(graphToSvg(p, g), b.id)).toHaveLength(4);
    l.plots = [];
    addPlot(p, l, "c2", "bar");
    ll = layoutLayer(p, structuredClone(l));
    expect([ll.y.scale.from, ll.y.scale.to]).toEqual([0.1, 1]);
  });
  it("stacked on a log axis keep their bottom series", () => {
    const { p, g, l } = setup([["a", "b"], [2, 3], [5, 5]]);
    const b1 = addPlot(p, l, "c1", "bar");
    b1.bar!.stacked = true;
    addPlot(p, l, "c2", "bar");
    l.axes.y.scale = "log";
    expect(barRects(graphToSvg(p, g), b1.id)).toHaveLength(2);
  });
});

describe("custom ticks", () => {
  it("are printed with the decimals they need", () => {
    const { p, l } = setup([[0, 5], [0, 5]]);
    addPlot(p, l, "c1", "line");
    Object.assign(l.axes.x, { auto: false, from: 0, to: 5, customTicks: [{ value: 0.5 }, { value: 1.5 }, { value: 2.5 }], customTicksMode: "replace" });
    expect(labelTexts(p, l)).toEqual(["0.5", "1.5", "2.5"]);
    Object.assign(l.axes.x, { from: 0, to: 10, majorStep: 2, customTicks: [{ value: 2.5 }, { value: 3.1416 }], customTicksMode: "add" });
    expect(labelTexts(p, structuredClone(l))).toEqual(["0", "2", "2.5", "3.1416", "4", "6", "8", "10"]);
  });
  it("count when a hair outside the range only, also for tiny ranges", () => {
    const axis = { ...newAxis(d, "x"), auto: false, from: 0, to: 5e-9, customTicks: [{ value: 5.5e-9 }, { value: 2e-9 }] };
    expect(buildScale(axis, [0, 50], null).customValues).toEqual(new Set([2e-9]));
  });
});

describe("tick notation is chosen per axis", () => {
  const ax = { numberFormat: "auto", decimals: 2, thousands: false } as const;
  const lin = (vals: number[], step: number) => formatTickLabels(vals.map((value): TickToFormat => ({ value, scale: "linear", step })), ax);
  it("uses powers of ten for all labels when one needs them", () => {
    expect(lin([0, 5e5, 1e6, 1.5e6, 2e6], 5e5)).toEqual(["0", "5×10^{5}", "10^{6}", "1.5×10^{6}", "2×10^{6}"]);
    expect(lin([0, 2e-5, 4e-5, 6e-5, 8e-5, 1e-4], 2e-5)).toEqual(["0", "2×10^{-5}", "4×10^{-5}", "6×10^{-5}", "8×10^{-5}", "10^{-4}"]);
    expect(lin([0, 5e-13, 1e-12], 5e-13)[0]).toBe("0");
  });
  it("keeps plain numbers with equal decimals otherwise", () => {
    expect(lin([0, 0.5, 1], 0.5)).toEqual(["0.0", "0.5", "1.0"]);
    expect(lin([0, 200000, 400000], 200000)).toEqual(["0", "200000", "400000"]);
  });
  it("on log axes too", () => {
    const vals = [1e-7, 1e-5, 1e-3, 0.1, 10, 1e3, 1e5, 1e7];
    expect(formatTickLabels(vals.map((value) => ({ value, scale: "log", step: 1 })), ax)).toEqual(vals.map((v) => `10^{${Math.round(Math.log10(v))}}`));
    expect(formatTickLabels([0.1, 1, 10].map((value) => ({ value, scale: "log", step: 1 })), ax)).toEqual(["0.1", "1", "10"]);
  });
  it("as the axis labels show", () => {
    const { p, l } = setup([[0, 2e6], [0, 1]]);
    addPlot(p, l, "c1", "line");
    expect(labelTexts(p, l)).toContain("0");
    expect(labelTexts(p, l).every((t) => t === "0" || t.includes("10^{"))).toBe(true);
  });
});

describe("log ticks", () => {
  it("label 1-2-5 multiples on short ranges", () => {
    expect(logTicks(2, 8).major).toEqual([2, 5]);
    expect(logTicks(0.5, 30).major).toEqual([0.5, 1, 2, 5, 10, 20]);
    expect(logTicks(0.137, 8.92).major).toEqual([0.2, 0.5, 1, 2, 5]);
    expect(logTicks(3, 8).major).toEqual([3, 4, 5, 6, 7, 8]);
    // minors never double a major
    const t = logTicks(0.5, 30);
    expect(t.minor.some((v) => t.major.includes(v))).toBe(false);
  });
  it("keep a range from power to power as it was", () => {
    expect(logTicks(1, 10).major).toEqual([1, 10]);
    expect(logTicks(1, 1000).major).toEqual([1, 10, 100, 1000]);
  });
  it("over many decades keep a tick at every decade and honor a typed step", () => {
    const t = logTicks(1e-10, 1e10);
    expect(t.major.length).toBeLessThan(21);
    expect(t.major.length + t.minor.length).toBe(21);
    const s = logTicks(1e-6, 1e6, 10, 8, 3);
    expect(s.major).toEqual([1e-6, 1e-3, 1, 1e3, 1e6]);
    expect(s.minor).toContain(1e-5);
    const axis = { ...newAxis(d, "y"), scale: "log" as const, auto: false, from: 1e-6, to: 1e6, majorStep: 2 };
    expect(buildScale(axis, [0, 50], null).major).toHaveLength(7);
  });
  it("label short color scales", () => {
    const axis = { ...newAxis(d, "y"), scale: "log" as const, auto: false, from: 2, to: 8 };
    expect(buildScale(axis, [0, 50], null).major).toEqual([2, 5]);
  });
});

describe("tolerances follow the range", () => {
  it("keeps minor ticks of tiny values on the axis", () => {
    const major = [2e-10, 4e-10, 6e-10, 8e-10];
    const minor = linearMinorTicks(major, 2e-10, 1, 2.1e-10, 8.7e-10);
    expect(minor.every((v) => v >= 2.1e-10 && v <= 8.7e-10)).toBe(true);
    expect(minor).toHaveLength(3);
    expect(linearMinorTicks([0, 1e-9, 2e-9, 3e-9, 4e-9, 5e-9], 1e-9, 1, 0, 5e-9)).toHaveLength(5);
  });
  it("tells tiny ticks apart", () => {
    expect(sameTick(1e-10, 2e-10)).toBe(false);
    expect(sameTick(0, 0)).toBe(true);
    expect(sameTick(0.1 + 0.2, 0.3)).toBe(true);
  });
});

describe("text markup", () => {
  const sup = (t: string) => parseMarkup(t).filter((s) => s.level > 0).map((s) => s.text).join("|");
  const sub = (t: string) => parseMarkup(t).filter((s) => s.level < 0).map((s) => s.text).join("|");
  it("raises a signed number whole", () => {
    expect(sup("cm^-2")).toBe("-2");
    expect(sup("10^-3")).toBe("-3");
    expect(sup("µm^−1")).toBe("−1");
    expect(sup("x^2y")).toBe("2");
    expect(sup("a^10")).toBe("10");
    expect(sup("x^+1.5 m")).toBe("+1.5");
    expect(sub("x_12a")).toBe("12");
    expect(sup("x^-a")).toBe("-");
  });
  it("reads a command running into letters by its longest known name", () => {
    expect(markupToPlain("\\mum")).toBe("μm");
    expect(markupToPlain("First\\nSecond")).toBe("First\nSecond");
    expect(markupToPlain("\\nu")).toBe("ν");
    expect(markupToPlain("\\degreeC")).toBe("°C");
    expect(markupToPlain("\\items")).toBe("\\items");
    expect(sup("x^\\mum")).toBe("μ");
    for (const s of SYMBOL_LIST) expect(markupToPlain(s.code)).toBe(s.char);
    expect(markupToPlain("\\it{a}b")).toBe("ab");
  });
  it("draws escaped data as typed", () => {
    for (const t of ["peak_height", "a^b", "{x}", "back\\slash", "\\mu"]) expect(markupToPlain(escapeMarkup(t))).toBe(t);
  });
});

describe("color scale", () => {
  it("picks a step from its length and shows at least two labels", () => {
    expect(colorScaleAutoStep(0.137, 8.92, 10)).toBe(2);
    expect(colorScaleAutoStep(0, 10, 50)).toBe(2);
  });
  it("labels band boundaries with the decimals they need", () => {
    const n = 5;
    const bounds = Array.from({ length: n + 1 }, (_, k) => 0.137 + ((8.92 - 0.137) * k) / n);
    expect(bandDecimals(bounds, (8.92 - 0.137) / n, false)).toEqual(Array(6).fill(2));
    expect(bandDecimals([0, 2, 4, 6, 8, 10], 2, false)).toEqual(Array(6).fill(0));
  });
  it("has ticks of its own, not the x axis's custom ticks", () => {
    const n = 6;
    const cols: CellValue[][] = [Array.from({ length: n }, (_, i) => i)];
    for (let r = 0; r < n; r++) cols.push(Array.from({ length: n }, (_, c) => 0.137 + ((8.92 - 0.137) * (r * n + c)) / (n * n - 1)));
    const { p, l } = setup(cols);
    const h = newPlot(p.defaults, l, { sheetId: p.sheets[0].id, xColId: null, yColId: "c1", matrix: { mode: "block", firstColId: "c1", lastColId: `c${n}` } }, "H", "heatmap");
    l.plots.push(h);
    l.colorScale = { ...defaultColorScale(p.defaults, l.frame), lengthMm: 10 };
    l.axes.x.customTicks = [{ value: 1.2345 }];
    const cs = layoutLayer(p, l).colorScale!;
    expect(cs.ticks.map((t) => t.text)).toEqual(["2", "4", "6", "8"]);
    h.colormap!.discrete = 5;
    expect(layoutLayer(p, structuredClone(l)).colorScale!.ticks.map((t) => t.text)).toEqual(["0.14", "1.89", "3.65", "5.41", "7.16", "8.92"]);
    h.colormap!.discrete = 0;
    h.colormap!.log = true;
    expect(layoutLayer(p, structuredClone(l)).colorScale!.ticks.map((t) => t.text)).toEqual(["0.2", "0.5", "1", "2", "5"]);
  });
});

describe("symbols at the frame edge", () => {
  it("are drawn whole, and points outside the range not at all", () => {
    const { p, g, l } = setup([[0, 3, 6, 9, 11], [1, 2, 3, 4, 5]]);
    const s = addPlot(p, l, "c1", "scatter");
    Object.assign(l.axes.x, { auto: false, from: 0, to: 9 });
    const svg = graphToSvg(p, g);
    expect(svg).toMatch(/<g class="plots">/); // the clip sits inside the plots, around their lines
    const plotSvg = svg.slice(svg.indexOf(`data-plot-id="${s.id}"`));
    const markers = plotSvg.slice(plotSvg.indexOf('class="markers"'), plotSvg.indexOf("</g>", plotSvg.indexOf('class="markers"')));
    expect(markers.match(/M/g)).toHaveLength(4); // x = 11 lies outside 0…9
  });
  it("leave a layer of lines only as it was", () => {
    const { p, g, l } = setup([[0, 1, 2], [1, 2, 3]]);
    addPlot(p, l, "c1", "line");
    expect(graphToSvg(p, g)).toMatch(/<g class="plots" clip-path="url\(#clip-/);
  });
  it("cut error bars at the frame, with caps only inside it", () => {
    expect(errorArm(true, 10, 20, 15, 0.4, 5, 30, null)).toBe("M10 20V15M9.6 15H10.4");
    expect(errorArm(true, 10, 20, 2, 0.4, 5, 30, null)).toBe("M10 20V5");
    expect(errorArm(true, 10, 20, null, 0.4, 5, 30, 30)).toBe("M10 20V30"); // a lower end ≤ 0 on a log axis
    expect(errorArm(false, 10, 20, 25, 0.4, 5, 30, null)).toBe("M20 10H25M25 9.6V10.4");
  });
});

describe("smaller fixes", () => {
  it("lays out again when the palette changes", () => {
    const { p, l } = setup([["a", "b"], [1, 2]]);
    addPlot(p, l, "c1", "bar").bar!.colorMode = "category";
    const before = layoutLayer(p, l);
    p.defaults = { ...p.defaults, colors: ["#111111", "#222222"] };
    const after = layoutLayer(p, l);
    expect(after).not.toBe(before);
    expect(after.palette).toEqual(["#111111", "#222222"]);
  });
  it("keeps excluded points out of a legend that lists every visible plot", () => {
    const { p, l } = setup([[0, 1, 2], [1, null, 3], [null, 2, null]]);
    p.sheets[0].columns[2].excludedFrom = "c1";
    addPlot(p, l, "c1", "scatter");
    addPlot(p, l, "c2", "scatter");
    l.legend.showActive = true;
    expect(legendGeom(l, l.legend, l.legend.style, excludedPlotIds(p, l)).entries.map((e) => e.plot.source.yColId)).toEqual(["c1"]);
    expect(layoutLayer(p, l).legend.entries).toHaveLength(1);
  });
  it("boxes a turned text by its own size", () => {
    const style = { ...d.tickLabel };
    const flat = textItemBBox({ text: "A long label", xMm: 50, yMm: 50, style, anchor: "middle", rotation: 0 });
    const turned = textItemBBox({ text: "A long label", xMm: 50, yMm: 50, style, anchor: "middle", rotation: 90 });
    expect(turned.x1 - turned.x0).toBeCloseTo(flat.y1 - flat.y0, 6);
    expect(turned.y1 - turned.y0).toBeCloseTo(flat.x1 - flat.x0, 6);
  });
});

describe("raster heatmaps", () => {
  const axis = (from: number, to: number, scale: "linear" | "log" = "linear") => buildScale({ ...newAxis(d, "x"), auto: false, from, to, scale }, [0, 100], null);
  it("mirror for a reversed axis or descending coordinates", () => {
    const vals = [0, 1, 2, 3];
    expect([...rasterAxis(vals, axis(-0.5, 3.5))!.cell]).toEqual([0, 1, 2, 3]);
    expect([...rasterAxis(vals, axis(3.5, -0.5))!.cell]).toEqual([3, 2, 1, 0]);
    expect([...rasterAxis([3, 2, 1, 0], axis(-0.5, 3.5))!.cell]).toEqual([3, 2, 1, 0]);
  });
  it("resample uneven coordinates and log axes", () => {
    expect(evenlySpaced([0, 1, 2, 4])).toBe(false);
    const r = rasterAxis([1, 2, 4, 8], axis(0.5, 10, "log"))!;
    expect(r.cell.length).toBeGreaterThan(4);
    const seq = [...r.cell].filter((c) => c >= 0);
    expect(seq).toEqual([...seq].sort((a, b) => a - b)); // left to right in order
    expect(new Set(seq)).toEqual(new Set([0, 1, 2, 3]));
    expect(cellLocator([0, 1, 3])(2.1)).toBe(2);
    expect(cellLocator([0, 1, 3])(1.9)).toBe(1);
  });
});

describe("3D axes and symbols", () => {
  const sample = () => deserializeProject(readFileSync("public/samples/3d-surface.plotproj", "utf8"));
  it("draw cross symbols and honor the symbol style", () => {
    const p = sample();
    const g = p.graphs.find((x) => x.layers.some((l) => l.plots.some((pl) => pl.type === "scatter3d")))!;
    const pl = g.layers.flatMap((l) => l.plots).find((x) => x.type === "scatter3d")!;
    pl.colormap = undefined;
    pl.marker = { ...pl.marker, shape: "cross", filled: true, edgeColor: "#ff0000", opacity: 0.5 };
    const svg = graphToSvg(p, g);
    expect(svg).toContain('stroke="#ff0000"');
    expect(svg).toContain('opacity="0.5"');
  });
  it("hide tick labels when asked", () => {
    const p = sample();
    const g = p.graphs.find((x) => x.layers.some((l) => l.view3d))!;
    const l = g.layers.find((x) => x.view3d)!;
    const count = (s: string) => (s.match(/class="tick-labels"/g) ?? []).length;
    const before = count(graphToSvg(p, structuredClone(g)));
    l.axes.x.showTickLabels = false;
    l.axes.y.visible = false;
    expect(count(graphToSvg(p, g))).toBe(before - 2);
  });
});
