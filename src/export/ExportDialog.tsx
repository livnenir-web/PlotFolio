import { useState } from "react";
import { Dialog } from "../ui/Dialog";
import { CheckField, NumberField, Row, Segmented } from "../ui/Fields";
import { useDialogs } from "../app/dialogs";
import { useStore } from "../model/store";
import { exportGraphAs, maxRasterDpi, rasterFits, rasterSize } from "./exportGraph";
import { layoutGraph, pageContent } from "../graph/layout";
import { MAX_EXPORT_DPI, MIN_EXPORT_DPI } from "../model/defaults";

export function ExportDialog({ graphId }: { graphId: string }) {
  const close = () => useDialogs.getState().setExportDialog(null);
  const project = useStore((s) => s.project);
  const graph = project.graphs.find((g) => g.id === graphId);
  const d = project.defaults;
  const [format, setFormat] = useState<"png" | "jpeg" | "svg">(d.exportFormat);
  // the field keeps to the limits and to whole numbers (a typed 0, −300 or 5000 becomes the nearest limit);
  // a resolution remembered by an older version may lie outside them or be a fraction
  const [dpi, setDpi] = useState(() => Math.min(MAX_EXPORT_DPI, Math.max(MIN_EXPORT_DPI, Math.round(d.exportDpi) || 300)));
  const [quality, setQuality] = useState(d.jpegQuality);
  const [transparent, setTransparent] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!graph) return null;
  const layout = layoutGraph(project, graph);
  const px = rasterSize(project, graph, dpi);
  const left = pageContent(layout).left;
  // a picture larger than a canvas can hold cannot be made: say so, and offer no export that would fail
  const tooLarge = format !== "svg" && !rasterFits(px);

  const run = async (target: "file" | "clipboard") => {
    setBusy(true);
    try {
      useStore.getState().updateGraph(graphId, () => {});
      useStore.setState((s) => ({ project: { ...s.project, defaults: { ...s.project.defaults, exportFormat: format, exportDpi: dpi, jpegQuality: quality } } }));
      if (target === "clipboard") await exportGraphAs(graphId, format === "svg" ? "clipboard-svg" : "clipboard-png", { dpi, transparent, jpegQuality: quality });
      else await exportGraphAs(graphId, format, { dpi, transparent, jpegQuality: quality });
    } finally {
      setBusy(false);
      close();
    }
  };

  return (
    <Dialog
      title={`Export ${graph.name}`}
      info={
        format === "svg"
          ? "SVG is exported at the physical canvas size with no background. Axes, ticks, labels and each dataset are grouped so they stay editable in Illustrator or Inkscape."
          : "Raster exports render the canvas at the chosen resolution. Fonts are the installed ones (Arial by default)."
      }
      onClose={close}
      width={460}
      actions={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn" disabled={busy || tooLarge} onClick={() => void run("clipboard")}>
            Copy to clipboard
          </button>
          <button className="btn primary" disabled={busy || tooLarge} onClick={() => void run("file")}>
            Save…
          </button>
        </>
      }
    >
      <Row label="Format">
        <Segmented
          value={format}
          options={[
            { value: "png", label: "PNG" },
            { value: "jpeg", label: "JPEG" },
            { value: "svg", label: "SVG" },
          ]}
          onChange={setFormat}
        />
      </Row>
      <Row label="Size">
        <span>
          {layout.widthMm} × {layout.heightMm} mm
          {format !== "svg" && (
            <span className="hint">
              {" "}
              → {px.width} × {px.height} px
            </span>
          )}
        </span>
      </Row>
      {format !== "svg" && (
        <Row label="Resolution">
          <NumberField value={dpi} step={50} min={MIN_EXPORT_DPI} max={MAX_EXPORT_DPI} onCommit={(v) => setDpi(Math.round(v))} style={{ width: 70 }} />
          <span className="hint">dpi</span>
          {[150, 300, 600].map((v) => (
            <button key={v} className="btn small" onClick={() => setDpi(v)}>
              {v}
            </button>
          ))}
        </Row>
      )}
      {format === "jpeg" && (
        <Row label="Quality">
          <input type="range" min={0.5} max={1} step={0.01} value={quality} onChange={(e) => setQuality(Number(e.target.value))} style={{ flex: 1 }} />
          <span className="hint" style={{ width: 36 }}>
            {Math.round(quality * 100)}%
          </span>
        </Row>
      )}
      {format === "png" && (
        <Row label="">
          <CheckField label="Transparent background" checked={transparent} onChange={setTransparent} />
        </Row>
      )}
      {tooLarge && (
        <div className="note">
          {px.width} × {px.height} px is larger than a picture can be drawn (at most 16384 px a side). At this size the
          resolution can be at most {maxRasterDpi(layout.widthMm, layout.heightMm)} dpi.
        </div>
      )}
      {left > 0 && (
        <div className="note">
          {left === 1 ? "1 object lies" : `${left} objects lie`} outside the canvas and {left === 1 ? "is" : "are"} left out of the export.
        </div>
      )}
    </Dialog>
  );
}
