import { useRef, useState } from "react";
import { Dialog } from "../ui/Dialog";
import { CheckField, NumberField, Row, SelectField } from "../ui/Fields";
import { useDialogs } from "../app/dialogs";
import { useStore } from "../model/store";
import { hasLinks } from "../model/linkedAxes";
import { shownLayers } from "../model/figure";
import { PANEL_LABEL_CHOICES, panelLabelsOf, withPanels, type PanelLabels } from "./panels";

/** Graph ▸ Panels…: make the figure a grid of panels, adding the empty ones that are missing, in one undo step. */
export function PanelsDialog({ graphId }: { graphId: string }) {
  const close = () => useDialogs.getState().setPanelsDialog(null);
  const graph = useStore((s) => s.project.graphs.find((g) => g.id === graphId));
  const have = graph ? shownLayers(graph).length : 0;
  const [cols, setCols] = useState(Math.max(2, Math.min(4, Math.ceil(Math.sqrt(Math.max(have, 2))))));
  const [rows, setRows] = useState(Math.max(1, Math.ceil(Math.max(have, 2) / Math.max(2, Math.min(4, Math.ceil(Math.sqrt(Math.max(have, 2))))))));
  const [gap, setGap] = useState(graph?.layers.some(hasLinks) ? 2 : 4);
  const [labels, setLabels] = useState<PanelLabels>(graph ? panelLabelsOf(graph) : "none");
  // the figure's present state: running the dialog again keeps what is shared
  const [shareX, setShareX] = useState(!!graph?.layers.some((l) => l.axes.x.linkId));
  const [shareY, setShareY] = useState(!!graph?.layers.some((l) => l.axes.y.linkId));
  const gapTouched = useRef(false);
  const share = (x: boolean, y: boolean) => {
    setShareX(x);
    setShareY(y);
    // panels that share an axis stand closer together, unless a gap was typed
    if (!gapTouched.current) setGap(x || y ? 2 : 4);
  };
  if (!graph) return null;
  const cells = rows * cols;
  const missing = Math.max(0, cells - have);
  const moreRows = have > cells ? Math.ceil(have / cols) : 0;

  const apply = () => {
    const st = useStore.getState();
    const g = st.project.graphs.find((x) => x.id === graphId);
    if (!g) return;
    const made = withPanels(st.project, g, { rows, cols, gapMm: gap, labels, shareX, shareY });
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
      info="Arranges the figure as a grid of panels. The panels it has keep their content and take the first places in reading order; empty panels are added for the rest. Tick labels and axis titles are measured, so panels never overlap, and the page is widened when the grid needs it. Panels that share an axis have one range: change it in one and it changes in all. One Undo takes it all back."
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
        <NumberField value={gap} min={0} max={100} step={1} onCommit={(v) => {
            gapTouched.current = true;
            setGap(v);
          }} style={{ width: 60 }} />
        <span className="hint">mm</span>
      </Row>
      <Row label="Panel labels" title="A letter above the top-left corner of every panel. They are ordinary text labels: drag, edit or delete them afterwards.">
        <SelectField value={labels} options={PANEL_LABEL_CHOICES} onChange={(v) => setLabels(v as PanelLabels)} />
      </Row>
<Row label="Axes" title="The panels of a column get one X range: numbers and title stand under the bottom panel only, and zooming or typing a range in one panel changes all of them. Untick it to give every panel its own axis again.">
        <CheckField label="Share the X axis in each column" checked={shareX} disabled={rows < 2 && have <= cols} onChange={(v) => share(v, shareY)} />
      </Row>
      <Row label="" title="The panels of a row get one Y range: numbers and title stand beside the left panel only, and zooming or typing a range in one panel changes all of them.">
        <CheckField label="Share the Y axis in each row" checked={shareY} disabled={cols < 2} onChange={(v) => share(shareX, v)} />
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
