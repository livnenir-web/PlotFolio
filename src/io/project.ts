import type { Project, ProjectView } from "../model/types";
import { PROJECT_VERSION, defaultGraphDefaults } from "../model/defaults";
import { endEdit, useStore } from "../model/store";
import { addRecent, removeRecent } from "./recent";
import { linkBrackets } from "../model/brackets";
import { useDialogs } from "../app/dialogs";
import {
  appDataDir,
  baseName,
  browserPickFiles,
  ensureDir,
  errorText,
  isTauri,
  joinPath,
  pickOpenFile,
  pickSaveFile,
  readText,
  saveTextAs,
  setWindowTitle,
  shell,
  showMessage,
  stripExt,
  writeText,
} from "./platform";

export const PROJECT_FILTER = [{ name: "PlotFolio project", extensions: ["plotproj"] }];

/** The project plus the current view (tabs, zoom, folder), so it reopens where it was left. */
export function serializeProject(p: Project, view: ProjectView | null = useStore.getState().captureView()): string {
  return JSON.stringify({ ...p, version: PROJECT_VERSION, view: view ?? undefined }, null, 0);
}

export function deserializeProject(text: string): Project {
  return deserializeProjectFile(text).project;
}

export function deserializeProjectFile(text: string): { project: Project; view: ProjectView | null } {
  const raw = JSON.parse(text) as Partial<Project> & { view?: ProjectView };
  const view = raw.view && Array.isArray(raw.view.openTabs) ? { openTabs: raw.view.openTabs, activeTab: raw.view.activeTab ?? null, zoom: raw.view.zoom ?? {}, currentFolderId: raw.view.currentFolderId ?? null } : null;
  return { project: parseProject(raw), view };
}

function parseProject(raw: Partial<Project>): Project {
  if (!raw || !Array.isArray(raw.sheets) || !Array.isArray(raw.graphs)) throw new Error("Not a PlotFolio project file");
  const defaults = { ...defaultGraphDefaults(), ...(raw.defaults ?? {}) };
  // before version 3 a log10 axis could hold the linear default (1) without anyone having chosen it: such files
  // keep the classic 2…9 marks. From version 3 on, 1 is what the user set and stays.
  if ((raw.version ?? 1) < 3) for (const g of raw.graphs) for (const l of g.layers ?? []) for (const a of Object.values(l.axes ?? {})) if (a && a.scale === "log" && a.minorCount === 1) a.minorCount = 8;
  // before version 2, 3D scatters always drew their symbols while `showMarkers` was false: keep them visible
  if ((raw.version ?? 1) < 2) for (const g of raw.graphs) for (const l of g.layers ?? []) for (const p of l.plots ?? []) if (p.type === "scatter3d") p.showMarkers = true;
  // brackets made before they knew their two plots: link each to the groups it stands over
  for (const g of raw.graphs) for (const l of g.layers ?? []) if (l.plots) linkBrackets(l);
  return {
    id: raw.id ?? "project",
    name: raw.name ?? "Untitled",
    version: PROJECT_VERSION,
    sheets: raw.sheets,
    graphs: raw.graphs,
    folders: Array.isArray(raw.folders) ? raw.folders : [],
    defaults,
  };
}

/** Save, and say whether it happened: "canceled" when the user closed the save dialog, "failed" after an error was shown. */
export async function saveProjectResult(as = false): Promise<"saved" | "canceled" | "failed"> {
  // a field that is still being typed in goes into the file
  endEdit();
  const st = useStore.getState();
  let path = st.filePath;
  try {
    if (as || !path) {
      if (!isTauri()) {
        // the browser hands the file over as a download: there is no path to keep, but the project is saved
        const file = `${st.project.name}.plotproj`;
        await saveTextAs(serializeProject(st.project), PROJECT_FILTER, file);
        if (useStore.getState().project === st.project) useStore.setState({ savedRef: st.project, dirty: false });
        useDialogs.getState().showToast(`Saved ${file} to your downloads`);
        void updateTitle();
        return "saved";
      }
      path = await pickSaveFile(PROJECT_FILTER, `${st.project.name}.plotproj`);
      if (!path) return "canceled";
    }
    // the name follows the file; it is set before writing so the file and the window agree
    const name = stripExt(baseName(path));
    const before = useStore.getState().project;
    await writeText(path, serializeProject({ ...before, name }));
    // edits made while the file was being written are not in it: only what was written counts as saved
    const unchanged = useStore.getState().project === before;
    useStore.getState().setProjectName(name);
    if (unchanged) useStore.getState().markSaved(path);
    else useStore.setState({ filePath: path });
    addRecent(path);
    void clearAutosave(); // the saved file is now the source of truth
    void updateTitle();
    return "saved";
  } catch (e) {
    // a disk that is gone, a file that cannot be written: say so, and keep everything as it was
    await showMessage(`The project could not be saved${path ? ` to “${baseName(path)}”` : ""}.\n\n${errorText(e)}\n\nYour changes are still open in this window. Try Save As to put them somewhere else.`);
    return "failed";
  }
}

/** Save (Save As with `as`). Never throws: a failure is shown to the user. True when the project was saved. */
export async function saveProject(as = false): Promise<boolean> {
  return (await saveProjectResult(as)) === "saved";
}

/** A project file read in the browser (picked or dropped): it replaces the open project. */
export function loadProjectText(text: string): void {
  const { project, view } = deserializeProjectFile(text);
  useStore.getState().loadProject(project, null, view);
  void updateTitle();
}

export async function openProject(path?: string): Promise<boolean> {
  if (!isTauri()) {
    const files = await browserPickFiles(".plotproj,.json");
    if (!files[0]) return false;
    loadProjectText(await files[0].text());
    return true;
  }
  let target = path;
  if (!target) {
    const res = await pickOpenFile(PROJECT_FILTER);
    if (!res) return false;
    target = res[0];
  }
  let text: string;
  try {
    text = await readText(target);
  } catch (e) {
    removeRecent(target);
    throw e;
  }
  const { project: p, view } = deserializeProjectFile(text);
  p.name = stripExt(baseName(target));
  // the view last seen on this machine wins over the one stored in the file
  useStore.getState().loadProject(p, target, (await loadViewSidecar(target)) ?? view);
  addRecent(target);
  void updateTitle();
  return true;
}

// ---- last view per file (local, independent of saving) ----------------------------------------------

const VIEWS_KEY = "plotkit.views";
async function viewsPath(): Promise<string | null> {
  const dir = await appDataDir();
  if (!dir) return null;
  await ensureDir(dir);
  return joinPath(dir, "views.json");
}
async function readViews(): Promise<Record<string, ProjectView>> {
  try {
    if (isTauri()) {
      const p = await viewsPath();
      if (!p) return {};
      const { exists } = await import("@tauri-apps/plugin-fs");
      if (!(await exists(p))) return {};
      return JSON.parse(await readText(p));
    }
    return JSON.parse(localStorage.getItem(VIEWS_KEY) ?? "{}");
  } catch {
    return {};
  }
}
async function loadViewSidecar(path: string): Promise<ProjectView | null> {
  return (await readViews())[path] ?? null;
}
let viewTimer: number | null = null;
/** Remember the view of the current file (debounced); called whenever tabs, zoom or folder change. */
export function rememberView(): void {
  const path = useStore.getState().filePath;
  if (!path) return;
  if (viewTimer) window.clearTimeout(viewTimer);
  viewTimer = window.setTimeout(() => void writeView(path, useStore.getState().captureView()), 800);
}
async function writeView(path: string, view: ProjectView): Promise<void> {
  try {
    const all = await readViews();
    all[path] = view;
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 50))) delete all[k]; // keep the file small
    if (isTauri()) {
      const p = await viewsPath();
      if (p) await writeText(p, JSON.stringify(all));
    } else localStorage.setItem(VIEWS_KEY, JSON.stringify(all));
  } catch (e) {
    console.warn("view sidecar", e);
  }
}
/** Subscribe once: the view is remembered as it changes. */
export function installViewMemory(): void {
  let last = useStore.getState().captureView();
  useStore.subscribe((s) => {
    const v = s.ui;
    if (v.openTabs === last.openTabs && v.activeTab === last.activeTab && v.zoom === last.zoom && v.currentFolderId === last.currentFolderId) return;
    last = { openTabs: v.openTabs, activeTab: v.activeTab, zoom: v.zoom, currentFolderId: v.currentFolderId };
    rememberView();
  });
}

export async function updateTitle() {
  const st = useStore.getState();
  // the Windows title bar shows this text (the Mac app and the browser draw the name in the toolbar row instead):
  // name first, then the app, with a star for unsaved changes, as Windows programs do
  if (shell() === "windows") await setWindowTitle(`${st.dirty ? "*" : ""}${st.project.name} - PlotFolio`);
  else await setWindowTitle(`${st.project.name}${st.dirty ? " — Edited" : ""}`);
}

// ---- autosave / recovery -------------------------------------------------

const AUTOSAVE_KEY = "plotkit.autosave";
let autosaveTimer: number | null = null;

/** Each project window autosaves to its own file ("main" keeps the historical name). */
async function autosavePath(): Promise<string | null> {
  const dir = await appDataDir();
  if (!dir) return null;
  await ensureDir(dir);
  const { currentLabel } = await import("../app/windows");
  const label = await currentLabel();
  return joinPath(dir, label === "main" ? "autosave.plotproj" : `autosave-${label}.plotproj`);
}

/** Autosave files of other windows from the last session (for recovery in new windows). */
export async function otherAutosaves(): Promise<string[]> {
  if (!isTauri()) return [];
  try {
    const dir = await appDataDir();
    if (!dir) return [];
    const { readDir } = await import("@tauri-apps/plugin-fs");
    const own = await autosavePath();
    return (await readDir(dir))
      .filter((e) => e.isFile && /^autosave-.*\.plotproj$/.test(e.name))
      .map((e) => joinPath(dir, e.name))
      .filter((p) => p !== own);
  } catch {
    return [];
  }
}

/**
 * Move this window's autosave out of the way (to "autosave-recovered-….plotproj", which a later start also offers),
 * so it can be recovered in a window of its own and this window's autosave never writes over it. Returns where the
 * autosave now is, or null when there is none.
 */
export async function moveAutosaveAside(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    const p = await autosavePath();
    const dir = await appDataDir();
    if (!p || !dir) return null;
    const { exists, rename } = await import("@tauri-apps/plugin-fs");
    if (!(await exists(p))) return null;
    const to = joinPath(dir, `autosave-recovered-${Date.now().toString(36)}.plotproj`);
    try {
      await rename(p, to);
      return to;
    } catch {
      return p;
    }
  } catch {
    return null;
  }
}

export async function autosaveNow(): Promise<void> {
  const st = useStore.getState();
  const text = serializeProject(st.project);
  try {
    if (isTauri()) {
      const p = await autosavePath();
      if (p) await writeText(p, text);
    } else {
      localStorage.setItem(AUTOSAVE_KEY, text);
    }
  } catch (e) {
    console.warn("autosave failed", e);
  }
}

export function startAutosave(intervalMs = 30000) {
  if (autosaveTimer) window.clearInterval(autosaveTimer);
  autosaveTimer = window.setInterval(() => {
    if (useStore.getState().dirty) void autosaveNow();
  }, intervalMs);
  window.addEventListener("blur", () => {
    if (useStore.getState().dirty) void autosaveNow();
  });
}

/** The view stored with the autosave (tabs, zoom) for recovery. */
export async function loadAutosaveView(): Promise<ProjectView | null> {
  try {
    if (isTauri()) {
      const p = await autosavePath();
      if (!p) return null;
      const { exists } = await import("@tauri-apps/plugin-fs");
      if (!(await exists(p))) return null;
      return deserializeProjectFile(await readText(p)).view;
    }
    const text = localStorage.getItem(AUTOSAVE_KEY);
    return text ? deserializeProjectFile(text).view : null;
  } catch {
    return null;
  }
}

export async function loadAutosave(): Promise<Project | null> {
  try {
    if (isTauri()) {
      const p = await autosavePath();
      if (!p) return null;
      const { exists } = await import("@tauri-apps/plugin-fs");
      if (!(await exists(p))) return null;
      return deserializeProject(await readText(p));
    }
    const text = localStorage.getItem(AUTOSAVE_KEY);
    return text ? deserializeProject(text) : null;
  } catch {
    return null;
  }
}

export async function clearAutosave(): Promise<void> {
  try {
    if (isTauri()) {
      const p = await autosavePath();
      if (!p) return;
      const { exists, remove } = await import("@tauri-apps/plugin-fs");
      if (await exists(p)) await remove(p);
    } else {
      localStorage.removeItem(AUTOSAVE_KEY);
    }
  } catch {
    /* ignore */
  }
}
