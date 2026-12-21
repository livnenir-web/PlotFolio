// Helpers for driving PlotFolio in an invisible browser (Playwright). Nothing here opens a window on the screen.
//
//   import { openApp, importFile, menu, shot, summary, ui, saveFigure, saveDownload, storeEval } from "../lib/app.mjs";
//   const app = await openApp();                       // WebKit, the engine of the Mac app; { engine: "chromium" } for Chrome
//   await importFile(app.page, "qa/data/out/exp_decay.csv");
//   await shot(app.page, "qa/runs/2026-12-22/import.png");
//   await app.close();                                 // prints nothing; app.errors holds every error the page raised
//
// Drive the app the way a person would (buttons, menus, keys) whenever the point is how it feels to use.
// Use the store (storeEval) to set a scene up quickly or to read exact numbers back.
// The dev build puts these on window: __store (zustand: getState(), temporal for undo), __dialogs, __importFile,
// __sheetPaste, __sheetSel, __svg(project, graph, background) → the exported SVG text, __raster(project, graph,
// "png"|"jpeg", { dpi, … }) → Blob, __animFrame, __animBlob, __canMp4, __layoutStats, __renderStats.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { ROOT, serverUrl, startServer } from "./server.mjs";

/**
 * Open PlotFolio in a fresh, isolated browser profile (own storage: nothing carries over between calls).
 * query: e.g. "?sample=ecg" or "?shell=windows" (the Windows menus and key names).
 */
export async function openApp({ engine = "webkit", width = 1440, height = 900, scale = 2, query = "", dark = false, clipboard = false } = {}) {
  const url = (await serverUrl()) ?? (await startServer());
  const browser = await (engine === "chromium" ? chromium : webkit).launch();
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    acceptDownloads: true,
    colorScheme: dark ? "dark" : "light",
    // the system clipboard can be read only in Chromium; in WebKit test copy / paste inside the app
    permissions: clipboard && engine === "chromium" ? ["clipboard-read", "clipboard-write"] : [],
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`error: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));
  await page.goto(url + query);
  await page.waitForFunction(() => !!window.__store, null, { timeout: 30000 });
  return { browser, context, page, errors, url, engine, close: () => browser.close() };
}

/** Run a function in the page with the store's state: storeEval(page, (s, arg) => s.project.graphs.length, arg). */
export function storeEval(page, fn, arg) {
  return page.evaluate(([src, a]) => new Function("s", "arg", `return (${src})(s, arg)`)(window.__store.getState(), a), [fn.toString(), arg]);
}

/** What the project holds, short enough to print: sheets with their columns, graphs with layers and plots. */
export function summary(page) {
  return page.evaluate(() => {
    const s = window.__store.getState();
    const num = (v) => typeof v === "number" && Number.isFinite(v);
    return {
      name: s.project.name,
      dirty: s.dirty,
      activeTab: s.ui.activeTab ?? null,
      selection: s.ui.selection ?? null,
      sheets: s.project.sheets.map((sh) => ({
        id: sh.id,
        name: sh.name,
        rows: Math.max(0, ...sh.columns.map((c) => c.values.length)),
        columns: sh.columns.map((c, i) => ({
          letter: String.fromCharCode(65 + (i % 26)),
          id: c.id,
          name: c.longName,
          units: c.units,
          role: c.designation,
          numbers: c.values.filter(num).length,
          text: c.values.filter((v) => typeof v === "string" && v !== "").length,
          formula: c.formula,
          formulaError: c.formulaError,
          first: c.values.slice(0, 3),
        })),
      })),
      graphs: s.project.graphs.map((g) => ({
        id: g.id,
        name: g.name,
        canvasMm: g.canvas,
        layers: g.layers.map((l) => ({
          id: l.id,
          frame: l.frame,
          x: { title: l.axes.x.title, scale: l.axes.x.scale, min: l.axes.x.min, max: l.axes.x.max },
          y: { title: l.axes.y.title, scale: l.axes.y.scale, min: l.axes.y.min, max: l.axes.y.max },
          plots: l.plots.map((p) => ({ id: p.id, type: p.type, name: p.name, hidden: p.hidden, source: p.source })),
          fits: (l.fits ?? []).map((f) => ({ id: f.id, fn: f.functionId ?? f.fn, params: f.params, errors: f.errors ?? f.stderr, stats: f.stats })),
        })),
        texts: g.texts?.length ?? 0,
        shapes: g.shapes?.length ?? 0,
      })),
    };
  });
}

/** The visible controls as an outline (roles and names): the quickest way to see what a screen or dialog offers. */
export async function ui(page, scope = "body", max = 6000) {
  const text = await (typeof scope === "string" ? page.locator(scope).first() : scope).ariaSnapshot();
  return text.length > max ? text.slice(0, max) + "\n… (cut)" : text;
}

/** The open dialog (PlotFolio's dialogs have role="dialog" and their title as name). */
export const dialog = (page, name) => (name ? page.getByRole("dialog", { name }) : page.getByRole("dialog"));

/**
 * Bring a data file in the way a user does: File ▸ Import… (or the start screen's button), the file picker, then
 * the import dialog. options.settle(dialogLocator) may change the dialog's settings before Import is pressed;
 * options.confirm: false leaves the dialog open (to look at it). Returns the new sheet's id (null if left open).
 */
export async function importFile(page, file, { confirm = true, settle, via = "menu" } = {}) {
  const before = await page.evaluate(() => window.__store.getState().project.sheets.map((s) => s.id));
  const startButton = page.getByRole("button", { name: "Import a data file" });
  const open = async () => {
    if (via === "start" && (await startButton.isVisible())) return startButton.click();
    await menu(page, "File", /^Import/, /^Data \(CSV/); // File ▸ Import ▸ Data (CSV, TSV, Excel)…
  };
  const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 10000 }), open()]);
  await chooser.setFiles(resolve(ROOT, file));
  const dlg = page.getByRole("dialog", { name: /^Import / });
  await dlg.waitFor({ timeout: 15000 });
  if (settle) await settle(dlg);
  if (!confirm) return null;
  await dlg.getByRole("button", { name: /^Import/ }).click();
  await dlg.waitFor({ state: "detached", timeout: 30000 });
  const after = await page.evaluate(() => window.__store.getState().project.sheets.map((s) => s.id));
  return after.find((id) => !before.includes(id)) ?? null;
}

/** Drop a file on the window, as from the Finder (data files open the import dialog; a .plotproj opens the project). */
export async function dropFile(page, file, selector = "body") {
  const path = resolve(ROOT, file);
  const data = readFileSync(path).toString("base64");
  const handle = await page.evaluateHandle(
    ([b64, name]) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], name));
      return dt;
    },
    [data, basename(path)],
  );
  for (const type of ["dragenter", "dragover", "drop"]) await page.dispatchEvent(selector, type, { dataTransfer: handle });
}

/**
 * Click through the menu bar drawn in the page: menu(page, "Analysis", /^Smooth/). Names may be strings or RegExps
 * (an item's text ends with its shortcut, so match the start). Menus and right-click menus are `.menu` panels whose
 * items are `.mi` elements (no ARIA roles).
 */
export async function menu(page, top, ...items) {
  await page.getByRole("navigation", { name: "Menu bar" }).getByRole("button", { name: top, exact: true }).click();
  for (const item of items) await page.locator(".menu .mi").filter({ hasText: item }).first().click();
}

/** The items of a menu, as text (disabled ones marked), then closes it: to see what a menu offers. */
export async function menuItems(page, top) {
  await page.getByRole("navigation", { name: "Menu bar" }).getByRole("button", { name: top, exact: true }).click();
  const items = await openMenuItems(page);
  await page.keyboard.press("Escape");
  return items;
}

/** The items of whichever menu is open now (a menu-bar menu or a right-click menu). */
export function openMenuItems(page) {
  return page.locator(".menu").last().evaluate((el) => [...el.children].map((c) => (c.classList.contains("msep") ? "—" : (c.classList.contains("disabled") ? "(off) " : "") + c.textContent.trim())));
}

/** Right-click at a point of the page (or on a locator) and return the menu's items; it stays open for a click. */
export async function rightClick(page, target) {
  if (typeof target.click === "function") await target.click({ button: "right" });
  else await page.mouse.click(target.x, target.y, { button: "right" });
  await page.locator(".menu").last().waitFor({ timeout: 5000 });
  return openMenuItems(page);
}

/** Run a menu command by its id (the ids are in src/app/menuModel.ts), exactly as the menu would. */
export function command(page, id) {
  return page.evaluate(async (cmd) => (await import("/src/app/menu.ts")).handleMenu(cmd), id);
}

/** A screenshot. opts.clip {x, y, width, height} or opts.selector crops it: crop to what the picture is about. */
export async function shot(page, file, { selector, clip, fullPage = false } = {}) {
  const path = resolve(ROOT, file);
  mkdirSync(dirname(path), { recursive: true });
  if (selector) await page.locator(selector).first().screenshot({ path });
  else await page.screenshot({ path, clip, fullPage });
  return path;
}

/** A picture of the figure alone (the paper), as it looks on screen. */
export const shotFigure = (page, file) => shot(page, file, { selector: ".graph-paper" });

/**
 * Write a graph to a file with the app's own export code, without the dialog: "svg", "png" or "jpeg".
 * graphId defaults to the first graph. Returns { path, bytes }.
 */
export async function saveFigure(page, file, { format = "svg", graphId, dpi = 300, background = false, transparent = false } = {}) {
  const b64 = await page.evaluate(
    async ([fmt, id, d, bg, tr]) => {
      const s = window.__store.getState();
      const g = id ? s.project.graphs.find((x) => x.id === id) : s.project.graphs[0];
      if (!g) throw new Error("no graph");
      const blob = fmt === "svg" ? new Blob([window.__svg(s.project, g, bg)]) : await window.__raster(s.project, g, fmt, { dpi: d, transparent: tr });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    },
    [format, graphId ?? null, dpi, background, transparent],
  );
  const path = resolve(ROOT, file);
  mkdirSync(dirname(path), { recursive: true });
  const buf = Buffer.from(b64, "base64");
  writeFileSync(path, buf);
  return { path, bytes: buf.length };
}

/** Do something that makes the app save a file (the browser build downloads it) and keep the file. */
export async function saveDownload(page, file, action) {
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), action()]);
  const path = resolve(ROOT, file);
  mkdirSync(dirname(path), { recursive: true });
  await download.saveAs(path);
  return { path, suggestedName: download.suggestedFilename() };
}

/** Paste text into the open sheet at the selected cell, as ⌘V would (tab-separated rows, like a copy from Excel). */
export function pasteIntoSheet(page, text) {
  return page.evaluate((t) => window.__sheetPaste.paste?.(t) ?? false, text);
}

/** Undo / redo through the same code the menu uses. */
export const undo = (page) => command(page, "undo");
export const redo = (page) => command(page, "redo");

/** Time something in the page, in ms: await timed(() => importFile(...)). */
export async function timed(fn) {
  const t = Date.now();
  const value = await fn();
  return { ms: Date.now() - t, value };
}
