import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { excelDate, readWorkbook } from "./importXlsx";
import { decodeText, guessLayout, guessOptions, isMatrixHeader, parseClipboard, parseDelimited, splitNameUnits, tableToSheet, toCell, usesDecimalComma } from "./importText";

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

describe("no row of data is taken for a header", () => {
  const layout = (text: string) => {
    const o = guessOptions(text);
    return [o.headerRow, o.unitsRow, o.firstDataRow];
  };
  const names = (text: string) => importText(text).sheet.columns.map((c) => (c.units ? `${c.longName} [${c.units}]` : c.longName));
  it("in tables that hold more text than numbers", () => {
    const patients = "ID,Sex,Group,Age,Score\nP01,F,ctrl,34,12.1\nP02,M,ctrl,41,10.4\nP03,F,drug,29,15.2\nP04,,,38,14.8\nP05,M,drug,45,16.0\n";
    expect(layout(patients)).toEqual([1, 0, 2]);
    expect(importText(patients).sheet.columns[0].values).toEqual(["P01", "P02", "P03", "P04", "P05"]);
    expect(layout("Strain,Time (h),OD600,Note\nWT,0,,not measured\nWT,1,0.12,\nWT,2,0.31,\nWT,3,0.66,\n")).toEqual([1, 0, 2]);
    // without a header every row is data
    expect(layout("P01,F,ctrl,34,12.1\nP02,M,ctrl,41,10.4\nP04,,,38,14.8\n")).toEqual([0, 0, 1]);
    // no header, and a first row that lacks a value
    expect(layout("P01,,5\nP02,6,7\nP03,8,9\n")).toEqual([0, 0, 1]);
    // the delimiter is found with blank lines around the table too
    expect(names("T;S (µm)\n1;2\n3;4\n\n\n")).toEqual(["T", "S [µm]"]);
    expect(names("x\ty\r1\t2\r2\t4\r")).toEqual(["x", "y"]);
  });
  it("passes over notes of two cells", () => {
    expect(names("Operator,Lab A\nDate,2026-12-01\n\nTime (s),Signal (V)\n0,1.5\n1,1.7\n2,1.9\n3,2\n")).toEqual(["Time [s]", "Signal [V]"]);
    const num = "Operator,Lab A\nTemperature,37\nGain,80\nTime (s),Signal (V),Ref (V)\n0,1.5,1\n1,1.7,1\n2,1.9,1\n3,2,1\n";
    expect(names(num)).toEqual(["Time [s]", "Signal [V]", "Ref [V]"]);
    expect(importText(num).sheet.columns[0].values).toEqual([0, 1, 2, 3]);
    expect(names("Operator,Lab A\n\nTime,Signal\ns,V\n0,1.5\n1,1.7\n2,1.9\n")).toEqual(["Time [s]", "Signal [V]"]);
    expect(names("Operator,Lab A\n\nStrain,OD\nWT,0.5\nKO,0.7\n")).toEqual(["Strain", "OD"]);
  });
  it("but never a table with gaps or a second table below it", () => {
    expect(layout("ID,Score\nP01,5\nP02 (old),n.d.\nP03,6\nP04,7\nP05,7\nP06,8\n")).toEqual([1, 0, 2]);
    expect(layout("ID,Score\nP01,5\n\nP02,n.d.\nP03,6\nP04,7\nP05,7\nP06,8\n")).toEqual([1, 0, 2]);
    expect(layout("Strain,OD\nWT,0.5\nKO,0.6\n\nStrain,GFP\nWT,10\nKO,20\n")).toEqual([1, 0, 2]);
    expect(layout("x,y\n1,2\n3,4\n\nx,z\n1,2\n3,4\n5,6\n7,8\n9,9\n")).toEqual([1, 0, 2]);
  });
  it("reads names from a comment line right above the numbers", () => {
    expect(names("# time,signal\n0,1.5\n0.1,1.7\n")).toEqual(["time", "signal"]);
    expect(names("# file 7\n# time signal\n0 1.5\n0.1 1.7\n")).toEqual(["time", "signal"]);
    expect(names("% acetonitrile,Retention (min)\n10,12.1\n20,8.4\n")).toEqual(["% acetonitrile", "Retention [min]"]);
    expect(names("% made by x\n% t,v\n10,12.1\n20,8.4\n")).toEqual(["t", "v"]);
    expect(names("# measured 2026-12-01\n10,12.1\n20,8.4\n")).toEqual(["", ""]);
  });
});

describe("decimal commas", () => {
  it("are decided once for a block", () => {
    expect(usesDecimalComma(["0,985", "1,021", "1,107"])).toBe(true);
    expect(usesDecimalComma(["1,234", "5,678"])).toBe(false); // thousands
    expect(usesDecimalComma(["1,5", "2.5"])).toBe(false);
    expect(usesDecimalComma(["0,5", "1,234,567"])).toBe(false);
    const { sheet } = importText('Time,Voltage\n"0,0","0,985"\n"0,5","1,021"\n');
    expect(sheet.columns[1].values).toEqual([0.985, 1.021]);
    expect(importText('a,b\n1,"1,234"\n2,"5,678"\n').sheet.columns[1].values).toEqual([1234, 5678]);
  });
});

describe("text encodings", () => {
  const latin = Uint8Array.from([..."T (\u00b0C),Gr\u00f6\u00dfe (\u00b5m)\n1,2"].map((c) => c.charCodeAt(0)));
  const utf16 = (t: string, bom: boolean) => {
    const out: number[] = bom ? [0xff, 0xfe] : [];
    for (const c of t) out.push(c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8);
    return Uint8Array.from(out);
  };
  it("are recognized", () => {
    expect(decodeText(latin)).toBe("T (°C),Größe (µm)\n1,2");
    expect(decodeText(new TextEncoder().encode("\uFEFFΔρ (kg/m³)"))).toBe("Δρ (kg/m³)");
    expect(decodeText(utf16("Δρ\tT\n1\t2", true))).toBe("Δρ\tT\n1\t2");
    expect(decodeText(utf16("time\tT\n1\t2", false))).toBe("time\tT\n1\t2");
    expect(decodeText(new Uint8Array())).toBe("");
  });
});

describe("dates in an Excel file", () => {
  it("come as text, other numbers stay numbers", () => {
    expect(excelDate(46357, "yyyy-mm-dd")).toBe("2026-12-01");
    expect(excelDate(46357.354166666664, "m/d/yy h:mm")).toBe("2026-12-01 08:30");
    expect(excelDate(0.5, "h:mm")).toBe("12:00");
    expect(excelDate(1.5, "[h]:mm")).toBeNull();
    expect(excelDate(46357, "0.00")).toBeNull();
    expect(excelDate(46357, "General")).toBeNull();
    expect(excelDate(46357, "")).toBeNull();
    // through a workbook
    const ws = XLSX.utils.aoa_to_sheet([["Date", "W"], [46357, 20.1]]);
    ws.A2.z = "yyyy-mm-dd";
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "S");
    expect(readWorkbook(new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }))).table("S")).toEqual([["Date", "W"], ["2026-12-01", "20.1"]]);
  });
});

describe("column names that are numbers", () => {
  const first = { headerRow: 1, unitsRow: 0, firstDataRow: 2 };
  const none = { headerRow: 0, unitsRow: 0, firstDataRow: 1 };
  it("takes years over rows that start with text", () => {
    expect(guessLayout([["Year", "2023", "2024", "2025"], ["Field A", "12", "15", "19"], ["Field B", "8", "9", "14"], ["Field C", "5", "7", "6"]])).toEqual(first);
    expect(guessLayout([["", "2023", "2024"], ["A", "12", "15"], ["B", "8", "9"]])).toEqual(first);
  });
  it("takes doses after a name that stands over numbers, and a matrix with a name in its corner", () => {
    expect(guessLayout([["Time (h)", "10", "10", "20"], ["0", "1", "2", "3"], ["1", "2", "3", "4"]])).toEqual(first);
    const m = [["y\\x (µm)", "0", "0.5", "1"], ["0", "1", "2", "3"], ["0.5", "2", "3", "4"], ["1", "2", "3", "4"]];
    expect(guessLayout(m)).toEqual(first);
    expect(isMatrixHeader(m)).toBe(true);
  });
  it("never takes data for names when nothing tells them apart", () => {
    expect(guessLayout([["P01", "1", "2", "3"], ["P02", "4", "6", "9"], ["P03", "5", "7", "1"]])).toEqual(none);
    expect(guessLayout([["n.d.", "3", "4"], ["1", "2", "3"], ["2", "5", "6"]])).toEqual(none);
    expect(guessLayout([["Smith", "1987", "1999"], ["Jones", "1990", "2004"], ["Lee", "1979", "2001"]])).toEqual(none);
  });
});

describe("import of lab-style files (2026-12-31)", () => {
  it("reads percentages as numbers with % as the unit", () => {
    const { sheet } = importText("Dose (uM),Viability,SD\n0,100%,3.1%\n1,87.5%,2.9%\n10,42 %,4.0%\n");
    expect(sheet.columns[1].values).toEqual([100, 87.5, 42]);
    expect(sheet.columns[1].units).toBe("%");
    expect(sheet.columns[2].values).toEqual([3.1, 2.9, 4]);
  });
  it("keeps IDs that look like E notation as text", () => {
    expect(importText("Plate,Well,OD\n1E2,A1,0.5\n1E3,A2,0.6\n1F2,A3,0.7\n").sheet.columns[0].values).toEqual(["1E2", "1E3", "1F2"]);
    expect(importText("Clone,Signal\n2E5,0.5\n3E7,0.6\n4E1,0.7\n").sheet.columns[0].values).toEqual(["2E5", "3E7", "4E1"]);
    // beside ordinary numbers they are numbers
    expect(importText("Dilution,Signal\n1E2,0.5\n1000,0.6\n1E4,0.7\n").sheet.columns[0].values).toEqual([100, 1000, 10000]);
  });
  it("takes a row of words above the numbers for the names, with key-value notes above it", () => {
    const { opts, sheet } = importText("Operator,Lab A\nSample,GFP-1\nTime,Signal\n0,1.5\n1,1.7\n2,1.9\n");
    expect(opts.headerRow).toBe(3);
    expect(opts.unitsRow).toBe(0);
    expect(sheet.columns.map((c) => [c.longName, c.units])).toEqual([
      ["Time", ""],
      ["Signal", ""],
    ]);
    // a real units row stays one
    expect(guessLayout([["Time", "Signal"], ["min", "mV"], ["0", "1"], ["1", "2"]])).toEqual({ headerRow: 1, unitsRow: 2, firstDataRow: 3 });
  });
  it("joins a comment that holds the delimiter back into the last column", () => {
    const lines = ["Time;Temp;Comment", ...Array.from({ length: 12 }, (_, i) => `${i};2${i},5;${i === 4 ? "refill; valve 2" : i === 2 ? "door opened" : ""}`)];
    const p = parseDelimited(lines.join("\n"), "auto");
    expect(p.rows.every((r) => r.length === 3)).toBe(true);
    expect(p.rows[5][2]).toBe("refill; valve 2");
    expect(p.joined).toEqual([5]);
  });
  it("takes a file of names only as a header with no data", () => {
    const { opts, sheet } = importText("x,y,z\n");
    expect(opts.headerRow).toBe(1);
    expect(sheet.columns.map((c) => c.longName)).toEqual(["x", "y", "z"]);
    expect(sheet.columns[0].values).toEqual([]);
  });
});
