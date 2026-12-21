import { describe, expect, it } from "vitest";
import { guessOptions, parseClipboard, parseDelimited, splitNameUnits, tableToSheet, toCell } from "./importText";

function importText(text: string) {
  const opts = guessOptions(text);
  return { opts, sheet: tableToSheet(parseDelimited(text, opts.delimiter).rows, opts, "t") };
}

describe("toCell", () => {
  it("reads a single comma that does not group thousands as a decimal comma", () => {
    expect(toCell("1,5", false)).toBe(1.5);
    expect(toCell("0,25", false)).toBe(0.25);
    expect(toCell("-3,75", false)).toBe(-3.75);
    expect(toCell("1,2345", false)).toBe(1.2345);
    expect(toCell("0,250", false)).toBe(0.25);
    expect(toCell("1,5e3", false)).toBe(1500);
  });

  it("reads commas between groups of three digits as thousands separators", () => {
    expect(toCell("1,234", false)).toBe(1234);
    expect(toCell("12,345,678.5", false)).toBe(12345678.5);
    expect(toCell("-1,000", false)).toBe(-1000);
  });

  it("keeps text that is no number", () => {
    expect(toCell("1,2,3", false)).toBe("1,2,3");
    expect(toCell("abc", false)).toBe("abc");
    expect(toCell("", false)).toBe(null);
    expect(toCell("NaN", false)).toBe(null);
    expect(toCell("2.5", false)).toBe(2.5);
  });

  it("with the decimal comma option reads dots as thousands separators", () => {
    expect(toCell("1,5", true)).toBe(1.5);
    expect(toCell("1.234,5", true)).toBe(1234.5);
    expect(toCell("1.234", true)).toBe(1234);
    expect(toCell("1.5", true)).toBe(1.5);
  });
});

describe("text import", () => {
  it("turns the decimal comma on for a semicolon file written 0,5", () => {
    const { opts, sheet } = importText("t;v\n0,5;1,25\n1,0;2,50");
    expect(opts.decimalComma).toBe(true);
    expect(sheet.columns.map((c) => c.longName)).toEqual(["t", "v"]);
    expect(sheet.columns[0].values).toEqual([0.5, 1]);
    expect(sheet.columns[1].values).toEqual([1.25, 2.5]);
  });

  it("leaves the decimal comma off for comma-separated files and files with decimal points", () => {
    expect(guessOptions("a,b\n1,2\n3,4").decimalComma).toBe(false);
    expect(guessOptions("a;b\n1.5;2,5\n3;4").decimalComma).toBe(false);
  });

  it("recognizes a header followed by a units row", () => {
    const { opts, sheet } = importText("Time,Voltage\ns,mV\n0,1\n1,2");
    expect(opts).toMatchObject({ headerRow: 1, unitsRow: 2, firstDataRow: 3 });
    expect(sheet.columns.map((c) => [c.longName, c.units])).toEqual([
      ["Time", "s"],
      ["Voltage", "mV"],
    ]);
    expect(sheet.columns[0].values).toEqual([0, 1]);
    expect(sheet.columns[1].values).toEqual([1, 2]);
  });

  it("finds a plain header, or none", () => {
    expect(guessOptions("x,y\n1,2\n3,4")).toMatchObject({ headerRow: 1, unitsRow: 0, firstDataRow: 2 });
    expect(guessOptions("1,2\n3,4")).toMatchObject({ headerRow: 0, unitsRow: 0, firstDataRow: 1 });
    expect(guessOptions("Sample,Value\nfoo,1\nbar,2")).toMatchObject({ headerRow: 1, firstDataRow: 2 });
  });

  it("collapses runs of spaces in space-aligned files", () => {
    const { sheet } = importText("x   y\n1   2\n3   4");
    expect(sheet.columns.map((c) => c.longName)).toEqual(["x", "y"]);
    expect(sheet.columns[1].values).toEqual([2, 4]);
    const right = importText("  x     y\n  1    20\n 10   300");
    expect(right.sheet.columns.map((c) => c.values)).toEqual([
      [1, 10],
      [20, 300],
    ]);
  });

  it("skips comment lines before the header", () => {
    const { sheet } = importText("# comment line\n% another one\nx,y\n1,2\n3,4");
    expect(sheet.columns.map((c) => c.longName)).toEqual(["x", "y"]);
    expect(sheet.columns[0].values).toEqual([1, 3]);
    // a column called "#" is no comment
    expect(importText("#,value\n1,2").sheet.columns.map((c) => c.longName)).toEqual(["#", "value"]);
  });

  it("splits units from a header only when they are set apart", () => {
    expect(splitNameUnits("Time (s)")).toEqual({ name: "Time", units: "s" });
    expect(splitNameUnits("Voltage [mV]")).toEqual({ name: "Voltage", units: "mV" });
    expect(splitNameUnits("Voltage[mV]")).toEqual({ name: "Voltage", units: "mV" });
    expect(splitNameUnits("S(q)")).toBe(null);
    expect(splitNameUnits("g(r)")).toBe(null);
    expect(splitNameUnits("S(q) (a.u.)")).toEqual({ name: "S(q)", units: "a.u." });
    const { sheet } = importText("S(q),g(r)\n1,2");
    expect(sheet.columns.map((c) => [c.longName, c.units])).toEqual([
      ["S(q)", ""],
      ["g(r)", ""],
    ]);
  });

  it("reads tab-separated cells pasted from a European Excel", () => {
    const rows = parseClipboard("1,5\t2,5\n0,25\t-3,75");
    expect(rows.map((r) => r.map((c) => toCell(c, false)))).toEqual([
      [1.5, 2.5],
      [0.25, -3.75],
    ]);
  });
});
