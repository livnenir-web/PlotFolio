import { describe, expect, it } from "vitest";
import { newGraph, newProject, uid } from "../model/defaults";
import type { FitSpec, Plot, TextItem } from "../model/types";
import { DEFAULT_FIT_LABEL, dropOrphanFitLabels, equationText, fitLabelOf, fitLabelText, formatR2, formatSig, formatValueError, isFitLabel, syncFitLabel } from "./label";

const spec = (over: Partial<FitSpec>): FitSpec => ({
  functionId: "linear",
  expression: "a*x + b",
  paramNames: ["a", "b"],
  params: [0.020735870129870132, 0.052809770562770475],
  errors: [0.0004710324874730298, 0.013766456647754525],
  rangeFrom: null,
  rangeTo: null,
  weighted: false,
  frozen: false,
  showBand: false,
  sourcePlotId: "src",
  stats: { n: 21, dof: 19, rSquared: 0.9902910193234131, adjRSquared: 0.989, chiSquared: 0.02, reducedChiSquared: 0.001, covariance: [] },
  ...over,
});

describe("numbers in a fit label", () => {
  it("writes significant digits, with a real minus and power notation for very small or large values", () => {
    expect(formatSig(0.020735, 3)).toBe("0.0207");
    expect(formatSig(-1.7013, 3)).toBe("−1.70");
    expect(formatSig(123456, 3)).toBe("123000");
    expect(formatSig(3.2e-7, 2)).toBe("3.2×10^{−7}");
    expect(formatSig(2.5e8, 3)).toBe("2.50×10^{8}");
    expect(formatSig(0, 3)).toBe("0");
  });
  it("writes the error to the decimal place of the value", () => {
    expect(formatValueError(0.020735, 0.000471, 3)).toBe("0.0207 ± 0.0005");
    expect(formatValueError(0.05281, 0.013766, 3)).toBe("0.0528 ± 0.0138");
    expect(formatValueError(31.102, 2.09, 3)).toBe("31.1 ± 2.1");
    // an error too small for that place brings more digits of the value, never "± 0" and never a value off by more than it
    expect(formatValueError(120.52, 0.004, 3)).toBe("120.520 ± 0.004");
    expect(formatValueError(3.2e-7, 4.1e-9, 3)).toBe("(3.20 ± 0.04)×10^{−7}");
    expect(formatValueError(12345, 678, 3)).toBe("12300 ± 680");
  });
  it("never invents an error for a parameter that is not determined", () => {
    expect(formatValueError(0.144, NaN, 3)).toBe("0.144 ± not determined");
  });
  it("keeps R² from reading 1 when it is not", () => {
    expect(formatR2(0.99029, 3)).toBe("0.990");
    expect(formatR2(0.99996, 3)).toBe("0.99996");
    expect(formatR2(1, 3)).toBe("1.000");
  });
});

describe("the label of a fit", () => {
  it("writes a linear fit as in the example: equation, named values with errors, R²", () => {
    expect(fitLabelText(spec({}), DEFAULT_FIT_LABEL)).toBe(["y = 0.0207 x + 0.0528", "slope = 0.0207 ± 0.0005", "intercept = 0.0528 ± 0.0138", "R² = 0.990"].join("\n"));
  });
  it("shows only the chosen parts, with the chosen digits", () => {
    expect(fitLabelText(spec({}), { equation: false, values: false, r2: true, digits: 4 })).toBe("R² = 0.9903");
    expect(fitLabelText(spec({}), { equation: true, values: false, r2: false, digits: 2 })).toBe("y = 0.0207 x + 0.053");
    expect(fitLabelText(spec({}), { equation: false, values: false, r2: false, digits: 3 })).toBe("");
  });
  it("folds a negative value into the sign before it", () => {
    expect(equationText(spec({ errors: [], params: [0.5, -2] }), 3)).toBe("y = 0.500 x − 2.00");
    expect(equationText(spec({ errors: [], expression: "a*x - b", params: [0.5, -2] }), 3)).toBe("y = 0.500 x + 2.00");
    expect(equationText(spec({ errors: [], params: [-0.5, 2] }), 3)).toBe("y = −0.500 x + 2.00");
  });
  it("raises powers, also negative ones and bracketed ones", () => {
    const power = spec({ errors: [], functionId: "power", expression: "a*x^b", params: [0.0033309, -1.7013] });
    expect(equationText(power, 3)).toBe("y = 0.00333 x^{−1.70}");
    const gauss = spec({ errors: [], functionId: "gaussian", expression: "y0 + A*exp(-(x-xc)^2/(2*w^2))", paramNames: ["y0", "A", "xc", "w"], params: [65.7, 658, 528.4, 22.6] });
    expect(equationText(gauss, 3)).toBe("y = 65.7 + 658 exp(−(x−528)^{2}/(2·22.6^{2}))");
    const custom = spec({ errors: [], functionId: "custom", expression: "a*x^(b+1)", params: [2, 0.5] });
    expect(equationText(custom, 2)).toBe("y = 2.0 x^{0.50+1}");
  });
  it("puts a negative or power-notation value in brackets where it would be misread", () => {
    const decay = spec({ errors: [], functionId: "expDecay", expression: "y0 + A*exp(-x/t)", paramNames: ["y0", "A", "t"], params: [1, 3, -2] });
    expect(equationText(decay, 2)).toBe("y = 1.0 + 3.0 exp(−x/(−2.0))");
    const small = spec({ errors: [], functionId: "custom", expression: "x/k", paramNames: ["k"], params: [3.2e-7] });
    expect(equationText(small, 2)).toBe("y = x/(3.2×10^{−7})");
  });
  it("uses readable parameter names where the function has them, the function's names otherwise", () => {
    const dose = spec({ functionId: "doseResponse", expression: "Bottom + (Top - Bottom)/(1 + (EC50/x)^n)", paramNames: ["Bottom", "Top", "EC50", "n"], params: [2.86, 101.3, 31.1, 1.26], errors: [1.31, 1.31, 2.09, 0.095] });
    const text = fitLabelText(dose, { equation: true, values: true, r2: false, digits: 3 });
    expect(text.split("\n")).toEqual(["y = 2.86 + (101 − 2.86)/(1 + (31.1/x)^{1.26})", "Bottom = 2.86 ± 1.31", "Top = 101 ± 1", "EC50 = 31.1 ± 2.1", "Hill slope = 1.26 ± 0.10"]);
  });
  it("escapes names typed by the user, so an underscore is not a subscript", () => {
    const custom = spec({ functionId: "custom", expression: "k_on*x + my_fn(x)", paramNames: ["k_on", "my_fn"], params: [2, 1], errors: [0.1, 0.1] });
    const text = fitLabelText(custom, { equation: false, values: true, r2: false, digits: 2 });
    expect(text.split("\n")[0]).toBe("k\\_on = 2.0 ± 0.1");
  });
  it("marks fixed and undetermined parameters, and says when R² is of log y", () => {
    const f = spec({ fixed: [false, true], scale: "log", stats: { n: 5, dof: 4, rSquared: 0.5, adjRSquared: 0.4, chiSquared: 1, reducedChiSquared: 1, covariance: [], undetermined: [0] } });
    expect(fitLabelText(f, { equation: false, values: true, r2: true, digits: 3 }).split("\n")).toEqual(["slope = 0.0207 ± not determined", "intercept = 0.0528 (fixed)", "R² = 0.500 (of log y)"]);
  });
});

describe("the label as a text item", () => {
  const scene = () => {
    const p = newProject();
    const g = newGraph(p.defaults);
    const layer = g.layers[0];
    const fitPlot = { id: "fit1", type: "fitCurve", fit: spec({ label: { ...DEFAULT_FIT_LABEL } }) } as unknown as Plot;
    layer.plots.push(fitPlot);
    return { p, g, layer, fitPlot };
  };
  it("is placed right of the page, linked to its fit, and stacks under the labels already there", () => {
    const { p, g, layer, fitPlot } = scene();
    const id = syncFitLabel(g, layer, fitPlot, p.defaults.legend, true, uid)!;
    const t = layer.texts.find((x) => x.id === id)!;
    expect(t.xMm).toBeGreaterThan(g.canvas.widthMm);
    expect(t.anchor).toBe("start");
    expect(t.fitId).toBe("fit1");
    expect(isFitLabel(t)).toBe(true);
    const second = { id: "fit2", type: "fitCurve", fit: spec({ label: { ...DEFAULT_FIT_LABEL } }) } as unknown as Plot;
    layer.plots.push(second);
    const id2 = syncFitLabel(g, layer, second, p.defaults.legend, true, uid);
    const t2 = layer.texts.find((x) => x.id === id2)!;
    // four lines of 8 pt and a gap further down
    expect(t2.yMm - t.yMm).toBeGreaterThan(4 * 8 * 0.3528);
    expect(t2.xMm).toBe(t.xMm);
  });
  it("is rewritten when the fit changes, in place and with its style", () => {
    const { p, g, layer, fitPlot } = scene();
    const id = syncFitLabel(g, layer, fitPlot, p.defaults.legend, true, uid)!;
    const t = layer.texts.find((x) => x.id === id)!;
    t.xMm = 20;
    t.style.color = "#ff0000";
    fitPlot.fit!.params = [0.03, 0.1];
    expect(syncFitLabel(g, layer, fitPlot, p.defaults.legend, false, uid)).toBe(id);
    expect(layer.texts).toHaveLength(1);
    expect(layer.texts[0].text.split("\n")[0]).toBe("y = 0.0300 x + 0.100");
    expect(layer.texts[0].xMm).toBe(20);
    expect(layer.texts[0].style.color).toBe("#ff0000");
  });
  it("edited by hand it is plain text: not rewritten, not found as the label, kept when the fit goes", () => {
    const { p, g, layer, fitPlot } = scene();
    syncFitLabel(g, layer, fitPlot, p.defaults.legend, true, uid);
    layer.texts[0].text = "slope 0.02 (my words)";
    expect(fitLabelOf(layer, "fit1")).toBeUndefined();
    fitPlot.fit!.params = [0.03, 0.1];
    syncFitLabel(g, layer, fitPlot, p.defaults.legend, false, uid);
    expect(layer.texts[0].text).toBe("slope 0.02 (my words)");
    expect(layer.texts[0].fitId).toBeUndefined();
    layer.plots = [];
    dropOrphanFitLabels(g);
    expect(layer.texts).toHaveLength(1);
  });
  it("goes with its fit while it is linked, and when the label is switched off", () => {
    const { p, g, layer, fitPlot } = scene();
    syncFitLabel(g, layer, fitPlot, p.defaults.legend, true, uid);
    const other: TextItem = { id: "t", text: "Title", xMm: 1, yMm: 1, style: { ...p.defaults.legend }, rotation: 0, anchor: "start" };
    layer.texts.push(other);
    delete fitPlot.fit!.label;
    syncFitLabel(g, layer, fitPlot, p.defaults.legend, true, uid);
    expect(layer.texts.map((t) => t.id)).toEqual(["t"]);
    fitPlot.fit!.label = { ...DEFAULT_FIT_LABEL };
    syncFitLabel(g, layer, fitPlot, p.defaults.legend, true, uid);
    expect(layer.texts).toHaveLength(2);
    layer.plots = [];
    dropOrphanFitLabels(g);
    expect(layer.texts.map((t) => t.id)).toEqual(["t"]);
  });
});
