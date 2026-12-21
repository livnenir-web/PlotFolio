import { describe, expect, it } from "vitest";
import type { Column, PlotSource, Sheet } from "../../model/types";
import { parseNumberList, positiveLogLimits, remapSourceToSheet } from "./edits";
import { readNumberText } from "../../ui/Fields";

const col = (id: string, longName: string, designation: Column["designation"] = "Y"): Column => ({ id, longName, units: "", designation, values: [] });
const sheet = (id: string, columns: Column[]): Sheet => ({ id, name: id, columns });

describe("parseNumberList", () => {
  it("reads commas, semicolons and spaces", () => {
    expect(parseNumberList("0.1, 0.5 1;2")).toEqual([0.1, 0.5, 1, 2]);
  });
  it("gives nothing for empty text (never a 0)", () => {
    expect(parseNumberList("")).toEqual([]);
    expect(parseNumberList("   ")).toEqual([]);
    expect(parseNumberList(", ,")).toEqual([]);
  });
  it("skips pieces that are no number and keeps exponents", () => {
    expect(parseNumberList("0, 5, 1e")).toEqual([0, 5]);
    expect(parseNumberList("0, 5, 1e3")).toEqual([0, 5, 1000]);
    expect(parseNumberList("4 ")).toEqual([4]);
  });
});

describe("remapSourceToSheet", () => {
  const a = sheet("a", [col("ax", "Time", "X"), col("ay1", "Signal"), col("ay2", "Noise"), col("ae", "")]);
  const b = sheet("b", [col("bx", "Time", "X"), col("by2", "noise"), col("by1", "Signal"), col("be", "")]);
  it("maps each column to the one of the same name", () => {
    const s: PlotSource = { sheetId: "a", xColId: "ax", yColId: "ay2", yErrColId: null, xErrColId: null };
    expect(remapSourceToSheet(s, a, b)).toMatchObject({ sheetId: "b", xColId: "bx", yColId: "by2", yErrColId: null });
  });
  it("falls back to the same position for unnamed columns", () => {
    const s: PlotSource = { sheetId: "a", xColId: "ax", yColId: "ay1", yErrColId: "ae" };
    expect(remapSourceToSheet(s, a, b)).toMatchObject({ xColId: "bx", yColId: "by1", yErrColId: "be" });
  });
  it("keeps each plot its own columns (no copy of another plot)", () => {
    const p1: PlotSource = { sheetId: "a", xColId: "ax", yColId: "ay1" };
    const p2: PlotSource = { sheetId: "a", xColId: "ax", yColId: "ay2" };
    expect(remapSourceToSheet(p1, a, b).yColId).toBe("by1");
    expect(remapSourceToSheet(p2, a, b).yColId).toBe("by2");
  });
  it("finds a Y column when nothing matches", () => {
    const small = sheet("c", [col("cx", "", "X"), col("cy", "", "Y")]);
    const s: PlotSource = { sheetId: "a", xColId: null, yColId: "ae" };
    expect(remapSourceToSheet(s, a, small)).toMatchObject({ xColId: null, yColId: "cy" });
  });
});

describe("positiveLogLimits", () => {
  it("keeps positive limits", () => {
    expect(positiveLogLimits(2, 50, { from: 1, to: 100 })).toEqual({ from: 2, to: 50 });
  });
  it("replaces a lower limit of 0 by the data's lower limit", () => {
    expect(positiveLogLimits(0, 100, { from: 1, to: 10000 })).toEqual({ from: 1, to: 100 });
  });
  it("uses To / 1000 when the data lie above To", () => {
    expect(positiveLogLimits(0, 100, { from: 1000, to: 10000 })).toEqual({ from: 0.1, to: 100 });
  });
  it("keeps a range typed high to low", () => {
    expect(positiveLogLimits(100, -5, { from: 1, to: 1000 })).toEqual({ from: 100, to: 1 });
  });
  it("takes the automatic range when no limit is positive", () => {
    expect(positiveLogLimits(-10, 0, { from: 1, to: 1000 })).toEqual({ from: 1, to: 1000 });
    expect(positiveLogLimits(-10, 0, { from: 0, to: 0 })).toEqual({ from: 1, to: 1000 });
  });
});

describe("readNumberText", () => {
  it("tells numbers, empty and invalid text apart", () => {
    expect(readNumberText("1.5")).toEqual({ kind: "number", n: 1.5 });
    expect(readNumberText(" ")).toEqual({ kind: "empty" });
    expect(readNumberText("abc")).toEqual({ kind: "invalid" });
    expect(readNumberText("", true)).toEqual({ kind: "invalid" });
  });
});
