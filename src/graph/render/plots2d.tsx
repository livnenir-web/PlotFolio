import { Children, memo, useMemo } from "react";
import type { BarOptions, Plot, Selection, TextStyle } from "../../model/types";
import type { LayerLayout } from "../layout";
import type { MatrixData } from "../matrix";
import type { AxisScale } from "../scales";
import { markerRadiusMm, valueAxisOf } from "../layout";
import { pointOfRow } from "../data";
import { errorArm } from "../paths";
import { escapeMarkup } from "../../model/markupEscape";
import { autoLevels, isolines, levelAreas, paddedMatrix } from "../contour";
import { MarkupText, measureMarkupMm } from "../textMarkup";
import { fmtMm, ptToMm } from "../units";
import { isLogScale } from "../ticks";
import { markerPath } from "./GraphSvg";
import { heatmapImage } from "./heatmapRaster";
import { density, densityAt, spreadOf } from "../violin";

const HIT = "rgba(0,0,0,0)";

function edges(vals: number[]): [number, number][] {
  const n = vals.length;
  if (n === 1) return [[vals[0] - 0.5, vals[0] + 0.5]];
  return vals.map((v, i) => {
    const lo = i === 0 ? v - (vals[1] - v) / 2 : (vals[i - 1] + v) / 2;
    const hi = i === n - 1 ? v + (v - vals[n - 2]) / 2 : (v + vals[i + 1]) / 2;
    return [lo, hi];
  });
}

/** Index of the cell (in the order of `vals`) whose edges hold a value, -1 outside; edges halfway between centers as in `edges`. */
export function cellLocator(vals: number[]): (v: number) => number {
  const order = vals.map((_, i) => i).sort((a, b) => vals[a] - vals[b]);
  const sv = order.map((i) => vals[i]);
  const n = sv.length;
  const lo = n === 1 ? sv[0] - 0.5 : sv[0] - (sv[1] - sv[0]) / 2;
  const hi = n === 1 ? sv[0] + 0.5 : sv[n - 1] + (sv[n - 1] - sv[n - 2]) / 2;
  return (v) => {
    if (!(v >= lo && v <= hi)) return -1;
    let a = 0;
    let b = n - 1;
    while (a < b) {
      const mid = (a + b + 1) >> 1;
      if ((sv[mid - 1] + sv[mid]) / 2 <= v) a = mid;
      else b = mid - 1;
    }
    return order[a];
  };
}

/** Are the coordinates evenly spaced (ascending or descending)? */
export function evenlySpaced(vals: number[]): boolean {
  if (vals.length < 3) return true;
  const d = vals[1] - vals[0];
  if (!(Math.abs(d) > 0)) return false;
  for (let i = 2; i < vals.length; i++) if (Math.abs(vals[i] - vals[i - 1] - d) > 1e-6 * Math.abs(d)) return false;
  return true;
}

/**
 * The pixels of a raster heatmap along one axis: where the picture starts and ends (mm, low to high) and the cell
 * drawn in each pixel (-1: none). Evenly spaced coordinates on a plain linear axis get one pixel per cell, mirrored
 * when the axis or the coordinates run the other way; otherwise (uneven spacing, log axis, breaks) every pixel is
 * taken back to data through the scale and gets the cell that holds it.
 */
export function rasterAxis(vals: number[], s: AxisScale, pxPerMm = 8, maxPx = 4096): { r0: number; r1: number; cell: Int32Array } | null {
  const n = vals.length;
  if (!n) return null;
  const e = edges(vals);
  const plain = s.segments.length === 1 && s.gaps.length === 0 && !isLogScale(s.segments[0].scale);
  if (plain && evenlySpaced(vals)) {
    const first = s.map(e[0][0]);
    const last = s.map(e[n - 1][1]);
    if (first === null || last === null) return null;
    const cell = new Int32Array(n);
    for (let j = 0; j < n; j++) cell[j] = first <= last ? j : n - 1 - j;
    return { r0: Math.min(first, last), r1: Math.max(first, last), cell };
  }
  const ends = e.flatMap(([a, b]) => [s.map(a), s.map(b)]).filter((r): r is number => r !== null);
  if (!ends.length) return null;
  const r0 = Math.min(...ends);
  const r1 = Math.max(...ends);
  if (!(r1 > r0)) return null;
  const w = Math.max(1, Math.min(maxPx, Math.max(n, Math.round((r1 - r0) * pxPerMm))));
  const at = cellLocator(vals);
  const cell = new Int32Array(w);
  for (let j = 0; j < w; j++) {
    const r = r0 + ((j + 0.5) / w) * (r1 - r0);
    let gap = false;
    for (const [g0, g1] of s.gaps) if (r > Math.min(g0, g1) && r < Math.max(g0, g1)) gap = true;
    cell[j] = gap ? -1 : at(s.invert(r));
  }
  return { r0, r1, cell };
}

/** RGBA of a CSS color: #rrggbb directly, anything else through a canvas. */
function rgbaOf(c: string, probe: () => CanvasRenderingContext2D | null): [number, number, number, number] {
  if (/^#[0-9a-fA-F]{6}$/.test(c)) return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16), 255];
  const ctx = probe();
  if (!ctx) return [0, 0, 0, 0];
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = c;
  ctx.fillRect(0, 0, 1, 1);
  const d = ctx.getImageData(0, 0, 1, 1).data;
  return [d[0], d[1], d[2], d[3]];
}

/** Cell rectangles for a matrix, colored by `color(z)`. Falls back to a raster image for large matrices. */
function cells(m: MatrixData, xs: AxisScale, ys: AxisScale, color: (z: number) => string, quantize?: (z: number) => number) {
  const xe = edges(m.x);
  const ye = edges(m.y);
  const total = m.x.length * m.y.length;
  if (total > 40000 && typeof document !== "undefined") {
    // raster fallback: one picture, its pixels mapped to cells along each axis (mirrored, or resampled when needed)
    const ax = rasterAxis(m.x, xs);
    const ay = rasterAxis(m.y, ys);
    if (!ax || !ay) return null;
    const W = ax.cell.length;
    const H = ay.cell.length;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d")!;
    let probeCtx: CanvasRenderingContext2D | null | undefined;
    const probe = () => {
      if (probeCtx === undefined) {
        const pc = document.createElement("canvas");
        pc.width = pc.height = 1;
        probeCtx = pc.getContext("2d", { willReadFrequently: true });
      }
      return probeCtx;
    };
    const nx = m.x.length;
    const ny = m.y.length;
    // the color of every cell, once
    const rgba = new Uint8ClampedArray(nx * ny * 4);
    const known = new Map<string, [number, number, number, number]>();
    for (let r = 0; r < ny; r++)
      for (let c = 0; c < nx; c++) {
        const z = m.z[r][c];
        if (!Number.isFinite(z)) continue;
        const col = color(quantize ? quantize(z) : z);
        let v = known.get(col);
        if (!v) known.set(col, (v = rgbaOf(col, probe)));
        rgba.set(v, (r * nx + c) * 4);
      }
    const img = ctx.createImageData(W, H);
    const out = img.data;
    for (let i = 0; i < H; i++) {
      const r = ay.cell[i];
      if (r < 0) continue;
      for (let j = 0; j < W; j++) {
        const c = ax.cell[j];
        if (c < 0) continue;
        const k = (r * nx + c) * 4;
        const o = (i * W + j) * 4;
        out[o] = rgba[k];
        out[o + 1] = rgba[k + 1];
        out[o + 2] = rgba[k + 2];
        out[o + 3] = rgba[k + 3];
      }
    }
    ctx.putImageData(img, 0, 0);
    return (
      <image
        href={canvas.toDataURL("image/png")}
        x={fmtMm(ax.r0)}
        y={fmtMm(ay.r0)}
        width={fmtMm(ax.r1 - ax.r0)}
        height={fmtMm(ay.r1 - ay.r0)}
        preserveAspectRatio="none"
        style={{ imageRendering: "pixelated" }}
      />
    );
  }
  const rects: React.ReactNode[] = [];
  for (let r = 0; r < m.y.length; r++) {
    const y0 = ys.map(ye[r][0]);
    const y1 = ys.map(ye[r][1]);
    if (y0 === null || y1 === null) continue;
    for (let c = 0; c < m.x.length; c++) {
      const z = m.z[r][c];
      if (!Number.isFinite(z)) continue;
      const x0 = xs.map(xe[c][0]);
      const x1 = xs.map(xe[c][1]);
      if (x0 === null || x1 === null) continue;
      rects.push(
        <rect
          key={`${r}-${c}`}
          x={fmtMm(Math.min(x0, x1))}
          y={fmtMm(Math.min(y0, y1))}
          width={fmtMm(Math.abs(x1 - x0) + 0.01)}
          height={fmtMm(Math.abs(y1 - y0) + 0.01)}
          fill={color(quantize ? quantize(z) : z)}
          stroke={color(quantize ? quantize(z) : z)}
          strokeWidth={0.03}
        />,
      );
    }
  }
  return <>{rects}</>;
}

/** Flat cells, memoized on the matrix, scales and mapper so a selection change does not rebuild thousands of rects. */
const CellsG = memo(function CellsG({ m, xs, ys, mapper, quantize }: { m: MatrixData; xs: AxisScale; ys: AxisScale; mapper: (z: number) => string; quantize?: (z: number) => number }) {
  return <>{cells(m, xs, ys, mapper, quantize)}</>;
});

export function HeatmapG({ ll, plot }: { ll: LayerLayout; plot: Plot }) {
  const mapper = ll.colors.get(plot.id);
  const m = ll.matrices.get(plot.id);
  if (!mapper || !m) return null;
  const xs = ll.x.scale;
  const ys = plot.yAxis === "y2" && ll.y2 ? ll.y2.scale : ll.y.scale;
  const method = plot.colormap?.interpolation ?? "none";
  if (method !== "none") {
    const img = heatmapImage(ll, plot, mapper, method);
    if (img)
      return (
        <g className="cells smooth" data-interpolation={method}>
          <image href={img.href} x={fmtMm(img.x)} y={fmtMm(img.y)} width={fmtMm(img.width)} height={fmtMm(img.height)} preserveAspectRatio="none" />
        </g>
      );
  }
  return (
    <g className="cells" shapeRendering="crispEdges">
      <CellsG m={m} xs={xs} ys={ys} mapper={mapper} />
    </g>
  );
}

export function contourLevels(ll: LayerLayout, plot: Plot): number[] {
  const m = ll.matrices.get(plot.id);
  const c = plot.contour;
  if (!m || !c) return [];
  if (c.levels && c.levels.length) return [...c.levels].sort((a, b) => a - b);
  const mapper = ll.colors.get(plot.id);
  return autoLevels(mapper?.min ?? m.zMin, mapper?.max ?? m.zMax, c.levelCount);
}

/**
 * The bands of a filled contour plot: for each level the whole area at or above it, drawn over the one below, so no
 * seams show between them. The grid is continued by half a cell to the edge the axes end at. Returns null for grids
 * drawn as cells instead (more than 40 000 values, coordinates out of order, or a place the axes cannot show).
 */
function bandAreas(m: MatrixData, xs: AxisScale, ys: AxisScale, levels: number[]): { grid: MatrixData; paths: string[] } | null {
  if (m.x.length * m.y.length > 40000) return null;
  const grid = paddedMatrix(m, (v) => xs.map(v) !== null, (v) => ys.map(v) !== null);
  if (!grid) return null;
  const px = grid.x.map((v) => xs.map(v));
  const py = grid.y.map((v) => ys.map(v));
  if (px.some((v) => v === null) || py.some((v) => v === null) || xs.gaps.length || ys.gaps.length) return null;
  const paths = [-Infinity, ...levels].map((lv) =>
    levelAreas(grid.x, grid.y, grid.z, lv)
      .map((loop) => `M${loop.map(([a, b]) => `${fmtMm(xs.map(a)!)} ${fmtMm(ys.map(b)!)}`).join("L")}Z`)
      .join(""),
  );
  return { grid, paths };
}

export function ContourG({ ll, plot }: { ll: LayerLayout; plot: Plot }) {
  const m = ll.matrices.get(plot.id);
  const mapper = ll.colors.get(plot.id);
  const c = plot.contour;
  // levels and the band quantizer are stable per (layout, plot) so the memoized cells and isolines are reused
  const levels = useMemo(() => contourLevels(ll, plot), [ll, plot]);
  const bandValue = useMemo(() => {
    const min = mapper?.min ?? 0;
    const max = mapper?.max ?? 1;
    return (z: number) => {
      let i = 0;
      while (i < levels.length && z >= levels[i]) i++;
      const lo = i === 0 ? min : levels[i - 1];
      const hi = i === levels.length ? max : levels[i];
      return (lo + hi) / 2;
    };
  }, [levels, mapper]);
  const xs = ll.x.scale;
  const ys = plot.yAxis === "y2" && ll.y2 ? ll.y2.scale : ll.y.scale;
  const filled = !!c?.filled;
  // the bands as areas whose edges are the contour lines; null: a grid too large or too irregular for that
  const bands = useMemo(() => (m && mapper && filled ? bandAreas(m, xs, ys, levels) : null), [m, mapper, filled, xs, ys, levels]);
  if (!m || !c || !mapper) return null;
  const lw = ptToMm(plot.line.widthPt);
  const lines = c.showLines
    ? levels.map((lv) => {
        const grid = bands?.grid ?? m;
        const polys = isolines(grid.x, grid.y, grid.z, lv);
        const d = polys
          .map((poly) => {
            let path = "";
            let pen = false;
            for (const [px, py] of poly) {
              const sx = xs.map(px);
              const sy = ys.map(py);
              if (sx === null || sy === null) {
                pen = false;
                continue;
              }
              path += `${pen ? "L" : "M"}${fmtMm(sx)} ${fmtMm(sy)}`;
              pen = true;
            }
            return path;
          })
          .join("");
        const color = c.lineColor ?? (c.filled ? "#000000" : mapper(lv));
        // every line of the level that is long enough to hold the label gets one, at its middle point
        const text = String(Number(lv.toPrecision(4)));
        const style = { ...ll.layer.axes.x.tickLabelStyle, sizePt: 6, color };
        const labels: { x: number; y: number }[] = [];
        if (c.showLabels) {
          const need = measureMarkupMm(text, style).width * 1.5;
          for (const poly of polys) {
            if (poly.length <= 2) continue;
            let len = 0;
            let prev: [number, number] | null = null;
            for (const [px, py] of poly) {
              const sx = xs.map(px);
              const sy = ys.map(py);
              if (sx === null || sy === null) {
                prev = null;
                continue;
              }
              if (prev) len += Math.hypot(sx - prev[0], sy - prev[1]);
              prev = [sx, sy];
            }
            if (len < need) continue;
            const at = poly[Math.floor(poly.length / 2)];
            const lx = xs.map(at[0]);
            const ly = ys.map(at[1]);
            if (lx !== null && ly !== null) labels.push({ x: lx, y: ly });
          }
        }
        return (
          <g key={lv} className="level" data-level={lv}>
            <path d={d} fill="none" stroke={color} strokeWidth={lw} strokeLinejoin="round" />
            {labels.map((q, i) => (
              <MarkupText key={i} text={text} x={q.x} y={q.y} style={style} anchor="middle" vAnchor="middle" />
            ))}
          </g>
        );
      })
    : null;
  return (
    <>
      {bands && (
        <g className="bands" stroke="none" fillRule="evenodd">
          {bands.paths.map((d, i) => (d ? <path key={i} d={d} fill={mapper(bandValue(i === 0 ? -Infinity : levels[i - 1]))} /> : null))}
        </g>
      )}
      {c.filled && !bands && (
        <g className="bands" shapeRendering="crispEdges">
          <CellsG m={m} xs={xs} ys={ys} mapper={mapper} quantize={bandValue} />
        </g>
      )}
      {lines && <g className="lines">{lines}</g>}
    </>
  );
}

/** id of the hatch pattern of a bar plot in one color (patterns live in the plot's own <defs>) */
export function barPatternId(plotId: string, color: string): string {
  return `hatch-${plotId}-${color.replace(/[^0-9a-zA-Z]/g, "")}`;
}

/** The hatch pattern: lines (or dots) in the bar color over white, 1 mm pitch. */
function BarPattern({ id, kind, color }: { id: string; kind: NonNullable<BarOptions["pattern"]>; color: string }) {
  const sw = ptToMm(0.5);
  const S = 1; // pitch in mm
  const lines: React.ReactNode[] = [];
  const line = (key: string, x1: number, y1: number, x2: number, y2: number) => <line key={key} x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeWidth={sw} />;
  if (kind === "diagonal" || kind === "crosshatch") lines.push(line("d1", 0, S, S, 0), line("d2", -S / 2, S / 2, S / 2, -S / 2), line("d3", S / 2, S * 1.5, S * 1.5, S / 2));
  if (kind === "backDiagonal" || kind === "crosshatch") lines.push(line("b1", 0, 0, S, S), line("b2", -S / 2, S / 2, S / 2, S * 1.5), line("b3", S / 2, -S / 2, S * 1.5, S / 2));
  if (kind === "horizontal") lines.push(line("h", 0, S / 2, S, S / 2));
  if (kind === "vertical") lines.push(line("v", S / 2, 0, S / 2, S));
  if (kind === "dots") lines.push(<circle key="c" cx={S / 2} cy={S / 2} r={0.18} fill={color} />);
  return (
    <pattern id={id} patternUnits="userSpaceOnUse" width={S} height={S}>
      <rect width={S} height={S} fill="#ffffff" />
      {lines}
    </pattern>
  );
}

/** Stacked bars of several series: their error bars are drawn after all the bars, or the series above would cover the upper half of each. */
export const errorBarsOnTop = (ll: LayerLayout): boolean => ll.barPlots.length > 1 && !!ll.barPlots[0]?.bar?.stacked && ll.barPlots.some((p) => p.errorBars.show);

/** `part`: only the bars (with their labels) or only the error bars, for layers that draw the error bars last (`errorBarsOnTop`). */
export function BarG({ ll, plot, interactive, clip, part }: { ll: LayerLayout; plot: Plot; interactive: boolean; clip?: string; part?: "bars" | "errors" }) {
  const d = ll.data.get(plot.id);
  const bar = plot.bar;
  if (!d || !bar) return null;
  const k = ll.barPlots.length || 1;
  const idx = Math.max(0, ll.barPlots.findIndex((p) => p.id === plot.id));
  const horizontal = ll.horizontalBars;
  const cat = horizontal ? ll.y.scale : ll.x.scale;
  const val = horizontal ? ll.x.scale : plot.yAxis === "y2" && ll.y2 ? ll.y2.scale : ll.y.scale;
  // width, stacking and direction are layer-wide: the first bar plot decides
  const shared = ll.barPlots[0]?.bar ?? bar;
  const group = shared.width;
  const stacked = shared.stacked;
  const bw = stacked ? group : group / k;
  const log = isLogScale(val.scale);
  // on a log axis bars start at the frame edge of the small values
  const base0 = val.map(log ? Math.min(val.from, val.to) : 0) ?? (horizontal ? ll.layer.frame.xMm : ll.layer.frame.yMm + ll.layer.frame.hMm);
  // a stack sits on the series drawn before it on the same value axis, category by category (sheet row)
  const below = stacked ? ll.barPlots.slice(0, idx).filter((p) => valueAxisOf(p, horizontal) === valueAxisOf(plot, horizontal)).map((p) => ll.data.get(p.id)).filter((x): x is NonNullable<typeof x> => !!x) : [];
  const rects: React.ReactNode[] = [];
  const errs: string[] = [];
  const labelNodes: React.ReactNode[] = [];
  const cap = plot.errorBars.capMm / 2;
  // color of bar i: the plot color, one palette color per category, or the color-by-column mapping
  const mapper = bar.colorMode === "column" && plot.colorBy?.colId ? ll.colors.get(plot.id) : undefined;
  const colorOf = (row: number, i: number): string => {
    if (bar.colorMode === "category") return ll.palette[row % ll.palette.length] ?? plot.color;
    if (mapper && d.colorVals) {
      const cv = d.colorVals[i];
      return Number.isFinite(cv) ? mapper(cv) : "#999999";
    }
    return plot.color;
  };
  const pattern = bar.pattern && bar.pattern !== "none" ? bar.pattern : null;
  const usedColors = new Set<string>();
  const fillOf = (c: string) => {
    usedColors.add(c);
    return pattern ? `url(#${barPatternId(plot.id, c)})` : c;
  };
  const lbl = plot.labels?.show ? plot.labels : null;
  const lblStyle: TextStyle | null = lbl ? { ...ll.layer.axes.x.tickLabelStyle, sizePt: lbl.sizePt } : null;
  const fmtLabel = (vv: number) => (Number.isFinite(vv) ? Number(vv.toFixed(lbl?.decimals ?? 2)).toString() : "");
  // value labels and error bars are drawn unclipped (see LayerG) for bars whose end lies inside the axis ranges
  const f = ll.layer.frame;
  const [vLo, vHi] = horizontal ? [f.xMm, f.xMm + f.wMm] : [f.yMm, f.yMm + f.hMm];
  const [cLo, cHi] = horizontal ? [f.yMm, f.yMm + f.hMm] : [f.xMm, f.xMm + f.wMm];
  const within = (r: number, lo: number, hi: number) => r >= lo - 1e-6 && r <= hi + 1e-6;
  for (let i = 0; i < d.y.length; i++) {
    const v = d.y[i];
    if (!Number.isFinite(v)) continue;
    // the category is the bar's sheet row (x = row + 1), also when rows above it are empty
    const c = Math.round(d.x[i]);
    const row = c - 1;
    let base = 0;
    for (const od of below) {
      const j = pointOfRow(od)[row];
      const other = j === undefined || j < 0 ? undefined : od.y[j];
      if (other !== undefined && Number.isFinite(other) && Math.sign(other) === Math.sign(v)) base += other;
    }
    const c0 = c - group / 2 + (stacked ? 0 : idx * bw);
    const a = cat.map(c0);
    const b = cat.map(c0 + bw);
    const v0 = stacked && !(log && base <= 0) ? val.map(base) : base0;
    const v1 = val.map(base + v);
    if (a === null || b === null || v0 === null || v1 === null) continue;
    const fill = fillOf(colorOf(row, i));
    if (horizontal) rects.push(<rect key={i} x={fmtMm(Math.min(v0, v1))} y={fmtMm(Math.min(a, b))} width={fmtMm(Math.abs(v1 - v0))} height={fmtMm(Math.abs(b - a))} fill={fill} />);
    else rects.push(<rect key={i} x={fmtMm(Math.min(a, b))} y={fmtMm(Math.min(v0, v1))} width={fmtMm(Math.abs(b - a))} height={fmtMm(Math.abs(v1 - v0))} fill={fill} />);
    const mid = (a + b) / 2;
    const shown = !clip || (within(v1, vLo, vHi) && within(mid, cLo, cHi));
    if (lbl && lblStyle && shown) {
      // text from a label column is data: drawn as typed, never read as markup
      const text = lbl.source === "column" ? escapeMarkup(String(d.labels?.[i] ?? "")) : lbl.source === "x" ? (ll.categories?.[row] ?? "") : fmtLabel(v);
      if (text) {
        // beyond the end of the bar (inside it for a "below"/"left" position), centered on the bar
        const inside = lbl.position === "below" || lbl.position === "left";
        const dir = (v >= 0 ? -1 : 1) * (horizontal ? -1 : 1) * (inside ? -1 : 1);
        const off = lbl.offsetMm;
        if (horizontal) labelNodes.push(<MarkupText key={i} text={text} x={v1 - dir * off} y={mid} style={lblStyle} anchor={dir < 0 ? "end" : "start"} vAnchor="middle" />);
        else labelNodes.push(<MarkupText key={i} text={text} x={mid} y={v1 + dir * off} style={lblStyle} anchor="middle" vAnchor={dir < 0 ? "baseline" : "hanging"} />);
      }
    }
    const e = plot.errorBars.show && d.yErr ? d.yErr[i] : 0;
    if (e > 0 && shown) {
      // a lower end ≤ 0 on a log axis runs to the frame edge; ends past the frame are cut there, without their cap
      const lo = val.map(base + v - e) ?? (log && base + v - e <= 0 ? base0 : null);
      const hi = val.map(base + v + e);
      if (lo !== null && hi !== null) {
        const loIn = !clip || (within(lo, vLo, vHi) && !(log && base + v - e <= 0));
        const hiIn = !clip || within(hi, vLo, vHi);
        if (loIn && hiIn) {
          if (horizontal) errs.push(`M${fmtMm(lo)} ${fmtMm(mid)}H${fmtMm(hi)}M${fmtMm(lo)} ${fmtMm(mid - cap)}V${fmtMm(mid + cap)}M${fmtMm(hi)} ${fmtMm(mid - cap)}V${fmtMm(mid + cap)}`);
          else errs.push(`M${fmtMm(mid)} ${fmtMm(lo)}V${fmtMm(hi)}M${fmtMm(mid - cap)} ${fmtMm(lo)}H${fmtMm(mid + cap)}M${fmtMm(mid - cap)} ${fmtMm(hi)}H${fmtMm(mid + cap)}`);
        } else {
          // from the end of the bar out to each end of the error bar
          const below0 = log && base + v - e <= 0;
          errs.push(errorArm(!horizontal, mid, v1, hi, cap, vLo, vHi, null));
          errs.push(errorArm(!horizontal, mid, v1, below0 ? null : lo, cap, vLo, vHi, below0 ? base0 : null));
        }
      }
    }
  }
  void interactive;
  // the legend swatch references the plot-color pattern too
  if (pattern) usedColors.add(plot.color);
  const errorBars = errs.length > 0 && (
    <g className="error-bars" stroke="#000000" strokeWidth={ptToMm(plot.errorBars.widthPt)} fill="none">
      <path d={errs.join("")} />
    </g>
  );
  if (part === "errors") return errorBars || null;
  return (
    <>
      <Clipped clip={clip}>
        {pattern && (
          <defs>
            {[...usedColors].map((c) => (
              <BarPattern key={c} id={barPatternId(plot.id, c)} kind={pattern} color={c} />
            ))}
          </defs>
        )}
        <g className="bars" fill={plot.color} stroke={bar.outline ? (bar.outlineColor ?? "#000000") : "none"} strokeWidth={bar.outline ? ptToMm(bar.outlineWidthPt ?? 0.5) : 0}>
          {rects}
        </g>
      </Clipped>
      {part !== "bars" && errorBars}
      {labelNodes.length > 0 && <g className="data-labels">{labelNodes}</g>}
    </>
  );
}

/** Wrap what must stay inside the frame in the layer's clip, when the clip is not on the group of all plots. */
function Clipped({ clip, children }: { clip?: string; children: React.ReactNode }) {
  if (!clip) return <>{children}</>;
  // no empty groups in the export
  const kids = Children.toArray(children).filter((c) => c !== "");
  return kids.length ? <g clipPath={`url(#${clip})`}>{kids}</g> : null;
}

const joins = (p: Plot) => p.visible && p.type === "box" && p.box?.style === "points" && !!p.box.joined;
/** Does this layer join the rows of its groups (paired data)? */
export const hasPairLines = (ll: LayerLayout): boolean => ll.layer.plots.filter(joins).length > 1;

/**
 * Paired data: for every sheet row a line from group to group, under the points. A line runs between neighboring
 * joined groups of one sheet; where a row has no value in one of them, its line has a gap.
 */
export function PairLinesG({ ll }: { ll: LayerLayout }) {
  const groups = ll.layer.plots.filter((p) => p.visible && p.type === "box");
  const horizontal = ll.horizontalBars;
  const cat = horizontal ? ll.y.scale : ll.x.scale;
  const at = (p: Plot) => {
    const val = horizontal ? ll.x.scale : p.yAxis === "y2" && ll.y2 ? ll.y2.scale : ll.y.scale;
    const d = ll.data.get(p.id);
    const rows = new Map<number, string>();
    const c = cat.map(groups.indexOf(p) + 1);
    if (d && c !== null)
      d.x.forEach((row, i) => {
        const v = val.map(d.y[i]);
        if (v !== null) rows.set(row, horizontal ? `${fmtMm(v)} ${fmtMm(c)}` : `${fmtMm(c)} ${fmtMm(v)}`);
      });
    return rows;
  };
  const joined = groups.filter(joins);
  return (
    <g className="pair-lines" fill="none">
      {joined.slice(1).map((b, k) => {
        const a = joined[k];
        if (a.source.sheetId !== b.source.sheetId) return null;
        const to = at(b);
        let d = "";
        for (const [row, p] of at(a)) if (to.has(row)) d += `M${p}L${to.get(row)}`;
        const fade = Math.min(ll.anim?.plotOpacity.get(a.id) ?? 1, ll.anim?.plotOpacity.get(b.id) ?? 1);
        return d ? <path key={b.id} d={d} stroke={b.box?.joinColor ?? "#8c8c8c"} strokeWidth={ptToMm(b.line.widthPt) * 0.6} opacity={fade < 1 ? fade : undefined} /> : null;
      })}
    </g>
  );
}

export function BoxG({ ll, plot }: { ll: LayerLayout; plot: Plot }) {
  const st = ll.boxes.get(plot.id);
  const box = plot.box;
  if (!st || !box) return null;
  const boxPlots = ll.layer.plots.filter((p) => p.visible && p.type === "box");
  const idx = boxPlots.findIndex((p) => p.id === plot.id) + 1;
  const horizontal = ll.horizontalBars;
  const cat = horizontal ? ll.y.scale : ll.x.scale;
  const val = horizontal ? ll.x.scale : plot.yAxis === "y2" && ll.y2 ? ll.y2.scale : ll.y.scale;
  const c = cat.map(idx);
  const half = Math.abs((cat.map(idx + box.width / 2) ?? 0) - (c ?? 0));
  const q1 = val.map(st.q1);
  const q3 = val.map(st.q3);
  const med = val.map(st.median);
  const wl = val.map(st.whiskerLo);
  const wh = val.map(st.whiskerHi);
  const mean = val.map(st.mean);
  if ([c, q1, q3, med, wl, wh].some((v) => v === null)) return null;
  const lw = ptToMm(plot.line.widthPt);
  const r = markerRadiusMm(plot);
  const P = (a: number, b: number) => (horizontal ? `${fmtMm(b)} ${fmtMm(a)}` : `${fmtMm(a)} ${fmtMm(b)}`);
  const rect = horizontal
    ? { x: Math.min(q1!, q3!), y: c! - half, width: Math.abs(q3! - q1!), height: 2 * half }
    : { x: c! - half, y: Math.min(q1!, q3!), width: 2 * half, height: Math.abs(q3! - q1!) };
  const capW = half * 0.5;
  const style = box.style ?? "box";
  if (style !== "box") {
    // violin: the smoothed distribution mirrored about the group's position; points: every value, spread sideways
    // by the density at its value, so the cloud takes the violin's shape
    const den = density(st.values);
    const pt = (o: number, i: number, rr: number) => {
      const v = val.map(o);
      if (v === null) return "";
      const cc = c! + spreadOf(i) * half * 0.9 * densityAt(den, o);
      return markerPath("circle", horizontal ? v : cc, horizontal ? cc : v, rr);
    };
    const meanMark = box.showMean && mean !== null && (
      <g className="mean" fill="none" stroke={plot.color} strokeWidth={lw}>
        <path d={markerPath("square", horizontal ? mean : c!, horizontal ? c! : mean, Math.max(r, 0.5))} />
      </g>
    );
    if (style === "points" && box.joined) {
      // in line, so each point sits at the end of its line
      return (
        <>
          <g className="data" fill={plot.color} stroke="none">
            <path d={st.values.map((o) => { const v = val.map(o); return v === null ? "" : markerPath("circle", horizontal ? v : c!, horizontal ? c! : v, Math.max(r, 0.35)); }).join("")} />
          </g>
          {meanMark}
        </>
      );
    }
    if (style === "points") {
      return (
        <>
          <g className="data" fill={plot.color} fillOpacity={0.6} stroke="none">
            <path d={st.values.map((o, i) => pt(o, i, Math.max(r, 0.35))).join("")} />
          </g>
          <g className="median" stroke={plot.color} strokeWidth={lw * 1.5} fill="none">
            <path d={`M${P(c! - half, med!)}L${P(c! + half, med!)}`} />
          </g>
          {meanMark}
        </>
      );
    }
    const edge = den.v.map((v, k) => ({ v: val.map(v), w: half * den.d[k] })).filter((e): e is { v: number; w: number } => e.v !== null);
    const outline = edge.length > 1 ? `M${edge.map((e) => P(c! + e.w, e.v)).join("L")}L${[...edge].reverse().map((e) => P(c! - e.w, e.v)).join("L")}Z` : "";
    const inner = Math.max(half * 0.12, 0.25);
    const innerRect = horizontal
      ? { x: Math.min(q1!, q3!), y: c! - inner, width: Math.abs(q3! - q1!), height: 2 * inner }
      : { x: c! - inner, y: Math.min(q1!, q3!), width: 2 * inner, height: Math.abs(q3! - q1!) };
    return (
      <>
        <g className="violin" stroke={plot.color} strokeWidth={lw} strokeLinejoin="round" fill={plot.marker.filled ? plot.color : "#ffffff"} fillOpacity={plot.marker.filled ? 0.25 : 1}>
          <path d={outline} />
        </g>
        {box.showData && (
          <g className="data" fill={plot.color} fillOpacity={0.5} stroke="none">
            <path d={st.values.map((o, i) => pt(o, i, Math.max(r * 0.8, 0.35))).join("")} />
          </g>
        )}
        <g className="box" stroke={plot.color} strokeWidth={lw} fill={plot.color}>
          <path d={`M${P(c!, wl!)}L${P(c!, wh!)}`} fill="none" />
          <rect x={fmtMm(innerRect.x)} y={fmtMm(innerRect.y)} width={fmtMm(innerRect.width)} height={fmtMm(innerRect.height)} />
          <path d={`M${P(c! - inner, med!)}L${P(c! + inner, med!)}`} fill="none" stroke="#ffffff" strokeWidth={lw * 1.5} />
        </g>
        {meanMark}
      </>
    );
  }
  return (
    <>
      <g className="whiskers" stroke={plot.color} strokeWidth={lw} fill="none">
        <path d={`M${P(c!, q1!)}L${P(c!, wl!)}M${P(c! - capW, wl!)}L${P(c! + capW, wl!)}M${P(c!, q3!)}L${P(c!, wh!)}M${P(c! - capW, wh!)}L${P(c! + capW, wh!)}`} />
      </g>
      <g className="box" stroke={plot.color} strokeWidth={lw} fill={plot.marker.filled ? plot.color : "#ffffff"} fillOpacity={plot.marker.filled ? 0.25 : 1}>
        <rect x={fmtMm(rect.x)} y={fmtMm(rect.y)} width={fmtMm(rect.width)} height={fmtMm(rect.height)} />
        <path d={`M${P(c! - half, med!)}L${P(c! + half, med!)}`} fill="none" strokeWidth={lw * 1.5} />
      </g>
      {box.showMean && mean !== null && (
        <g className="mean" fill="none" stroke={plot.color} strokeWidth={lw}>
          <path d={markerPath("square", horizontal ? mean : c!, horizontal ? c! : mean, Math.max(r, 0.5))} />
        </g>
      )}
      {box.showOutliers && st.outliers.length > 0 && (
        <g className="outliers" fill="none" stroke={plot.color} strokeWidth={ptToMm(0.5)}>
          <path d={st.outliers.map((o) => {
            const v = val.map(o);
            return v === null ? "" : markerPath("circle", horizontal ? v : c!, horizontal ? c! : v, Math.max(r, 0.5));
          }).join("")} />
        </g>
      )}
      {box.showData && (
        <g className="data" fill={plot.color} fillOpacity={0.5} stroke="none">
          <path d={st.values.map((o, i) => {
            const v = val.map(o);
            const jitter = ((i * 7919) % 100) / 100 - 0.5;
            const cc = c! + jitter * half * 1.2;
            return v === null ? "" : markerPath("circle", horizontal ? v : cc, horizontal ? cc : v, Math.max(r * 0.8, 0.35));
          }).join("")} />
        </g>
      )}
    </>
  );
}

/** id of the gradient of a layer's color scale (one color scale per layer; layer ids are unique in a figure) */
export function colorScaleGradientId(layerId: string, plotId: string): string {
  return `color-scale-${layerId}-${plotId}`.replace(/[^0-9a-zA-Z_-]/g, "");
}
const stopOffset = (t: number) => String(Number(t.toFixed(6)));

export const ColorScaleG = memo(function ColorScaleG({ ll, graphId, selected, interactive, pd }: { ll: LayerLayout; graphId: string; selected: boolean; interactive: boolean; pd: (s: Selection) => object }) {
  const cs = ll.colorScale;
  const opt = ll.layer.colorScale;
  if (!cs || !opt) return null;
  const s: Selection = { kind: "colorScale", graphId, layerId: ll.layer.id };
  // One rect filled with a gradient of hard steps: the same N bands as ever (64 for a continuous map, one per level
  // for a banded one), but a single object, so no hairlines show between bands in PNG exports and SVG viewers.
  const N = cs.mapper.discrete || 64;
  const gradId = colorScaleGradientId(ll.layer.id, cs.plotId);
  const stops: React.ReactNode[] = [];
  let prev: string | null = null;
  for (let i = 0; i < N; i++) {
    const t0 = i / N;
    const t1 = (i + 1) / N;
    const val = cs.mapper.log ? Math.pow(10, Math.log10(cs.mapper.min) + (Math.log10(cs.mapper.max) - Math.log10(cs.mapper.min)) * ((t0 + t1) / 2)) : cs.mapper.min + (cs.mapper.max - cs.mapper.min) * ((t0 + t1) / 2);
    const color = cs.mapper(val);
    // two stops at one place make the step; neighbors of one color need none
    if (color !== prev) {
      if (prev !== null) stops.push(<stop key={`e${i}`} offset={stopOffset(t0)} stopColor={prev} />);
      stops.push(<stop key={`s${i}`} offset={stopOffset(t0)} stopColor={color} />);
      prev = color;
    }
    if (i === N - 1) stops.push(<stop key="end" offset="1" stopColor={color} />);
  }
  const lw = ptToMm(ll.layer.axes.x.lineWidthPt);
  const labelW = cs.ticks.reduce((m, t) => Math.max(m, t.text.length), 0) * ptToMm(opt.style.sizePt) * 0.6;
  return (
    <g className="color-scale" transform={`translate(${fmtMm(cs.x)} ${fmtMm(cs.y)})`} style={interactive ? { cursor: "move" } : undefined} {...pd(s)}>
      <defs>
        <linearGradient id={gradId} x1="0" y1="1" x2="0" y2="0">
          {stops}
        </linearGradient>
      </defs>
      <g className="swatches" stroke="none">
        <rect x={0} y={0} width={fmtMm(cs.w)} height={fmtMm(cs.h)} fill={`url(#${gradId})`} />
      </g>
      <rect x={0} y={0} width={fmtMm(cs.w)} height={fmtMm(cs.h)} fill="none" stroke="#000000" strokeWidth={lw} />
      <g className="ticks" stroke="#000000" strokeWidth={lw}>
        {cs.ticks.map((t) => (
          <line key={t.value} x1={fmtMm(cs.w)} x2={fmtMm(cs.w + 1)} y1={fmtMm(t.r)} y2={fmtMm(t.r)} />
        ))}
      </g>
      <g className="tick-labels">
        {cs.ticks.map((t) => (
          <MarkupText key={t.value} text={t.text} x={cs.w + 1.6} y={t.r} style={opt.style} vAnchor="middle" />
        ))}
      </g>
      {opt.title && (
        <g className="title">
          <MarkupText text={opt.title} x={cs.w + 1.6 + labelW + ptToMm(opt.style.sizePt) * 1.2} y={cs.h / 2} style={opt.style} anchor="middle" rotate={90} />
        </g>
      )}
      {interactive && <rect className="hit" x={-0.5} y={-0.5} width={fmtMm(cs.w + 2.6 + labelW)} height={fmtMm(cs.h + 1)} fill={HIT} />}
      {selected && <rect x={-0.5} y={-0.5} width={fmtMm(cs.w + 2.6 + labelW)} height={fmtMm(cs.h + 1)} fill="none" stroke="#007aff" strokeWidth={0.25} strokeDasharray="1 0.6" pointerEvents="none" />}
    </g>
  );
});
