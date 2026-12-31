import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CompactSelection, DataEditor, GridCellKind, type DataEditorRef, type EditableGridCell, type GridCell, type GridColumn, type GridSelection, type Item, type Rectangle, type Theme, type CustomCell, type CustomRenderer } from "@glideapps/glide-data-grid";
import "@glideapps/glide-data-grid/dist/index.css";
import { oneUndoStep, useStore, type CellEdit } from "../model/store";
import type { CellValue, Column, Designation, Sheet } from "../model/types";
import { columnLetter } from "../model/defaults";
import { sheetRowCount } from "../formula/engine";
import { isSoftMissing, toCell, usesDecimalComma } from "../io/importText";
import { useGridTheme } from "./gridTheme";
import { useContextMenu, type MenuItem } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { useDialogs } from "../app/dialogs";
import { keyHintSuffix } from "../app/shortcuts";
import { exportSheetCsv } from "../export/csv";
import { columnStatistics } from "./stats";
import type { AnalysisOp } from "../analysis/AnalysisDialog";
import { addColumnsToGraph } from "../graph/addData";
import { startNativeColumnDrag } from "../io/columnDrag";
import { isTauri } from "../io/platform";
import { createPortal } from "react-dom";

const HDR = 5; // Name, Units, Comments, F(x), sparkline
const HDR_LABELS = ["Name", "Units", "Comments", "F(x)", ""];
const ROW_SPARK = 4;
/** The column field behind each header row; the sparkline row holds none. */
const HEADER_FIELD: ("longName" | "units" | "comment" | "formula" | null)[] = ["longName", "units", "comment", "formula", null];

/** Tiny line chart of a column's numeric values, drawn in the last header row. */
const sparklineRenderer: CustomRenderer<SparkCell> = {
  kind: GridCellKind.Custom,
  isMatch: (c): c is SparkCell => (c.data as { kind?: string })?.kind === "sparkline",
  draw: (args, cell) => {
    const { ctx, rect, theme } = args;
    const vals = cell.data.values;
    if (vals.length < 2) return;
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of vals) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!(hi > lo)) hi = lo + 1;
    const pad = 3;
    const w = rect.width - pad * 2;
    const h = rect.height - pad * 2;
    ctx.save();
    ctx.beginPath();
    ctx.strokeStyle = theme.accentColor;
    ctx.lineWidth = 1;
    vals.forEach((v, i) => {
      const x = rect.x + pad + (i / (vals.length - 1)) * w;
      const y = rect.y + pad + h - ((v - lo) / (hi - lo)) * h;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  },
};
type SparkCell = CustomCell<{ kind: "sparkline"; values: number[] }>;
const sparkRenderers = [sparklineRenderer];
/** Up to 120 evenly spaced numeric samples of a column, for the sparkline. */
function sparkValues(values: CellValue[]): number[] {
  const nums: number[] = [];
  for (const v of values) if (typeof v === "number" && Number.isFinite(v)) nums.push(v);
  if (nums.length <= 120) return nums;
  const out: number[] = [];
  for (let i = 0; i < 120; i++) out.push(nums[Math.floor((i / 119) * (nums.length - 1))]);
  return out;
}
const EXTRA_ROWS = 40;
const EXTRA_COLS = 2;

export const DESIGNATION_LABEL: Record<Designation, string> = {
  X: "X",
  Y: "Y",
  yErr: "yEr±",
  xErr: "xEr±",
  label: "L",
  none: "",
};

/** Columns currently selected in the active sheet (sheet column indices). Read by the toolbar. */
/** Columns a sheet should select as soon as it is shown (set by goToDataSheet when the sheet is not on screen yet). */
let pendingColumnFocus: { sheetId: string; colIds: string[]; row?: number } | null = null;

/**
 * Show the sheet behind a plot with its columns selected: opens (or switches to) the sheet's tab, then selects the
 * columns and scrolls them into view. With `row` (a data row, 0 = the first), the cell of the first column on that
 * row is selected instead: the cell behind one point of the plot.
 */
export function goToDataSheet(sheetId: string, colIds: string[], row?: number): void {
  const st = useStore.getState();
  if (!st.project.sheets.some((s) => s.id === sheetId)) return;
  const active = st.ui.activeTab;
  if (active?.kind === "sheet" && active.id === sheetId) {
    window.dispatchEvent(new CustomEvent("plotkit:focusColumns", { detail: { sheetId, colIds, row } }));
    return;
  }
  pendingColumnFocus = { sheetId, colIds, row };
  st.openTab({ kind: "sheet", id: sheetId });
}

/** Set by the visible sheet: paste tab-separated text at the selected cell (used by the browser's Edit ▸ Paste). */
export const sheetPasteRef: { paste: ((text: string) => boolean) | null } = { paste: null };

export const sheetSelectionRef: { sheetId: string | null; cols: number[]; cell: [number, number] | null } = {
  sheetId: null,
  cols: [],
  cell: null,
};

export function formatCell(v: CellValue | undefined): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") {
    const a = Math.abs(v);
    // whole numbers too once they are longer than a cell shows: 3400000000000000 is cut to its zeros, 3.4e+15 is not
    if (Number.isInteger(v) && a < 1e12) return String(v);
    if (a !== 0 && (a < 1e-4 || a >= 1e9)) return v.toExponential(9).replace(/\.?0+e/, "e");
    return String(Number(v.toPrecision(10)));
  }
  return v;
}

/** A selection made in the column of row numbers selects those rows as rows (so Delete and the menu act on all of them). */
function withRowsOfNumbers(sel: GridSelection): GridSelection {
  const cur = sel.current;
  if (!cur) return sel;
  const ranges = [cur.range, ...cur.rangeStack];
  if (!ranges.every((r) => r.x === 0 && r.width === 1)) return sel;
  let rows = CompactSelection.empty();
  for (const r of ranges) rows = rows.add([r.y, r.y + r.height]);
  return { ...sel, rows };
}

function headerTitle(col: Column, idx: number): string {
  const d = DESIGNATION_LABEL[col.designation];
  return d ? `${columnLetter(idx)} (${d})` : columnLetter(idx);
}

export function SheetView({ sheet }: { sheet: Sheet }) {
  const theme = useGridTheme();
  const st = useStore;
  const setSelection = useStore((s) => s.setSelection);
  const ref = useRef<DataEditorRef>(null);
  const [gridSel, setGridSel] = useState<GridSelection>({ columns: CompactSelection.empty(), rows: CompactSelection.empty() });
  // The columns selected when the mouse went down: the grid narrows the selection to the pressed column before a
  // drag starts, and a drag of one of several selected columns is meant for all of them (onColumnMoved).
  const gridSelRef = useRef(gridSel);
  gridSelRef.current = gridSel;
  const pressedCols = useRef<number[]>([]);
  const [menu, openMenu] = useContextMenu();
  const [curCol, setCurCol] = useState<number>(0);
  const [headerHover, setHeaderHover] = useState<{ col: number; x: number; y: number } | null>(null);
  const hideTimer = useRef<number | null>(null);
  const cancelHide = () => {
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = null;
  };
  const pressing = useRef(false); // the handle is being dragged: keep it mounted
  const scheduleHide = () => {
    cancelHide();
    if (pressing.current) return;
    hideTimer.current = window.setTimeout(() => setHeaderHover(null), 350);
  };
  const onItemHovered = useCallback(
    (args: { kind: string; location: Item }) => {
      const [col, row] = args.location;
      if (args.kind === "header" && col >= 1 && row === -1 && sheet.columns[col - 1]) {
        const b = ref.current?.getBounds(col, -1);
        if (b) {
          cancelHide();
          setHeaderHover({ col: col - 1, x: b.x + b.width - 22, y: b.y + Math.max(0, (b.height - 18) / 2) });
          return;
        }
      }
      scheduleHide();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sheet.columns],
  );

  const rowCount = sheetRowCount(sheet);
  const totalRows = HDR + Math.max(rowCount + EXTRA_ROWS, 60);
  const nCols = sheet.columns.length + EXTRA_COLS;

  const columns = useMemo<GridColumn[]>(() => {
    const cols: GridColumn[] = [{ title: "", id: "__rows", width: 80, themeOverride: { bgCell: theme.bgHeader, textDark: theme.textMedium } }];
    for (let i = 0; i < nCols; i++) {
      const c = sheet.columns[i];
      cols.push({
        title: c ? headerTitle(c, i) : columnLetter(i),
        id: c?.id ?? `__virtual${i}`,
        width: c?.widthPx ?? 96,
        hasMenu: !!c,
        themeOverride: c ? undefined : { textHeader: theme.textLight },
      });
    }
    return cols;
  }, [sheet.columns, nCols, theme]);

  const getCellContent = useCallback(
    ([col, row]: Item): GridCell => {
      if (col === 0) {
        const label = row < HDR ? HDR_LABELS[row] : String(row - HDR + 1);
        return {
          kind: GridCellKind.Text,
          data: label,
          displayData: label,
          allowOverlay: false,
          readonly: true,
          contentAlign: row < HDR ? "left" : "right",
          themeOverride: row < HDR ? { textDark: theme.textMedium, bgCell: theme.bgHeader } : undefined,
        };
      }
      const c = sheet.columns[col - 1];
      if (row === ROW_SPARK) {
        const cell: SparkCell = { kind: GridCellKind.Custom, data: { kind: "sparkline", values: c ? sparkValues(c.values) : [] }, copyData: "", allowOverlay: false, readonly: true, themeOverride: { bgCell: theme.bgCellMedium } };
        return cell;
      }
      if (row < HDR) {
        let text = "";
        if (c) text = row === 0 ? c.longName : row === 1 ? c.units : row === 2 ? (c.comment ?? "") : (c.formula ?? "");
        const isFormula = row === 3;
        return {
          kind: GridCellKind.Text,
          data: text,
          displayData: text,
          allowOverlay: true,
          themeOverride: {
            bgCell: theme.bgCellMedium,
            textDark: isFormula ? (c?.formulaError ? "#ff3b30" : theme.accentColor) : theme.textDark,
            baseFontStyle: isFormula ? "11.5px" : theme.baseFontStyle,
            fontFamily: isFormula ? "SF Mono, Menlo, monospace" : theme.fontFamily,
          },
        };
      }
      const v = c?.values[row - HDR];
      const text = formatCell(v);
      const isNum = typeof v === "number" || v === null || v === undefined;
      return {
        kind: GridCellKind.Text,
        data: text,
        displayData: text,
        allowOverlay: true,
        contentAlign: isNum ? "right" : "left",
        themeOverride: c?.formula ? { textDark: theme.textMedium } : undefined,
      };
    },
    [sheet.columns, theme],
  );

  /**
   * Text typed, pasted or filled into the grid (`col` = sheet column, `row` = grid row), one write per kind: header
   * cells set the column's field, data cells its values. Cells right of the sheet create columns only when they
   * bring text. Not an undo step of its own: callers wrap it (oneUndoStep does not nest).
   */
  const writeTexts = useCallback(
    (items: { col: number; row: number; text: string }[]) => {
      const live = () => st.getState().project.sheets.find((s) => s.id === sheet.id);
      const have = live()?.columns.length ?? 0;
      const useful = items.filter((it) => it.col >= 0 && it.row !== ROW_SPARK && (it.col < have || it.text.trim() !== ""));
      if (!useful.length) return;
      const need = useful.reduce((m, it) => Math.max(m, it.col + 1), 0);
      if (need > have) st.getState().ensureColumns(sheet.id, need);
      const patches = new Map<number, Partial<Column>>();
      const edits: CellEdit[] = [];
      // the decimal mark is one for the whole block: 1,021 beside 0,985 is not a thousand
      const comma = useful.length > 1 && usesDecimalComma(useful.filter((it) => it.row >= HDR).map((it) => it.text));
      for (const it of useful) {
        if (it.row < HDR) {
          const field = HEADER_FIELD[it.row];
          if (field) patches.set(it.col, { ...patches.get(it.col), [field]: it.text });
        } else edits.push({ col: it.col, row: it.row - HDR, value: toCell(it.text, comma) });
      }
      const cols = live()?.columns ?? [];
      // n/a, #N/A, - and null typed or pasted into a column of numbers are missing values, as on import
      const numeric = new Set<number>();
      for (const e of edits) if (typeof e.value === "number") numeric.add(e.col);
      cols.forEach((c, i) => c.values.some((v) => typeof v === "number") && numeric.add(i));
      for (const e of edits) if (typeof e.value === "string" && isSoftMissing(e.value) && numeric.has(e.col)) e.value = null;
      for (const [c, patch] of patches) if (cols[c]) st.getState().updateColumn(sheet.id, cols[c].id, patch);
      if (edits.length) st.getState().setCells(sheet.id, edits);
    },
    [sheet.id, st],
  );
  /** writeTexts as one undo step. */
  const applyTexts = useCallback((items: { col: number; row: number; text: string }[]) => oneUndoStep(() => writeTexts(items)), [writeTexts]);

  // every edit of the grid comes here, one call per action: a typed cell, or all the cells of a fill-handle drag
  const onCellsEdited = useCallback(
    (items: readonly { location: Item; value: EditableGridCell }[]) => {
      const texts: { col: number; row: number; text: string }[] = [];
      for (const { location, value } of items) {
        const [col, row] = location;
        if (col === 0 || value.kind !== GridCellKind.Text) continue;
        texts.push({ col: col - 1, row, text: value.data ?? "" });
      }
      if (texts.length) applyTexts(texts);
      return true; // handled: no call per cell
    },
    [applyTexts],
  );

  const onPaste = useCallback(
    ([col, row]: Item, values: readonly (readonly string[])[]) => {
      if (col === 0) return false;
      const texts: { col: number; row: number; text: string }[] = [];
      values.forEach((r, ri) => r.forEach((text, ci) => texts.push({ col: col - 1 + ci, row: row + ri, text })));
      applyTexts(texts);
      return false;
    },
    [applyTexts],
  );

  useEffect(() => {
    sheetPasteRef.paste = (text) => {
      const cell = sheetSelectionRef.sheetId === sheet.id ? sheetSelectionRef.cell : null;
      if (!cell || cell[0] < 0) return false;
      const rows = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n").map((l) => l.split("\t"));
      onPaste([cell[0] + 1, cell[1] + HDR], rows);
      return true;
    };
    return () => void (sheetPasteRef.paste = null);
  }, [sheet.id, onPaste]);

  const onDelete = useCallback(
    (sel: GridSelection) => {
      oneUndoStep(() => {
        const state = st.getState();
        const cols = sel.columns.toArray().map((c) => c - 1).filter((c) => c >= 0 && c < sheet.columns.length);
        if (cols.length) state.clearColumns(sheet.id, cols);
        const rows = sel.rows.toArray().map((r) => r - HDR).filter((r) => r >= 0);
        if (rows.length) state.deleteRows(sheet.id, rows);
        if (!sel.current) return;
        const texts: { col: number; row: number; text: string }[] = [];
        for (const r of [sel.current.range, ...sel.current.rangeStack]) {
          for (let x = Math.max(r.x, 1); x < Math.min(r.x + r.width, sheet.columns.length + 1); x++) {
            // header rows clear their own field (Name, Units, Comments, F(x)); data rows clear their values
            for (let y = r.y; y < Math.min(r.y + r.height, HDR + rowCount); y++) texts.push({ col: x - 1, row: y, text: "" });
          }
        }
        if (texts.length) writeTexts(texts);
      });
      return false;
    },
    [sheet, rowCount, st, writeTexts],
  );

  const onGridSelectionChange = useCallback(
    (picked: GridSelection) => {
      // the row numbers are the first column of the grid: a selection made there (click, Shift-click, drag) selects whole rows
      const sel = withRowsOfNumbers(picked);
      setGridSel(sel);
      const cols = sel.columns.toArray().map((c) => c - 1).filter((c) => c >= 0);
      let cell: [number, number] | null = null;
      if (sel.current) {
        const [c, r] = sel.current.cell;
        cell = [c - 1, r - HDR];
        if (c >= 1) setCurCol(c - 1);
      } else if (cols.length) setCurCol(cols[0]);
      sheetSelectionRef.sheetId = sheet.id;
      sheetSelectionRef.cols = cols.length ? cols : cell && cell[0] >= 0 ? [cell[0]] : [];
      sheetSelectionRef.cell = cell;
      const focusCol = cols[0] ?? cell?.[0];
      if (focusCol !== undefined && focusCol >= 0 && sheet.columns[focusCol]) setSelection({ kind: "column", sheetId: sheet.id, colId: sheet.columns[focusCol].id });
    },
    [sheet.id, sheet.columns, setSelection],
  );

  useEffect(() => {
    sheetSelectionRef.sheetId = sheet.id;
    sheetSelectionRef.cols = [];
    sheetSelectionRef.cell = null;
    setGridSel({ columns: CompactSelection.empty(), rows: CompactSelection.empty() });
    setCurCol(0);
  }, [sheet.id]);

  // "Go to data sheet" from a graph: select the plot's columns and scroll them into view
  useEffect(() => {
    const focus = (ids: string[], row?: number) => {
      const idx = ids.map((id) => sheet.columns.findIndex((c) => c.id === id)).filter((i) => i >= 0);
      if (!idx.length) return;
      if (row !== undefined) {
        // one point of a plot: its cell, scrolled into view
        const cell: [number, number] = [idx[0] + 1, row + HDR];
        setGridSel({ current: { cell, range: { x: cell[0], y: cell[1], width: 1, height: 1 }, rangeStack: [] }, columns: CompactSelection.empty(), rows: CompactSelection.empty() });
        setCurCol(idx[0]);
        sheetSelectionRef.sheetId = sheet.id;
        sheetSelectionRef.cols = [];
        sheetSelectionRef.cell = [idx[0], row];
        setSelection({ kind: "column", sheetId: sheet.id, colId: sheet.columns[idx[0]].id });
        ref.current?.scrollTo(cell[0], cell[1], "both", 0, 0, { hAlign: "center", vAlign: "center" });
        return;
      }
      let columns = CompactSelection.empty();
      for (const i of idx) columns = columns.add(i + 1);
      setGridSel({ columns, rows: CompactSelection.empty() });
      setCurCol(idx[0]);
      sheetSelectionRef.sheetId = sheet.id;
      sheetSelectionRef.cols = idx;
      sheetSelectionRef.cell = null;
      setSelection({ kind: "column", sheetId: sheet.id, colId: sheet.columns[idx[0]].id });
      ref.current?.scrollTo(idx[0] + 1, 0, "horizontal", 0, 0, { hAlign: "start" });
    };
    const onEvent = (e: Event) => {
      const d = (e as CustomEvent<{ sheetId: string; colIds: string[]; row?: number }>).detail;
      if (d?.sheetId === sheet.id) focus(d.colIds, d.row);
    };
    window.addEventListener("plotkit:focusColumns", onEvent);
    let timer: number | undefined;
    if (pendingColumnFocus && pendingColumnFocus.sheetId === sheet.id) {
      // the grid reports an empty selection right after mounting; select the columns once it has settled
      // (the pending request is consumed only when the timer fires, so a re-run of this effect keeps it)
      timer = window.setTimeout(() => {
        const p = pendingColumnFocus;
        if (!p || p.sheetId !== sheet.id) return;
        pendingColumnFocus = null;
        focus(p.colIds, p.row);
      }, 40);
    }
    return () => {
      window.removeEventListener("plotkit:focusColumns", onEvent);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [sheet.id, sheet.columns, setSelection]);

  const columnMenu = useCallback(
    (idx: number): MenuItem[] => {
      const state = st.getState();
      const c = sheet.columns[idx];
      if (!c) return [{ label: "Add column", onSelect: () => state.ensureColumns(sheet.id, idx + 1) }];
      const selCols = gridSel.columns.toArray().map((x) => x - 1).filter((x) => x >= 0 && x < sheet.columns.length);
      const targets = selCols.includes(idx) ? selCols : [idx];
      const setDes = (d: Designation) => oneUndoStep(() => targets.forEach((i) => state.updateColumn(sheet.id, sheet.columns[i].id, { designation: d })));
      const desItem = (d: Designation, label: string): MenuItem => ({ label, checked: c.designation === d, onSelect: () => setDes(d) });
      return [
        { type: "label", label: `Column ${columnLetter(idx)}${c.longName ? " · " + c.longName : ""}` },
        {
          type: "submenu",
          label: "Set as",
          items: [desItem("X", "X"), desItem("Y", "Y"), desItem("yErr", "Y error"), desItem("xErr", "X error"), desItem("label", "Label"), desItem("none", "None")],
        },
        { label: "Set column values (formula)…", onSelect: () => focusFormula() },
        { type: "sep" },
        { label: "Plot", onSelect: () => useDialogs.getState().setPlotDialog({ sheetId: sheet.id }) },
        { type: "sep" },
        { label: "Insert column before", onSelect: () => state.addColumn(sheet.id, idx) },
        { label: "Insert column after", onSelect: () => state.addColumn(sheet.id, idx + 1) },
        { label: targets.length > 1 ? `Duplicate ${targets.length} columns` : "Duplicate column", onSelect: () => state.duplicateColumns(sheet.id, targets) },
        { label: targets.length > 1 ? `Clear ${targets.length} columns` : "Clear column", onSelect: () => state.clearColumns(sheet.id, targets) },
        { label: targets.length > 1 ? `Delete ${targets.length} columns` : "Delete column", onSelect: () => state.deleteColumns(sheet.id, targets) },
        { type: "sep" },
        { label: "Sort ascending", onSelect: () => state.sortByColumn(sheet.id, idx, false) },
        { label: "Sort descending", onSelect: () => state.sortByColumn(sheet.id, idx, true) },
        { type: "sep" },
        { label: "Export sheet as CSV…", onSelect: () => void exportSheetCsv(sheet) },
      ];
    },
    [sheet, gridSel, st],
  );

  const formulaRef = useRef<HTMLInputElement>(null!);
  const focusFormula = () => formulaRef.current?.focus();

  const onHeaderMenuClick = useCallback(
    (col: number, bounds: Rectangle) => {
      if (col === 0) return;
      setGridSel({ columns: CompactSelection.fromSingleSelection(col), rows: CompactSelection.empty() });
      setCurCol(col - 1);
      openMenu({ clientX: bounds.x, clientY: bounds.y + bounds.height }, columnMenu(col - 1));
    },
    [columnMenu, openMenu],
  );

  const onHeaderContextMenu = useCallback(
    (col: number, e: { preventDefault: () => void; bounds: Rectangle; localEventX: number; localEventY: number }) => {
      e.preventDefault();
      if (col === 0) return;
      if (!gridSel.columns.hasIndex(col)) setGridSel({ columns: CompactSelection.fromSingleSelection(col), rows: CompactSelection.empty() });
      setCurCol(col - 1);
      openMenu({ clientX: e.bounds.x + e.localEventX, clientY: e.bounds.y + e.localEventY }, columnMenu(col - 1));
    },
    [columnMenu, gridSel, openMenu],
  );

  const onCellContextMenu = useCallback(
    ([col, row]: Item, e: { preventDefault: () => void; bounds: Rectangle; localEventX: number; localEventY: number }) => {
      e.preventDefault();
      const state = st.getState();
      const dataRow = row - HDR;
      const items: MenuItem[] = [];
      if (col >= 1) items.push(...columnMenu(col - 1), { type: "sep" });
      if (dataRow >= 0) {
        // every row the selection touches (selected rows, or a block of cells), when the click is on one of them
        const touched = new Set(gridSel.rows.toArray());
        if (gridSel.current) for (const r of [gridSel.current.range, ...gridSel.current.rangeStack]) for (let y = r.y; y < r.y + r.height; y++) touched.add(y);
        const selRows = touched.has(row) ? [...touched].map((r) => r - HDR).filter((r) => r >= 0 && r < rowCount).sort((a, b) => a - b) : [];
        const rows = selRows.length ? selRows : [dataRow];
        items.push(
          { label: "Insert row above", onSelect: () => state.insertRows(sheet.id, dataRow, 1) },
          { label: rows.length > 1 ? `Delete ${rows.length} rows` : "Delete row", onSelect: () => state.deleteRows(sheet.id, rows) },
        );
      }
      openMenu({ clientX: e.bounds.x + e.localEventX, clientY: e.bounds.y + e.localEventY }, items);
    },
    [columnMenu, gridSel, openMenu, sheet.id, st, rowCount],
  );

  const onColumnResize = useCallback(
    (_c: GridColumn, newSize: number, colIndex: number) => {
      if (colIndex === 0) return;
      st.getState().setColumnWidth(sheet.id, colIndex - 1, newSize);
    },
    [sheet.id, st],
  );

  const onColumnMoved = useCallback(
    (from: number, to: number) => {
      if (from === 0 || to === 0) return;
      const n = sheet.columns.length;
      if (from - 1 >= n) return;
      const target = Math.min(to - 1, n - 1);
      // several columns selected and one of them dragged: they all move, as one block that stays selected
      const picked = pressedCols.current.map((c) => c - 1).filter((c) => c >= 0 && c < n);
      if (picked.length > 1 && picked.includes(from - 1)) {
        st.getState().moveColumns(sheet.id, from - 1, target, picked);
        const all = Array.from({ length: n }, (_, i) => i);
        const start = all.filter((i) => i !== from - 1).slice(0, target).filter((i) => !picked.includes(i)).length;
        // after the grid's own selection of the dragged column
        window.setTimeout(() => onGridSelectionChange({ columns: CompactSelection.fromSingleSelection([start + 1, start + 1 + picked.length]), rows: CompactSelection.empty() }), 0);
        return;
      }
      st.getState().moveColumn(sheet.id, from - 1, target);
    },
    [sheet.id, sheet.columns.length, st, onGridSelectionChange],
  );

  const getRowThemeOverride = useCallback(
    (row: number): Partial<Theme> | undefined => (row < HDR ? { bgCell: theme.bgCellMedium, borderColor: theme.borderColor } : undefined),
    [theme],
  );

  // selection statistics
  const stats = useMemo(() => {
    const cur = gridSel.current;
    const colsSel = gridSel.columns.toArray();
    const nums: number[] = [];
    const push = (v: CellValue | undefined) => typeof v === "number" && nums.push(v);
    if (colsSel.length) {
      for (const c of colsSel) sheet.columns[c - 1]?.values.forEach(push);
    } else if (cur && (cur.range.width > 1 || cur.range.height > 1)) {
      const r = cur.range;
      for (let x = r.x; x < r.x + r.width; x++) for (let y = Math.max(r.y, HDR); y < r.y + r.height; y++) push(sheet.columns[x - 1]?.values[y - HDR]);
    }
    if (nums.length < 2) return null;
    const sum = nums.reduce((a, b) => a + b, 0);
    const mean = sum / nums.length;
    return { n: nums.length, sum, mean, min: nums.reduce((a, b) => (b < a ? b : a), Infinity), max: nums.reduce((a, b) => (b > a ? b : a), -Infinity) };
  }, [gridSel, sheet.columns]);

  const current = sheet.columns[curCol];

  return (
    <div className="sheet">
      <FormulaBar sheet={sheet} colIndex={curCol} inputRef={formulaRef} />
      <div className="grid" onPointerDownCapture={() => (pressedCols.current = gridSelRef.current.columns.toArray())}>
        <DataEditor
          ref={ref}
          width="100%"
          height="100%"
          columns={columns}
          rows={totalRows}
          getCellContent={getCellContent}
          onCellsEdited={onCellsEdited}
          onPaste={onPaste}
          getCellsForSelection={true}
          onDelete={onDelete}
          gridSelection={gridSel}
          onGridSelectionChange={onGridSelectionChange}
          onHeaderMenuClick={onHeaderMenuClick}
          onHeaderContextMenu={onHeaderContextMenu}
          onCellContextMenu={onCellContextMenu}
          onColumnResize={onColumnResize}
          onColumnMoved={onColumnMoved}
          onItemHovered={onItemHovered}
          customRenderers={sparkRenderers}
          getRowThemeOverride={getRowThemeOverride}
          rowMarkers="none"
          freezeColumns={1}
          rangeSelect="multi-rect"
          columnSelect="multi"
          rowSelect="multi"
          rowHeight={24}
          headerHeight={26}
          smoothScrollX
          smoothScrollY
          theme={theme}
          keybindings={{ search: true, selectAll: true }}
          fillHandle
          isDraggable={false}
        />
      </div>
      <HeaderDragHandle
        sheetId={sheet.id}
        hover={headerHover}
        onKeepAlive={cancelHide}
        onLeave={scheduleHide}
        onPressChange={(v) => {
          pressing.current = v;
          if (!v) scheduleHide();
        }}
      />
      <div className="statusbar">
        <span>
          {rowCount} rows · {sheet.columns.length} columns
        </span>
        {current && (
          <span>
            {columnLetter(curCol)}
            {current.longName ? ` · ${current.longName}` : ""} ({DESIGNATION_LABEL[current.designation] || "none"})
          </span>
        )}
        {stats && (
          <span>
            n={stats.n} · mean={formatCell(Number(stats.mean.toPrecision(6)))} · sum={formatCell(Number(stats.sum.toPrecision(6)))} · min={formatCell(stats.min)} · max={formatCell(stats.max)}
          </span>
        )}
      </div>
      {menu}
    </div>
  );
}

/** "Add to graph" menu (no rescaling of the target axes). */
function AddToGraphControls({ sheetId }: { sheetId: string }) {
  const graphs = useStore((s) => s.project.graphs);
  const [menu, openMenu] = useContextMenu();
  const selectedCols = () => (sheetSelectionRef.sheetId === sheetId ? sheetSelectionRef.cols : []);
  const addTo = (graphId: string, layerId?: string) => {
    const cols = selectedCols();
    if (!cols.length) {
      useDialogs.getState().showToast("Select one or more Y columns first");
      return;
    }
    const n = addColumnsToGraph(sheetId, cols, graphId, layerId);
    useDialogs.getState().showToast(n ? `${n} column${n > 1 ? "s" : ""} added to the graph (axes kept)` : "No Y columns in the selection");
  };
  return (
    <>
      <button
        className="btn small"
        title="Add the selected columns to a graph without changing its axes. Tip: hover a column header and drag its graph icon onto a graph."
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          openMenu(
            { clientX: r.left, clientY: r.bottom + 2 },
            graphs.length
              ? graphs.map((g) =>
                  g.layers.length > 1
                    ? { type: "submenu" as const, label: g.name, items: g.layers.map((l) => ({ label: l.name, onSelect: () => addTo(g.id, l.id) })) }
                    : { label: g.name, onSelect: () => addTo(g.id, g.layers[0]?.id) },
                )
              : [{ label: "No graphs yet", disabled: true, onSelect: () => {} }],
          );
        }}
      >
        <Icon name="chart" size={12} /> Add to graph
      </button>
      {menu}
    </>
  );
}

/**
 * Origin-style drag handle: hovering the right side of a column header shows a graph icon; pressing it
 * starts a drag of the hovered column (or the whole column selection when it includes that column).
 * In the Mac app the drag is native and can be dropped on a graph in any window; in the browser it
 * falls back to a pointer drag onto a graph in the sidebar.
 */
function HeaderDragHandle({
  sheetId,
  hover,
  onKeepAlive,
  onLeave,
  onPressChange,
}: {
  sheetId: string;
  hover: { col: number; x: number; y: number } | null;
  onKeepAlive: () => void;
  onLeave: () => void;
  onPressChange: (pressed: boolean) => void;
}) {
  const drag = useDialogs((s) => s.columnDrag);
  const dragRef = useRef<{ startX: number; startY: number; active: boolean; cols: number[] } | null>(null);
  if (!hover) return null;
  const colsFor = () => {
    const sel = sheetSelectionRef.sheetId === sheetId ? sheetSelectionRef.cols : [];
    return sel.includes(hover.col) && sel.length > 1 ? sel : [hover.col];
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    onKeepAlive();
    onPressChange(true); // stay mounted while pressed, even when the grid reports the pointer left
    const cols = colsFor();
    const label = cols.map((i) => columnLetter(i)).join(", ");
    if (isTauri()) {
      // native drag session: can be dropped on a graph in any window
      void startNativeColumnDrag({ kind: "columns", sheetId, cols, label }).finally(() => onPressChange(false));
      return;
    }
    dragRef.current = { startX: e.clientX, startY: e.clientY, active: false, cols };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    if (!d.active && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 5) return;
    d.active = true;
    const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
    const g = el?.closest<HTMLElement>("[data-graph-id]")?.dataset.graphId ?? null;
    useDialogs.getState().setColumnDrag({ sheetId, cols: d.cols, x: e.clientX, y: e.clientY, overGraphId: g });
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    const cur = useDialogs.getState().columnDrag;
    useDialogs.getState().setColumnDrag(null);
    onPressChange(false);
    if (!d?.active) return;
    const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
    const g = el?.closest<HTMLElement>("[data-graph-id]")?.dataset.graphId ?? cur?.overGraphId ?? null;
    if (g) {
      const n = addColumnsToGraph(sheetId, d.cols, g);
      useDialogs.getState().showToast(n ? `${n} column${n > 1 ? "s" : ""} added to the graph (axes kept)` : "No Y columns in the dragged selection");
    }
  };
  const label = colsFor().map((i) => columnLetter(i)).join(", ");
  return createPortal(
    <>
      <div
        className="header-drag-handle"
        style={{ left: hover.x, top: hover.y }}
        title={`Drag ${label} onto a graph to add the data (axes are kept)`}
        onPointerEnter={onKeepAlive}
        onPointerLeave={onLeave}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      >
        <Icon name="chart" size={13} />
      </div>
      {drag && drag.sheetId === sheetId && (
        <div className="drag-ghost" style={{ left: drag.x, top: drag.y }}>
          <Icon name="chart" size={13} /> Add {drag.cols.map((i) => columnLetter(i)).join(", ")} to {drag.overGraphId ? "this graph" : "a graph…"}
        </div>
      )}
    </>,
    document.body,
  );
}

function AnalysisButton({ sheetId }: { sheetId: string }) {
  const [menu, openMenu] = useContextMenu();
  const open = (op: Exclude<AnalysisOp, "math">) => useDialogs.getState().setAnalysis({ op, sheetId });
  return (
    <>
      <button
        className="btn small"
        title="Analysis operations on the selected columns"
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          openMenu({ clientX: r.left, clientY: r.bottom + 2 }, [
            { label: "Smooth…", onSelect: () => open("smooth") },
            { label: "Differentiate", onSelect: () => open("derivative") },
            { label: "Integrate", onSelect: () => open("integrate") },
            { label: "Normalize…", onSelect: () => open("normalize") },
            { label: "FFT…", onSelect: () => open("fft") },
            { type: "sep" },
            { label: "Compare groups (t-test, ANOVA, KS)…", onSelect: () => {
                const sheet = useStore.getState().project.sheets.find((x) => x.id === sheetId);
                const cols = sheetSelectionRef.sheetId === sheetId ? sheetSelectionRef.cols : [];
                useDialogs.getState().setCompare({ sheetId, colIds: cols.map((i) => sheet?.columns[i]?.id).filter((x): x is string => !!x) });
              },
            },
            { label: "Cumulative distribution (CDF)…", onSelect: () => open("cdf") },
            { type: "sep" },
            { label: "Average curves…", onSelect: () => open("average") },
            { label: "Interpolate onto X…", onSelect: () => open("interpolate") },
            { type: "sep" },
            { label: "Fill column with…", onSelect: () => open("fill") },
            { label: "Column statistics", onSelect: () => columnStatistics(sheetId, sheetSelectionRef.sheetId === sheetId ? sheetSelectionRef.cols : []) },
          ]);
        }}
      >
        <Icon name="analysis" size={13} /> Analysis
      </button>
      {menu}
    </>
  );
}

function FormulaBar({ sheet, colIndex, inputRef }: { sheet: Sheet; colIndex: number; inputRef: React.RefObject<HTMLInputElement> }) {
  const col = sheet.columns[colIndex];
  const [text, setText] = useState(col?.formula ?? "");
  useEffect(() => setText(col?.formula ?? ""), [col?.formula, colIndex, sheet.id]);
  const apply = () =>
    oneUndoStep(() => {
      const state = useStore.getState();
      state.ensureColumns(sheet.id, colIndex + 1);
      const c = useStore.getState().project.sheets.find((s) => s.id === sheet.id)!.columns[colIndex];
      state.updateColumn(sheet.id, c.id, { formula: text });
    });
  return (
    <div className="formulabar">
      <span className="colname" title="Column">
        {columnLetter(colIndex)} =
      </span>
      <input
        ref={inputRef}
        className="input mono"
        style={{ flex: 1, maxWidth: 520 }}
        placeholder="Formula, e.g. B*2, log10(A), (C-mean(C))/std(C), Time/60 — row index is i"
        title={
          "A formula fills this column row by row. Name a column by its letter (A, B) or by its name (Time, λ_max); i is the row number, n the number of rows.\n" +
          "Functions on single values: sqrt, exp, ln, log10, abs, round, sin, cos … and if(condition, a, b).\n" +
          "Functions on a whole column: mean, sum, min, max, std, median, count give one number; cumsum(A) is the running sum down the column; diff(A) is the change since the row above (the first row stays empty)."
        }
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            apply();
            (e.target as HTMLInputElement).blur();
          }
          if (e.key === "Escape") setText(col?.formula ?? "");
        }}
      />
      <button className="btn small" onClick={apply} disabled={text === (col?.formula ?? "")}>
        Apply
      </button>
      <button className="btn small primary" title={`Plot columns of this sheet: choose a kind of plot from the gallery${keyHintSuffix("plot")}`} onClick={() => useDialogs.getState().setPlotDialog({ sheetId: sheet.id })}>
        <Icon name="chart" size={13} /> Plot
      </button>
      <AnalysisButton sheetId={sheet.id} />
      <AddToGraphControls sheetId={sheet.id} />
      {col?.formulaError && (
        <span className="error" title={col.formulaError}>
          <Icon name="warning" size={12} style={{ verticalAlign: -2 }} /> {col.formulaError}
        </span>
      )}
    </div>
  );
}
