import { CheckField, Row, SelectField } from "../ui/Fields";
import { useDialogs } from "../app/dialogs";
import type { FitLabelOptions, Layer, Plot } from "../model/types";
import { DEFAULT_FIT_LABEL, fitLabelOf } from "./label";
import { setFitLabel, unlinkFitLabel } from "./runFit";

const DIGITS = [2, 3, 4, 5, 6].map((d) => ({ value: String(d), label: String(d) }));

const ABOUT =
  "Writes the fit results as a text label just right of the page. There it is in view while you work and is left out of every export; drag it onto the page if you want it in the exported figure. The label is rewritten whenever the fit runs again. It is an ordinary text: move it and change its font like any other.";

/**
 * The "Show beside the figure" controls: which parts of the results the label shows, and how many digits.
 * `value` null = no label. Used with the panel's own state before a fit exists, and with the stored fit after.
 */
export function FitLabelFields({ value, onChange, onUnlink }: { value: FitLabelOptions | null; onChange: (v: FitLabelOptions | null) => void; onUnlink?: () => void }) {
  const v = value ?? DEFAULT_FIT_LABEL;
  const set = (patch: Partial<FitLabelOptions>) => onChange({ ...v, ...patch });
  return (
    <>
      <Row label="Results" title={ABOUT}>
        <CheckField label="Show beside the figure" checked={!!value} onChange={(on) => onChange(on ? v : null)} />
      </Row>
      {value && (
        <>
          <Row label="" wrap>
            <CheckField label="Equation" checked={v.equation} onChange={(on) => set({ equation: on })} />
            <CheckField label="Values ± error" checked={v.values} onChange={(on) => set({ values: on })} />
            <CheckField label="R²" checked={v.r2} onChange={(on) => set({ r2: on })} />
          </Row>
          <Row label="Digits" title="Significant digits of the values in the label, at least: a value known more exactly than that gets the digits its error calls for (1583.39 ± 0.05). Errors are written to the same decimal place.">
            <SelectField value={String(v.digits)} options={DIGITS} onChange={(d) => set({ digits: Number(d) })} style={{ width: 56 }} />
            {onUnlink && (
              <button className="btn small" onClick={onUnlink} title="Keep the label as plain text: it stays where it is and is no longer rewritten when the fit runs again. Editing the label's text by hand does the same.">
                Unlink
              </button>
            )}
          </Row>
        </>
      )}
    </>
  );
}

/**
 * Bring a new label into view together with the figure: it stands right of the page, which may be outside the part
 * of the desk that is on screen. The view zooms out for it, never away from the figure (`revealText` in GraphView).
 */
export function revealFitLabel(textId: string | undefined): void {
  if (!textId) return;
  setTimeout(() => window.dispatchEvent(new CustomEvent("plotkit:zoom", { detail: `reveal:${textId}` })), 60);
}

/** The same controls for a fit curve that is on the graph: every change is written to the project (one undo step each). */
export function StoredFitLabelFields({ graphId, layer, plot }: { graphId: string; layer: Layer; plot: Plot }) {
  const linked = fitLabelOf(layer, plot.id);
  const value = linked && plot.fit?.label ? plot.fit.label : null;
  return (
    <FitLabelFields
      value={value}
      onChange={(opts) => {
        const had = !!value;
        const id = setFitLabel(graphId, layer.id, plot.id, opts);
        if (opts && !had) {
          useDialogs.getState().showToast("Results label placed right of the page (not exported there)");
          revealFitLabel(id);
        }
      }}
      onUnlink={() => {
        unlinkFitLabel(graphId, layer.id, plot.id);
        useDialogs.getState().showToast("Label unlinked: it is plain text now");
      }}
    />
  );
}
