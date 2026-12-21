import { describe, expect, it } from "vitest";
import { guessLayout, guessOptions, isMatrixHeader, parseClipboard, parseDelimited, splitNameUnits, tableToSheet, toCell } from "./importText";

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

describe("header rows under note lines (B-0005)", () => {
  it("counts back from the first row of numbers", () => {
    const text = "\uFEFFInstrument: ThermoLogger TL-200\nOperator: lab\nStarted: 2026-11-03 09:14:22\n\nTime;Temperature;Pressure;Comment\nmin;°C;hPa;\n0;24,46;1013,93;\n0,5;25,79;1012,51;\n";
    const o = guessOptions(text);
    expect([o.headerRow, o.unitsRow, o.firstDataRow]).toEqual([4, 5, 6]);
    expect(o.decimalComma).toBe(true);
    const sheet = tableToSheet(parseDelimited(text, "auto").rows, o, "t");
    expect(sheet.columns.map((c) => c.longName)).toEqual(["Time", "Temperature", "Pressure", "Comment"]);
    expect(sheet.columns.map((c) => c.units)).toEqual(["min", "°C", "hPa", ""]);
    expect(sheet.columns[1].values).toEqual([24.46, 25.79]);
  });
  it("leaves plain tables as they were", () => {
    expect(guessLayout([["a", "b"], ["1", "2"]])).toEqual({ headerRow: 1, unitsRow: 0, firstDataRow: 2 });
    expect(guessLayout([["a", "b"], ["s", "V"], ["1", "2"]])).toEqual({ headerRow: 1, unitsRow: 2, firstDataRow: 3 });
    expect(guessLayout([["1", "2"], ["3", "4"]])).toEqual({ headerRow: 0, unitsRow: 0, firstDataRow: 1 });
    expect(guessLayout([["t"], ["s"], ["1"], ["2"]])).toEqual({ headerRow: 1, unitsRow: 2, firstDataRow: 3 });
    // units given for one column only
    expect(guessLayout([["a", "b"], ["s", ""], ["1", "2"]])).toEqual({ headerRow: 1, unitsRow: 2, firstDataRow: 3 });
  });
  it("takes one title line above the names as a note", () => {
    expect(guessLayout([["Run 7"], ["a", "b"], ["1", "2"]])).toEqual({ headerRow: 2, unitsRow: 0, firstDataRow: 3 });
  });
});

describe("a matrix with X values in its first row (B-0009)", () => {
  const text = ",-4,-3.9,-3.8\n-3,1.072,0.9621,1.31\n-2.9,1.09,1.019,0.989\n-2.8,0.83,1.1,1.2\n";
  it("takes the first row as column names, so a heatmap reads X from them", () => {
    const o = guessOptions(text);
    expect([o.headerRow, o.unitsRow, o.firstDataRow]).toEqual([1, 0, 2]);
    const sheet = tableToSheet(parseDelimited(text, "auto").rows, o, "m");
    expect(sheet.columns.map((c) => c.longName)).toEqual(["", "-4", "-3.9", "-3.8"]);
    expect(sheet.columns[0].values).toEqual([-3, -2.9, -2.8]);
    expect(sheet.columns[1].values).toEqual([1.072, 1.09, 0.83]); // the X values are not a row of data
  });
  it("writes decimal-comma X values as names with a point", () => {
    const comma = ";0,5;1;1,5\n0;1,1;1,2;1,3\n0,1;2,1;2,2;2,3\n0,2;3,1;3,2;3,3\n";
    const o = guessOptions(comma);
    expect([o.headerRow, o.firstDataRow, o.decimalComma]).toEqual([1, 2, true]);
    const sheet = tableToSheet(parseDelimited(comma, "auto").rows, o, "m");
    expect(sheet.columns.map((c) => c.longName)).toEqual(["", "0.5", "1", "1.5"]);
    expect(sheet.columns[3].values).toEqual([1.3, 2.3, 3.3]);
  });
  it("leaves tables of numbers without a header alone", () => {
    expect(guessLayout([["1", "2", "3"], ["4", "5", "6"], ["7", "8", "9"]])).toEqual({ headerRow: 0, unitsRow: 0, firstDataRow: 1 });
    // an empty first cell, but the row is not a rising or falling series: a missing value, not X values
    expect(isMatrixHeader([["", "5", "2", "9"], ["1", "2", "3", "4"], ["2", "3", "4", "5"]])).toBe(false);
    // a text first column below: not a matrix
    expect(isMatrixHeader([["", "1", "2", "3"], ["a", "2", "3", "4"], ["b", "3", "4", "5"]])).toBe(false);
    // two columns only: too little to tell
    expect(isMatrixHeader([["", "1"], ["1", "2"], ["2", "3"]])).toBe(false);
  });
});

describe("words for a missing value (S-0014)", () => {
  it("reads n/a, N/A, #N/A, - and null as empty in a column of numbers, and keeps them in a column of text", () => {
    const text = "t,temp,p,note,mixed,none\n0,24.5,1013,ok,1,n/a\n1,n/a,-,n/a,abc,-\n2,N/A,1010,-,n/a,null\n3,#N/A,null,fine,2,\n4,25.1,NULL,,3,n/a\n";
    const { rows } = parseDelimited(text, "auto");
    const sheet = tableToSheet(rows, guessOptions(text), "t");
    const col = (name: string) => sheet.columns.find((c) => c.longName === name)!.values;
    expect(col("temp")).toEqual([24.5, null, null, null, 25.1]);
    expect(col("p")).toEqual([1013, null, 1010, null, null]);
    expect(col("note")).toEqual(["ok", "n/a", "-", "fine", null]); // a text column keeps its words
    expect(col("mixed")).toEqual([1, "abc", "n/a", 2, 3]); // numbers and real text: untouched
    expect(col("none")).toEqual(["n/a", "-", "null", null, "n/a"]); // no number at all: nothing says it is numeric
  });
});

describe("byte-order mark (S-0015)", () => {
  it("is dropped from a CSV that PlotFolio (or Excel) wrote with one", () => {
    const { rows } = parseDelimited("\uFEFFΔρ,µ\n1,2\n", "auto");
    expect(rows[0]).toEqual(["Δρ", "µ"]);
    expect(guessOptions("\uFEFFΔρ,µ\n1,2\n").headerRow).toBe(1);
  });
});
