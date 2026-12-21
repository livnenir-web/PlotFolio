import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Info } from "./Tooltip";

/**
 * Is a dialog open in this window? Keys that act on the view behind (the figure's Delete, arrows, ⌘A/⌘C/⌘V, L)
 * must then do nothing: they belong to the dialog, even when the focus is on one of its buttons.
 */
export function dialogOpen(): boolean {
  return typeof document !== "undefined" && !!document.querySelector(".modal-backdrop");
}

export function Dialog({
  title,
  children,
  actions,
  onClose,
  width,
  info,
}: {
  /** an explanation of the whole dialog, shown when the pointer rests on the "i" next to the title */
  info?: string;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  onClose: () => void;
  width?: number;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [onClose]);
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={width ? { width } : undefined} role="dialog" aria-label={title}>
        <div className="modal-title">
          <span>{title}</span>
          {info && <Info text={info} />}
        </div>
        <div className="modal-body">{children}</div>
        {actions && <div className="modal-actions">{actions}</div>}
      </div>
    </div>,
    document.body,
  );
}
