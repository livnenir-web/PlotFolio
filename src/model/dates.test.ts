import { describe, expect, it } from "vitest";
import { dateDomain, dateStepFor, dateTicks, formatDate, formatDateTicks, isDateColumn, parseDate } from "./dates";
import type { Column } from "./types";

const day = (s: string) => parseDate(s)!;
const col = (values: unknown[]) => ({ id: "c", longName: "Date", units: "", comments: "", designation: "X", values }) as unknown as Column;

describe("dates", () => {
  it("reads year-first dates as days since 1970 and refuses the rest", () => {
    expect(parseDate("1970-01-01")).toBe(0);
    expect(parseDate("1970-01-02 12:00")).toBe(1.5);
    expect(parseDate("2026/1/5")).toBe(day("2026-01-05"));
    expect(parseDate("2026-01-05T08:30:00")).toBeCloseTo(day("2026-01-05") + 8.5 / 24, 9);
    expect(day("2026-06-01") - day("2026-01-05")).toBe(147);
    for (const bad of ["05/01/2026", "2026-02-30", "2026-13-01", "2026", "abc", "", 46357, null]) expect(parseDate(bad)).toBeNull();
  });
  it("writes a day count back as the sheet holds it", () => {
    expect(formatDate(day("2026-01-05"))).toBe("2026-01-05");
    expect(formatDate(day("2026-01-05 08:30"))).toBe("2026-01-05 08:30");
  });
  it("knows a date column from a column of names or numbers", () => {
    expect(isDateColumn(col(["2026-01-05", "", "2026-01-06", null]))).toBe(true);
    expect(isDateColumn(col(["2026-01-05", "later"]))).toBe(false);
    expect(isDateColumn(col([1, 2, 3]))).toBe(false);
    expect(isDateColumn(col(["", null]))).toBe(false);
  });
  it("puts ticks on months for a range of five months", () => {
    const d = dateDomain(day("2026-01-05"), day("2026-06-01"));
    expect([formatDate(d.from), formatDate(d.to)]).toEqual(["2026-01-01", "2026-06-01"]);
    const ticks = dateTicks(d.from, d.to, dateStepFor(d.to - d.from, 6));
    expect(formatDateTicks(ticks)).toEqual(["Jan 2026", "Feb", "Mar", "Apr", "May", "Jun"]);
  });
  it("starts weeks on Monday and names the year once", () => {
    const ticks = dateTicks(day("2025-12-20"), day("2026-01-14"), { unit: "day", n: 7, days: 7 });
    expect(ticks.map(formatDate)).toEqual(["2025-12-22", "2025-12-29", "2026-01-05", "2026-01-12"]);
    expect(formatDateTicks(ticks)).toEqual(["Dec 22, 2025", "Dec 29", "Jan 5, 2026", "Jan 12"]);
  });
  it("labels years, and times of day with the day at midnight", () => {
    expect(formatDateTicks(dateTicks(day("2020-01-01"), day("2023-01-01"), dateStepFor(1096, 4)))).toEqual(["2020", "2021", "2022", "2023"]);
    const t = dateTicks(day("2026-03-01 12:00"), day("2026-03-02 12:00"), { unit: "hour", n: 12, days: 0.5 });
    expect(formatDateTicks(t)).toEqual(["12:00", "Mar 2", "12:00"]);
    expect(formatDateTicks([day("2026-03-01 08:00"), day("2026-03-01 10:00")])).toEqual(["Mar 1 08:00", "10:00"]);
  });
  it("steps over month ends and leap years without drifting", () => {
    const t = dateTicks(day("2024-01-31"), day("2024-04-01"), { unit: "month", n: 1, days: 30.4375 });
    expect(t.map(formatDate)).toEqual(["2024-02-01", "2024-03-01", "2024-04-01"]);
  });
});
