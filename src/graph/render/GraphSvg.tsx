import { Children, memo, useMemo, type CSSProperties, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import type { Plot, Selection, TextItem, TextStyle } from "../../model/types";
import type { AxisGeom, GraphLayout, LayerLayout, LegendGeom } from "../layout";
import { markerRadiusMm, textItemBBox, tickLabelBox } from "../layout";
import { MarkupText } from "../textMarkup";
import { fmtMm, ptToMm } from "../units";
import { bandPath as areaPath, cutPolylineEnd, dashArray, errorArm, lineEndOf, linePath, type Pt, smoothPath, shapeSmoothing } from "../paths";
import { isLogScale } from "../ticks";
import { peakComponents } from "../../fit/peaks";
import { BarG, BoxG, PairLinesG, errorBarsOnTop, hasPairLines, ColorScaleG, ContourG, HeatmapG, barPatternId } from "./plots2d";
import type { AxisScale } from "../scales";
import { escapeMarkup } from "../../model/markupEscape";
import { Layer3DG } from "./Layer3D";
import type { LineEnd, Shape } from "../../model/types";

export interface InteractiveProps {
  selection: Selection;
  /** additional selected objects (shift+click) */
  selections?: Selection[];
  /** "layer mode" (L held): layers are highlighted and clicks inside a frame go to the layer */
  layerMode?: boolean;
  onPointerDown: (sel: Selection, e: RPointerEvent<SVGElement>) => void;
  onDoubleClick: (sel: Selection, e: RPointerEvent<SVGElement> | React.MouseEvent<SVGElement>, target?: "title" | "legendEntry" | "text", extra?: string) => void;
}

export interface GraphSvgProps {
  layout: GraphLayout;
  /** Draw the paper background. Off for SVG export. */
  background: boolean;
  interactive?: InteractiveProps;
  svgRef?: React.Ref<SVGSVGElement>;
  style?: CSSProperties;
  children?: ReactNode;
  /** css width/height; defaults to physical mm size */
  widthCss?: string;
  heightCss?: string;
}

const HIT = "rgba(0,0,0,0)";

/**
 * Marker outline builder for a shape and radius. The parts that do not depend on the point are formatted
 * once, so a 5000-point scatter costs two number conversions per marker instead of eight.
 */
export function markerPathFn(shape: Plot["marker"]["shape"], r: number): (cx: number, cy: number) => string {
  const x = fmtMm;
  switch (shape) {
    case "square": {
      const s2 = x(2 * r);
      const sm2 = x(-2 * r);
      return (cx, cy) => `M${x(cx - r)} ${x(cy - r)}h${s2}v${s2}h${sm2}z`;
    }
    case "triangle":
      return (cx, cy) => {
        const yb = x(cy + r * 0.8);
        return `M${x(cx)} ${x(cy - r * 1.15)}L${x(cx + r * 1.1)} ${yb}L${x(cx - r * 1.1)} ${yb}z`;
      };
    case "diamond":
      return (cx, cy) => {
        const xc = x(cx);
        const yc = x(cy);
        return `M${xc} ${x(cy - r * 1.25)}L${x(cx + r * 1.25)} ${yc}L${xc} ${x(cy + r * 1.25)}L${x(cx - r * 1.25)} ${yc}z`;
      };
    case "cross":
      return (cx, cy) => {
        const x0 = x(cx - r);
        const x1 = x(cx + r);
        const y0 = x(cy - r);
        const y1 = x(cy + r);
        return `M${x0} ${y0}L${x1} ${y1}M${x0} ${y1}L${x1} ${y0}`;
      };
    case "plus":
      return (cx, cy) => `M${x(cx - r * 1.2)} ${x(cy)}H${x(cx + r * 1.2)}M${x(cx)} ${x(cy - r * 1.2)}V${x(cy + r * 1.2)}`;
    default: {
      const rr = x(r);
      const arc = `a${rr} ${rr} 0 1 0 ${x(2 * r)} 0a${rr} ${rr} 0 1 0 ${x(-2 * r)} 0z`;
      return (cx, cy) => `M${x(cx - r)} ${x(cy)}${arc}`;
    }
  }
}

export function markerPath(shape: Plot["marker"]["shape"], cx: number, cy: number, r: number): string {
  return markerPathFn(shape, r)(cx, cy);
}

/** Fill and outline of a plot's symbols (hollow shapes are drawn as outlines). */
export function markerStyle(p: Plot): { fill: string; stroke: string; strokeWidth: number } {
  const m = p.marker;
  const hollow = !m.filled || m.shape === "cross" || m.shape === "plus";
  const edgeW = m.edgeWidthPt != null && m.edgeWidthPt > 0 ? ptToMm(m.edgeWidthPt) : hollow ? ptToMm(Math.max(0.5, m.sizePt / 4)) : 0;
  const edge = m.edgeColor ?? p.color;
  return {
    fill: hollow ? "none" : (m.fillColor ?? p.color),
    stroke: edgeW > 0 ? edge : "none",
    strokeWidth: edgeW,
  };
}

function isSel(sel: Selection[] | undefined, pred: (s: Selection) => boolean): boolean {
  return !!sel && sel.some(pred);
}

const NO_PROPS = {};
const EMPTY_SEL: Selection[] = [];
/** Dev-only render counters (window.__renderStats) to verify that memoization holds. */
export const renderStats = { svg: 0, layer: 0, plot: 0, axis: 0 };
type PdFn = (s: Selection) => object;
type DblFn = (s: Selection, target?: "title" | "legendEntry" | "text", extra?: string) => object;
const noPd: PdFn = () => NO_PROPS;
const noDbl: DblFn = () => NO_PROPS;

export function GraphSvg({ layout, background, interactive, svgRef, style, children, widthCss, heightCss }: GraphSvgProps) {
  renderStats.svg++;
  const { graph, widthMm: W, heightMm: H } = layout;
  const graphId = graph.id;
  const onPointerDown = interactive?.onPointerDown;
  const onDoubleClick = interactive?.onDoubleClick;
  // handler factories depend only on the (stable) callbacks, so memoized layers keep their props
  const pd = useMemo<PdFn>(() => (onPointerDown ? (s) => ({ onPointerDown: (e: RPointerEvent<SVGElement>) => onPointerDown(s, e) }) : noPd), [onPointerDown]);
  const dbl = useMemo<DblFn>(() => (onDoubleClick ? (s, target, extra) => ({ onDoubleClick: (e: React.MouseEvent<SVGElement>) => onDoubleClick(s, e, target, extra) }) : noDbl), [onDoubleClick]);
  // selections grouped per layer: a layer only re-renders when its own selection changes
  const selection = interactive?.selection;
  const selections = interactive?.selections;
  const byLayer = useMemo(() => {
    const m = new Map<string, Selection[]>();
    if (!selection) return m;
    for (const x of [selection, ...(selections ?? [])]) {
      if (!("layerId" in x)) continue;
      const arr = m.get(x.layerId);
      if (arr) arr.push(x);
      else m.set(x.layerId, [x]);
    }
    return m;
  }, [selection, selections]);
  const layerMode = !!interactive?.layerMode;
  const isInteractive = !!interactive;

  return (
    <svg
      ref={svgRef}
      xmlns="http://www.w3.org/2000/svg"
      width={widthCss ?? `${fmtMm(W)}mm`}
      height={heightCss ?? `${fmtMm(H)}mm`}
      viewBox={`0 0 ${fmtMm(W)} ${fmtMm(H)}`}
      style={style}
      fontFamily="Arial, Helvetica, sans-serif"
    >
      {background && <rect className="paper" x={0} y={0} width={W} height={H} fill={graph.canvas.background} {...pd({ kind: "canvas", graphId })} />}
      {layout.layers.map((ll, i) => (
        <LayerG key={ll.layer.id} ll={ll} index={i} graphId={graphId} sel={byLayer.get(ll.layer.id) ?? EMPTY_SEL} layerMode={layerMode} interactive={isInteractive} pd={pd} dbl={dbl} />
      ))}
      {children}
    </svg>
  );
}

interface LayerProps {
  ll: LayerLayout;
  index: number;
  graphId: string;
  /** selections that belong to this layer */
  sel: Selection[];
  layerMode: boolean;
  interactive: boolean;
  pd: PdFn;
  dbl: DblFn;
}

/**
 * One layer. Memoized: it re-renders only when its layout, its own selections or layer mode change.
 * When interactive, frame-relative content is wrapped in `data-drag` groups that GraphView translates
 * during a drag preview (no React render per pointer move); export markup has no wrappers.
 */
const LayerG = memo(function LayerG({ ll, index, graphId, sel, layerMode, interactive, pd, dbl }: LayerProps) {
  renderStats.layer++;
  const { layer } = ll;
  const f = layer.frame;
  const layerId = layer.id;
  const clipId = `clip-${layer.id}`;
  const layerSel = { kind: "layer", graphId, layerId } as const;
  const layerSelected = isSel(sel, (x) => x.kind === "layer");
  const axisSelected = (which: string) => isSel(sel, (x) => x.kind === "axis" && x.axis === which);
  // symbols, error bars and data labels of points inside the axis ranges are drawn whole, also where they reach
  // past the frame: then the clip moves from the group of all plots into each plot, around its lines and fills
  const front = !ll.is3d && layer.plots.some((p) => hasFrontMarks(ll, p));
  const frameContent = (
    <>
      {interactive && (
        <rect
          className="hit layer-hit"
          x={f.xMm}
          y={f.yMm}
          width={f.wMm}
          height={f.hMm}
          fill={HIT}
          style={{ cursor: "move" }}
          {...pd(layerSel)}
          {...dbl(layerSel)}
        />
      )}
      {ll.is3d ? (
        <Layer3DG ll={ll} graphId={graphId} sel={sel} interactive={interactive} pd={pd} dbl={dbl} />
      ) : (
        <>
          {[ll.x, ll.y, ll.y2].map((ag) => (ag ? <GridG key={ag.which} ll={ll} ag={ag} /> : null))}
          <g className="plots" clipPath={front ? undefined : `url(#${clipId})`}>
            {hasPairLines(ll) && <Clipped clip={front ? clipId : undefined}><PairLinesG ll={ll} /></Clipped>}
            {layer.plots.map((p) => (
              <PlotG key={p.id} ll={ll} plot={p} graphId={graphId} selected={isSel(sel, (x) => x.kind === "plot" && x.plotId === p.id)} interactive={interactive} pd={pd} dbl={dbl} clip={front ? clipId : undefined} />
            ))}
            {errorBarsOnTop(ll) &&
              ll.barPlots.map((p) => (
                <g key={`e-${p.id}`} className="plot-errors" data-plot-id={p.id} opacity={ll.anim?.plotOpacity.get(p.id)} pointerEvents="none">
                  <BarG ll={ll} plot={p} interactive={false} part="errors" />
                </g>
              ))}
          </g>
          {[ll.x, ll.y, ll.y2].map((ag) => (ag ? <AxisG key={ag.which} ll={ll} ag={ag} graphId={graphId} selected={axisSelected(ag.which)} interactive={interactive} pd={pd} dbl={dbl} /> : null))}
        </>
      )}
      {ll.anim && (ll.anim.cursorXMm !== null || ll.anim.markers.length > 0 || ll.anim.readout.length > 0) && <AnimOverlayG ll={ll} />}
      {ll.colorScale && (
        <DragGroup id={interactive ? `colorScale:${layerId}` : null}>
          <ColorScaleG ll={ll} graphId={graphId} selected={isSel(sel, (x) => x.kind === "colorScale")} interactive={interactive} pd={pd} />
        </DragGroup>
      )}
      {interactive && layerSelected && (
        <rect className="ui-selection" x={f.xMm} y={f.yMm} width={f.wMm} height={f.hMm} fill="none" stroke="#007aff" strokeWidth={0.3} strokeDasharray="1.2 0.8" pointerEvents="none" />
      )}
      {layer.legend.visible && ll.legend.entries.length > 0 && (
        <DragGroup id={interactive ? `legend:${layerId}` : null}>
          <LegendG ll={ll} lg={ll.legend} graphId={graphId} selected={isSel(sel, (x) => x.kind === "legend")} interactive={interactive} pd={pd} dbl={dbl} />
        </DragGroup>
      )}
    </>
  );
  return (
    <g id={`layer-${index + 1}`} className="layer" data-layer-id={layer.id}>
      <defs>
        <clipPath id={clipId}>
          <rect x={f.xMm - 0.01} y={f.yMm - 0.01} width={f.wMm + 0.02} height={f.hMm + 0.02} />
        </clipPath>
      </defs>
      {(layer.shapes ?? []).some((s) => s.behindData) && (
        <g className="shapes shapes-back">
          {layer.shapes!.filter((s) => s.behindData).map((sh) => (
            <ShapeG key={sh.id} shape={sh} mm={ll.shapeMm.get(sh.id)} pointsMm={ll.shapePointsMm.get(sh.id)} graphId={graphId} layerId={layerId} selected={isSel(sel, (x) => x.kind === "shape" && x.shapeId === sh.id)} interactive={interactive} pd={pd} dbl={dbl} />
          ))}
        </g>
      )}
      {interactive ? <g data-drag={`frame:${layerId}`}>{frameContent}</g> : frameContent}
      {(layer.shapes ?? []).some((s) => !s.behindData) && (
        <g className="shapes">
          {layer.shapes!.filter((s) => !s.behindData).map((sh) => (
            <ShapeG key={sh.id} shape={sh} mm={ll.shapeMm.get(sh.id)} pointsMm={ll.shapePointsMm.get(sh.id)} graphId={graphId} layerId={layerId} selected={isSel(sel, (x) => x.kind === "shape" && x.shapeId === sh.id)} interactive={interactive} pd={pd} dbl={dbl} />
          ))}
        </g>
      )}
      {layer.texts.length > 0 && (
        <g className="texts">
          {layer.texts.map((t) => (
            <TextG key={t.id} t={t} pos={ll.textMm.get(t.id)} graphId={graphId} layerId={layerId} selected={isSel(sel, (x) => x.kind === "text" && x.textId === t.id)} interactive={interactive} pd={pd} dbl={dbl} />
          ))}
        </g>
      )}
      {layerMode && (
        <g className="ui-layer-mode" data-drag={`frame:${layerId}`} style={{ cursor: "move" }} {...pd(layerSel)}>
          <rect x={f.xMm} y={f.yMm} width={f.wMm} height={f.hMm} fill="rgba(255,149,0,0.14)" stroke="#ff9500" strokeWidth={0.4} />
          <rect x={f.xMm} y={f.yMm - 3.2} width={Math.max(10, layer.name.length * 1.6 + 2)} height={3.2} fill="#ff9500" />
          <text x={f.xMm + 1} y={f.yMm - 0.9} fontSize={2.2} fill="#ffffff" fontFamily="Arial, Helvetica, sans-serif" style={{ userSelect: "none" }}>
            {layer.name}
          </text>
        </g>
      )}
    </g>
  );
});

/** Wrapper that only exists in interactive renders, so drag previews can translate it. */
function DragGroup({ id, children }: { id: string | null; children: ReactNode }) {
  return id ? <g data-drag={id}>{children}</g> : <>{children}</>;
}

const TextG = memo(function TextG({ t, pos: posIn, graphId, layerId, selected, interactive, pd, dbl }: { t: TextItem; pos: { x: number; y: number } | undefined; graphId: string; layerId: string; selected: boolean; interactive: boolean; pd: PdFn; dbl: DblFn }) {
  const s: Selection = { kind: "text", graphId, layerId, textId: t.id };
  const pos = posIn ?? { x: t.xMm, y: t.yMm };
  const tb = selected ? textItemBBox({ ...t, xMm: pos.x, yMm: pos.y }) : null;
  return (
    <g className="text-item" data-text-id={t.id} {...pd(s)} {...dbl(s, "text")} style={interactive ? { cursor: "move" } : undefined}>
      <MarkupText text={t.text} x={pos.x} y={pos.y} style={t.style} anchor={t.anchor} rotate={t.rotation} />
      {tb && (
        <rect x={fmtMm(tb.x0 - 0.5)} y={fmtMm(tb.y0 - 0.3)} width={fmtMm(tb.x1 - tb.x0 + 1)} height={fmtMm(tb.y1 - tb.y0 + 0.6)} fill="none" stroke="#007aff" strokeWidth={0.25} strokeDasharray="1 0.6" pointerEvents="none" />
      )}
    </g>
  );
});

/** Arrow head as a filled triangle at (x, y) pointing along (dx, dy). */
function headPath(x: number, y: number, dx: number, dy: number, size: number): string {
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const bx = x - ux * size;
  const by = y - uy * size;
  const w = size * 0.4;
  return `M${fmtMm(x)} ${fmtMm(y)}L${fmtMm(bx - uy * w)} ${fmtMm(by + ux * w)}L${fmtMm(bx + uy * w)} ${fmtMm(by - ux * w)}Z`;
}

/** How far the line stops short of its end point so that the shape there stays crisp (an arrow's tip). */
const lineEndInset = (kind: LineEnd | null, size: number) => (kind === "arrow" ? size * 0.8 : 0);

/**
 * The shape at an end of a line: at (x, y), for a line arriving along (dx, dy). An arrow head has its tip on the
 * point; symbols are centered on it and as wide as the arrow head; a bar crosses the line there.
 */
function LineEndMark({ kind, x, y, dx, dy, size, color, lw }: { kind: LineEnd | null; x: number; y: number; dx: number; dy: number; size: number; color: string; lw: number }) {
  if (!kind) return null;
  if (kind === "arrow") return <path d={headPath(x, y, dx, dy, size)} fill={color} stroke="none" />;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const h = size * 0.4;
  if (kind === "circle") return <circle cx={fmtMm(x)} cy={fmtMm(y)} r={fmtMm(h)} fill={color} stroke="none" />;
  if (kind === "bar") return <line x1={fmtMm(x - uy * h)} y1={fmtMm(y + ux * h)} x2={fmtMm(x + uy * h)} y2={fmtMm(y - ux * h)} stroke={color} strokeWidth={lw} strokeLinecap="butt" />;
  // corners along (a) and across (b) the line: a square has its sides along it, a diamond its points
  const corner = (a: number, b: number) => `${fmtMm(x + ux * a - uy * b)} ${fmtMm(y + uy * a + ux * b)}`;
  const d = kind === "square" ? `M${corner(-h, -h)}L${corner(h, -h)}L${corner(h, h)}L${corner(-h, h)}Z` : `M${corner(-h * 1.3, 0)}L${corner(0, -h * 1.3)}L${corner(h * 1.3, 0)}L${corner(0, h * 1.3)}Z`;
  return <path d={d} fill={color} stroke="none" />;
}

const isCdf = (p: Plot) => p.type === "histogram" && p.histogram?.display === "cdf";
/** The fill opacity of a histogram's bars when they are see-through; undefined (no attribute) for opaque bars and other plots. */
const histFillOpacity = (p: Plot): number | undefined => (p.type === "histogram" && p.histogram?.fillOpacity != null && p.histogram.fillOpacity < 1 ? p.histogram.fillOpacity : undefined);

const BRACKET_LABEL: TextStyle = { font: "Arial", sizePt: 8, bold: false, italic: false, color: "#000000" };

/**
 * A significance bracket from (x1, y1) to (x2, y2) in mm: the path with its two end ticks, and where the label
 * goes. The ticks point down the page for a level bracket (left for an upright one), the label sits opposite.
 */
export function bracketGeometry(sh: Pick<Shape, "x1" | "y1" | "x2" | "y2" | "headSizeMm">, labelSizePt: number) {
  const dx = sh.x2 - sh.x1;
  const dy = sh.y2 - sh.y1;
  const len = Math.hypot(dx, dy) || 1;
  let nx = -dy / len;
  let ny = dx / len;
  if (ny < -1e-9 || (Math.abs(ny) <= 1e-9 && nx > 0)) {
    nx = -nx;
    ny = -ny;
  }
  const t = sh.headSizeMm;
  const d = `M${fmtMm(sh.x1 + nx * t)} ${fmtMm(sh.y1 + ny * t)}L${fmtMm(sh.x1)} ${fmtMm(sh.y1)}L${fmtMm(sh.x2)} ${fmtMm(sh.y2)}L${fmtMm(sh.x2 + nx * t)} ${fmtMm(sh.y2 + ny * t)}`;
  // text runs along the bracket, kept upright
  let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (angle > 90) angle -= 180;
  if (angle <= -90) angle += 180;
  const gap = 0.5 + ptToMm(labelSizePt) * 0.12;
  // the label's baseline sits `gap` off the line on the far side from the ticks; turned text hangs below its anchor
  const flip = Math.abs(angle) > 1e-6 && nx < 0 === angle > 0;
  const off = flip ? gap + ptToMm(labelSizePt) * 0.72 : gap;
  return { d, labelX: (sh.x1 + sh.x2) / 2 - nx * off, labelY: (sh.y1 + sh.y2) / 2 - ny * off, angle };
}

export function shapeGeometry(sh: Shape) {
  const x = Math.min(sh.x1, sh.x2);
  const y = Math.min(sh.y1, sh.y2);
  return { x, y, w: Math.abs(sh.x2 - sh.x1), h: Math.abs(sh.y2 - sh.y1) };
}

const ShapeG = memo(function ShapeG({ shape, mm, pointsMm, graphId, layerId, selected, interactive, pd, dbl }: { shape: Shape; mm: { x1: number; y1: number; x2: number; y2: number } | undefined; pointsMm?: { x: number; y: number }[]; graphId: string; layerId: string; selected: boolean; interactive: boolean; pd: PdFn; dbl: DblFn }) {
  const sh: Shape = mm ? { ...shape, ...mm } : shape;
  const s: Selection = { kind: "shape", graphId, layerId, shapeId: sh.id };
  const lw = ptToMm(sh.strokeWidthPt);
  const dasharray = dashArray({ style: sh.dash, dashPt: sh.dashPt }, lw);
  const common = { className: `shape shape-${sh.kind}`, "data-shape-id": sh.id, ...pd(s), ...dbl(s), style: interactive ? { cursor: "move" as const } : undefined };
  if (sh.kind === "line" || sh.kind === "arrow") {
    const dx = sh.x2 - sh.x1;
    const dy = sh.y2 - sh.y1;
    const len = Math.hypot(dx, dy) || 1;
    // shorten the line under arrow heads so the tip is crisp
    const start = lineEndOf(sh, "start");
    const end = lineEndOf(sh, "end");
    const t0 = lineEndInset(start, sh.headSizeMm) / len;
    const t1 = lineEndInset(end, sh.headSizeMm) / len;
    const ax = sh.x1 + dx * t0;
    const ay = sh.y1 + dy * t0;
    const bx = sh.x2 - dx * t1;
    const by = sh.y2 - dy * t1;
    return (
      <g {...common}>
        <line x1={fmtMm(ax)} y1={fmtMm(ay)} x2={fmtMm(bx)} y2={fmtMm(by)} stroke={sh.stroke} strokeWidth={lw} strokeDasharray={dasharray} strokeLinecap="round" />
        <LineEndMark kind={end} x={sh.x2} y={sh.y2} dx={dx} dy={dy} size={sh.headSizeMm} color={sh.stroke} lw={lw} />
        <LineEndMark kind={start} x={sh.x1} y={sh.y1} dx={-dx} dy={-dy} size={sh.headSizeMm} color={sh.stroke} lw={lw} />
        {sh.span && sh.label && (
          // a reference line's label: above its right end, or right of its top end (reading upward), inside the frame
          <MarkupText
            text={sh.label}
            x={Number(fmtMm(sh.span === "h" ? Math.max(sh.x1, sh.x2) - 0.8 : sh.x1 + 0.8 + ptToMm((sh.labelStyle ?? BRACKET_LABEL).sizePt) * 0.75))}
            y={Number(fmtMm(sh.span === "h" ? sh.y1 - 0.8 : Math.min(sh.y1, sh.y2) + 0.8))}
            style={sh.labelStyle ?? BRACKET_LABEL}
            anchor="end"
            rotate={sh.span === "v" ? -90 : undefined}
          />
        )}
        {interactive && <line className="hit" x1={fmtMm(sh.x1)} y1={fmtMm(sh.y1)} x2={fmtMm(sh.x2)} y2={fmtMm(sh.y2)} stroke={HIT} strokeWidth={Math.max(lw + 1.5, 2)} />}
        {selected && <line x1={fmtMm(sh.x1)} y1={fmtMm(sh.y1)} x2={fmtMm(sh.x2)} y2={fmtMm(sh.y2)} stroke="#007aff" strokeOpacity={0.4} strokeWidth={lw + 0.8} pointerEvents="none" />}
      </g>
    );
  }
  if (sh.kind === "bracket") {
    const ls = sh.labelStyle ?? BRACKET_LABEL;
    const b = bracketGeometry(sh, ls.sizePt);
    return (
      <g {...common}>
        <path d={b.d} fill="none" stroke={sh.stroke} strokeWidth={lw} strokeDasharray={dasharray} strokeLinejoin="miter" />
        {sh.label && <MarkupText text={sh.label} x={Number(fmtMm(b.labelX))} y={Number(fmtMm(b.labelY))} style={ls} anchor="middle" rotate={Math.abs(b.angle) > 1e-6 ? Number(b.angle.toFixed(2)) : undefined} />}
        {interactive && <path className="hit" d={b.d} fill="none" stroke={HIT} strokeWidth={Math.max(lw + 1.5, 2)} />}
        {interactive && sh.label && <circle className="hit" cx={fmtMm(b.labelX)} cy={fmtMm(b.labelY - ptToMm(ls.sizePt) * 0.3)} r={fmtMm(Math.max(1.5, ptToMm(ls.sizePt) * 0.6))} fill={HIT} />}
        {selected && <path d={b.d} fill="none" stroke="#007aff" strokeOpacity={0.4} strokeWidth={lw + 0.8} pointerEvents="none" />}
      </g>
    );
  }
  const g = shapeGeometry(sh);
  if (sh.kind === "polyline" || sh.kind === "polygon" || sh.kind === "freehand") {
    const pts = (pointsMm ?? sh.points ?? []).map((p): [number, number] => [p.x, p.y]);
    if (pts.length < 2) return null;
    const closed = sh.kind === "polygon";
    const d = smoothPath(pts, shapeSmoothing(sh), closed);
    const fillable = closed && sh.fill;
    // open paths can carry a shape at each end: it points along the last stretch of the path (one head size long, so
    // the wobble at the end of a pen stroke does not turn it), and the path stops short under an arrow head
    const start = closed ? null : lineEndOf(sh, "start");
    const end = closed ? null : lineEndOf(sh, "end");
    const size = sh.headSizeMm;
    let drawn = pts;
    let endDir: [number, number] = [0, 0];
    let startDir: [number, number] = [0, 0];
    if (end) {
      const cut = cutPolylineEnd(drawn, lineEndInset(end, size) || size);
      const q = cut[cut.length - 1];
      endDir = [pts[pts.length - 1][0] - q[0], pts[pts.length - 1][1] - q[1]];
      if (end === "arrow") drawn = cut;
    }
    if (start) {
      const rev = [...drawn].reverse();
      const cut = cutPolylineEnd(rev, lineEndInset(start, size) || size);
      const q = cut[cut.length - 1];
      startDir = [pts[0][0] - q[0], pts[0][1] - q[1]];
      if (start === "arrow") drawn = cut.reverse();
    }
    const dDrawn = drawn === pts ? d : smoothPath(drawn, shapeSmoothing(sh), closed);
    return (
      <g {...common}>
        <path d={dDrawn} fill={fillable ? sh.fill! : "none"} fillOpacity={fillable ? sh.fillOpacity : undefined} stroke={sh.stroke} strokeWidth={lw} strokeDasharray={dasharray} strokeLinejoin="round" strokeLinecap="round" />
        <LineEndMark kind={end} x={pts[pts.length - 1][0]} y={pts[pts.length - 1][1]} dx={endDir[0]} dy={endDir[1]} size={size} color={sh.stroke} lw={lw} />
        <LineEndMark kind={start} x={pts[0][0]} y={pts[0][1]} dx={startDir[0]} dy={startDir[1]} size={size} color={sh.stroke} lw={lw} />
        {interactive && <path className="hit" d={d} fill={fillable || selected ? HIT : "none"} stroke={HIT} strokeWidth={Math.max(lw + 1.5, 2)} style={{ pointerEvents: fillable || selected ? "all" : "stroke" }} />}
        {selected && <path d={d} fill="none" stroke="#007aff" strokeOpacity={0.4} strokeWidth={lw + 0.8} pointerEvents="none" />}
      </g>
    );
  }
  if (sh.kind === "image") {
    return (
      <g {...common} data-name={sh.name}>
        {sh.href && !sh.crop && <image href={sh.href} x={fmtMm(g.x)} y={fmtMm(g.y)} width={fmtMm(g.w)} height={fmtMm(g.h)} preserveAspectRatio="none" opacity={sh.opacity !== undefined && sh.opacity < 1 ? sh.opacity : undefined} />}
        {sh.href && sh.crop && (
          // a nested viewport whose viewBox is the cropped region of the full picture
          <svg x={fmtMm(g.x)} y={fmtMm(g.y)} width={fmtMm(g.w)} height={fmtMm(g.h)} viewBox={`${(sh.crop.x * (sh.naturalW ?? 1000)).toFixed(2)} ${(sh.crop.y * (sh.naturalH ?? 1000)).toFixed(2)} ${(sh.crop.w * (sh.naturalW ?? 1000)).toFixed(2)} ${(sh.crop.h * (sh.naturalH ?? 1000)).toFixed(2)}`} preserveAspectRatio="none" opacity={sh.opacity !== undefined && sh.opacity < 1 ? sh.opacity : undefined}>
            <image href={sh.href} x={0} y={0} width={sh.naturalW ?? 1000} height={sh.naturalH ?? 1000} preserveAspectRatio="none" />
          </svg>
        )}
        {!sh.href && <rect x={fmtMm(g.x)} y={fmtMm(g.y)} width={fmtMm(g.w)} height={fmtMm(g.h)} fill="#eeeeee" stroke="#999999" strokeWidth={0.2} strokeDasharray="1 0.6" />}
        {sh.strokeWidthPt > 0 && <rect x={fmtMm(g.x)} y={fmtMm(g.y)} width={fmtMm(g.w)} height={fmtMm(g.h)} fill="none" stroke={sh.stroke} strokeWidth={lw} strokeDasharray={dasharray} />}
        {interactive && <rect className="hit" x={fmtMm(g.x)} y={fmtMm(g.y)} width={fmtMm(g.w)} height={fmtMm(g.h)} fill={HIT} stroke="none" />}
        {selected && <rect x={fmtMm(g.x)} y={fmtMm(g.y)} width={fmtMm(g.w)} height={fmtMm(g.h)} fill="none" stroke="#007aff" strokeWidth={0.25} strokeDasharray="1 0.6" pointerEvents="none" />}
      </g>
    );
  }
  const fill = sh.fill ?? "none";
  return (
    <g {...common}>
      {sh.kind === "rect" ? (
        <rect x={fmtMm(g.x)} y={fmtMm(g.y)} width={fmtMm(g.w)} height={fmtMm(g.h)} rx={sh.cornerRadiusMm ? fmtMm(Math.min(sh.cornerRadiusMm, g.w / 2, g.h / 2)) : undefined} fill={fill} fillOpacity={sh.fill ? sh.fillOpacity : undefined} stroke={sh.stroke} strokeWidth={lw} strokeDasharray={dasharray} />
      ) : (
        <ellipse cx={fmtMm(g.x + g.w / 2)} cy={fmtMm(g.y + g.h / 2)} rx={fmtMm(g.w / 2)} ry={fmtMm(g.h / 2)} fill={fill} fillOpacity={sh.fill ? sh.fillOpacity : undefined} stroke={sh.stroke} strokeWidth={lw} strokeDasharray={dasharray} />
      )}
      {interactive && (
        // unfilled shapes are grabbed by their outline; once selected, the interior can be dragged too
        <rect className="hit" x={fmtMm(g.x - 0.5)} y={fmtMm(g.y - 0.5)} width={fmtMm(g.w + 1)} height={fmtMm(g.h + 1)} fill={sh.fill || selected ? HIT : "none"} stroke={HIT} strokeWidth={2} style={{ pointerEvents: sh.fill || selected ? "all" : "stroke" }} />
      )}
      {selected && <rect x={fmtMm(g.x)} y={fmtMm(g.y)} width={fmtMm(g.w)} height={fmtMm(g.h)} fill="none" stroke="#007aff" strokeWidth={0.25} strokeDasharray="1 0.6" pointerEvents="none" />}
    </g>
  );
});

function GridG({ ll, ag }: { ll: LayerLayout; ag: AxisGeom }) {
  if (!ag.axis.grid) return null;
  const f = ll.layer.frame;
  const w = ptToMm(0.25);
  return (
    <g className={`grid grid-${ag.which}`} stroke="#cccccc" strokeWidth={w} fill="none">
      {ag.scale.major.map((v) => {
        const r = ag.scale.map(v);
        if (r === null) return null;
        return ag.which === "x" ? <line key={v} x1={r} x2={r} y1={f.yMm} y2={f.yMm + f.hMm} /> : <line key={v} y1={r} y2={r} x1={f.xMm} x2={f.xMm + f.wMm} />;
      })}
    </g>
  );
}

/** Does a plot draw marks per point (symbols, error bars, data labels) that stay whole at the frame edge? */
function hasFrontMarks(ll: LayerLayout, p: Plot): boolean {
  if (!p.visible) return false;
  const d = ll.data.get(p.id);
  const errs = p.errorBars.show && !!d && (!!d.yErr || !!d.xErr) && (p.type === "bar" || p.errorBars.style !== "band");
  if (p.type === "bar") return !!p.labels?.show || errs;
  if (["heatmap", "contour", "box", "histogram", "surface3d", "scatter3d"].includes(p.type)) return false;
  return (p.showMarkers && p.marker.shape !== "none") || !!p.labels?.show || errs;
}

/** Where values ≤ 0 go on a log axis: the frame edge of the small values. Null on other axes. */
export function logFloor(s: AxisScale): number | null {
  return isLogScale(s.scale) ? s.map(Math.min(s.from, s.to)) : null;
}

/** Position of a value, with values ≤ 0 on a log axis put at the frame edge of the small values (bands, lower error ends). */
function mapOrFloor(s: AxisScale, v: number): number | null {
  const r = s.map(v);
  return r === null && v <= 0 ? logFloor(s) : r;
}

/** Wrap what must stay inside the frame in the layer's clip, when the clip is not on the group of all plots. */
function Clipped({ clip, children }: { clip?: string; children: ReactNode }) {
  if (!clip) return <>{children}</>;
  // no empty groups in the export
  const kids = Children.toArray(children).filter((c) => c !== "");
  return kids.length ? <g clipPath={`url(#${clip})`}>{kids}</g> : null;
}

const PlotG = memo(function PlotG({ ll, plot, graphId, selected, interactive, pd, dbl, clip }: { ll: LayerLayout; plot: Plot; graphId: string; selected: boolean; interactive: boolean; pd: PdFn; dbl: DblFn; clip?: string }) {
  renderStats.plot++;
  if (!plot.visible) return null;
  const s: Selection = { kind: "plot", graphId, layerId: ll.layer.id, plotId: plot.id };
  const xs = ll.x.scale;
  const ys = plot.yAxis === "y2" && ll.y2 ? ll.y2.scale : ll.y.scale;
  const color = plot.color;
  // animation frames only (ll.anim is absent otherwise, and these stay undefined): fade-in, partial ends, fading tail
  const an = ll.anim;
  const part = an?.partial.get(plot.id);
  const tailMask = an?.tailMask.get(plot.id);
  const fadeOrder = !!an?.fadeByOrder.has(plot.id);
  const common = { className: "plot", "data-name": plot.name, "data-plot-id": plot.id, opacity: an?.plotOpacity.get(plot.id), mask: tailMask ? `url(#anim-mask-${plot.id})` : undefined, ...pd(s), ...dbl(s) };

  if (plot.type === "heatmap" || plot.type === "contour" || plot.type === "bar" || plot.type === "box") {
    const f = ll.layer.frame;
    return (
      <g {...common}>
        {plot.type === "heatmap" && <Clipped clip={clip}><HeatmapG ll={ll} plot={plot} /></Clipped>}
        {plot.type === "contour" && <Clipped clip={clip}><ContourG ll={ll} plot={plot} /></Clipped>}
        {plot.type === "bar" && <BarG ll={ll} plot={plot} interactive={interactive} clip={clip} part={errorBarsOnTop(ll) ? "bars" : undefined} />}
        {plot.type === "box" && <Clipped clip={clip}><BoxG ll={ll} plot={plot} /></Clipped>}
        {interactive && (plot.type === "heatmap" || plot.type === "contour") && <rect className="hit" x={f.xMm} y={f.yMm} width={f.wMm} height={f.hMm} fill={HIT} />}
        {selected && <HaloRect ll={ll} />}
      </g>
    );
  }
  if (plot.type === "surface3d" || plot.type === "scatter3d") return null;
  if (plot.type === "histogram") {
    const bins = ll.bins.get(plot.id) ?? [];
    const y0 = ys.map(isLogScale(ys.scale) ? Math.max(Math.min(ys.from, ys.to), Number.MIN_VALUE) : Math.max(0, Math.min(ys.from, ys.to))) ?? ll.layer.frame.yMm + ll.layer.frame.hMm;
    const lw = ptToMm(plot.line.widthPt);
    if (plot.histogram?.display === "cdf") {
      // cumulative distribution: up to the fraction reached at each distinct value, then level to the next one
      let d = "";
      for (const b of bins) {
        const x0 = xs.map(b.x0);
        const x1 = xs.map(b.x1);
        const y1 = ys.map(b.value);
        if (x0 === null || x1 === null || y1 === null) continue;
        d += `${d ? "" : `M${fmtMm(x0)} ${fmtMm(y0)}`}V${fmtMm(y1)}H${fmtMm(x1)}`;
      }
      return (
        <g {...common}>
          <Clipped clip={clip}>
            {selected && d && <path className="halo" d={d} fill="none" stroke="#007aff" strokeOpacity={0.35} strokeWidth={lw + 1} strokeLinejoin="round" />}
            <g className="cdf" strokeOpacity={plot.line.opacity != null && plot.line.opacity < 1 ? plot.line.opacity : undefined}>
              <path d={d} fill="none" stroke={color} strokeWidth={lw} strokeDasharray={dashArray(plot.line, lw)} strokeLinejoin="round" />
            </g>
          </Clipped>
          {interactive && d && <path className="hit" d={d} fill="none" stroke={HIT} strokeWidth={Math.max(lw + 1.2, 1.5)} style={{ pointerEvents: "stroke" }} />}
        </g>
      );
    }
    return (
      <g {...common}>
        <Clipped clip={clip}>
          <g className="bars" fill={plot.histogram?.filled ? color : "none"} fillOpacity={histFillOpacity(plot)} stroke={color} strokeWidth={lw}>
            {bins.map((b, i) => {
              const x0 = xs.map(b.x0);
              const x1 = xs.map(b.x1);
              const y1 = ys.map(b.value);
              if (x0 === null || x1 === null || y1 === null) return null;
              const top = Math.min(y0, y1);
              return <rect key={i} x={fmtMm(Math.min(x0, x1))} y={fmtMm(top)} width={fmtMm(Math.abs(x1 - x0))} height={fmtMm(Math.abs(y1 - y0))} />;
            })}
          </g>
        </Clipped>
        {selected && <HaloRect ll={ll} />}
      </g>
    );
  }

  const d = ll.data.get(plot.id);
  if (!d) return null;
  const pts: ([number, number] | null)[] = d.x.map((xv, i) => {
    const px = xs.map(xv);
    const py = ys.map(d.y[i]);
    return px === null || py === null ? null : [px, py];
  });

  // points that carry a symbol, label or error bar: all of them, except an end interpolated by an animation frame
  const spts0 = part ? pts.map((q, i) => ((part.head && i === 0) || (part.tail && i === pts.length - 1) ? null : q)) : pts;
  // drawn unclipped (see LayerG): only the points inside the axis ranges, whole even where they reach past the frame
  const fr = ll.layer.frame;
  const inFrame = (q: [number, number]) => q[0] >= fr.xMm - 1e-6 && q[0] <= fr.xMm + fr.wMm + 1e-6 && q[1] >= fr.yMm - 1e-6 && q[1] <= fr.yMm + fr.hMm + 1e-6;
  const spts = clip ? spts0.map((q) => (q && inFrame(q) ? q : null)) : spts0;

  const lw = ptToMm(plot.line.widthPt);
  const path = plot.showLine ? linePath(pts, plot.line.connect ?? "straight", plot.line.smoothing ?? 1) : "";
  const r = markerRadiusMm(plot);
  const mstyle = markerStyle(plot);
  // drop lines and data labels
  const dropLines = plot.dropLines && (plot.dropLines.toX || plot.dropLines.toY) ? buildDropLines(spts0, plot.dropLines, ll, plot) : "";
  const labelNodes = plot.labels?.show ? dataLabelNodes(spts, d, plot, ll) : null;

  // error bars, or a shaded band between y − err and y + err
  const errSegs: string[] = [];
  const asBand = plot.errorBars.style === "band";
  let errBand = "";
  if (plot.errorBars.show && asBand && d.yErr) {
    const up: Pt[] = d.x.map((xv, i) => {
      const px = xs.map(xv);
      const py = ys.map(d.y[i] + (d.yErr![i] > 0 ? d.yErr![i] : 0));
      return px === null || py === null ? null : [px, py];
    });
    // on a log axis a lower edge at or below 0 runs along the bottom of the frame instead of breaking the band
    const lo: Pt[] = d.x.map((xv, i) => {
      const px = xs.map(xv);
      const py = isLogScale(ys.scale) && !(d.y[i] > 0) ? null : mapOrFloor(ys, d.y[i] - (d.yErr![i] > 0 ? d.yErr![i] : 0));
      return px === null || py === null ? null : [px, py];
    });
    errBand = areaPath(up, lo, plot.errorBars.bandConnect ?? "straight");
  }
  if (plot.errorBars.show && (d.yErr || d.xErr)) {
    const cap = plot.errorBars.capMm / 2;
    // cut at the frame, caps only where the end lies inside it; a lower end ≤ 0 on a log axis runs to the frame edge
    const yFloor = logFloor(ys);
    const xFloor = logFloor(xs);
    const [ya, yb] = [fr.yMm, fr.yMm + fr.hMm];
    const [xa, xb] = [fr.xMm, fr.xMm + fr.wMm];
    for (let i = 0; i < d.x.length; i++) {
      const p = spts[i];
      if (!p) continue;
      if (d.yErr && d.yErr[i] > 0 && !asBand) {
        const lo = ys.map(d.y[i] - d.yErr[i]);
        const hi = ys.map(d.y[i] + d.yErr[i]);
        if (hi !== null) errSegs.push(errorArm(true, p[0], p[1], hi, cap, ya, yb, null));
        if (lo !== null || d.y[i] - d.yErr[i] <= 0) errSegs.push(errorArm(true, p[0], p[1], lo, cap, ya, yb, yFloor));
      }
      if (d.xErr && d.xErr[i] > 0) {
        const lo = xs.map(d.x[i] - d.xErr[i]);
        const hi = xs.map(d.x[i] + d.xErr[i]);
        if (hi !== null) errSegs.push(errorArm(false, p[1], p[0], hi, cap, xa, xb, null));
        if (lo !== null || d.x[i] - d.xErr[i] <= 0) errSegs.push(errorArm(false, p[1], p[0], lo, cap, xa, xb, xFloor));
      }
    }
  }

  const mk = plot.showMarkers && plot.marker.shape !== "none" ? markerPathFn(plot.marker.shape, r) : null;
  const markersPath = mk ? spts.map((p) => (p ? mk(p[0], p[1]) : "")).join("") : "";
  // color by a column: one path per distinct color
  const mapper = plot.colorBy?.colId ? ll.colors.get(plot.id) : undefined;
  const colorGroups = mk && mapper && d.colorVals && !fadeOrder ? groupByColor(spts, d.colorVals, mapper, mk) : null;
  // animation, fading tail along the point order: the line and the symbols in pieces of rising opacity
  const fadePieces = fadeOrder ? fadeChunks(pts.length) : null;

  let predPath = "";
  if (plot.type === "fitCurve" && plot.fit?.showPredBand && plot.fit.predLower && plot.fit.predUpper && plot.fit.curveX) {
    const fx = plot.fit.curveX;
    const up: Pt[] = fx.map((xv, i) => {
      const px = xs.map(xv);
      const py = ys.map(plot.fit!.predUpper![i]);
      return px === null || py === null ? null : [px, py];
    });
    const lo: Pt[] = fx.map((xv, i) => {
      const px = xs.map(xv);
      const py = mapOrFloor(ys, plot.fit!.predLower![i]);
      return px === null || py === null ? null : [px, py];
    });
    predPath = areaPath(up, lo, "straight");
  }
  // a fit of several peaks: every peak on its baseline, in the colors of the figure
  const parts = plot.type === "fitCurve" && plot.fit?.showPeaks ? peakComponents(plot.fit) : null;
  const peakPaths = parts
    ? parts.peaks.map((py) => {
        const on = (v: number[]): Pt[] =>
          plot.fit!.curveX!.map((xv, i) => {
            const a = xs.map(xv);
            const b = mapOrFloor(ys, v[i]);
            return a === null || b === null ? null : [a, b];
          });
        const top = on(py);
        return { area: areaPath(top, on(parts.base), "straight"), line: linePath(top.filter((p): p is [number, number] => !!p), "straight") };
      })
    : [];
  // (not in the color of the data, on which a peak would not show)
  const dataColor = parts ? ll.layer.plots.find((p) => p.id === plot.fit!.sourcePlotId)?.color.toLowerCase() : undefined;
  const others = parts ? ll.palette.filter((c) => c.toLowerCase() !== dataColor) : [];
  const peakColors = others.length ? others : [color];
  let bandPath = "";
  if (plot.type === "fitCurve" && plot.fit?.showBand && plot.fit.bandLower && plot.fit.bandUpper && plot.fit.curveX) {
    const fx = plot.fit.curveX;
    const up: ([number, number] | null)[] = fx.map((xv, i) => {
      const px = xs.map(xv);
      const py = ys.map(plot.fit!.bandUpper![i]);
      return px === null || py === null ? null : [px, py];
    });
    // a lower edge at or below 0 on a log axis follows the bottom of the frame, so the band closes along it
    const lo: ([number, number] | null)[] = fx.map((xv, i) => {
      const px = xs.map(xv);
      const py = mapOrFloor(ys, plot.fit!.bandLower![i]);
      return px === null || py === null ? null : [px, py];
    });
    const upPts = up.filter((p): p is [number, number] => !!p);
    const loPts = lo.filter((p): p is [number, number] => !!p).reverse();
    if (upPts.length > 1 && loPts.length > 1) bandPath = linePath(upPts, "straight") + linePath(loPts, "straight").replace(/^M/, "L") + "Z";
  }

  return (
    <g {...common}>
      {tailMask && (
        <defs>
          <linearGradient id={`anim-fade-${plot.id}`} gradientUnits="userSpaceOnUse" x1={fmtMm(tailMask.x0Mm)} x2={fmtMm(tailMask.x1Mm)} y1={0} y2={0}>
            <stop offset={0} stopColor="#ffffff" stopOpacity={0} />
            <stop offset={1} stopColor="#ffffff" stopOpacity={1} />
          </linearGradient>
          <mask id={`anim-mask-${plot.id}`} maskUnits="userSpaceOnUse" x={ll.layer.frame.xMm - 5} y={ll.layer.frame.yMm - 5} width={ll.layer.frame.wMm + 10} height={ll.layer.frame.hMm + 10}>
            <rect x={ll.layer.frame.xMm - 5} y={ll.layer.frame.yMm - 5} width={ll.layer.frame.wMm + 10} height={ll.layer.frame.hMm + 10} fill={`url(#anim-fade-${plot.id})`} />
          </mask>
        </defs>
      )}
      <Clipped clip={clip}>
        {predPath && (
          <g className="prediction-band">
            <path d={predPath} fill={color} fillOpacity={0.07} stroke={color} strokeOpacity={0.35} strokeWidth={ptToMm(0.5)} strokeDasharray="1.2 0.8" />
          </g>
        )}
        {peakPaths.length > 0 && (
          <g className="fit-peaks">
            {peakPaths.map((p, i) => {
              const c = peakColors[i % peakColors.length];
              return (
                <g key={i} className={`fit-peak-${i + 1}`}>
                  <path d={p.area} fill={c} fillOpacity={0.2} stroke="none" />
                  <path d={p.line} fill="none" stroke={c} strokeWidth={lw * 0.6} strokeLinejoin="round" />
                </g>
              );
            })}
          </g>
        )}
        {bandPath && (
          <g className="confidence-band">
            <path d={bandPath} fill={color} fillOpacity={0.15} stroke="none" />
          </g>
        )}
        {errBand && (
          <g className="error-band">
            <path d={errBand} fill={plot.errorBars.bandColor ?? color} fillOpacity={plot.errorBars.bandOpacity ?? 0.2} stroke={plot.errorBars.bandOutline ? (plot.errorBars.bandColor ?? color) : "none"} strokeWidth={plot.errorBars.bandOutline ? ptToMm(plot.errorBars.widthPt) : undefined} strokeLinejoin="round" />
          </g>
        )}
        {selected && path && <path className="halo" d={path} fill="none" stroke="#007aff" strokeOpacity={0.35} strokeWidth={lw + 1} strokeLinejoin="round" />}
      </Clipped>
      {errSegs.length > 0 && (
        <g className="error-bars" stroke={color} strokeWidth={ptToMm(plot.errorBars.widthPt)} fill="none">
          <path d={errSegs.join("")} />
        </g>
      )}
      <Clipped clip={clip}>
        {path && !fadePieces && (
          <g className="line" strokeOpacity={plot.line.opacity != null && plot.line.opacity < 1 ? plot.line.opacity : undefined}>
            <path d={path} fill="none" stroke={color} strokeWidth={lw} strokeDasharray={dashArray(plot.line, lw)} strokeLinejoin="round" strokeLinecap="round" />
          </g>
        )}
        {path && fadePieces && (
          <g className="line" fill="none" stroke={color} strokeWidth={lw} strokeLinejoin="round">
            {fadePieces.map((c) => (
              <path key={c.a} d={linePath(pts.slice(c.a, c.b + 1), plot.line.connect ?? "straight", plot.line.smoothing ?? 1)} strokeOpacity={c.opacity * (plot.line.opacity ?? 1)} />
            ))}
          </g>
        )}
        {dropLines && (
          <g className="drop-lines">
            <path d={dropLines} fill="none" stroke={color} strokeWidth={ptToMm(0.5)} strokeOpacity={0.6} />
          </g>
        )}
      </Clipped>
      {markersPath && (
        <g className="markers" fill={mstyle.fill} stroke={mstyle.stroke} strokeWidth={mstyle.strokeWidth} opacity={plot.marker.opacity != null && plot.marker.opacity < 1 ? plot.marker.opacity : undefined}>
          {selected && <path className="halo" d={markersPath} fill="none" stroke="#007aff" strokeOpacity={0.35} strokeWidth={0.8} />}
          {colorGroups ? (
            colorGroups.map((g) => <path key={g.color} d={g.d} fill={mstyle.fill === "none" ? "none" : g.color} stroke={mstyle.stroke === "none" ? "none" : plot.marker.edgeColor ?? g.color} />)
          ) : fadePieces && mk ? (
            fadePieces.map((c, k) => (
              <path
                key={c.a}
                d={spts
                  .slice(c.a, k === fadePieces.length - 1 ? c.b + 1 : c.b)
                  .map((q) => (q ? mk(q[0], q[1]) : ""))
                  .join("")}
                opacity={c.opacity}
              />
            ))
          ) : (
            <path d={markersPath} />
          )}
        </g>
      )}
      {labelNodes && <g className="data-labels">{labelNodes}</g>}
      {interactive && path && <path className="hit" d={path} fill="none" stroke={HIT} strokeWidth={Math.max(lw + 1.2, 1.5)} style={{ pointerEvents: "stroke" }} />}
      {interactive && markersPath && <path className="hit" d={(() => { const hp = markerPathFn("circle", Math.max(r, 0.6) + 0.4); return spts.map((p) => (p ? hp(p[0], p[1]) : "")).join(""); })()} fill={HIT} stroke="none" />}
    </g>
  );
});

/** Index ranges [a, b] that cut n points into up to 24 consecutive pieces sharing their end points, with opacity rising to 1. */
function fadeChunks(n: number): { a: number; b: number; opacity: number }[] {
  const pieces = Math.min(24, n - 1);
  const out: { a: number; b: number; opacity: number }[] = [];
  for (let i = 0; i < pieces; i++) {
    const a = Math.floor((i * (n - 1)) / pieces);
    const b = Math.floor(((i + 1) * (n - 1)) / pieces);
    if (b > a) out.push({ a, b, opacity: (i + 1) / pieces });
  }
  return out;
}

/** Symbol of the current point of an animation (shared with the 3D layer, which depth-sorts it). */
export function animMarkerProps(m: NonNullable<LayerLayout["anim"]>["style"]["marker"]): { r: number; fill: string; stroke: string; strokeWidth: number } {
  const hollow = !m.filled || m.shape === "cross" || m.shape === "plus";
  return { r: ptToMm(m.sizePt) / 2, fill: hollow ? "none" : m.color, stroke: hollow ? m.color : "none", strokeWidth: hollow ? ptToMm(Math.max(0.5, m.sizePt / 4)) : 0 };
}

/** What an animation frame draws on top of a layer: the cursor line, the current points and their values. */
function AnimOverlayG({ ll }: { ll: LayerLayout }) {
  const an = ll.anim!;
  const f = ll.layer.frame;
  const mp = animMarkerProps(an.style.marker);
  const cur = an.style.cursor;
  const cw = ptToMm(cur.widthPt);
  const textStyle: TextStyle = ll.layer.axes.x.tickLabelStyle;
  const markers = ll.is3d ? [] : an.markers; // 3D symbols are drawn among the depth-sorted content
  return (
    <g className="animation" pointerEvents="none">
      {an.cursorXMm !== null && (
        <line className="cursor" x1={fmtMm(an.cursorXMm)} x2={fmtMm(an.cursorXMm)} y1={fmtMm(f.yMm)} y2={fmtMm(f.yMm + f.hMm)} stroke={cur.color} strokeWidth={cw} strokeDasharray={dashArray({ style: cur.style, dashPt: [] }, cw)} />
      )}
      {markers.length > 0 && an.style.marker.shape !== "none" && (
        <g className="current-point" fill={mp.fill} stroke={mp.stroke} strokeWidth={mp.strokeWidth}>
          {markers.map((m) => (
            <path key={m.plotId} data-plot-id={m.plotId} d={markerPath(an.style.marker.shape, m.xMm, m.yMm, mp.r)} />
          ))}
        </g>
      )}
      {an.readout.length > 0 && (
        <g className="values">
          {an.readout.map((ro, i) => (
            <MarkupText key={i} text={ro.text} x={ro.xMm} y={ro.yMm} style={textStyle} anchor={ro.anchor} vAnchor={an.style.readout.position === "corner" || ll.is3d ? "hanging" : "baseline"} />
          ))}
        </g>
      )}
    </g>
  );
}

function HaloRect({ ll }: { ll: LayerLayout }) {
  const f = ll.layer.frame;
  return <rect x={f.xMm} y={f.yMm} width={f.wMm} height={f.hMm} fill="none" stroke="#007aff" strokeOpacity={0.5} strokeWidth={0.3} strokeDasharray="1 0.6" />;
}

const AxisG = memo(function AxisG({ ll, ag, graphId, selected, interactive, pd, dbl }: { ll: LayerLayout; ag: AxisGeom; graphId: string; selected: boolean; interactive: boolean; pd: PdFn; dbl: DblFn }) {
  renderStats.axis++;
  const { axis, scale } = ag;
  if (!axis.visible) return null;
  const f = ll.layer.frame;
  const s: Selection = { kind: "axis", graphId, layerId: ll.layer.id, axis: ag.which };
  const lw = Number(ptToMm(axis.lineWidthPt).toFixed(4));
  const isX = ag.which === "x";
  const a0 = isX ? f.xMm : f.yMm + f.hMm;
  const a1 = isX ? f.xMm + f.wMm : f.yMm;

  const tickLine = (r: number, len: number, inward: boolean, key: string | number) => {
    const o = ag.side * (inward ? -len : len);
    return isX ? <line key={key} x1={fmtMm(r)} x2={fmtMm(r)} y1={fmtMm(ag.line)} y2={fmtMm(ag.line + o)} /> : <line key={key} y1={fmtMm(r)} y2={fmtMm(r)} x1={fmtMm(ag.line)} x2={fmtMm(ag.line + o)} />;
  };
  const inward = axis.tickDir === "in";
  const majorLen = axis.tickDir === "none" ? 0 : axis.majorTickMm;
  const majors = scale.major.map((v) => scale.map(v)).filter((r): r is number => r !== null);
  const minors = scale.minor.map((v) => scale.map(v)).filter((r): r is number => r !== null);

  // axis line split around gaps
  const lineSegs = scale.segments.map((seg, i) =>
    isX ? <line key={i} x1={fmtMm(seg.r0)} x2={fmtMm(seg.r1)} y1={fmtMm(ag.line)} y2={fmtMm(ag.line)} /> : <line key={i} y1={fmtMm(seg.r0)} y2={fmtMm(seg.r1)} x1={fmtMm(ag.line)} x2={fmtMm(ag.line)} />,
  );
  const mirrorLine = isX ? f.yMm : ag.which === "y" ? f.xMm + f.wMm : f.xMm;
  const mirrorSegs = axis.mirror
    ? scale.segments.map((seg, i) =>
        isX ? <line key={i} x1={fmtMm(seg.r0)} x2={fmtMm(seg.r1)} y1={fmtMm(mirrorLine)} y2={fmtMm(mirrorLine)} /> : <line key={i} y1={fmtMm(seg.r0)} y2={fmtMm(seg.r1)} x1={fmtMm(mirrorLine)} x2={fmtMm(mirrorLine)} />,
      )
    : [];
  const mirrorTick = (r: number, len: number, key: string | number) => {
    const o = -ag.side * (inward ? -len : len);
    return isX ? <line key={key} x1={fmtMm(r)} x2={fmtMm(r)} y1={fmtMm(mirrorLine)} y2={fmtMm(mirrorLine + o)} /> : <line key={key} y1={fmtMm(r)} y2={fmtMm(r)} x1={fmtMm(mirrorLine)} x2={fmtMm(mirrorLine + o)} />;
  };

  // break markers: short slanted strokes at each gap
  const breakMarks = scale.gaps.map(([g0, g1], i) => {
    const sz = 0.8;
    if (isX)
      return (
        <g key={i}>
          <line x1={fmtMm(g0 - sz / 2)} y1={fmtMm(ag.line + sz)} x2={fmtMm(g0 + sz / 2)} y2={fmtMm(ag.line - sz)} />
          <line x1={fmtMm(g1 - sz / 2)} y1={fmtMm(ag.line + sz)} x2={fmtMm(g1 + sz / 2)} y2={fmtMm(ag.line - sz)} />
        </g>
      );
    return (
      <g key={i}>
        <line y1={fmtMm(g0 - sz / 2)} x1={fmtMm(ag.line + sz)} y2={fmtMm(g0 + sz / 2)} x2={fmtMm(ag.line - sz)} />
        <line y1={fmtMm(g1 - sz / 2)} x1={fmtMm(ag.line + sz)} y2={fmtMm(g1 + sz / 2)} x2={fmtMm(ag.line - sz)} />
      </g>
    );
  });

  const hitThickness = ag.tickOut + 1.5;
  const hitRect = isX
    ? { x: Math.min(a0, a1), y: ag.line - 1, width: Math.abs(a1 - a0), height: hitThickness + 1 }
    : { x: ag.side < 0 ? ag.line - hitThickness : ag.line - 1, y: Math.min(a0, a1), width: hitThickness + 1, height: Math.abs(a1 - a0) };
  // tick labels and title stand where the layout puts them, plus what the user moved them by (0 unless dragged)
  const { labelDx, labelDy, titleDx, titleDy } = ag;
  const [span0, span1] = ag.labelSpan;
  const labelHit = isX
    ? { x: span0 + labelDx, y: ag.labelPos - 0.3 + labelDy, width: span1 - span0, height: ag.labelExtent + 0.6 }
    : { x: (ag.side < 0 ? ag.labelPos - ag.labelExtent - 0.3 : ag.labelPos - 0.3) + labelDx, y: span0 + labelDy, width: ag.labelExtent + 0.6, height: span1 - span0 };
  const titleHit = isX
    ? { x: f.xMm + titleDx, y: ag.titlePos - 0.3 + titleDy, width: f.wMm, height: ag.titleExtent + 0.6 }
    : { x: (ag.side < 0 ? ag.titlePos - ag.titleExtent - 0.3 : ag.titlePos - 0.3) + titleDx, y: f.yMm + titleDy, width: ag.titleExtent + 0.6, height: f.hMm };

  const center = isX ? f.xMm + f.wMm / 2 : f.yMm + f.hMm / 2;

  return (
    <g className={`axis axis-${ag.which}`}>
      <g className="axis-line" stroke={axis.color} strokeWidth={lw} fill="none" strokeLinecap="square">
        {lineSegs}
        {mirrorSegs}
      </g>
      {majorLen > 0 && majors.length > 0 && (
        <g className="ticks major" stroke={axis.color} strokeWidth={lw} fill="none">
          {majors.map((r, i) => tickLine(r, majorLen, inward, i))}
          {axis.mirror && majors.map((r, i) => mirrorTick(r, majorLen, `m${i}`))}
        </g>
      )}
      {ag.minorLen > 0 && minors.length > 0 && (
        <g className="ticks minor" stroke={axis.color} strokeWidth={lw} fill="none">
          {minors.map((r, i) => tickLine(r, ag.minorLen, inward, i))}
          {axis.mirror && minors.map((r, i) => mirrorTick(r, ag.minorLen, `m${i}`))}
        </g>
      )}
      {breakMarks.length > 0 && (
        <g className="breaks" stroke={axis.color} strokeWidth={lw} fill="none">
          {breakMarks}
        </g>
      )}
      {ag.labels.length > 0 && (
        <g className="tick-labels">
          {ag.labels.map((t, i) => {
            const rot = axis.labelRotation ?? 0;
            const ox = labelDx + (t.dx ?? 0);
            const oy = labelDy + (t.dy ?? 0);
            const label = isX ? (
              rot ? (
                // rotated labels hang from their end (right side up) or start, like a tilted tag
                <MarkupText key={t.value} text={t.text} x={t.r + (t.shift ?? 0) + ox} y={ag.labelPos + ptToMm(axis.tickLabelStyle.sizePt) * 0.5 + oy} style={axis.tickLabelStyle} anchor={rot > 0 ? "end" : "start"} vAnchor="middle" rotate={-Math.abs(rot) * Math.sign(rot)} />
              ) : (
                <MarkupText key={t.value} text={t.text} x={t.r + (t.shift ?? 0) + ox} y={ag.labelPos + oy} style={axis.tickLabelStyle} anchor={t.anchor ?? "middle"} vAnchor="hanging" />
              )
            ) : (
              <MarkupText key={t.value} text={t.text} x={ag.labelPos + ox} y={t.r + (t.shift ?? 0) * 2 + oy} style={axis.tickLabelStyle} anchor={ag.side < 0 ? "end" : "start"} vAnchor="middle" rotate={rot || undefined} />
            );
            // on screen each label sits in a group of its own, which a drag of that one label translates
            return interactive ? (
              <g key={t.value} data-tick={i}>
                {label}
              </g>
            ) : (
              label
            );
          })}
        </g>
      )}
      {axis.showTitle && axis.title && (
        <g className="axis-title">
          {isX ? (
            <MarkupText text={axis.title} x={center + titleDx} y={ag.titlePos + titleDy} style={axis.titleStyle} anchor="middle" vAnchor="hanging" />
          ) : (
            <MarkupText
              text={axis.title}
              x={(ag.side < 0 ? ag.titlePos - ag.titleExtent + ptToMm(axis.titleStyle.sizePt) * 0.85 : ag.titlePos + ptToMm(axis.titleStyle.sizePt) * 0.85) + titleDx}
              y={center + titleDy}
              style={axis.titleStyle}
              anchor="middle"
              rotate={ag.side < 0 ? -90 : 90}
            />
          )}
        </g>
      )}
      {interactive && (
        <g className="hit">
          <rect {...hitRect} fill={HIT} {...pd(s)} {...dbl(s)} />
          {/* `data-axis-part` tells GraphView what a press landed on: these two can be dragged */}
          {ag.labels.length > 0 && <rect {...labelHit} data-axis-part="labels" fill={HIT} style={{ cursor: "move" }} {...pd(s)} {...dbl(s)} />}
          {axis.showTitle && axis.title && <rect {...titleHit} data-axis-part="title" fill={HIT} style={{ cursor: "move" }} {...pd(s)} {...dbl(s, "title")} />}
          {/* a label moved on its own may stand outside the block of the others: it is grabbed where it stands */}
          {ag.labels.map((t, i) => {
            if (!t.dx && !t.dy) return null;
            const b = tickLabelBox(ag, t);
            return <rect key={t.value} x={b.x0 - 0.3} y={b.y0 - 0.3} width={b.x1 - b.x0 + 0.6} height={b.y1 - b.y0 + 0.6} data-axis-part="label" data-tick={i} fill={HIT} style={{ cursor: "move" }} {...pd(s)} {...dbl(s)} />;
          })}
          {selected && (
            <rect
              x={fmtMm(Math.min(hitRect.x, titleHit.x, labelHit.x))}
              y={fmtMm(Math.min(hitRect.y, titleHit.y, labelHit.y))}
              width={fmtMm(Math.max(hitRect.x + hitRect.width, titleHit.x + titleHit.width, labelHit.x + labelHit.width) - Math.min(hitRect.x, titleHit.x, labelHit.x))}
              height={fmtMm(Math.max(hitRect.y + hitRect.height, titleHit.y + titleHit.height, labelHit.y + labelHit.height) - Math.min(hitRect.y, titleHit.y, labelHit.y))}
              fill="none"
              stroke="#007aff"
              strokeWidth={0.25}
              strokeDasharray="1 0.6"
              pointerEvents="none"
            />
          )}
        </g>
      )}
    </g>
  );
});

const LegendG = memo(function LegendG({ ll, lg, graphId, selected, interactive, pd, dbl }: { ll: LayerLayout; lg: LegendGeom; graphId: string; selected: boolean; interactive: boolean; pd: PdFn; dbl: DblFn }) {
  const legend = ll.layer.legend;
  const s: Selection = { kind: "legend", graphId, layerId: ll.layer.id };
  const style: TextStyle = legend.style;
  const pad = lg.pad;
  return (
    <g className="legend" transform={`translate(${fmtMm(lg.x)} ${fmtMm(lg.y)})`} style={interactive ? { cursor: "move" } : undefined} {...pd(s)} {...dbl(s, "legendEntry")}>
      {(legend.background || legend.border) && (
        <rect x={0} y={0} width={fmtMm(lg.w)} height={fmtMm(lg.h)} fill={legend.background ? "#ffffff" : "none"} stroke={legend.border ? "#000000" : "none"} strokeWidth={ptToMm(0.5)} />
      )}
      {lg.entries.map((e) => {
        const p = e.plot;
        const cy = e.y + lg.rowH / 2;
        const x0 = pad + e.x;
        const lw = ptToMm(p.line.widthPt);
        const r = markerRadiusMm(p);
        const mk = markerStyle(p);
        return (
          <g key={p.id} className="legend-entry" data-plot-id={p.id} opacity={ll.anim?.plotOpacity.get(p.id)}>
            {(p.type === "histogram" || p.type === "bar") && !isCdf(p) && (
              <rect
                x={fmtMm(x0)}
                y={fmtMm(cy - lg.rowH * 0.3)}
                width={fmtMm(legend.symbolWidthMm)}
                height={fmtMm(lg.rowH * 0.6)}
                fill={p.type === "bar" && p.bar?.pattern && p.bar.pattern !== "none" ? `url(#${barPatternId(p.id, p.color)})` : p.color}
                fillOpacity={histFillOpacity(p)}
                stroke={p.bar?.outline ? (p.bar.outlineColor ?? "#000000") : histFillOpacity(p) !== undefined ? p.color : "none"}
                strokeWidth={ptToMm(p.bar?.outlineWidthPt ?? 0.5)}
              />
            )}
            {((p.showLine && p.type !== "histogram" && p.type !== "bar") || isCdf(p)) && (
              <line x1={fmtMm(x0)} x2={fmtMm(x0 + legend.symbolWidthMm)} y1={fmtMm(cy)} y2={fmtMm(cy)} stroke={p.color} strokeWidth={lw} strokeDasharray={dashArray(p.line, lw)} strokeOpacity={p.line.opacity != null && p.line.opacity < 1 ? p.line.opacity : undefined} />
            )}
            {p.showMarkers && p.marker.shape !== "none" && p.type !== "histogram" && p.type !== "bar" && (
              <path d={markerPath(p.marker.shape, x0 + legend.symbolWidthMm / 2, cy, r)} fill={mk.fill} stroke={mk.stroke} strokeWidth={mk.strokeWidth} opacity={p.marker.opacity != null && p.marker.opacity < 1 ? p.marker.opacity : undefined} />
            )}
            <MarkupText text={e.text} x={x0 + legend.symbolWidthMm + 1.2} y={cy} style={style} vAnchor="middle" />
          </g>
        );
      })}
      {interactive && <rect className="hit" x={0} y={0} width={fmtMm(lg.w)} height={fmtMm(lg.h)} fill={HIT} />}
      {selected && <rect x={0} y={0} width={fmtMm(lg.w)} height={fmtMm(lg.h)} fill="none" stroke="#007aff" strokeWidth={0.25} strokeDasharray="1 0.6" pointerEvents="none" />}
    </g>
  );
});

/** Marker paths grouped by color for color-by-column plots. */
function groupByColor(pts: Pt[], vals: number[], mapper: (v: number) => string, mk: (cx: number, cy: number) => string): { color: string; d: string }[] {
  const groups = new Map<string, string[]>();
  pts.forEach((p, i) => {
    if (!p) return;
    const v = vals[i];
    const color = Number.isFinite(v) ? mapper(v) : "#999999";
    const arr = groups.get(color);
    if (arr) arr.push(mk(p[0], p[1]));
    else groups.set(color, [mk(p[0], p[1])]);
  });
  return [...groups.entries()].map(([color, parts]) => ({ color, d: parts.join("") }));
}

function buildDropLines(pts: Pt[], opt: { toX: boolean; toY: boolean }, ll: LayerLayout, plot: Plot): string {
  const xLine = ll.x.line;
  const yAxis = plot.yAxis === "y2" && ll.y2 ? ll.y2 : ll.y;
  const yLine = yAxis.line;
  let d = "";
  for (const p of pts) {
    if (!p) continue;
    if (opt.toX) d += `M${fmtMm(p[0])} ${fmtMm(p[1])}V${fmtMm(xLine)}`;
    if (opt.toY) d += `M${fmtMm(p[0])} ${fmtMm(p[1])}H${fmtMm(yLine)}`;
  }
  return d;
}

function dataLabelNodes(pts: Pt[], d: { x: number[]; y: number[]; labels?: (string | number | null)[] }, plot: Plot, ll: LayerLayout): React.ReactNode[] {
  const opt = plot.labels!;
  const style: TextStyle = { ...ll.layer.axes.x.tickLabelStyle, sizePt: opt.sizePt };
  const fmt = (v: number) => (Number.isFinite(v) ? Number(v.toFixed(opt.decimals)).toString() : "");
  const nodes: React.ReactNode[] = [];
  pts.forEach((p, i) => {
    if (!p) return;
    // text from a label column is data: drawn as typed, never read as markup
    const text = opt.source === "y" ? fmt(d.y[i]) : opt.source === "x" ? fmt(d.x[i]) : opt.source === "xy" ? `${fmt(d.x[i])}, ${fmt(d.y[i])}` : escapeMarkup(String(d.labels?.[i] ?? ""));
    if (!text) return;
    const off = opt.offsetMm;
    const pos = opt.position;
    const x = pos === "left" ? p[0] - off : pos === "right" ? p[0] + off : p[0];
    const y = pos === "above" ? p[1] - off : pos === "below" ? p[1] + off : p[1];
    nodes.push(<MarkupText key={i} text={text} x={x} y={y} style={style} anchor={pos === "left" ? "end" : pos === "right" ? "start" : "middle"} vAnchor={pos === "above" ? "baseline" : pos === "below" ? "hanging" : "middle"} />);
  });
  return nodes;
}
