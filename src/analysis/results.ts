import { commonWords } from "../model/plotSetup";
// Small helpers shared by the commands that write their results as new columns beside the data.

import type { CellValue, Column } from "../model/types";

/** Do the cells of a column hold exactly these numbers, row for row (trailing empty cells aside)? */
export function sameNumbers(cells: CellValue[], values: number[]): boolean {
  let n = cells.length;
  while (n > 0 && (cells[n - 1] === null || cells[n - 1] === "")) n--;
  if (n !== values.length) return false;
  for (let i = 0; i < n; i++) if (cells[i] !== values[i]) return false;
  return true;
}

/** What an average is "of" in a column title: the names of up to three curves, or their number. */
export function averageNames(names: string[]): string {
  // replicates named alike ("Rep 1", "Rep 2", "Rep 3") are called by what they share: a short name for the legend
  const shared = names.length >= 3 ? commonWords(names) : "";
  if (shared) return `${shared} (n = ${names.length})`;
  if (names.length <= 3 && names.every((n) => n.trim())) return names.length === 2 ? `${names[0]} and ${names[1]}` : names.join(", ");
  return `${names.length} curves`;
}

/** A name not in `taken`: the name itself, else "name 2", "name 3" … (a trailing number of the name is kept). */
export function uniqueAmong(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  let k = 2;
  while (taken.has(`${name} ${k}`)) k++;
  return `${name} ${k}`;
}

/**
 * Give columns about to join a sheet names that no column of it has, nor an earlier one of the batch: a repeated
 * run gives "Voltage (smoothed) 2". Renames `cols` in place and returns what was added to each name ("" or " 2"),
 * so a plot named after a column can follow. Unnamed columns are left alone.
 */
export function uniqueColumnNames(existing: Pick<Column, "longName">[], cols: Column[]): string[] {
  const taken = new Set(existing.map((c) => c.longName).filter(Boolean));
  return cols.map((c) => {
    if (!c.longName) return "";
    const name = uniqueAmong(c.longName, taken);
    const added = name.slice(c.longName.length);
    c.longName = name;
    taken.add(name);
    return added;
  });
}

/**
 * Spectra of one X column share a frequency column only when their frequencies are the same: two curves on one
 * X column but of different lengths (or with empty cells in different rows) each get their own.
 */
export class SharedAxes<T> {
  private made: { key: string; values: number[]; col: T }[] = [];
  /** The column already made for this key with exactly these values, if any. */
  find(key: string, values: number[]): T | undefined {
    return this.made.find((m) => m.key === key && m.values.length === values.length && m.values.every((v, i) => v === values[i]))?.col;
  }
  add(key: string, values: number[], col: T): void {
    this.made.push({ key, values, col });
  }
}
