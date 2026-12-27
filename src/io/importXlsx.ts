import * as XLSX from "xlsx";

export interface XlsxWorkbook {
  sheetNames: string[];
  /** Returns the worksheet as a 2-D array of strings (numbers formatted with full precision). */
  table: (sheetName: string) => string[][];
}

/**
 * The text of a cell that Excel shows as a date or a time of day; null for every other number, also for lengths of
 * time ([h]:mm), which are quantities.
 */
export function excelDate(v: number, format: string, date1904 = false): string | null {
  if (!format || /\[(h+|m+|s+)\]/i.test(format) || !XLSX.SSF.is_date(format)) return null;
  const d = XLSX.SSF.parse_date_code(v, { date1904 });
  if (!d) return null;
  const two = (n: number) => String(n).padStart(2, "0");
  const seconds = Math.floor(d.S);
  const time = `${two(d.H)}:${two(d.M)}${seconds ? `:${two(seconds)}` : ""}`;
  if (v < 1) return time;
  // a format without hours or seconds shows the day only, whatever fraction of it the cell holds
  const timed = /[hs]/i.test(format.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ""));
  const day = `${d.y}-${two(d.m)}-${two(d.d)}`;
  return timed && (d.H || d.M || seconds) ? `${day} ${time}` : day;
}

export function readWorkbook(data: Uint8Array): XlsxWorkbook {
  const wb = XLSX.read(data, { type: "array", cellDates: false, cellNF: true });
  const date1904 = !!wb.Workbook?.WBProps?.date1904;
  return {
    sheetNames: wb.SheetNames,
    table: (name) => {
      const ws = wb.Sheets[name];
      if (!ws) return [];
      // a date is a day count with a date format: written out as a CSV would hold it (2026-12-01, 2026-12-01 08:30)
      for (const at of Object.keys(ws)) {
        const cell = at.startsWith("!") ? undefined : (ws[at] as XLSX.CellObject);
        const text = cell?.t === "n" ? excelDate(cell.v as number, String(cell.z ?? ""), date1904) : null;
        if (cell && text) ws[at] = { t: "s", v: text };
      }
      const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: "" });
      return aoa.map((row) => row.map((v) => (v === null || v === undefined ? "" : typeof v === "number" ? String(v) : String(v))));
    },
  };
}
