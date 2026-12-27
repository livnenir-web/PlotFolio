import { useDialogs } from "../app/dialogs";
import { baseName, browserPickFiles, errorText, isTauri, pickOpenFile, readBinary, stripExt } from "./platform";
import { decodeText } from "./importText";
import { readWorkbook } from "./importXlsx";

const TEXT_EXT = ["csv", "tsv", "txt", "dat", "asc"];
const XLSX_EXT = ["xlsx", "xlsm", "xls"];

export const IMPORT_FILTERS = [
  { name: "Data files", extensions: [...TEXT_EXT, ...XLSX_EXT] },
  { name: "Text", extensions: TEXT_EXT },
  { name: "Excel", extensions: XLSX_EXT },
];

function ext(name: string): string {
  return (name.split(".").pop() ?? "").toLowerCase();
}

/**
 * A file on disk (Tauri): a data file joins the import dialog's queue; a project opens exactly as File ▸ Open does
 * (asks nothing in a blank window, else a window of its own; a file open elsewhere comes to the front).
 */
export async function importPath(path: string): Promise<void> {
  const name = baseName(path);
  const e = ext(name);
  if (e === "plotproj") {
    const { guardedOpen } = await import("../app/menu");
    await guardedOpen(path);
    return;
  }
  if (XLSX_EXT.includes(e)) {
    const data = await readBinary(path);
    useDialogs.getState().setImportSource({ name: stripExt(name), workbook: readWorkbook(data) });
  } else {
    const text = decodeText(await readBinary(path));
    useDialogs.getState().setImportSource({ name: stripExt(name), text });
  }
}

/** A browser File object: a data file joins the import dialog's queue; a project replaces the open one, after asking about unsaved changes. */
export async function importFileObject(file: File): Promise<void> {
  const e = ext(file.name);
  if (e === "plotproj") {
    const { useStore } = await import("../model/store");
    const { confirmDialog } = await import("../ui/confirm");
    if (useStore.getState().dirty && !(await confirmDialog("Discard unsaved changes and open another project?"))) return;
    const { loadProjectText } = await import("./project");
    loadProjectText(await file.text());
    return;
  }
  if (XLSX_EXT.includes(e)) {
    const data = new Uint8Array(await file.arrayBuffer());
    useDialogs.getState().setImportSource({ name: stripExt(file.name), workbook: readWorkbook(data) });
  } else {
    useDialogs.getState().setImportSource({ name: stripExt(file.name), text: decodeText(new Uint8Array(await file.arrayBuffer())) });
  }
}

/** Several files at once: each comes up in the import dialog in turn (Cancel goes on to the next); one that cannot be read is reported and skipped. */
export async function importPaths(paths: string[]): Promise<void> {
  for (const p of paths) {
    try {
      await importPath(p);
    } catch (e) {
      useDialogs.getState().showToast(`Could not import “${baseName(p)}”: ${errorText(e)}`);
    }
  }
}

export async function importFileObjects(files: File[]): Promise<void> {
  for (const f of files) {
    try {
      await importFileObject(f);
    } catch (e) {
      useDialogs.getState().showToast(`Could not import “${f.name}”: ${errorText(e)}`);
    }
  }
}

/** File > Import… */
export async function importViaDialog(): Promise<void> {
  if (isTauri()) {
    const paths = await pickOpenFile(IMPORT_FILTERS, true);
    if (paths) await importPaths(paths);
  } else {
    await importFileObjects(await browserPickFiles(".csv,.tsv,.txt,.dat,.xlsx,.xls", true));
  }
}
