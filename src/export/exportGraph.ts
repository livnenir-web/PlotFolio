import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Graph, Project } from "../model/types";
import { useStore } from "../model/store";
import { layoutGraph, pageContent, type GraphLayout } from "../graph/layout";
import { GraphSvg } from "../graph/render/GraphSvg";
import { baseName, isTauri, saveBinaryAs, saveTextAs, shell } from "../io/platform";
import { useDialogs } from "../app/dialogs";

export interface RasterOptions {
  dpi: number;
  /** PNG only: transparent background instead of the canvas color. */
  transparent: boolean;
  jpegQuality: number;
}

/** Standalone SVG markup of a laid-out figure (or of one frame of its animation) at physical size. */
export function layoutToSvg(layout: GraphLayout, background = false): string {
  // what lies outside the canvas is for the screen only (drafts, supporting data): it is not written out
  const body = renderToStaticMarkup(createElement(GraphSvg, { layout: pageContent(layout).layout, background }));
  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n${body.replace("<svg ", '<svg version="1.1" ')}`;
}

/** Standalone SVG markup at physical size. No background (per user requirement), semantic groups. */
export function graphToSvg(project: Project, graph: Graph, background = false): string {
  return layoutToSvg(layoutGraph(project, graph), background);
}

/** Draw SVG markup onto a canvas, scaled to fill it (the vector picture is rasterized at the canvas size). */
export async function drawSvgOnCanvas(svg: string, ctx: CanvasRenderingContext2D, width: number, height: number): Promise<void> {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const img = await loadImage(url);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, 0, 0, width, height);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function rasterSize(project: Project, graph: Graph, dpi: number): { width: number; height: number } {
  const layout = layoutGraph(project, graph);
  return { width: Math.round((layout.widthMm / 25.4) * dpi), height: Math.round((layout.heightMm / 25.4) * dpi) };
}

/** The largest canvas side browsers and the app's web views draw (Chrome, Safari / WebKit): 16384 px. */
export const MAX_CANVAS_SIDE = 16384;
/** …and the largest canvas area (WebKit, 2²⁸ px). */
export const MAX_CANVAS_AREA = 268435456;

/** Can a picture of this many pixels be drawn at all? */
export function rasterFits(px: { width: number; height: number }): boolean {
  return px.width >= 1 && px.height >= 1 && px.width <= MAX_CANVAS_SIDE && px.height <= MAX_CANVAS_SIDE && px.width * px.height <= MAX_CANVAS_AREA;
}

/** The highest resolution (whole dpi) at which a figure of this size (mm) still fits on a canvas. */
export function maxRasterDpi(widthMm: number, heightMm: number): number {
  const side = Math.max(widthMm, heightMm) / 25.4;
  const byArea = Math.sqrt(MAX_CANVAS_AREA / Math.max(1e-9, (widthMm / 25.4) * (heightMm / 25.4)));
  // the pixel size is rounded (rasterSize): step to the exact limit
  const fits = (dpi: number) => rasterFits({ width: Math.round((widthMm / 25.4) * dpi), height: Math.round((heightMm / 25.4) * dpi) });
  let dpi = Math.max(1, Math.floor(Math.min(MAX_CANVAS_SIDE / Math.max(side, 1e-9), byArea)));
  while (dpi > 1 && !fits(dpi)) dpi--;
  while (fits(dpi + 1)) dpi++;
  return dpi;
}

/**
 * What to paint under a raster export, or null for nothing (transparent). A background that is not a color the
 * canvas understands (typed as "none", say) is no background: transparent in a PNG, white in a JPEG (which has no
 * transparency). `isColor` tells valid CSS colors (the browser's own check by default).
 */
export function rasterBackground(background: string | undefined, format: "png" | "jpeg", transparent: boolean, isColor: (c: string) => boolean = cssColor): string | null {
  if (format === "png" && transparent) return null;
  const bg = (background ?? "").trim();
  const none = !bg || bg === "transparent" || !isColor(bg);
  if (none) return format === "jpeg" ? "#ffffff" : null;
  return bg;
}

function cssColor(c: string): boolean {
  if (typeof CSS !== "undefined" && typeof CSS.supports === "function") return CSS.supports("color", c);
  return /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|[a-z]+$)/i.test(c) && c.toLowerCase() !== "none";
}

// ---- resolution written into the file, so other programs place it at the figure's size

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * A PNG with its resolution set: a pHYs chunk (pixels per meter) right after IHDR, replacing any there was.
 * Returns the bytes unchanged when they are not a PNG.
 */
export function pngWithDpi(png: Uint8Array, dpi: number): Uint8Array {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (png.length < 33 || sig.some((b, i) => png[i] !== b)) return png;
  const ppm = Math.round(dpi / 0.0254);
  const chunk = new Uint8Array(21);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  dv.setUint32(8, ppm);
  dv.setUint32(12, ppm);
  chunk[16] = 1; // unit: meter
  dv.setUint32(17, crc32(chunk, 4, 17));
  // walk the chunks: keep all but an old pHYs, put the new one after IHDR
  const parts: Uint8Array[] = [png.subarray(0, 8)];
  let p = 8;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  while (p + 12 <= png.length) {
    const len = view.getUint32(p);
    const type = String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7]);
    const end = p + 12 + len;
    if (end > png.length) break;
    if (type !== "pHYs") parts.push(png.subarray(p, end));
    if (type === "IHDR") parts.push(chunk);
    p = end;
  }
  if (p < png.length) parts.push(png.subarray(p));
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) {
    out.set(x, o);
    o += x.length;
  }
  return out;
}

/**
 * A JPEG with its resolution set in the JFIF header (APP0: units = dots per inch, X and Y density). A JPEG without
 * a JFIF header gets one. Returns the bytes unchanged when they are not a JPEG.
 */
export function jpegWithDpi(jpg: Uint8Array, dpi: number): Uint8Array {
  if (jpg.length < 4 || jpg[0] !== 0xff || jpg[1] !== 0xd8) return jpg;
  const d = Math.max(1, Math.min(65535, Math.round(dpi)));
  const isJfif = jpg[2] === 0xff && jpg[3] === 0xe0 && jpg.length >= 18 && String.fromCharCode(jpg[6], jpg[7], jpg[8], jpg[9]) === "JFIF" && jpg[10] === 0;
  if (isJfif) {
    const out = jpg.slice();
    out[13] = 1; // dots per inch
    out[14] = d >> 8;
    out[15] = d & 0xff;
    out[16] = d >> 8;
    out[17] = d & 0xff;
    return out;
  }
  const app0 = new Uint8Array([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, d >> 8, d & 0xff, d >> 8, d & 0xff, 0x00, 0x00]);
  const out = new Uint8Array(jpg.length + app0.length);
  out.set(jpg.subarray(0, 2), 0);
  out.set(app0, 2);
  out.set(jpg.subarray(2), 2 + app0.length);
  return out;
}

export async function graphToRaster(project: Project, graph: Graph, format: "png" | "jpeg", opts: RasterOptions): Promise<Blob> {
  const { width, height } = rasterSize(project, graph, opts.dpi);
  if (!rasterFits({ width, height })) {
    const layout = layoutGraph(project, graph);
    throw new Error(`${width} × ${height} px is more than can be drawn; use at most ${maxRasterDpi(layout.widthMm, layout.heightMm)} dpi`);
  }
  const svg = graphToSvg(project, graph, false);
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    const bg = rasterBackground(graph.canvas.background, format, opts.transparent);
    if (bg) {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, 0, 0, width, height);
    const type = format === "png" ? "image/png" : "image/jpeg";
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode image"))), type, opts.jpegQuality));
    // the canvas writes no resolution: set it, so Word or Illustrator place the picture at the figure's size
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const withDpi = format === "png" ? pngWithDpi(bytes, opts.dpi) : jpegWithDpi(bytes, opts.dpi);
    return new Blob([withDpi as BlobPart], { type });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not render SVG"));
    img.src = url;
  });
}

export function safeName(s: string): string {
  return s.replace(/[\\/:*?"<>|]+/g, "-").trim() || "graph";
}

export type ExportTarget = "svg" | "png" | "jpeg" | "clipboard-svg" | "clipboard-png";

/**
 * The Mac app writes the PNG through the native clipboard: WebKit allows a page to write an image only during the
 * click, and the rendering outlasts it (the menu bar gives no click at all). Elsewhere the page writes it, handing
 * the clipboard a promise of the image at once, which keeps the click's permission in Safari as well.
 */
async function copyPngToClipboard(png: Promise<Blob>): Promise<void> {
  if (isTauri() && shell() === "mac") {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("copy_png", new Uint8Array(await (await png).arrayBuffer()));
    return;
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

export async function exportGraphAs(graphId: string, target: ExportTarget, opts?: Partial<RasterOptions>): Promise<void> {
  const st = useStore.getState();
  const graph = st.project.graphs.find((g) => g.id === graphId);
  if (!graph) return;
  const d = st.project.defaults;
  const o: RasterOptions = { dpi: opts?.dpi ?? d.exportDpi, transparent: opts?.transparent ?? false, jpegQuality: opts?.jpegQuality ?? d.jpegQuality };
  const name = safeName(graph.name);
  const toast = useDialogs.getState().showToast;
  try {
    if (target === "svg") {
      const path = await saveTextAs(graphToSvg(st.project, graph), [{ name: "SVG", extensions: ["svg"] }], `${name}.svg`);
      if (path) toast(`Saved ${baseName(path)}`);
    } else if (target === "png" || target === "jpeg") {
      const blob = await graphToRaster(st.project, graph, target, o);
      const ext = target === "png" ? "png" : "jpg";
      const path = await saveBinaryAs(blob, [{ name: target.toUpperCase(), extensions: [ext] }], `${name}.${ext}`);
      if (path) toast(`Saved ${baseName(path)}`);
    } else if (target === "clipboard-svg") {
      await navigator.clipboard.writeText(graphToSvg(st.project, graph));
      toast("SVG copied to clipboard");
    } else if (target === "clipboard-png") {
      await copyPngToClipboard(graphToRaster(st.project, graph, "png", o));
      toast("PNG copied to clipboard");
    }
  } catch (e) {
    toast(`Export failed: ${(e as Error).message}`);
  }
}
