import { Component, type ReactNode } from "react";
import { saveProject } from "../io/project";
import { useDialogs } from "./dialogs";

/**
 * Catches an error raised while the window is drawn. Without it React removes everything and leaves an empty window.
 * The project lives in the store, outside React, so it is still there: the user can go on, or save it first.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  goOn = () => {
    // what was open may have caused it: dialogs and panels close, the project stays as it is
    useDialogs.setState(useDialogs.getInitialState(), true);
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ maxWidth: 440 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>Something went wrong in this window</div>
          <div style={{ margin: "8px 0 14px", lineHeight: 1.45 }}>Your project is still open, with everything you did. Go on where you were, or save it first.</div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn primary" onClick={this.goOn}>
              Go on
            </button>
            <button className="btn" onClick={() => void saveProject()}>
              Save project
            </button>
          </div>
          <div className="note" style={{ marginTop: 14, userSelect: "text" }}>{error.message}</div>
        </div>
      </div>
    );
  }
}
