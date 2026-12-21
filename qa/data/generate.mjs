#!/usr/bin/env node
// Sample data for the morning tests: files that look like what comes off lab instruments, each with its known
// answers in truth.json (the numbers it was made from, and exact statistics of the values as written to the file).
//
//   node qa/data/generate.mjs                       → qa/data/out/, seed 20261221 (the standard set)
//   node qa/data/generate.mjs --seed 7 --out DIR    → another draw of the same experiments (say the seed in a finding)
//
// The standard set never changes, so a result that differs from one day to the next is the app's doing.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";
import { anova, describe, makeRng, mean, ols, pairedT, sd, studentT, welchT } from "../lib/rng.mjs";

const args = process.argv.slice(2);
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const seed = Number(arg("--seed", 20261221));
const out = arg("--out", join(dirname(fileURLToPath(import.meta.url)), "out"));
mkdirSync(out, { recursive: true });

const rng = makeRng(seed);
const truth = { seed, note: "Statistics are computed from the values as written to the files. Quantiles: linear interpolation (R type 7).", files: {} };

/** a number as an instrument would write it; the returned number is what the file holds */
const r = (x, digits = 6) => Number(x.toPrecision(digits));
const linspace = (a, b, n) => Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
const logspace = (a, b, n) => linspace(Math.log10(a), Math.log10(b), n).map((e) => 10 ** e);

function write(name, text) {
  writeFileSync(join(out, name), text);
}
function csv(name, header, rows, { delim = ",", eol = "\n" } = {}) {
  const cell = (v) => (v === null || v === undefined ? "" : String(v));
  write(name, [header.join(delim), ...rows.map((row) => row.map(cell).join(delim))].join(eol) + eol);
}

// 1 — linear calibration, noise grows with the signal, an error column -----------------------------------------
{
  const x = linspace(0, 50, 21);
  const err = x.map((v) => r(0.008 + 0.0006 * v, 3));
  const y = x.map((v, i) => r(0.05 + 0.021 * v + rng.normal(0, err[i]), 5));
  csv("linear_calibration.csv", ["Concentration (µM)", "Absorbance (AU)", "SD (AU)"], x.map((v, i) => [v, y[i], err[i]]));
  truth.files["linear_calibration.csv"] = {
    what: "Calibration line with an error column; the noise grows with the signal. For a linear fit, a weighted fit, error bars.",
    madeFrom: { model: "y = intercept + slope·x", slope: 0.021, intercept: 0.05 },
    unweightedLeastSquares: ols(x, y),
  };
}

// 2 — exponential decays ------------------------------------------------------------------------------------------
{
  const t = linspace(0, 60, 121);
  const single = t.map((v) => r(15 + 120 * Math.exp(-v / 8.5) + rng.normal(0, 2.5), 5));
  const double = t.map((v) => r(10 + 80 * Math.exp(-v / 2) + 40 * Math.exp(-v / 20) + rng.normal(0, 1.2), 5));
  csv("exp_decay.csv", ["Time (s)", "Intensity (a.u.)", "Two-phase (a.u.)"], t.map((v, i) => [v, single[i], double[i]]));
  truth.files["exp_decay.csv"] = {
    what: "Fluorescence-style decays. Column 2: one exponential on an offset. Column 3: two exponentials (a custom fit).",
    madeFrom: {
      "Intensity (a.u.)": { model: "y0 + A·exp(−t/τ)", y0: 15, A: 120, tau: 8.5, rate: 1 / 8.5, noiseSd: 2.5 },
      "Two-phase (a.u.)": { model: "y0 + A1·exp(−t/τ1) + A2·exp(−t/τ2)", y0: 10, A1: 80, tau1: 2, A2: 40, tau2: 20, noiseSd: 1.2 },
    },
    accept: "A fit should land within about 3 of its own standard errors of these values.",
  };
}

// 3 — spectrum: two overlapping peaks on a sloped baseline, counting noise -----------------------------------------
{
  const x = linspace(400, 700, 601);
  const g = (v, a, x0, s) => a * Math.exp(-((v - x0) ** 2) / (2 * s * s));
  const y = x.map((v) => rng.counts(50 + 0.05 * (v - 400) + g(v, 800, 520, 12) + g(v, 350, 560, 18)));
  csv("spectrum_two_peaks.csv", ["Wavelength (nm)", "Counts"], x.map((v, i) => [v, y[i]]));
  truth.files["spectrum_two_peaks.csv"] = {
    what: "Emission spectrum: two overlapping Gaussian peaks on a sloped baseline, counting noise. For peak fits, baseline, smoothing, integration.",
    madeFrom: {
      baseline: "50 + 0.05·(x − 400)",
      peak1: { amplitude: 800, center: 520, sigma: 12, fwhm: 2 * Math.sqrt(2 * Math.log(2)) * 12, area: 800 * 12 * Math.sqrt(2 * Math.PI) },
      peak2: { amplitude: 350, center: 560, sigma: 18, fwhm: 2 * Math.sqrt(2 * Math.log(2)) * 18, area: 350 * 18 * Math.sqrt(2 * Math.PI) },
    },
    trapezoidAreaOfTheFile: x.slice(1).reduce((s, v, i) => s + ((y[i] + y[i + 1]) / 2) * (v - x[i]), 0),
  };
}

// 4 — dose–response, three replicates, log-spaced doses -----------------------------------------------------------
{
  const dose = logspace(0.1, 10000, 11).map((v) => r(v, 3));
  const hill = (d) => 5 + (100 - 5) / (1 + (32 / d) ** 1.4);
  const reps = dose.map((d) => [0, 1, 2].map(() => r(hill(d) + rng.normal(0, 4), 4)));
  const rows = dose.map((d, i) => [d, ...reps[i], r(mean(reps[i]), 5), r(sd(reps[i]), 4)]);
  csv("dose_response.csv", ["Dose (nM)", "Rep 1 (%)", "Rep 2 (%)", "Rep 3 (%)", "Mean (%)", "SD (%)"], rows);
  truth.files["dose_response.csv"] = {
    what: "Dose–response with three replicates and their mean and SD. Wants a log X axis, error bars, a Hill / sigmoid fit.",
    madeFrom: { model: "bottom + (top − bottom) / (1 + (EC50/x)^n)", bottom: 5, top: 100, EC50: 32, n: 1.4, noiseSd: 4 },
    means: rows.map((row) => row[4]),
    sds: rows.map((row) => row[5]),
  };
}

// 5 — enzyme kinetics, replicates stacked on the same X -----------------------------------------------------------
{
  const s = [0.1, 0.25, 0.5, 1, 2, 4, 8, 16, 32];
  const rows = [];
  for (const c of s) for (let k = 0; k < 3; k++) rows.push([c, r((45 * c) / (2.3 + c) * (1 + rng.normal(0, 0.05)) + rng.normal(0, 0.5), 4)]);
  csv("michaelis_menten.csv", ["[S] (mM)", "v (µM/min)"], rows);
  truth.files["michaelis_menten.csv"] = {
    what: "Enzyme kinetics; every concentration appears three times (replicates on the same X). For a custom fit Vmax·x/(Km + x).",
    madeFrom: { model: "Vmax·x / (Km + x)", Vmax: 45, Km: 2.3 },
  };
}

// 6 — growth curves: three strains × three replicates, wide table --------------------------------------------------
{
  const t = linspace(0, 24, 97);
  const strains = { WT: { K: 1.8, rate: 0.9, lag: 6 }, "ΔrpoS": { K: 1.4, rate: 0.6, lag: 8.5 }, "pBAD-gfp": { K: 1.1, rate: 0.45, lag: 11 } };
  const header = ["Time (h)"];
  const cols = [];
  for (const [name, p] of Object.entries(strains))
    for (let k = 1; k <= 3; k++) {
      header.push(`${name} r${k} (OD600)`);
      cols.push(t.map((v) => r((0.02 + p.K / (1 + Math.exp(-p.rate * (v - p.lag)))) * (1 + rng.normal(0, 0.03)) + rng.normal(0, 0.005), 4)));
    }
  csv("growth_curves.csv", header, t.map((v, i) => [v, ...cols.map((c) => c[i])]));
  truth.files["growth_curves.csv"] = {
    what: "Growth curves, 3 strains × 3 replicates in a wide table (10 columns). For many curves at once, grouping, shaded colors, averaging replicates, log Y.",
    madeFrom: { model: "0.02 + K / (1 + exp(−rate·(t − lag)))", strains },
  };
}

// 7 — groups for statistics: unequal sizes, one skewed with outliers -----------------------------------------------
{
  const groups = {
    Control: Array.from({ length: 30 }, () => r(rng.normal(10, 2), 4)),
    "Treatment A": Array.from({ length: 28 }, () => r(rng.normal(11.5, 2), 4)),
    "Treatment B": Array.from({ length: 32 }, () => r(rng.normal(14, 3), 4)),
    "Treatment C": [...Array.from({ length: 23 }, () => r(rng.lognormal(10, 0.5), 4)), 48.2, 61.5],
  };
  const names = Object.keys(groups);
  const longest = Math.max(...names.map((n) => groups[n].length));
  csv("groups.csv", names.map((n) => `${n} (µm)`), Array.from({ length: longest }, (_, i) => names.map((n) => groups[n][i])));
  const g = names.map((n) => groups[n]);
  truth.files["groups.csv"] = {
    what: "Four groups of unequal size in columns of unequal length; Treatment C is skewed with two outliers. For box / violin / points, t-tests, ANOVA, brackets.",
    perGroup: Object.fromEntries(names.map((n) => [n, describe(groups[n])])),
    welch: { "Control vs Treatment A": welchT(g[0], g[1]), "Control vs Treatment B": welchT(g[0], g[2]), "Treatment A vs Treatment B": welchT(g[1], g[2]) },
    equalVariances: { "Control vs Treatment A": studentT(g[0], g[1]) },
    oneWayAnova: { "all four": anova(g), "first three": anova(g.slice(0, 3)) },
  };
}

// 8 — paired measurements -------------------------------------------------------------------------------------------
{
  const before = Array.from({ length: 20 }, () => r(rng.normal(72, 8), 4));
  const after = before.map((v) => r(v - 4 + rng.normal(0, 3), 4));
  csv("paired.csv", ["Subject", "Before (bpm)", "After (bpm)"], before.map((v, i) => [`S${String(i + 1).padStart(2, "0")}`, v, after[i]]));
  truth.files["paired.csv"] = {
    what: "Before / after on the same 20 subjects, with a text column of subject names. For a paired t-test and a paired plot.",
    before: describe(before),
    after: describe(after),
    pairedTTest: pairedT(before, after),
    welchForComparison: welchT(before, after),
  };
}

// 9 — damped oscillation with drift (signal processing) -------------------------------------------------------------
{
  const t = linspace(0, 600, 1201);
  const y = t.map((v) => r(2 * Math.exp(-v / 150) * Math.sin((2 * Math.PI * v) / 40 + 0.5) + 0.002 * v + rng.normal(0, 0.08), 5));
  csv("damped_oscillation.csv", ["Time (ms)", "Signal (mV)"], t.map((v, i) => [v, y[i]]));
  truth.files["damped_oscillation.csv"] = {
    what: "Ringing signal sampled every 0.5 ms with a slow drift. For smoothing, derivative, integral, FFT, a sine or custom fit.",
    madeFrom: { model: "A·exp(−t/τ)·sin(2π·t/T + φ) + drift·t", A: 2, tau: 150, period: 40, frequencyHz: 25, phase: 0.5, drift: 0.002, noiseSd: 0.08, samplingHz: 2000 },
    expect: "The spectrum peaks at 25 Hz when the time is read in ms (0.025 per ms).",
  };
}

// 10 — power law over six decades -------------------------------------------------------------------------------------
{
  const x = logspace(0.01, 10000, 40).map((v) => r(v, 4));
  const y = x.map((v) => r(3.2e-3 * v ** -1.7 * Math.exp(rng.normal(0, 0.12)), 4));
  csv("power_law.csv", ["Frequency (Hz)", "PSD (V²/Hz)"], x.map((v, i) => [v, y[i]]));
  const ll = ols(x.map(Math.log10), y.map(Math.log10));
  truth.files["power_law.csv"] = {
    what: "Power law over six decades in X and ten in Y, written in scientific notation. Wants log–log axes and a power-law fit.",
    madeFrom: { model: "a·x^b", a: 3.2e-3, b: -1.7, noise: "multiplicative, 12 %" },
    leastSquaresOnLogLog: { exponent: ll.slope, prefactor: 10 ** ll.intercept, r2: ll.r2, seExponent: ll.seSlope },
  };
}

// 11 — a two-population size distribution -----------------------------------------------------------------------------
{
  const v = Array.from({ length: 5000 }, () => r(rng.uniform() < 0.6 ? rng.normal(4.2, 0.5) : rng.normal(7.5, 0.9), 4));
  csv("bimodal_distribution.csv", ["Diameter (µm)"], v.map((d) => [d]));
  truth.files["bimodal_distribution.csv"] = {
    what: "5000 droplet diameters from two populations, one column. For a histogram, CDF, binning choices, statistics.",
    madeFrom: { population1: { share: 0.6, mean: 4.2, sd: 0.5 }, population2: { share: 0.4, mean: 7.5, sd: 0.9 } },
    stats: describe(v),
  };
}

// 12 — a map: matrix form and X, Y, Z form ------------------------------------------------------------------------------
{
  const xs = linspace(-4, 4, 81).map((v) => r(v, 4));
  const ys = linspace(-3, 3, 61).map((v) => r(v, 4));
  const z = (x, y) => 12 * Math.exp(-((x - 1) ** 2 / 2 + (y + 0.5) ** 2 / 0.8)) + 5 * Math.exp(-((x + 2) ** 2 + (y - 1) ** 2) / 1.5) + 1;
  const grid = ys.map((y) => xs.map((x) => r(z(x, y) + rng.normal(0, 0.15), 4)));
  csv("matrix_map.csv", ["", ...xs], ys.map((y, j) => [y, ...grid[j]]));
  const xs2 = linspace(-4, 4, 31).map((v) => r(v, 4));
  const ys2 = linspace(-3, 3, 25).map((v) => r(v, 4));
  const long = [];
  for (const y of ys2) for (const x of xs2) long.push([x, y, r(z(x, y) + rng.normal(0, 0.15), 4)]);
  csv("xyz_long.csv", ["x (µm)", "y (µm)", "Intensity (a.u.)"], long);
  truth.files["matrix_map.csv"] = {
    what: "A 61 × 81 map as a matrix: first row = x values, first column = y values. For heatmap, contour, 3D surface.",
    madeFrom: { peaks: [{ height: 12, x: 1, y: -0.5 }, { height: 5, x: -2, y: 1 }], floor: 1, noiseSd: 0.15 },
    stats: describe(grid.flat()),
  };
  truth.files["xyz_long.csv"] = { what: "The same map as 775 rows of x, y, z (31 × 25 grid). For heatmap / contour / 3D from three columns.", rows: long.length };
}

// 13 — an instrument export that needs care ------------------------------------------------------------------------------
{
  const n = 40;
  const t = linspace(0, 19.5, n);
  const temp = t.map((v) => r(25 + 0.8 * v + rng.normal(0, 0.3), 4));
  const press = t.map((v) => r(1013.2 - 1.5 * v + rng.normal(0, 0.8), 6));
  const missingWords = { 5: "", 11: "NaN", 17: "n/a", 23: "-", 29: "" };
  const dec = (v) => String(v).replace(".", ",");
  const lines = [
    "Instrument: ThermoLogger TL-200",
    "Operator: lab",
    "Started: 2026-11-03 09:14:22",
    "",
    "Time;Temperature;Pressure;Comment",
    "min;°C;hPa;",
    ...t.map((v, i) => [dec(v), i in missingWords ? missingWords[i] : dec(temp[i]), dec(press[i]), i === 8 ? "door opened" : i === 30 ? "refill; valve 2" : ""].join(";")),
  ];
  write("messy_instrument_export.csv", "\uFEFF" + lines.join("\r\n") + "\r\n");
  const kept = temp.filter((_, i) => !(i in missingWords));
  truth.files["messy_instrument_export.csv"] = {
    what: "What instruments really write: four lines of notes, semicolons, decimal commas, a units row, Windows line ends, a byte-order mark, missing values written five ways, a text column.",
    expect: {
      columns: ["Time", "Temperature", "Pressure", "Comment"],
      units: ["min", "°C", "hPa", ""],
      dataRows: n,
      firstRow: [t[0], temp[0], press[0], ""],
      thirdRow: [t[2], temp[2], press[2], ""],
      missingTemperatureRows: Object.keys(missingWords).map((k) => Number(k) + 1),
      temperature: describe(kept),
      pressure: describe(press),
    },
  };
}

// 14 — a long recording (speed) -------------------------------------------------------------------------------------------
{
  const n = 200000;
  const cols = [[], [], [], []];
  let walk = 0;
  const rowsText = new Array(n);
  for (let i = 0; i < n; i++) {
    const t = i * 0.001;
    walk += rng.normal(0, 0.02);
    const v = [r(Math.sin(2 * Math.PI * 5 * t) + rng.normal(0, 0.2), 5), r(walk, 5), r(0.5 * Math.sin(2 * Math.PI * 50 * t) + 0.1 * t, 5), r(rng.normal(3, 1), 5)];
    v.forEach((x, k) => cols[k].push(x));
    rowsText[i] = `${r(t, 7)},${v.join(",")}`;
  }
  write("large_recording.csv", ["Time (s),Ch1 (V),Ch2 (V),Ch3 (V),Ch4 (V)", ...rowsText].join("\n") + "\n");
  truth.files["large_recording.csv"] = {
    what: "200 000 rows × 5 columns, 1 kHz. For import time, scrolling, plotting, zooming, export size and time.",
    rows: n,
    stats: Object.fromEntries(cols.map((c, k) => [`Ch${k + 1} (V)`, describe(c)])),
  };
}

// 15 — tabs, symbols, long and repeated names, extreme magnitudes -----------------------------------------------------------
{
  const header = ["Temperature (°C)", "Δρ (kg/m³)", "λ_max (nm)", "Größe", "Value", "Value", "Mean fluorescence intensity of the nuclear compartment after background subtraction (a.u.)"];
  const rows = Array.from({ length: 12 }, (_, i) => [20 + 5 * i, (1.2e-12 * (i + 1)).toExponential(3), r(480 + 3.3 * i, 5), r(rng.normal(0, 1), 4), `${(3.4 * (i + 1)).toFixed(1)}E+15`, r(-0.5 * i, 3), r(rng.range(100, 5000), 5)]);
  csv("symbols_and_names.tsv", header, rows, { delim: "\t" });
  truth.files["symbols_and_names.tsv"] = {
    what: "Tab-separated; units and names with °, Δ, ³, λ, ö; two columns both called Value; one very long name; values in 1.2e-12 and 3.4E+15 notation.",
    expect: { columns: 7, dataRows: 12, row1: { "Δρ (kg/m³)": 1.2e-12, "Value (first)": 3.4e15 } },
  };
}

// 16 — the awkward corners ------------------------------------------------------------------------------------------------------
{
  const rows = [
    [5, "", -1, 1e300, 1e-300, 42, "12"],
    [5, "", 0, 2e300, 2e-300, "", "abc"],
    [5, "", 1e-9, 5e299, 5e-301, "", "13"],
    [5, "", 10, 1e299, 1e-299, "", "14.5"],
    [5, "", 1000, 3e300, 3e-300, "", ""],
    [5, "", 100000, 7e299, 7e-300, "", "1e3"],
  ];
  csv("edge_cases.csv", ["Constant", "All missing", "Zeros and negatives", "Huge", "Tiny", "One value", "Numbers and text"], rows);
  csv("single_row.csv", ["x", "y"], [[1, 2]]);
  csv("single_column.csv", ["Reading (V)"], Array.from({ length: 15 }, () => [r(rng.normal(1, 0.1), 4)]));
  csv("header_only.csv", ["x", "y", "z"], []);
  write("no_header.csv", Array.from({ length: 10 }, (_, i) => `${i},${r(i * i + rng.normal(0, 0.5), 4)}`).join("\n") + "\n");
  truth.files["edge_cases.csv"] = {
    what: "Columns that break assumptions: constant, empty, zero and negative values (log axis), 1e300, 1e-300, one value, numbers mixed with text.",
    expect: "No crash, no frozen window, no NaN on screen; a clear message where something cannot be done (a log axis with values ≤ 0, a fit to a constant).",
  };
  truth.files["single_row.csv"] = { what: "One data row." };
  truth.files["single_column.csv"] = { what: "One column, no X." };
  truth.files["header_only.csv"] = { what: "Names but no data." };
  truth.files["no_header.csv"] = { what: "Numbers only, no names: the first row is data, not a header.", dataRows: 10 };
}

// 17 — dates on X ---------------------------------------------------------------------------------------------------------------
{
  const rows = Array.from({ length: 365 }, (_, i) => {
    const d = new Date(Date.UTC(2026, 0, 1 + i));
    return [d.toISOString().slice(0, 10), r(14 + 9 * Math.sin((2 * Math.PI * (i - 105)) / 365) + rng.normal(0, 2), 4)];
  });
  csv("daily_temperature.csv", ["Date", "Temperature (°C)"], rows);
  truth.files["daily_temperature.csv"] = { what: "A year of daily values with calendar dates (2026-01-01 …) on X.", rows: 365, temperature: describe(rows.map((x) => x[1])) };
}

// 18 — long ("tidy") format ------------------------------------------------------------------------------------------------------
{
  const rows = [];
  const level = { Control: 1, "Drug 10 µM": 0.7, "Drug 100 µM": 0.35 };
  for (const [cond, f] of Object.entries(level)) for (const time of [0, 15, 30, 60, 120]) for (let k = 1; k <= 4; k++) rows.push([cond, time, k, r(100 * (1 - (1 - f) * (1 - Math.exp(-time / 40))) + rng.normal(0, 4), 4)]);
  csv("tidy_long_format.csv", ["Condition", "Time (min)", "Replicate", "Viability (%)"], rows);
  truth.files["tidy_long_format.csv"] = {
    what: "Long format, as R, Python and plate readers write it: one row per measurement, the condition as text. A common shape for real data.",
    madeFrom: { model: "100·(1 − (1 − f)·(1 − exp(−t/40)))", f: level, noiseSd: 4 },
    rows: rows.length,
  };
}

// 19 — errors on both axes ----------------------------------------------------------------------------------------------------------
{
  const x = linspace(1, 10, 10).map((v) => r(v + rng.normal(0, 0.1), 4));
  const rows = x.map((v) => [v, r(2.5 * v + 1 + rng.normal(0, 0.8), 4), r(rng.range(0.05, 0.2), 2), r(rng.range(0.4, 1.2), 2)]);
  csv("xy_errors.csv", ["Length (mm)", "Force (N)", "Length error (mm)", "Force error (N)"], rows);
  truth.files["xy_errors.csv"] = { what: "Ten points with an error for X and for Y.", madeFrom: { slope: 2.5, intercept: 1 }, unweightedLeastSquares: ols(x, rows.map((q) => q[1])) };
}

// 20 — an Excel workbook with two worksheets -------------------------------------------------------------------------------------------
{
  const raw = [["Sample", "Mass (mg)", "Yield (%)"], ...Array.from({ length: 16 }, (_, i) => [`B-${101 + i}`, r(rng.normal(250, 12), 5), r(rng.normal(81, 4), 4)])];
  const summary = [["Batch", "Mean yield (%)", "SD (%)"], ["B1", 80.2, 3.9], ["B2", 82.7, 4.4], ["B3", 79.1, 2.8]];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(raw), "Raw data");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), "Summary");
  writeFileSync(join(out, "workbook_two_sheets.xlsx"), XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
  truth.files["workbook_two_sheets.xlsx"] = { what: "Excel file with worksheets “Raw data” (16 rows, a text column) and “Summary” (3 rows).", mass: describe(raw.slice(1).map((q) => q[1])) };
}

writeFileSync(join(out, "truth.json"), JSON.stringify(truth, null, 2) + "\n");
console.log(`${Object.keys(truth.files).length} files → ${out} (seed ${seed})`);
