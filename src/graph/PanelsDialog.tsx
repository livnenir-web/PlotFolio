import { useState } from "react";
import { Dialog } from "../ui/Dialog";
import { NumberField, Row, SelectField } from "../ui/Fields";
import { useDialogs } from "../app/dialogs";
import { useStore } from "../model/store";
import { shownLayers } from "../model/figure";
import { PANEL_LABEL_CHOICES, withPanels, type PanelLabels } from "./panels";

/** Graph ▸ Panels…: make the figure a grid of panels, adding the empty ones that are missing, in one undo step. */
export function PanelsDialog({ graphId }: { graphId: string }) {
  const close = () => useDialogs.getState().setPanelsDialog(null);
  const graph = useStore((s) => s.project.graphs.find((g) => g.id === graphId));
  const have = graph ? shownLayers(graph).length : 0;
  const [cols, setCols] = useState(Math.max(2, Math.min(4, Math.ceil(Math.sqrt(Math.max(have, 2))))));
  const [rows, setRows] = useState(Math.max(1, Math.ceil(Math.max(have, 2) / Math.max(2, Math.min(4, Math.ceil(Math.sqrt(Math.max(have, 2))))))));
  const [gap, setGap] = useState(4);
  const [labels, setLabels] = useState<PanelLabels>("none");
  if (!graph) return null;
  const cells = rows * cols;
  const missing = Math.max(0, cells - have);
  const moreRows = have > cells ? Math.ceil(have / cols) : 0;

  const apply = () => {
    const st = useStore.getState();
    const g = st.project.graphs.find((x) => x.id === graphId);
    if (!g) return;
    const made = withPanels(st.project, g, { rows, cols, gapMm: gap, labels });
    st.updateGraph(graphId, (d) => {
      d.canvas = made.graph.canvas;
      d.layers = made.graph.layers;
    });
    if (made.added[0]) st.setSelection({ kind: "layer", graphId, layerId: made.added[0] });
    close();
    // the page may have another size: show all of it (after the view has drawn it)
    window.setTimeout(() => window.dispatchEvent(new CustomEvent("plotkit:zoom", { detail: "zoomFit" })), 60);
  };

  return (
    <Dialog
      title="Panels"
      info="Arranges the figure as a grid of panels. The panels it has keep their content and take the first places in reading order; empty panels are added for the rest. Tick labels and axis titles are measured, so panels never overlap, and the page is widened when the grid needs it. One Undo takes it all back."
      onClose={close}
      width={380}
      actions={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" onClick={apply}>
            Arrange
          </button>
        </>
      }
    >
      <Row label="Layout" title="Rows × columns of the grid">
        <NumberField value={rows} min={1} max={12} step={1} onCommit={(v) => setRows(Math.round(v))} style={{ width: 60 }} />
        <span className="hint">×</span>
        <NumberField value={cols} min={1} max={12} step={1} onCommit={(v) => setCols(Math.round(v))} style={{ width: 60 }} />
      </Row>
      <Row label="Gap" title="White space between neighboring panels, measured from their tick labels and titles">
        <NumberField value={gap} min={0} max={100} step={1} onCommit={setGap} style={{ width: 60 }} />
        <span className="hint">mm</span>
      </Row>
      <Row label="Panel labels" title="A letter above the top-left corner of every panel. They are ordinary text labels: drag, edit or delete them afterwards.">
        <SelectField value={labels} options={PANEL_LABEL_CHOICES} onChange={(v) => setLabels(v as PanelLabels)} />
      </Row>
      <div className="note" style={{ marginTop: 8 }}>
        {moreRows
          ? `This figure has ${have} panels: all are kept, in ${moreRows} rows.`
          : missing
            ? `This figure has ${have} panel${have === 1 ? "" : "s"}; ${missing} empty panel${missing === 1 ? "" : "s"} will be added.`
            : `The ${have} panels of this figure will be arranged.`}
      </div>
    </Dialog>
  );
}
