import { create } from "zustand";
import type { GraphLayout } from "../graph/layout";
import { fmtMm } from "../graph/units";

/**
 * The curve of "Fit (preview)": drawn over the figure while the fit panel is open, never part of the project
 * (no plot, no undo step, not in any export). The fit panel sets it and takes it away.
 */
export interface FitPreviewCurve {
  graphId: string;
  layerId: string;
  /** the value axis of the plot that is fitted */
  yAxis: "y" | "y2";
  x: number[];
  y: number[];
}

export const useFitPreview = create<{ curve: FitPreviewCurve | null; set: (curve: FitPreviewCurve | null) => void }>()((set) => ({
  curve: null,
  set: (curve) => set({ curve }),
}));

/** Rendered inside the figure's SVG on screen (coordinates in canvas mm), clipped to the layer's frame. */
export function FitPreviewOverlay({ layout }: { layout: GraphLayout }) {
  const curve = useFitPreview((s) => s.curve);
  if (!curve || curve.graphId !== layout.graph.id) return null;
  const ll = layout.layers.find((l) => l.layer.id === curve.layerId);
  if (!ll || ll.is3d) return null;
  const xs = ll.x.scale;
  const ys = (curve.yAxis === "y2" ? ll.y2?.scale : undefined) ?? ll.y.scale;
  const f = ll.layer.frame;
  let d = "";
  let pen = false;
  for (let i = 0; i < curve.x.length; i++) {
    const px = xs.map(curve.x[i]);
    const py = ys.map(curve.y[i]);
    if (px === null || py === null || !Number.isFinite(px) || !Number.isFinite(py)) {
      pen = false;
      continue;
    }
    // far outside the frame a huge coordinate only costs precision: keep it near
    const cy = Math.max(f.yMm - 10 * f.hMm, Math.min(f.yMm + 11 * f.hMm, py));
    d += `${pen ? "L" : "M"}${fmtMm(px)} ${fmtMm(cy)}`;
    pen = true;
  }
  if (!d) return null;
  const clip = `fit-preview-clip-${ll.layer.id}`;
  return (
    <g className="fit-preview-curve" pointerEvents="none">
      <clipPath id={clip}>
        <rect x={f.xMm} y={f.yMm} width={f.wMm} height={f.hMm} />
      </clipPath>
      <g clipPath={`url(#${clip})`} fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d={d} className="halo" vectorEffect="non-scaling-stroke" />
        <path d={d} className="line" vectorEffect="non-scaling-stroke" />
      </g>
    </g>
  );
}
