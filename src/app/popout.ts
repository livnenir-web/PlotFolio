// Pop a graph or sheet out into its own native window (second screen). The main window owns the
// project; pop-out windows mirror it through Tauri events and send their edits back.

import { clearHistory, repairView, useStore } from "../model/store";
import type { Project, TabRef } from "../model/types";
import { isTauri } from "../io/platform";

const EVT_PROJECT = "plotkit:project";
const EVT_REQUEST = "plotkit:request-project";

export function popoutTarget(): TabRef | null {
  const params = new URLSearchParams(window.location.search);
  const kind = params.get("view");
  const id = params.get("id");
  if ((kind === "graph" || kind === "sheet") && id) return { kind, id };
  return null;
}

export async function popOutActiveTab(): Promise<void> {
  const tab = useStore.getState().ui.activeTab;
  if (tab) await popOutTab(tab);
}

/** Labels of the pop-out windows that are open (project changes are sent only to these). */
const popouts = new Set<string>();
const SYNC_DELAY_MS = 50;

/** Open a sheet or graph in its own native window (focuses it when already open). */
export async function popOutTab(tab: TabRef): Promise<void> {
  if (!isTauri()) {
    const { useDialogs } = await import("./dialogs");
    useDialogs.getState().showToast("Separate windows are available in the desktop app");
    return;
  }
  const { WebviewWindow, getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const { macWindowChrome } = await import("./windows");
  const parent = getCurrentWebviewWindow().label;
  const label = `${parent}--${tab.kind}-${tab.id}`;
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    await existing.setFocus();
    return;
  }
  const name = tab.kind === "graph" ? useStore.getState().project.graphs.find((g) => g.id === tab.id)?.name : useStore.getState().project.sheets.find((s) => s.id === tab.id)?.name;
  const w = new WebviewWindow(label, {
    url: `index.html?view=${tab.kind}&id=${encodeURIComponent(tab.id)}&parent=${encodeURIComponent(parent)}`,
    title: name ?? "PlotFolio",
    width: 900,
    height: 650,
    minWidth: 500,
    minHeight: 400,
    ...(await macWindowChrome(false)),
  });
  popouts.add(label);
  void w.once("tauri://destroyed", () => popouts.delete(label));
  void w.once("tauri://error", (e) => {
    popouts.delete(label);
    console.error("popout failed", e);
  });
}

let applyingRemote = false;

/** A drag that writes the store per frame pauses undo tracking; the mirror waits for it to finish. */
function dragInProgress(): boolean {
  return !useStore.temporal.getState().isTracking;
}

/**
 * Trailing throttle: the project is serialized over IPC at most every SYNC_DELAY_MS, and the last state
 * after a burst of edits is always sent.
 */
function makeThrottle(send: () => void): () => void {
  let timer: number | null = null;
  const fire = () => {
    timer = null;
    if (dragInProgress()) {
      timer = window.setTimeout(fire, SYNC_DELAY_MS);
      return;
    }
    send();
  };
  return () => {
    if (timer === null) timer = window.setTimeout(fire, SYNC_DELAY_MS);
  };
}

/**
 * A project that arrived from the other window replaces this window's project without being an undo step of its own:
 * each window undoes its own edits, and undo never goes back past what the other window sent.
 */
function applyRemote(project: Project, extra: Partial<ReturnType<typeof useStore.getState>> = {}): void {
  const history = useStore.temporal.getState();
  const tracking = history.isTracking;
  applyingRemote = true;
  history.pause();
  try {
    useStore.setState({ project, ...extra });
  } finally {
    if (tracking) useStore.temporal.getState().resume();
    applyingRemote = false;
  }
}

/**
 * Listen to an event sent to this window only. A plain `listen()` (target Any) also hears what `emitTo` sends to
 * every other window (tauri 2 delivers an event to Any listeners of every webview), so with two project windows one
 * would take the other's project.
 */
async function listenHere<T>(event: string, handler: (payload: T) => void): Promise<() => void> {
  const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  return getCurrentWebviewWindow().listen<T>(event, (e) => handler(e.payload));
}

/** Main window: send project changes to open pop-outs and answer their requests. */
export async function installMainSync(): Promise<void> {
  if (!isTauri()) return;
  const { emitTo } = await import("@tauri-apps/api/event");
  const { getAllWebviewWindows, getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const me = getCurrentWebviewWindow().label;
  const mine = (label: string | undefined): label is string => !!label && label.startsWith(`${me}--`);
  // pop-outs of this window that already exist (e.g. after a reload)
  try {
    for (const w of await getAllWebviewWindows()) if (mine(w.label)) popouts.add(w.label);
  } catch {
    /* ignore */
  }
  let last = useStore.getState().project;
  // the sender's label travels along, so a pop-out can tell its own project window from any other
  const sendTo = (label: string, project: Project) => void emitTo(label, EVT_PROJECT, { project, origin: me }).catch(() => popouts.delete(label));
  const schedule = makeThrottle(() => {
    const project = useStore.getState().project;
    if (project === last) return;
    last = project;
    for (const label of popouts) sendTo(label, project);
  });
  useStore.subscribe((s) => {
    if (s.project === last || applyingRemote) return;
    if (popouts.size === 0) {
      last = s.project; // nobody to tell: no serialization at all
      return;
    }
    schedule();
  });
  await listenHere<{ label?: string }>(EVT_REQUEST, (payload) => {
    const label = payload?.label;
    if (!mine(label)) return;
    popouts.add(label);
    last = useStore.getState().project;
    sendTo(label, last);
  });
  await listenHere<{ project: Project; origin: string }>(EVT_PROJECT, (payload) => {
    // only the pop-outs of this window edit its project
    if (!mine(payload?.origin)) return;
    last = payload.project;
    applyRemote(payload.project, { dirty: true });
    // a pop-out may have deleted (or undone) an item that has a tab here
    repairView();
  });
}

/** Pop-out window: mirror its project window and push local edits back (throttled the same way). */
export async function installPopoutSync(label: string): Promise<void> {
  if (!isTauri()) return;
  const { emitTo } = await import("@tauri-apps/api/event");
  const parent = new URLSearchParams(window.location.search).get("parent") ?? label.split("--")[0] ?? "main";
  let last = useStore.getState().project;
  let first = true;
  await listenHere<{ project: Project; origin: string }>(EVT_PROJECT, (payload) => {
    if (payload?.origin !== parent) return;
    last = payload.project;
    applyRemote(payload.project);
    // the blank project this window started with is no state to go back to
    if (first) {
      first = false;
      clearHistory();
    }
  });
  const schedule = makeThrottle(() => {
    const project = useStore.getState().project;
    if (project === last) return;
    last = project;
    void emitTo(parent, EVT_PROJECT, { project, origin: label });
  });
  useStore.subscribe((s) => {
    if (s.project === last || applyingRemote) return;
    // nothing is sent before the project has arrived: the blank start must never replace the real project
    if (first) return;
    schedule();
  });
  await emitTo(parent, EVT_REQUEST, { label });
}
