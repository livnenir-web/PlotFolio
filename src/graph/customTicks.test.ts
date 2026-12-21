import { describe, expect, it } from "vitest";
import { formatCustomTicks, parseCustomTicks } from "./customTicks";
import { buildScale } from "./scales";
import { axisTickLabels } from "./layout";
import { newAxis, defaultGraphDefaults } from "../model/defaults";

describe("custom tick text", () => {
  it("parses values with optional labels and ignores junk", () => {
    expect(parseCustomTicks("0, 3.1416=\\pi; 6.2832 = 2\\pi\nabc, 1e3")).toEqual([{ value: 0 }, { value: 3.1416, label: "\\pi" }, { value: 6.2832, label: "2\\pi" }, { value: 1000 }]);
  });
  it("round-trips through formatting", () => {
    const t = [{ value: -1.5 }, { value: 2, label: "two" }];
    expect(parseCustomTicks(formatCustomTicks(t))).toEqual(t);
    expect(formatCustomTicks(undefined)).toBe("");
  });
});

describe("custom ticks on a category (bar) axis", () => {
  it("strips quotes around a label", () => {
    expect(parseCustomTicks("1='AR3110', 2=\"MG1655\"")).toEqual([{ value: 1, label: "AR3110" }, { value: 2, label: "MG1655" }]);
  });
  it("renames the categories with the labels given", () => {
    const axis = { ...newAxis(defaultGraphDefaults(), "x"), customTicks: parseCustomTicks("1='AR3110', 2='MG1655'"), customTicksMode: "replace" as const };
    const s = buildScale(axis, [0, 40], null, ["1", "2"]);
    expect(axisTickLabels(s, axis).map((t) => t.text)).toEqual(["AR3110", "MG1655"]);
  });
  it("keeps the categories it does not rename", () => {
    const axis = { ...newAxis(defaultGraphDefaults(), "x"), customTicks: [{ value: 2, label: "B" }] };
    const s = buildScale(axis, [0, 60], null, ["a", "b", "c"]);
    expect(axisTickLabels(s, axis).map((t) => t.text)).toEqual(["a", "B", "c"]);
  });
});
