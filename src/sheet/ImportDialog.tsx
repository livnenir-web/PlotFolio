import { useEffect, useMemo, useState } from "react";
import { Dialog } from "../ui/Dialog";
import { CheckField, NumberField, Row, SelectField, TextField } from "../ui/Fields";
import { useDialogs, type ImportSource } from "../app/dialogs";
import { useStore } from "../model/store";
import { guessOptions, parseDelimited, tableToSheet, type TextImportOptions, defaultTextImportOptions, guessLayout, isMatrixHeader, toCell } from "../io/importText";
import { formatCell } from "./SheetView";

export function ImportDialog({ source }: { source: ImportSource }) {
  const close = () => useDialogs.getState().setImportSource(null);
  const [sheetName, setSheetName] = useState(source.name);
  const [wsName, setWsName] = useState(source.workbook?.sheetNames[0] ?? "");
  const [opts, setOpts] = useState<TextImportOptions>(() => (source.text ? guessOptions(source.text) : defaultTextImportOptions));

  const parsed = useMemo(() => {
    if (source.text) return parseDelimited(source.text, opts.delimiter);
    if (source.workbook) return { rows: source.workbook.table(wsName), joined: undefined };
    return { rows: [] as string[][], joined: undefined };
  }, [source, opts.delimiter, wsName]);
  const rows = parsed.rows;
  const joined = parsed.joined ?? [];

  useEffect(() => {
    if (!source.workbook) return;
    const layout = guessLayout(rows);
    setOpts((o) => ({ ...o, ...layout }));
  }, [rows, source.workbook]);

  const nCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  // rows above the data that become neither names nor units: said, so that no row goes missing unseen
  const leftOut = rows.slice(0, Math.max(0, opts.firstDataRow - 1)).filter((_, i) => i + 1 !== opts.headerRow && i + 1 !== opts.unitsRow).length;
  const matrixHeader = opts.headerRow > 0 && opts.unitsRow === 0 && isMatrixHeader(rows, opts.headerRow);
  const preview = rows.slice(0, 30);

  const doImport = () => {
    const sheet = tableToSheet(rows, opts, sheetName.trim() || source.name);
    useStore.getState().addSheetObject(sheet);
    close();
  };

  return (
    <Dialog
      title={`Import ${source.name}`}
      onClose={close}
      width={720}
      actions={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" onClick={doImport} disabled={rows.length === 0}>
            Import
          </button>
        </>
      }
    >
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 24px" }}>
        <div>
          <Row label="Sheet name">
            <TextField value={sheetName} onCommit={setSheetName} />
          </Row>
          {source.workbook && (
            <Row label="Worksheet">
              <SelectField value={wsName} options={source.workbook.sheetNames.map((n) => ({ value: n, label: n }))} onChange={setWsName} />
            </Row>
          )}
          {source.text && (
            <Row label="Delimiter">
              <SelectField
                value={opts.delimiter}
                options={[
                  { value: "auto", label: "Auto-detect" },
                  { value: ",", label: "Comma" },
                  { value: "\t", label: "Tab" },
                  { value: ";", label: "Semicolon" },
                  { value: " ", label: "Whitespace" },
                  { value: "|", label: "Pipe" },
                ]}
                onChange={(delimiter) => setOpts({ ...opts, delimiter })}
              />
            </Row>
          )}
        </div>
        <div>
          <Row label="Header row">
            <NumberField value={opts.headerRow} step={1} min={0} onCommit={(headerRow) => setOpts({ ...opts, headerRow })} style={{ width: 64 }} />
            <span className="hint">0 = none</span>
          </Row>
          <Row label="Units row">
            <NumberField value={opts.unitsRow} step={1} min={0} onCommit={(unitsRow) => setOpts({ ...opts, unitsRow })} style={{ width: 64 }} />
            <span className="hint">0 = none</span>
          </Row>
          <Row label="First data row">
            <NumberField value={opts.firstDataRow} step={1} min={1} onCommit={(firstDataRow) => setOpts({ ...opts, firstDataRow })} style={{ width: 64 }} />
          </Row>
          <Row label="">
            <CheckField label="Decimal comma (1,5)" checked={opts.decimalComma} onChange={(decimalComma) => setOpts({ ...opts, decimalComma })} />
          </Row>
        </div>
      </div>
      <div className="note" style={{ marginTop: 8 }} title="The first column becomes X, the rest Y; change that later from the menu of a column header.">
        {rows.length} {rows.length === 1 ? "row" : "rows"} × {nCols} {nCols === 1 ? "column" : "columns"}
        {opts.firstDataRow > rows.length && rows.length > 0 && <span> · No data rows: only column names</span>}
        {joined.length > 0 && (
          <span title={`The last column holds text, and ${joined.length === 1 ? "this row has" : "these rows have"} more fields than the table: the delimiter stood inside the text. The extra fields were joined back into the last column. Row ${joined.map((r) => r + 1).join(", ")}.`}>
            {" "}
            · {joined.length === 1 ? "1 row" : `${joined.length} rows`} with the delimiter inside the last column, kept whole
          </span>
        )}
        {leftOut > 0 && (
          <span title="The gray rows of the preview, above the first data row, are not imported. Set First data row lower to keep them.">
            {" "}
            · {leftOut} {leftOut === 1 ? "row" : "rows"} above the data left out
          </span>
        )}
        {matrixHeader && (
          <span title="The corner cell is empty or holds a name, the rest of this row are rising or falling numbers and the first column holds numbers too: the file looks like a matrix with its X values in this row and its Y values in the first column. The X values become the column names, and a heatmap, contour plot or 3D surface reads X from them. If the row is data after all, set Header row to 0 and First data row to this row.">
            {" "}
            · Row {opts.headerRow} holds the X values of a matrix
          </span>
        )}
      </div>
      <div style={{ maxHeight: 300, overflow: "auto", border: "1px solid var(--border)", borderRadius: 3, marginTop: 6 }}>
        <table className="preview-table">
          <thead>
            <tr>
              <th style={{ width: 36 }}>#</th>
              {Array.from({ length: nCols }, (_, i) => (
                <th key={i}>{String.fromCharCode(65 + (i % 26))}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.map((r, i) => {
              const n = i + 1;
              const cls = n === opts.headerRow ? "header" : n === opts.unitsRow ? "units" : n < opts.firstDataRow ? "skip" : "";
              return (
                <tr key={i} className={cls}>
                  <td style={{ color: "var(--text-3)" }}>{n}</td>
                  {Array.from({ length: nCols }, (_, c) => {
                    // data cells show the number they will be read as (1,5 → 1.5), so a wrong decimal mark shows
                    const raw = r[c] ?? "";
                    if (n < opts.firstDataRow) return <td key={c}>{raw}</td>;
                    const v = toCell(raw, opts.decimalComma);
                    const shown = typeof v === "number" ? formatCell(v) : raw;
                    return (
                      <td key={c} title={shown !== raw.trim() ? `Read as ${shown} from "${raw}"` : undefined}>
                        {shown}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Dialog>
  );
}
