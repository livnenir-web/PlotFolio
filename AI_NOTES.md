# PlotFolio — notes for AI assistants

Read this before changing PlotFolio. It says what the app is, how the code is organized, the rules that keep it
fast and its exports stable, and how to verify a change. It is shown inside the app (About ▸ Notes for AI
Assistants) and lives at the repository root as `AI_NOTES.md`.

## What PlotFolio is

A desktop plotting app (Mac and Windows, plus a browser build) for a researcher who used OriginLab's Origin: data sheets → graphs with any number of
layers (sets of axes) on a canvas measured in millimeters → curve fitting and analysis → publication-quality SVG/PNG
export at the physical size. One native window per project, pop-out windows for single sheets or graphs, `.plotproj`
JSON project files.

Stack: Tauri 2 (Rust shell, `src-tauri/`), React 18 + TypeScript (Vite), zustand 5 + immer + zundo (undo), an own SVG
renderer (no charting library), Glide Data Grid for the sheet, mathjs for formulas, Levenberg–Marquardt for fits.

## Layout of the code

| Area | Files | Notes |
|---|---|---|
| Data model | `src/model/types.ts`, `defaults.ts`, `palettes.ts`, `figure.ts` | `Project { sheets, graphs, folders, defaults }`. `Graph { canvas, layers, texts, shapes, groups }`. `Layer { frame (mm), axes {x,y,y2,z}, plots, legend, colorScale, fits }`. Units: mm for sizes/positions, pt for fonts and line widths. |
| Store | `src/model/store.ts` | One zustand store per window. `mutate(fn)` edits the project with immer and marks it dirty; `ui` holds selection, `multi` (extra selected objects), tabs, zoom. zundo `temporal` gives undo; `pauseHistory/resumeHistory` wrap multi-step edits. `useStoreEq(selector, eq)` is the custom-equality hook. |
| Layout engine | `src/graph/layout.ts`, `scales.ts`, `ticks.ts`, `customTicks.ts`, `units.ts`, `data.ts`, `matrix.ts` | Pure functions: `layoutGraph(project, graph)` → per-layer `layoutLayer` → scales (`buildScale`, piecewise with axis breaks), tick labels, axis geometry (`axisGeom`), legend geometry, shape/text positions in canvas mm. Everything is cached on object identity (WeakMaps) — see Performance. |
| Rendering | `src/graph/render/GraphSvg.tsx`, `plots2d.tsx`, `Layer3D.tsx`, `heatmapRaster.ts`, `paths.ts`, `colormaps.ts`, `contour.ts` | `GraphSvg` renders a graph from its layout; the same component produces the on-screen SVG (`interactive`) and the exported SVG (not interactive: no hit areas, no `data-drag` wrappers). Exports must stay byte-identical when you touch rendering. |
| Interaction | `src/graph/GraphView.tsx` (large) | Canvas view: selection, lasso, drags (move/resize/rotate/handles), drawing tools, groups, smart alignment guides, grid arrangement, keyboard shortcuts, context menus, toolbar. Move drags set `transform` on `data-drag` groups and commit one store write at pointer-up. Shift during a drag keeps it on a line (`src/graph/constrain.ts`): moves go level or upright (and do not snap), a line end or the end vertex of a polyline turns in 45° steps or slides along its own direction, a rect / ellipse keeps its proportions, a polyline segment being placed keeps to 45° steps. Lines, arrows, polylines and pen strokes carry a shape at each end (`headStart` / `headEnd` with `headStartShape` / `headEndShape`: arrow, circle, square, diamond, bar; `lineEndOf` and `cutPolylineEnd` in `paths.ts`, drawn by `LineEndMark` in `GraphSvg.tsx`). |
| Inspector | `src/graph/inspector/*.tsx`, `src/app/Inspector.tsx` | Right-hand panel editing the selected canvas/layer/axis/plot/legend/text/shape. `upd()` helpers apply an edit to every co-selected object of the same kind (`useCoSelected`). |
| Sheet | `src/sheet/SheetView.tsx`, `ImportDialog.tsx`, `PlotDialog.tsx`, `stats.ts` | Glide grid with header rows Name / Units / Comments / F(x) / sparkline. Column header drag → drop on a graph adds plots (`src/io/columnDrag.ts`, `columnDrop.ts`). |
| Formulas | `src/formula/engine.ts` | Column formulas in mathjs (`A*2`, `log10(B)`, `i` = row index). Parsed/compiled expression caches, partial recalculation of dependent columns (`recalculateSheet` leaves the values and error of every column it does not re-evaluate). Letters are positions: every command that inserts, deletes, moves or duplicates columns calls `remapFormulaReferences(before, after)` so references stay on their columns; a reference to a deleted column becomes `deleted_column` ("Uses a deleted column", empty values). A renamed column takes the formulas that read it by name along (`updateColumn` → `remapFormulaReferences`: the new name, or the letter when a formula cannot use it). Sheet edits go through `onCellsEdited` → `writeTexts`, one undo step per action. The row numbers are the grid's first column: a selection made there selects whole rows (`withRowsOfNumbers`), and Delete row acts on every row the selection touches. `formatCell` writes numbers of twelve digits or more with an exponent, so a cell never shows only their trailing zeros. Number parsing (`toCell`, `importText.ts`): a comma is a thousands separator only in groups of three (`1,234`), otherwise a decimal comma (`1,5`). Formula names take the letters of any alphabet (`λ_max`, `Größe`; the parser's `isAlpha` is widened to match); besides mathjs's functions there are `ln`, `if(cond, a, b)` and the column functions `cumsum(A)` (running sum) and `diff(A)` (change since the row above, first row empty), which `foldAggregates` works out for the whole column and reads back per row; a formula that gives a list instead of one value per row reports `NOT_A_VALUE_ERROR`. Import finds header and units rows (`guessLayout`: counted back from the first row of numbers, so note lines above the table are passed over; a first row of rising numbers after an empty corner cell is the X row of a matrix and becomes the column names, `isMatrixHeader`), reads `n/a`, `#N/A`, `-`, `null` as empty in columns that are otherwise numbers, skips leading `#` / `%` lines, collapses space-aligned columns, splits units only from `Name (u)` / `Name[u]`, and queues several files (`importQueue` in `dialogs.ts`). |
| Fitting / analysis | `src/fit/engine.ts`, `functions.ts`, `runFit.ts`, `FitDialog.tsx`; `src/analysis/signal.ts` | LM fits with standard errors, R², χ², confidence and prediction bands (`predictWithBand`). A fit must not depend on the units of the data (ns written as 1e-9 s, pA as 1e-12 A): the derivative step is fitted to the curve (`jacobian`: shrunk when it would move the curve by more than a thousandth, grown when rounding swallows it), the LM step and the covariance are solved with unit diagonal, the stopping rule is relative to each parameter, and a linear fit of values near 1e±300 is made on y divided by its size. Never add an absolute tolerance or floor there; the test "fits do not depend on the units of the data" fits the same curves from 1e-12 to 1e12 in x and y; fits re-run when their source sheet changes or their source plot is pointed at other columns (never as an undo step of their own, and a deleted report sheet is not recreated). Fixed parameters are stored in `fit.fixed` and held in every retry; a weighted fit leaves out points without a usable Y error (`stats.leftOut`) and reports a weighted R²; new fits are named "<plot> fit" and copy the source plot's `yAxis`. "Fit (preview)" draws its curve over the figure from a store of its own (`FitPreview.tsx`: on screen only, never in the project or an export; the panel sets and clears it). `fit.scale: "log"` fits on log y (`fitCurve` `scale`; default when the Y axis is logarithmic, missing = linear as before; R², χ², residuals and bands follow that scale and the report says so). After every fit `singularity` / `diagnose` (`engine.ts`) look for parameters the data cannot determine: those get no error (`stats.undetermined`, "not determined") and one plain line (`stats.note`) in the panel, inspector and report; "Did not converge" stays for the iteration limit. A fit added with such a note or without converging says so in its toast and scrolls the note into view, and its report reads "Converged: yes, but see Note". The results label (`fit/label.ts`, `FitLabelFields.tsx`): an ordinary text item right of the page (so not exported until dragged onto it), linked by `text.fitId` + `text.fitText` and described by `fit.label`; `applyFit` rewrites it in the same write as the fit, a label whose text no longer equals `fitText` is plain text, `dropOrphanFitLabels` (store `tidy`) removes the linked label of a deleted fit. Built-in functions may name their parameters (`labels`: slope, EC50, Hill slope), shown beside the name in the panel and used in the label; start values for Sine / Damped sine come from the spectrum (`dominantPeriod`). Curve commands compute on the valid points only (`onValidPoints`) and write each result on its own row; new result columns get unique names (`uniqueColumnNames`); spectra share a frequency column only when the frequencies are identical (`SharedAxes`). No `Math.min(...data)` spreads: they throw on large arrays. Smoothing, derivative, integral, FFT, normalize, average, interpolate. The Analysis commands run from a sheet (`AnalysisDialog`, on its selected columns) or from a graph (`CurveAnalysisDialog`, on its curves with the selected ones checked; they may read several sheets and sit in several panels; results become new columns in the sheet the data came from, named after the curve, or a new sheet on request, and are drawn on the figure, which stays in front: a spectrum or a CDF in a new panel). Both share the command settings and math in `src/analysis/ops.tsx`; `graphCurves.ts` picks the plots and says which kinds a command reads (`CurveUse`: curve commands take symbol and line plots, CDF and Statistics also histograms, boxes and bars; a command never falls back from a selected plot it cannot read to other plots). `start.ts` starts every graph-side command (menu bar and right-click menus). Curve math (`an:math`, graph only): each curve + − × ÷ a number or another curve read at the same x. Right-click a plot ▸ Analyze offers the commands that fit it. A command made of several store calls is one undo step through `oneUndoStep` (`store.ts`). Rule from Nir (2026-11-22): the app is plot-centered — operations start from the figure, and every new data set becomes new columns in the same sheet with a telling title. The Mac menu bar cannot dim items, so a sheet-only command chosen on a graph shows a toast (`needsSheet` in `src/app/menu.ts`) instead of doing nothing. |
| Statistics | `src/analysis/compare.ts`, `distributions.ts`, `compareGraph.ts`, `CompareDialog.tsx` | Compare Groups (Analysis menu): t-test (Welch, equal variances, paired), one-way ANOVA with Tukey or Holm-corrected pairs, two-sample Kolmogorov–Smirnov (exact p), empirical CDF (`ecdf`). Pure functions, checked against SciPy values in `compare.reference.json`. `compareGraph.ts` puts the result on a graph: brackets over box-type plots (`withBrackets`) or a line of text above a CDF layer. Opened from a sheet the groups are its columns; opened from a graph (`CompareInit` without `sheetId`) they are the plots of the figure, each with the numbers of its data column, whichever sheets they read. Statistics from a graph is a table over the figure (`StatsDialog.tsx`), from a sheet a report sheet (`sheet/stats.ts`). |
| Excluded points | `src/model/exclude.ts`, `store.excludePoints` / `includePoints` | Right-click a point ▸ Exclude point (or a plot ▸ Exclude points in an x range…). No mask: the value moves from its column to a column "… (excluded)" of the same sheet, on the same row (`column.excludedFrom` = the id of the source column), drawn as a gray hollow plot that is left out of the legend and can be hidden. Fits and analysis read the data column and so skip the point. Include again moves the value back; the column and its plot go with the last point. Formula columns are refused. `pointNear` (GraphView) finds the point, `plotRowIndices` (`graph/data.ts`) its sheet row. |
| I/O | `src/io/project.ts`, `importFiles.ts`, `importText.ts`, `importXlsx.ts`, `images.ts`, `platform.ts`, `recent.ts` | `.plotproj` (JSON, `PROJECT_VERSION`, optional `view` for restoring tabs/zoom), per-window autosave + recovery, CSV/TSV/Excel import, pictures as `image` shapes (data URLs), platform wrappers around Tauri fs/dialog with browser fallbacks. |
| Animation | `src/graph/animation.ts`, `animationPlayback.ts`, `AnimationBar.tsx`, `inspector/AnimationFields.tsx`; `src/export/exportAnimation.ts`, `AnimationExportDialog.tsx` | `graph.animation` (optional): one timeline with three effects that combine — reveal the data over time with the current point marked, turn a 3D view, build the figure up plot by plot, group by group or layer by layer (`buildUp.unit`, steps from `buildUpUnits`). `animationFrame(layout, anim, t)` derives a frame from the cached layout; see Animation below. |
| Export | `src/export/exportGraph.ts`, `csv.ts`, `ExportDialog.tsx` | SVG at physical size, PNG/JPEG at any DPI, clipboard. |
| App shell | `src/app/App.tsx`, `PopoutApp.tsx`, `Toolbar.tsx`, `Sidebar.tsx`, `TabBar.tsx`, `menu.ts`, `windows.ts`, `popout.ts`, `closeGuard.ts`, `dialogs.ts`, `AboutDialog.tsx`, `styles.css` | Menu commands are ids handled by `handleMenu` in `src/app/menu.ts`. The Mac app sends them from the native menu bar (`src-tauri/src/menu.rs`) as a `menu` event, and only the focused window acts; the Windows app and the browser build draw their own menus (`menuModel.ts`, `MenuBar.tsx`). See "Three builds" below. Dialog visibility lives in the `useDialogs` store. |
| Curve groups | `src/model/plotGroups.ts`, `src/graph/inspector/PlotGroups.tsx` | `graph.plotGroups` plus `plot.groupId`: curves that belong together, in one layer or across the layers of a figure. A group folds in the layer's Plots list, is hidden and shown as one (`setGroupShown` remembers which curves were shown), is selected as one for editing (`store.selectMany`: the plot inspector already edits every selected plot) and can color its curves (`group.colors`: a palette, shades of one color or a colormap, applied per layer in drawing order). `tidyGroups` runs at the end of every graph update in the store and keeps membership, order and colors consistent. |
| Panels | `src/graph/panels.ts`, `PanelsDialog.tsx` | A grid of panels in one step. `panelBox` measures a layer with its tick labels, titles, legend and color scale (free labels and drawings do not count: they move with their panel, `movePanel`); `arrangePanels` lines the data areas up per column and row, keeps `gap` mm of white space between the measured boxes, and widens the page (never shrinks it) when the grid needs it. The Grid button uses it when the selection is layers only (other selections keep the plain grid); Graph ▸ Panels… (`makePanels`) adds the missing empty panels and, on request, letters above each panel (ordinary text labels; a second run rewrites them). A panel that reaches higher than the label's room (a long Y title) gets the letter above its box, and Panels… opens with the labels the figure has (`panelLabelsOf`). Both work on a copy (`withPanelsArranged` / `withPanels`) and copy once more before storing: layouts are cached on object identity, so an object that was measured and then moved must never reach the store. Pasted and duplicated layers land below the figure, as Add Layer does. |
| Start screen and gallery | `src/app/StartScreen.tsx`; `src/sheet/PlotDialog.tsx`, `PlotKindIcon.tsx`, `plotPreview.ts`, `src/graph/plotKinds.ts` | An untouched project shows the start screen in place of the empty sheet (`useShowStart`: no file, no graph, no data, not put away for this `loadSeq`). Plot Columns is a gallery of plot kinds (`PLOT_KINDS`: a plot type plus an optional `apply` variant) with a preview drawn by `GraphSvg` from a throw-away graph (`previewGraph`); a sheet of more than `PREVIEW_ROWS` rows is previewed from an even sample of its rows (`previewSample`; the figure itself reads every row) and opens on Line. Error columns are paired by name before position (`yErrorColumnOf`: "Force error" goes to Force, not to the column before it; the errors of the X column are not ticked as a curve). A plot name or axis title nobody edited follows the plot when its source column is changed in the inspector (`automaticNames` / `followSourceNames` in `store.ts`). |
| Rust | `src-tauri/src/lib.rs`, `menu.rs`, `Cargo.toml`, `tauri.conf.json`, `tauri.windows.conf.json`, `capabilities/default.json` | Mac menu bar and its Open Recent; opening a `.plotproj` from outside (Mac: `RunEvent::Opened`; Windows: the command line, and `tauri-plugin-single-instance` for a second double-click), routed by `deliver_open` to the focused project window; `OpenFiles` registry (one window per file), NSDocumentController recent documents for the Dock menu, `force_quit`. |

## Conventions and rules

- **Look ("Instrument")**: neutral surfaces, hairlines, corners of 3–4 px, numbers in tabular figures. The accent
  color only marks what is selected (a thin line on the sidebar item, the tab, the chosen segment) and the one main
  button of a view; nothing else is colored. All colors are the CSS variables at the top of `src/app/styles.css`
  (light, plus one dark block written twice: for `data-theme="dark"` and for the system setting). The accent and
  Light / Dark / Auto are chosen in Settings ▸ Appearance (`src/app/appearance.ts`, kept in localStorage, not in the
  project; `initAppearance` runs before the first render and sets `data-theme`, `--accent-l` and `--accent-d`).
  In the dark mode the tools are graphite and the figure's page keeps its own color, so it is the only bright thing
  on screen. Floating surfaces (menus, dialogs, previews) use `--pop-bg`, color swatches `--swatch-border`; never
  hard-code a light or dark color for the app's own surfaces.
- **Explanations live on hover**, not on the page. How-to text goes into the `title` of the control or `Row` it
  explains, or — for a whole section — into the `info` of its `Group` (a small "i" in the section title), or — for a
  whole dialog — into the `info` of its `Dialog` (an "i" next to the title).
  `TooltipLayer` (`src/ui/Tooltip.tsx`, mounted once per window) shows every `title` / `data-tip` in the app's own
  tooltip. Only text that reports a state stays visible, with class `note` ("No plots yet", "Editing 4 plots
  together"); class `hint` is for units and short labels next to a field.
- **Hidden layers** (`layer.hidden`, set with `setLayerShown` / `soloLayer` in `src/model/figure.ts`): a hidden
  layer stays in `graph.layers` (the Figure inspector's Layers list, with a tick like the plots of a layer) but
  `layoutGraph` leaves it out, so drawing, clicking, snapping, export, thumbnails and animation never meet it. Code
  that walks `graph.layers` to decide what is *on the figure* (analysis defaults, animation lists, where a new plot,
  text or shape goes) uses `shownLayers(graph)` / `defaultLayer(graph)` instead; code that edits the figure's
  content (palettes, fonts, groups, tidy) keeps walking all layers. Inspectors of a hidden layer, or of anything in
  it, show `HiddenLayerNote` with a Show button. A plot's own `visible` and its layer's `hidden` are independent.
- **What goes with a hidden plot**: tick a plot off through `setPlotShown(layer, plot, shown)` (`src/model/figure.ts`),
  never by writing `plot.visible`: it takes the fit curves made from the plot along (`fit.sourcePlotId`), which keep
  their own tick and can be shown alone afterwards. Significance brackets know their two box-type plots
  (`shape.between`, `src/model/brackets.ts`): `placeBrackets` runs at the start of the layer layout and puts each
  bracket over where its plots stand now, or leaves it out while one is hidden, so the stored shape is never
  rewritten (`ll.layer` is then a copy of the stored layer). Brackets of older files are linked when the project is
  opened (`linkBrackets`); `tidy` in the store drops the brackets of deleted plots. Code that copies a layer gives
  its plots new ids with `renewPlotIds`, which carries these two references along.
- **Lists select, double-click opens**: in the layer inspector's Plots list a click selects plots (⌘ / Shift for
  several) for Group and "Edit together"; a double-click opens the plot's (or the group's) details. Toolbars use
  frameless buttons; a toggle that is on looks like a pressed key (`.on`), and only the main action is filled.
- **Project manager** (`Sidebar.tsx`): one "+" menu for new items, a name filter behind the search button, and a
  small live picture of a figure (`GraphPeek`) while the pointer rests on its name.
- **Inspector structure** (one rule): objects with many settings have tabs, objects with few show everything.
  Figure (Figure / Style / Animation), layer (Plots / Axes / Layout), axis (Scale / Labels / Style) and plot
  (Style / Data / Labels) pass `tabs` to `InspectorPanel`; a `Group` shows under its `tab` (the first tab when it
  names none, `"*"` under all), and `InTab` sets the tab for sections rendered by other components. Under a tab
  the titled Groups fold, one open at a time; a tab's only section is always open. Text, legend, shape, color scale
  and column have no tabs and never fold. A one-line setting goes in an untitled `Group` (always visible) instead
  of a section of its own. `showInspectorTab(kind, tab)` brings a tab forward from elsewhere.
- **Field edits** (`TextField`, `NumberField`): a field applies every keystroke with history paused, and the whole
  edit is one undo step. The edit is registered with `beginEdit(end)` in the store and keeps the `onCommit` it
  started with. Whatever moves on ends it first through `endEdit()`: `setSelection`, `selectMany`, the tab
  actions, `pauseHistory()` (drags), `undo` / `redo`, and the field's own blur, Enter, Escape or unmount. So a value
  always lands on the object it was typed for and history is never left paused. `endEdit` records the step itself
  (project before the edit, then after), so a field needs no "put the start value back" logic. Never call
  `temporal.pause()` directly. While focused, `TextField` / `NumberField` keep the typed text; when the edit ends
  they show what is actually stored (a clamped or refused value never stays on screen). ⌘Z / redo in an inspector
  field that holds no typing of its own (a number field opens its edit on focus, so after Tab the next field is
  focused but unchanged) is the app's undo, not the browser's text undo (`appUndoKey` in `Fields.tsx`,
  `undoGoesToApp` in `menu.ts`, `hasOpenEdit` in the store); the field is blurred first. Fields in dialogs keep the
  text undo. `NumberField allowEmpty`
  means "empty = automatic" and commits `null`. `min` / `max` on a `NumberField` are kept by the field: a number
  outside them is not applied while it is typed, and the nearest limit is applied when the edit ends, so give every
  size, width and count its limits there (`MAX_CANVAS_MM`, `MIN_EXPORT_DPI` / `MAX_EXPORT_DPI` in `defaults.ts`). Sliders and color swatches that write the store use `RangeInput` /
  `ColorInput` (or `ColorField` / `OpacityField`) from `Fields.tsx`: one drag or one color-panel visit is one undo
  step; a raw `<input type="range">` or `type="color"` would make one step per notch.
- **Every inspector is keyed by its object** (`key={layer.id}` and so on in `GraphInspector` and `Inspector`), so
  no field text or local state carries over when another object of the same kind is selected.
- **"Same style as X axis"** (`axis.sameAsX`) shares the look only: the keys in `AXIS_STYLE_KEYS` (`layout.ts`:
  fonts, tick direction and length, line width and color, title gap). Range, tick counts, labels, mirror and grid
  are always the axis's own, and the inspector shows them so. Unticking copies the look of X into the axis
  (`axisLookOf`), so nothing changes on the figure.
- **Quitting**: ⌘Q is our own menu item and sends "plotkit:quit"; every project window then closes itself or asks
  about its unsaved changes, and the app exits with the last window. A quit that does not come from the menu (Dock ▸
  Quit, logging out, `quit` from a script) goes to AppKit, and the window library's app delegate has no
  `applicationShouldTerminate:`. `quit_guard` in `lib.rs` adds one: while a project window is open it declines and
  sends the same event. To test without touching the real autosave, start the binary with `HOME` set to a
  scratch folder and send `osascript -e 'tell application id "com.nirlivne.plotfolio" to quit'`.
- **Units**: positions and sizes in mm (`fmtMm` formats them for SVG), fonts and strokes in pt (`ptToMm`). Canvas
  origin is top-left. Objects with `coord: "data"` are stored in axis values and converted through the layer layout.
- **Performance** (keep it): derived data is cached on identity — `getPlotData` per plot, `layoutLayer` per
  `(layer, project.sheets)`, `layoutGraph` per `(graph, sheets)`, text measurement per string, isolines per matrix,
  heatmap rasters by a translation-invariant key. `LayerG`, `PlotG`, `AxisG`, `LegendG`, `ShapeG`, `TextG`,
  `CellsG` are `React.memo`. Never write the store per pointer move for a pure move; preview with transforms and
  commit once. Dev globals `window.__layoutStats` / `window.__renderStats` count cache hits and renders.
- **Undo**: one user action = one undo step. Wrap multi-write actions in `oneUndoStep(fn)` (it can be nested), in
  `pauseHistory()` … `resumeHistory()`, or batch them into a single `mutate`. Opening or starting a project clears
  the history. Changes that are not edits of their own (the project name taken from the file on Save, folding a
  folder, a column width) go through `rewriteEverywhere` in `store.ts`: no undo step, and undo keeps them.
  `repairView()` keeps tabs and the current folder consistent after undo, redo and a project from another window.
  Automatic writes that follow from an edit (the refit of a fit, `applyFit(req, "refit")`) are made with history
  paused and only when the result differs, so one ⌘Z takes data and fit back together and redo survives.
  A drag that writes live with history paused puts the stored geometry back exactly (`orig`) before its one
  recorded write: shape handles, crop handles.
- **Multi-selection**: `ui.selection` is the primary object, `ui.multi` the others. Inspector edits go to all
  co-selected objects of the same kind through the `upd` helpers; group membership lives in `graph.groups`.
  Rule from Nir (2026-12-01): every command acts on the whole selection, never on the primary object alone. Check
  `multi` (or the list's own picked rows) before a single-object branch: Delete (`deleteSelection`), the order
  commands (`movePlots` / `moveShapes` in the store), the inspector's Delete / Order buttons, and drags in lists —
  `reorderRow(…, companions)` with `moveItems` / `stepItems` in `src/ui/reorder.ts` move the picked rows as one
  block (Plots list: also the arrows and the Visible checkbox; sheet: dragging one of several selected column
  headers, `moveColumns`, with the selection read at pointer-down because the grid narrows it on press).
  Shapes and texts are matched by layer id + id: a duplicated layer keeps the ids of its objects.
  In the shape inspector stroke edits go to every selected shape and fill edits to every selected shape with an
  inside (`updAll`, `updFill`), whatever their kinds; the other fields to the shapes of the same kind (`upd`).
  The grid theme needs plain rgba colors (`tint` in `gridTheme.ts`): it cannot read `color-mix()`.
- **Multi-window**: labels are `main`, `project-<id>`, and pop-outs `<parent>--graph-<id>` / `--sheet-<id>`. Anything
  emitted to a window must use the parent/current label. Menu listeners act only when the window is focused.
  Listen to events meant for one window with `getCurrentWebviewWindow().listen`, never a plain `listen()`: in
  tauri 2 an `Any` listener also hears `emitTo` sent to other windows. Project payloads carry the sender's label in
  `origin`; a project received from the other window is applied with history paused and is never an undo step.
  When the main window opens a file at launch, an old `autosave.plotproj` is renamed `autosave-recovered-*` and
  offered in its own window, so nothing overwrites it.
- **Text from data in markup fields**: column, sheet and category names are data. Put them into plot names, legend
  entries, axis titles and tick labels through `escapeMarkup` (`src/model/markupEscape.ts`), `columnPlotName` or
  `axisTitleFor` (name escaped, units kept as markup). `columnDisplayName` is plain text. The other way round,
  a plot name shown in a list, menu, tooltip or used as a column / sheet name goes through `markupToPlain`.
  Markup: `^`/`_` take a signed number whole (`cm^-2`), and `\letters` uses the longest known name (`\mum` = μm).
- **Figure keys and menus**: figure keys do nothing while a dialog is open (`dialogOpen()` in `src/ui/Dialog.tsx`).
  A context or toolbar menu takes Escape in the capture phase, so Esc only closes the menu; window key handlers
  return early on `e.defaultPrevented`. Click-versus-drag limits on the canvas are screen pixels (`CLICK_PX`). New
  labels, shapes, pictures, pastes, functions and dropped columns go to `targetLayer(graph, selection)`
  (`addData.ts`), never to a hidden layer. Committing an empty label deletes it. Duplicate copies the selection
  without touching the clipboard; repeated pastes of one clipboard step further each time.
- **Never auto-hide** (rule from Nir, 2026-12-10): draw every tick label, legend entry and data label the user
  asked for and give controls instead. Points inside the frame draw their symbols, caps and labels unclipped
  (the clip sits inside each plot group, `Clipped`); lines, fills and bars stay clipped.
- **Exports**: `GraphSvg` without `interactive` must produce the same markup as before your change unless the
  change is intentional. Compare the SHA-256 of `__svg(project, graph)` before and after. PNG and JPEG files carry
  their dpi (`pngWithDpi` / `jpegWithDpi`: pHYs chunk, JFIF density); the canvas limit is 16384 px per side
  (`maxRasterDpi`), and the export dialog says so instead of failing.
- **Ticks**: `formatTickLabels` chooses the notation once per axis or color scale (all power notation or none;
  zero is "0"). Log axes: 1-2-5 labels on short ranges; a typed Major step counts powers of the base. Custom ticks
  travel as `scale.customValues` / `customReplace` and get the decimals they need. Tolerances are relative to the
  step or range, never absolute. Axis ranges are stored unflipped; "Reversed" flips them. A switch to a log type
  replaces non-positive limits (`positiveLogLimits`) and clears the major step.
- **Bars and boxes**: a bar's category is its sheet row (`pointOfRow`), so a missing value leaves its category
  empty. Bars and boxes feed the range of their own value axis (`valueAxisOf`). On log axes, bars and histograms
  start at the frame edge (`logFloor`) and the automatic range uses positive data.
- **Project files**: add new optional fields to the types; never rename or remove fields without a migration in
  `deserializeProjectFile`. Old files must open. When an existing field starts to mean something different, bump
  `PROJECT_VERSION` (`defaults.ts`) and migrate older versions in `parseProject` (`io/project.ts`), so old figures
  draw as before — e.g. version 2 turns `showMarkers` on for 3D scatters, which always drew their symbols before;
  version 3 keeps "1 minor tick" on a log10 axis (older files held 1 as an untouched default and open with 2…9).
- **Animation**: a frame is never laid out again and never written to the document. `animationFrame` returns the
  layout itself when nothing is animated, otherwise a copy in which only the touched layers are new objects, with
  `ll.anim` (`LayerAnim` in `layout.ts`: interpolated end points, fades, current-point symbols, cursor, values).
  The renderer reads `ll.anim` only where it is set, so a figure without animation exports byte-identical markup,
  and picture exports of an animated figure show it complete. The playback position (`usePlayback`) is per window
  and transient: playing or scrubbing must not dirty the project or add undo steps. The preview and the export use
  the same `frameSchedule`, so they show the same frames. Video is H.264 through WebCodecs (`mediabunny`), GIF
  through `gifenc`; both are imported only when an export starts, and MP4 is offered only if `canExportMp4` says
  the system can encode it.
- **Shortcuts** (`src/app/shortcuts.ts`, `shortcutKeys.ts`, `ShortcutsDialog.tsx`): every command with a possible
  shortcut is in one registry, built from `WEB_MENUS` plus `EXTRA` (graph-view commands without a menu item). The
  user can change any that is not `fixed` (copy, paste, undo …) in Shortcuts and Gestures (About menu, or `?`);
  the choices live in localStorage on this computer (`plotfolio.shortcuts.v1`), never in the project, and "Restore
  default settings" clears them. Never compare `e.key` for a command key: `installShortcutKeys` (main window and
  pop-outs) turns a key press into a combo by key position (`comboOf`), finds the command (`commandForCombo`) and
  calls `handleMenu(id)`; commands that need the graph view's selection are forwarded as a `plotkit:graph` event.
  Show a shortcut with `keyHint(id)` / `keyHintSuffix(id)` so labels follow the user's choice, and other keys with
  `formatKeys("Mod+V")`, `MOD_KEY`, `ALT_KEY` (`menuModel.ts`): never write ⌘ or ⌥ in a string, the Windows app
  shows Ctrl and Alt. In the Mac app the menu bar owns shortcuts that include ⌘ (`syncNativeMenu` → Rust
  `set_menu_accelerators`) and the page skips those; in the Windows app and the browser the page handles all of
  them. Keys without ⌘ (Space, `?`, `,`) are always handled by the page so they never swallow typing. Only
  editing keys stay hard-coded in `GraphView` (arrows, Delete, Enter, Esc, ⌘A/⌘C/⌘V, hold L). The status bar
  under a graph shows the gestures for the current selection (`gestureHint` in `GraphView`).
- **UI text**: plain sentences, no jargon in tooltips; hints explain what a control does to the figure. British
  spelling on screen ("Color", "Color scale", "color map"); the data area of a layer is its "Figure size".
- **Inspector rows** must fit the inspector at its minimum width (260 px). A field with a set width keeps it
  (`.row .input[style*="width"]` is `flex: none`) and sliders and unsized fields take the slack, so do not put more
  fixed-width controls in a `Row` than fit; give a row of buttons or checkboxes the `wrap` prop; long labels wrap.
  After adding rows, check that nothing is cut off at 260 px (select each kind of object and open every section).
- **Graph view chrome**: the toolbar is one line that scrolls sideways when the window is narrow; tools for a
  multi-selection live in `.selection-bar`, laid over the top of the canvas so the figure does not jump; sizes and
  the layer-mode hint are in the status bar under the canvas (`.statusbar`, as in the sheet view).
- **Dev helpers** (browser preview only): `window.__store`, `__importFile`, `__svg`, `__raster`, `__layoutStats`,
  `__renderStats`, `__playback` (animation position: `seek(graphId, frame)`), `__animFrame`, `__animBlob`
  (encode an animation to a Blob), `__canMp4`.

## How to work on it

```bash
npm install
npm run dev                # Vite preview in the browser (file dialogs fall back to downloads)
npm run tauri dev          # native app with hot reload (needs Rust: ~/.cargo/bin on PATH)
npm run typecheck          # tsc --noEmit
npx vitest run             # unit tests (scales/breaks, layout cache, formulas, fitting, signal, export, animation, shortcuts)
npm run tauri build        # Mac → src-tauri/target/release/bundle/macos/PlotFolio.app
npm run tauri build -- --bundles nsis   # Windows → src-tauri/target/release/bundle/nsis/PlotFolio_<version>_x64-setup.exe
(cd src-tauri && cargo test --lib)      # the shell's own tests (command-line files, Windows path comparison)
```

Checklist for a change: typecheck, tests, exercise the feature in the preview (synthetic pointer events are fine;
the hidden browser pane throttles `requestAnimationFrame`, so do not await frames in scripts), compare export hashes
if rendering changed, rebuild the app. The owner tests the Mac app by hand; say what you could not verify.
`http://localhost:1420/?shell=windows` (dev server only) shows the Windows menus, key names and spacing in a
browser on any computer; it cannot show the Windows title bar, file dialogs or windows.

### Morning tests (`qa/`)

A scheduled session tests the app three mornings a week (Monday, Wednesday, Friday) and proposes the three most useful changes; `qa/PLAYBOOK.md` is
its procedure. The same tools serve any change: `qa/lib/app.mjs` drives the dev build in an invisible browser
(Playwright, WebKit by default; real screenshots, the app's own export code, no window on screen) on a server
of its own (`node qa/lib/server.mjs start`, port 1431), and `node qa/data/generate.mjs` writes experiment-like
sample files with their known answers (`qa/data/out/truth.json`) to check fits and statistics against. Findings
live in `qa/log/` (not in git); `node qa/lib/log.mjs list` shows them.

## Three builds: Mac, Windows, browser

One code base. `shell()` in `src/io/platform.ts` says which build is running; `isTauri()` only says whether there
is a desktop shell (files, windows, autosave on disk). Ask `isTauri()` for what the shell can do, and `shell()` /
`hasNativeMenu()` for how things look and where the menus are. `<html data-shell="mac|windows|browser">` carries
the same answer to `styles.css`.

| | Mac app | Windows app | Browser |
|---|---|---|---|
| Menus | native menu bar, `src-tauri/src/menu.rs` | drawn in the page: `WINDOWS_MENUS` in `menuModel.ts` (File … Help, Settings and Exit in File, Alt + first letter opens a menu, F10) | drawn in the page: `WEB_MENUS` (Mac-style, with a "PlotFolio" menu) |
| Shortcuts with ⌘ / Ctrl | the menu bar acts on them | the page (`shortcutKeys.ts`); Redo is Ctrl+Y, full screen F11, help F1 | the page, minus keys the browser keeps |
| Title bar | the toolbar row is the title bar (traffic lights, drag region, project name) | the Windows title bar, with the name as window title ("*Name - PlotFolio"); the toolbar row holds menus and buttons | none |
| First window | `tauri.conf.json` | the same with `tauri.windows.conf.json` merged over it | – |
| Open a project from outside | `RunEvent::Opened` | command line at start, `tauri-plugin-single-instance` afterwards | `?project=` URL |

Windows specifics, all in code comments where they live: `installWebviewKeyGuard` (`shortcutKeys.ts`) stops
WebView2's browser keys (F5 reload, Ctrl+P, Ctrl+F …), a lone Alt press and the web view's right-click menu;
`macWindowChrome` (`windows.ts`) keeps the Mac-only window options away from Windows; `joinPath` / `baseName`
(`platform.ts`) keep backslash paths intact; `allow_project_file` (`lib.rs`) lets the page read a project that
arrived by command line or the recent list from any drive. Target: Windows 10 and 11, 64-bit (Tauri 2.12 does not
run on Windows 7).

### Building and testing on a Windows PC

Needs Node 20 or later, Rust (`rustup`, the default MSVC toolchain) and the "Desktop development with C++" part of
the Visual Studio Build Tools. WebView2 is part of Windows 10/11.

```bash
npm install
npm test
npm run tauri dev                        # the app with hot reload
npm run tauri build -- --bundles nsis    # the installer, under src-tauri/target/release/bundle/nsis/
```

State on 2026-11-22: written and type-checked on a Mac (`cargo check --target x86_64-pc-windows-msvc`, unit tests,
the `?shell=windows` preview). **Nothing has run on Windows yet.** First things to check there, roughly by risk:

1. It builds, installs (SmartScreen: More info → Run anyway) and starts; the window has the Windows title bar and
   the File … Help row under it, with no empty strip at the left.
2. Double-click a `.plotproj` with PlotFolio closed, then another with it open (one app, second window or the
   blank window reused; the same file again brings its window forward).
3. Open and save on another drive or a network share; File ▸ Open Recent after a restart.
4. Menus by mouse, by Alt+F / E / D / A / G / V / H and F10, arrows, Enter, Esc. Alt+F4 and File ▸ Exit with
   unsaved changes ask first.
5. Ctrl+S / N / T / R / Y, F11, F1; F5 and Ctrl+R must not reload the page; right-click on empty areas shows no
   browser menu. Alt-drag on a layer zooms and the next key press is not swallowed; Ctrl+wheel zooms the canvas
   only.
6. New project window, pop-out window, a column dragged from a sheet window onto a graph window.
7. Copy as PNG / SVG, paste; export PNG, SVG, MP4, GIF, PNG frames into a folder; drop a CSV on the window.
8. Dark mode follows Windows; text and scroll bars at 125 % and 150 % display scaling.

Known and left alone: Helvetica and Helvetica Neue do not exist on Windows, so a figure that uses them is drawn
in the fallback font there (Arial).

## Where to add things

- A new plot style: `types.ts` (plot options) → `layout.ts` (geometry) → `plots2d.tsx`/`GraphSvg.tsx` (drawing) →
  `inspector/PlotTypeFields.tsx` (controls) → defaults in `defaults.ts`.
- A new axis option: `Axis` in `types.ts` → `scales.ts`/`axisGeom` in `layout.ts` → `AxisG` → axis rows in
  `GraphInspector.tsx`. Custom ticks (`customTicks`, `customTicksMode`) are merged into `scale.major` in
  `buildScale`; their labels travel as `scale.customLabels`.
- Tick labels and axis titles. Rule from Nir (2026-12-10): the layout never hides a tick label. Every major tick
  has its label even where labels run into each other; what to do about that is the user's choice (fewer ticks,
  `labelEvery`, an angle, a smaller font, moving a label). Do not bring back automatic thinning. On flat (2D) axes
  the title, the tick labels together and single tick labels can be moved by dragging them: `axis.titleOffsetMm`,
  `axis.labelOffsetMm` and `axis.labelNudges` (one entry per tick value, on top of the offset of all), each in canvas
  mm from where the layout draws the thing, written only through `placeAxisPart` / `resetAxisPart`
  (`model/figure.ts`). They are the axis's own, never shared by "Same style as X axis", and the layout positions
  (`labelPos`, `titlePos`) do not depend on them: `axisGeom` only carries them along (`labelDx` … `titleDy`,
  `TickLabel.dx/dy`) and lets the axis box follow. `AxisG` marks its hit areas with `data-axis-part` (`title`,
  `labels`, and `label` for a label that was moved on its own); a press there starts the `axisPart` drag in
  `GraphView` (⌥ / Alt on the labels: only the one under the pointer), previewed with a transform like every move.
  Inspector: "Moved X · Y" rows with Reset under Labels; right-click an axis ▸ Put the title / tick labels back.
- A whole-figure edit (every text style, every plot color): helpers in `src/model/figure.ts`, UI in the
  `FigureGroup` of the canvas inspector. Palettes are listed in `src/model/palettes.ts` (also used by Settings).
  Plot styles (`plotStyleOf` / `applyPlotStyle` / `applyStyleToPlots` and the style clipboard) live there too.
- Inspector sections: in a panel with tabs every titled `Group` folds; the open section per panel kind and tab is
  kept in `useInspectorSections` (localStorage, key `kind/tab`). Give a Group an `id` when its title changes with
  the selection or is not plain text. Plot and Axis panels apply edits to every co-selected object.
- Bars: width, stacking and direction are read from the first bar plot of the layer (`BarFields` writes them to
  all bar plots); per-plot color mode (plot / per category from `ll.palette` / color-by column), hatch patterns
  (`<pattern>` defs inside the plot group, ids from `barPatternId`) and value labels reuse `plot.labels`.
- Dates (`src/model/dates.ts`): a date column stays text in the sheet (year first: `2026-01-05`, `2026-01-05 08:30`;
  `isDateColumn`). As the X column of a plot its cells are read as days since 1970-01-01 (`xReader` in `graph/data.ts`),
  so points stand by elapsed time and fits, derivatives and integrals run in days. An axis with
  `numberFormat: "date"` puts its ticks on calendar steps (`dateStepFor`, `dateTicks`, in `buildScale`; a typed major
  step is in days), rounds its automatic range to them (`dateDomain`) and writes them as dates (`formatDateTicks`: the
  year, the month or the day is named once, on the first tick and where it changes). Plot Columns makes such an axis
  for a date column ("Dates: By date", the default, in a layer that is empty or already has a date axis) or places the
  points row by row as for any text column ("By row", `opts.xByRow`). The axis inspector shows From and To as dates.
  Day-first and month-first spellings are not read as dates: they cannot be told apart.
- Histograms of several groups (`comparableHistograms`, `sharedBinRange`, `plotBins` in `graph/data.ts`): several
  histograms made together start with `histogram.sharedBins` (one automatic range, that of all their data, so equal
  bin settings give equal edges; the inspector's "Same bins for all" sets a bin setting on all of them) and
  `fillOpacity` 0.5. Read a histogram's bins through `plotBins` (layout, fits), never `histogramBins` alone. A single
  histogram is as before.
- Reference lines: a shape of kind `line`, `coord: "data"`, with `span: "h"` (at the Y value `y1`) or `"v"` (at the X
  value `x1`). `layoutLayer` draws it from edge to edge of the data area whatever the other coordinates say, its value
  counts towards the automatic range of its axis (`withRefLines` in `plotAxisExtent`), and `label` is written above its
  right end (h) or right of its top (v). Made from the Draw menu (middle of the range), the data area's right-click
  ("Horizontal line here", at the pointer, rounded by `roundAt`) and the axis's right-click; it has no handles, a drag
  moves its value, and the shape inspector shows "At Y / At X" and the label instead of end points. A line whose value
  the axis does not show now (zoomed past it, inside a break, 0 on a log axis) is left out of the layout like data
  outside the range (`onScale`; `ll.layer` is then a copy without it) and comes back with its value; on a log axis a new
  line's value is rounded to two digits of itself (`roundAt(…, log)`).
- Right-click on an axis (`axisMenu` in `GraphView.tsx`): Scale, Reversed, Rescale to the data, Add break, Unlink,
  a line at a value, Grid lines, Line on the opposite side, Edit title, Put back, Hide axis, Axis settings…. The scale
  switch and the new break are the same code as in the inspector (`graph/axisEdits.ts`: `limitsForScale`,
  `switchAxisScale`, `addAxisBreak`). The legend's menu: Show active plots, Border, Background, Columns, settings.
  Unlink (menu and inspector) goes through `withUnlinked` (`panels.ts`): on a copy, it measures the panel before and
  after and moves the panels below (X) or the row to its right (Y) by what the restored labels need.
- A new drawn object: `ShapeKind` → `shapeGeometry`/`shapePointsMm` in `layout.ts` → `ShapeG` → `ShapeInspector`
  → drawing tool in `GraphView.tsx` (`drag.kind === "draw"`, `finishPoly`).
- The app icon: drawn by `scripts/make-icon.py` (two volcanoes as a 3D surface; its header lists the steps from
  the drawing to the icon files in `src-tauri/icons/`, and to `public/favicon.png` for the browser tab).
  The script also writes the same icon with fumes standing over the craters (`docs/icon/plotfolio-icon-fumes*.svg`):
  since 0.5.1 this is the icon of the apps, the browser tab and the README's install strip.
  `scripts/make-animated-icon.py` makes the moving version for web pages
  (`docs/icon/plotfolio-icon-animated.svg`, used on nirlivne.com and at the top of the README). The look of the fumes is set once, in
  `make-icon.py`. The animated icon is built on `docs/icon/plotfolio-icon-512.png`, the icon WITHOUT fumes: keep
  that file plain, or the moving fumes are drawn over still ones.
- The landing part of `README.md` (what a visitor of the GitHub page sees first): its pictures are in
  `docs/readme/`; the buttons and install strips are drawn by `scripts/make-readme-art.py`, whose header says how
  the others were made. GitHub shows only plain images and simple HTML there: no styles, no scripts.
- A new menu command: id in `menu.rs` (Mac menu bar) **and** in `src/app/menuModel.ts` (the menus the Windows app
  and the browser build draw with `MenuBar.tsx`; Data, Analysis and Graph are shared by both layouts, the other
  menus are written per layout) → `handleMenu` in `menu.ts`. Give the entry a default `keys` shortcut only if
  browsers let a page use it (not ⌘N/⌘T/⌘W/⌘R/⌘L/⌥⌘I); a default for the desktop apps only goes in
  `DESKTOP_DEFAULTS` in `shortcuts.ts`. Nothing else is needed for the key: see Shortcuts below.
  Browser Edit commands (cut/copy/paste/select all) go through `editCommand` in `menu.ts`; sheet paste uses
  `sheetPasteRef` because the grid ignores synthetic paste events.
- A new analysis: `signal.ts` + `ops.tsx`, then `CurveAnalysisDialog.tsx` (from a graph, the main way) and
  `AnalysisDialog.tsx` (from a sheet); menu id `an:<op>` in both menus and in `GRAPH_OPS` (`analysis/start.ts`).
- Peaks (`src/fit/peaks.ts`): a sum of Gaussians or Lorentzians on a baseline, named by its function id
  (`peaks:gauss:2:line`), so a stored fit re-runs with nothing else saved. Parameters per peak: center, height, FWHM;
  the area and its error follow from the covariance (`peakAreas`). Start values come from the data (`guessPeaks`, one
  peak at a time where most is left over; `countPeaks` stops by BIC) or from clicks (`guessAt`; `rangePick` with
  `point: true`). `fit.showPeaks` draws the single peaks (`peakComponents`, not stored). "Label peaks" writes data-tied
  texts with `text.peakOf`: their text follows a refit until edited by hand (`syncPeakLabels`); their place is the
  user's, and a refit that moves a peak moves its label by as much (center and height), so it stays over the peak.
  Histograms can be fitted with any function: `fitData` in `runFit.ts` gives a fit the bin middles and heights; read a
  plot for fitting through it, never through `getPlotData`. A new histogram starts with `startBinCount` bins.
- Numbers with errors (`formatValueError`, `digitsForError` in `fit/label.ts`): the digits the user chose are the
  least; a value is never rounded coarser than its error, in the equation too.
- Average Curves makes one mean per group in one run (`analysis/replicates.ts` reads the groups from the names, only
  when they clearly form groups; the user edits them in the dialog). The mean's column carries `averaged`, so it is not
  ticked the next time. Rows picked in a layer's Plots list count as the selection for the Analysis commands
  (`useListMarks`, `commandPlotIds` in `analysis/graphCurves.ts`).
- Shared axes (`src/model/linkedAxes.ts`, Graph ▸ Panels…): X or Y axes of one figure with the same `linkId` have one
  range. The store's `mutate` copies range, scale and step edits to the others (`syncLinkedAxes`); an automatic range
  covers the data of all of them (`axisExtent` in `layout.ts`, which finds the peers through `project.graphs`, and
  whose cache also watches them). Measuring a copy of a figure that is not in the project: pass a project that holds
  it (as `withPanels` does). `linkHid` remembers which labels sharing put away, for Unlink.
- Reading files (`io/importText.ts`): `decodeText` (UTF-8, UTF-16, else Windows-1252), then `parseDelimited` (keeps
  where blank lines stood in `breaks`), then `guessLayout`. Rule: a row with numbers is never taken for names or units
  and a row of data never passed over; when in doubt keep the row. The decimal mark is decided once per file or pasted
  block (`usesDecimalComma`). Excel dates arrive as ISO text (`excelDate`). A column whose cells are all numbers with a percent sign
  is read as numbers with the unit % (`percentValues`); cells like `1E2` stay text in a column without ordinary numbers
  (IDs, `keepIdsAsText`); a row above the numbers whose words are no units (`looksLikeUnits`) is the names, with
  key-value notes above it; a few rows with more fields than the table, whose last column is text, get the extra
  fields joined back (`joinOverflow`, `ParsedTable.joined`, said in the import dialog); a file of names only is a
  header with no data. Typed or pasted `n/a`, `-`, `#N/A` in a column of numbers become empty (`isSoftMissing`).
- A new tile in the Plot Columns gallery: an entry in `PLOT_KINDS` (`plotKinds.ts`; `apply` turns a new plot of the
  type into the variant) and a picture in `PlotKindIcon.tsx`. `store.plotColumns` / `addPlot` take the same `apply`;
  keep `previewGraph` (`sheet/plotPreview.ts`) in step with what they do, since it builds the preview the same way.
- The first plot of some columns (`src/model/plotSetup.ts`, pure, shared by Plot Columns, its preview and
  `store.plotColumns`): the error column of a Y column is the nearest following column marked "Y error" (X-error
  columns in between are skipped), an X column takes the following "X error" column, and bars get error bars too.
  Plot Columns also offers a column *named* like errors (SD, SEM, Error, ± …) as the errors of the column before it
  in its "Error bars" row: a guess the user sees in the preview and can set to None, never applied anywhere else.
  An error column that names its owner ("Control SD") is that column's wherever it stands (all means, then all SDs).
  A column without a single number (comments, an empty column) is never ticked by default, and the only column of a
  sheet is plotted against the row number.
  Kinds without X (histogram, CDF, box, violin, points) and Compare Groups start with every group column ticked
  (`groupColumns`: the Y columns, and the column imported as "X" unless it runs in order like a real X); plots are
  made in sheet order. Several Y columns title the axis by what they share (`sharedAxisTitle`). A text column as X
  (names, dates kept as text) plots the points by row and puts the text on the axis as custom ticks
  (`textAxisTicks`, only as many as fit). Past the last palette color `newPlot` starts the colors again with a
  dashed line and another symbol.
- Long-format tables (`src/model/splitBy.ts`, `store.plotSplit`): a text column whose values repeat (a condition,
  a strain) is offered as "Split by" in Plot Columns, and a sheet that has one opens split by it (`splitDefaults`:
  first measurement column as X, last as Y, counters like Replicate passed over). `splitTable` makes the columns
  (per group the values; with an X column the mean and SD of the rows that share an X, or every row), `plotSplit`
  appends them to the same sheet and plots them through `plotColumns` (`opts.xOf`, `names`, `titles`), one undo
  step. The new columns carry `column.splitOf` (never proposed as the data of the next split) and are static
  copies: they do not follow later edits of the long table. `adoptSplitColumns` reuses the columns of an earlier
  identical split. The preview draws from a throw-away copy of the sheet with the same columns.
- Two quantities, two axes: `store.movePlotsToAxis(graph, layer, plotIds, "y2" | "y")` (right-click a plot ▸ Move to
  right / left Y axis) makes the right axis if needed, titles it after the plots' columns while it still has the
  placeholder (`RIGHT_AXIS_PLACEHOLDER`), takes the fit curves along and places an untouched legend again (the
  page is widened for it). Plot Columns offers "Right Y axis" when the ticked columns have different units
  (`plotColumns` `opts.rightAxis`; preselected for exactly two units). `legendSpotAtCreation` reads right-axis
  plots against their own scale and puts a legend beside the frame past the right axis.
- Journal width (`src/graph/journalWidth.ts`, `JournalWidthRows` in the canvas inspector): buttons set the page to
  `defaults.journalWidthsMm` (85 / 120 / 175, editable in Settings). With "Resize the plot to fill the page" the
  frames stretch (`fitToPageWidth`: gaps between panels, legends beside a frame, fonts and line widths keep their
  size; objects parked beside the page stay beside it; the fit is measured again because wider axes get other
  labels); "Keep the plot's shape" also scales the heights. One store write, one undo step, then Zoom to Fit.
- Room for names: when the first boxes or bars of a layer are made, `roomForCategoryNames` (`legendPlace.ts`)
  widens the data area until the names under the axis stand side by side (up to 120 mm, else turns them 45°). Once,
  at creation; the layout itself still never hides or moves a label. A first box plot titles its value axis
  `Value (units)` when the columns share units (`valueTitle`).
- Legend placement (`src/graph/legendPlace.ts`, `store.settleLegend`): when the first plots of a layer are made the
  legend goes to the corner of the frame that holds no data, else beside the frame (the page is widened for it only
  then). `legend.auto` remembers that spot; while the legend still stands exactly there, adding a plot places it
  again (a longer name must not push it onto the data). Once the user moves it the two differ and the app never
  touches it again. Call `settleLegend(graphId, layerId)` after adding a plot outside `addPlot` / `plotColumns`.
  A legend that crosses the right page edge is named in the status bar with a "Widen the page" button
  (`legendCutMm` in `GraphView.tsx`), and an axis title or its numbers crossing any edge with "Fit the page"
  (`axisCut`, `fitCanvasToContent` in `panels.ts`); nothing is changed silently.
- Box-type plots have three styles (`plot.box.style`: box, violin, points), all `type: "box"`, so categories, extents
  and brackets work for each; the violin outline is `density()` in `graph/violin.ts` (cached on `BoxStats.values`).
  A CDF is a histogram with `histogram.display: "cdf"`: `histogramBins` then returns one step per distinct value.
- Paired data: `plot.box.joined` (Points style; the "Paired" kind of the gallery, "Join rows" in the inspector, set on
  every group of the layer). `PairLinesG` draws one line per sheet row between neighboring joined groups of one sheet,
  under the points, which then stand in line. Compare Groups says in one line when columns look paired
  (`subjectColumn` in `model/plotSetup.ts`: full rows and a column that names each row once) and leaves the test to
  the user; it starts with the paired test only when the figure itself joins the rows. "Paired" offers no Split by:
  the split columns of a long table do not say which values belong to one subject.
- Filled contours: `levelAreas` (`graph/contour.ts`) gives for each level the area at or above it as closed loops whose
  edges are the isolines; `bandAreas` (`plots2d.tsx`) paints them over each other, on the grid continued by half a cell
  (`paddedMatrix`). Grids above 40 000 values, axes with breaks and unordered coordinates are drawn as cells.
- Stacked bars of several series draw their error bars after all the bars (`errorBarsOnTop`, `BarG part`), so a
  series does not cover the error bars of the one below; other bar layers are drawn as before.
- Bars: the Y title is what the series share, else "Value"; `legendSpotAtCreation` knows bars; turning the bars
  (`turnBars`) swaps the axis titles with them, and `automaticNames` reads horizontal bars the same way.
- `ErrorBoundary` (`src/app/ErrorBoundary.tsx`) wraps the whole window: an error while drawing shows a message with
  "Go on" and "Save project" instead of an empty window. "Go on" closes dialogs and panels; the project is untouched.
- Fits: `refineXs` adds points where a fitted curve bends (narrow peaks keep their height; smooth curves keep their 300
  points). Peaks on a straight baseline are searched for from three starts (`startsOf` in `fit/peaks.ts`), because a
  tilt hides which way they point. `averageCurves` takes gaps as NaN and leaves them out of mean and N (pass
  `getCurveWithGaps`, not `getPlotData`). `fftSpectrum` transforms the true length of the data and removes the mean first.
- A new statistical test: the maths in `compare.ts` (+ `distributions.ts`), a reference case from SciPy in
  `compare.reference.json` / `compare.test.ts`, then a choice in `CompareDialog.tsx`. Brackets are shapes of kind
  `bracket` (label, `labelStyle`, tick length in `headSizeMm`); those attached to the axes (`coord: "data"`) count
  towards the automatic range of the value axis (`plotAxisExtent`), with room for the label.
- Legend entries: `legend.showActive` lists every visible plot and ignores `plot.showInLegend` (`legendGeom`).
  A double-click on the legend edits the entry under the pointer in place (`legendEntryAt`): the press captures
  the pointer on the whole legend, so the handler sits on the legend and not on its entries.
  Their order is the drawing order unless plots carry a `legendRank` (`legendOrder` / `moveLegendEntry` in
  `model/figure.ts`, arrows in Legend ▸ Entries); the rank lives on the plot so copies keep it.
- Outside the canvas: objects may stand outside the page. On screen the SVG overflows its box, a pale sheet
  (`.graph-desk`) lies under the off-page content, a veil in the desk color (`.ui-off-page`) fades it, and the scroll
  area grows to reach it (`desk` in `GraphView.tsx`). Exports never contain it: `layoutToSvg` passes every layout
  (stills and animation frames) through `pageContent` (`layout.ts`), which drops layers with nothing on the page and
  single texts, shapes, legends and color scales that lie wholly outside. What crosses the edge is kept whole.
  An automatic canvas height ignores layers parked beside the page.
- A press on a layer's empty background goes to an object of another layer lying under it there (text, shape,
  legend, color scale, line or scatter curve): `objectUnder` in `GraphView.tsx`, for presses and double-clicks.
  Plots that fill their frame (heatmap, bars) do not take the press, so an inset over them still selects.
- Axis breaks: a linear segment without a typed step gets a step that suits its length (about one interval per
  8 mm, five at most; `buildScale`). Tick labels sit at their ticks beside a break too; only two labels that meet
  across a gap are moved apart, by what is missing (`partLabelsAtBreaks`). Add break unfolds its section
  (`useOpenSection`).
- The color-scale bar is one rect filled with a `linearGradient` of hard steps (64 bands, or one per level of a
  banded map; id from `colorScaleGradientId`), never separate rects: those show hairlines in PNGs and viewers.
- Color scale: `colorScale.tickStep` / `decimals` (null = automatic: `colorScaleAutoStep`, a step from the bar's length,
  about one tick per 8 mm, never thinned; band boundaries are labelled with `bandDecimals`). Its panel also shows the color map fields of the plot it
  draws (`ColormapFields`), so range and map can be changed from the bar.
- Lists that can be reordered are also reordered by dragging a row: `ui/reorder.ts` (`reorderRow(scope, id, onMove)`
  spread on each row; pointer events, an insertion line, Esc cancels). Used by the plot list (plots and groups among
  the blocks, curves inside their group), legend entries, the build-up order, the sheet's column list, the layer
  list of a figure (`moveLayer`) and the tabs (`moveTab`, sideways). A new list with an order gets the same: mark its
  rows and give `onMove(from, to)`. The project list in the sidebar has its own drag (`Sidebar.tsx`, `dropAt`): a
  row dropped between rows of its kind goes there and takes that row's folder (`placeItem`, `placeFolder`), a row
  dropped on a folder goes into it.
- Curve groups: everything that changes membership, order or colors goes through `model/plotGroups.ts` inside a
  store update (`updateGraph`), and `tidyGroups` then enforces the rules: members sit together in `layer.plots`, a
  group with `colors` overrides `plot.color`, empty groups disappear. Layer copies keep `groupId` (a copy inside the
  same figure joins the group; one pasted into another figure leaves it). Nothing in the renderer knows about groups.
- Right-click ▸ Copy to new figure: `store.copyToNewGraph(graphId, layerIds, plotIds?)` — layers with their texts,
  shapes, legends and groups, moved to the corner of a canvas that fits (`layout.content`); the animation is not copied.
- A new animation effect or option: the effect's fields in `Animation` (`types.ts`, with a default in
  `defaultAnimation`) → what it changes per frame in `frameLayer` (`animation.ts`; add to `LayerAnim` only what the
  renderer cannot derive) → drawing guarded by `ll.anim` in `GraphSvg.tsx` / `Layer3D.tsx` → controls in
  `AnimationFields.tsx` → a case in `animation.test.ts`. Check that the export hashes did not move.
