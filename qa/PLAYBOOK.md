# PlotFolio morning run — playbook

Three mornings a week (Monday, Wednesday and Friday at 07:00; Nir's choice of 2026-12-23, daily before that) a scheduled Claude session tests PlotFolio and shows Nir a page with the **three changes
that would improve the app most**, plus a short list of confirmed bugs. Nir replies with the numbers he approves.
The same session then builds them, checks them, commits, pushes and releases.

This file is the whole procedure. Part 1 runs unattended. Part 2 runs after Nir's reply.

## What everything is ranked by

> A researcher gets from raw data to a publication-quality figure quickly, and without a manual.

Three questions decide how much a finding matters:

1. **Intuitive** — is the next step obvious in the first minute, with nothing to look up?
2. **Modern and pleasant** — does it look and feel like a current Mac app: calm, fast, no clutter?
3. **Publication quality** — is what leaves the app right: vector or high-resolution, exact physical size, clean files?

Ask of every candidate: *what are we trying to do here, and what would make the biggest difference to it?*
Small corrections and bold ideas compete on the same scale: impact first, effort second.

Nir's standing preferences (see also `AI_NOTES.md` and the project memory):

- Mainstream features, or unusual ones that are clearly useful or fun. Nothing that makes the app niche.
- The user decides: never hide or change figure content automatically; give a control or make it draggable.
- Plot-centered: operations start from the figure; new data becomes columns in the same sheet.
- A restrained look, explanations on hover, American English, short lists.

## Rules that always hold

- **No window on Nir's screen.** Never start `PlotFolio.app`, `npm run tauri dev`, `open …`, or a browser with a
  window. All testing goes through `qa/lib/app.mjs` (Playwright, invisible). Building the Mac app opens nothing
  and is fine.
- **Before Nir replies, change nothing outside `qa/`.** No source edits, no commits.
- Stop only processes this run started (`node qa/lib/server.mjs stop` stops the test server).
- Mac-only parts (the native menu bar, file dialogs, Dock, windows) cannot be tested here. Say so where it matters.

## The tools

| What | How |
|---|---|
| Test server (port 1431, no hot reload) | `node qa/lib/server.mjs start` / `stop` / `url` |
| Sample data with known answers | `node qa/data/generate.mjs` → `qa/data/out/*.csv`, `truth.json` (`--seed N --out DIR` for another draw) |
| Driving the app | `qa/lib/app.mjs`: `openApp`, `importFile`, `dropFile`, `menu`, `menuItems`, `rightClick`, `command`, `ui`, `summary`, `storeEval`, `shot`, `shotFigure`, `saveFigure`, `saveDownload`, `pasteIntoSheet`, `undo`, `redo`, `timed`. Read the comments at the top of the file. |
| What to cover | `qa/areas.json`: six areas, their sample files and features |
| The log | `node qa/lib/log.mjs list / new / set / seen / tested / coverage / usage / check` (usage at the top of the file). Items are `qa/log/items/B-0001.md` (bugs) and `S-0001.md` (suggestions). |
| The morning page | write `qa/runs/<date>/report.json`, then `node qa/lib/report.mjs qa/runs/<date>/report.json` (format at the top of the file) |

Everything a run produces goes under `qa/runs/<date>/` (date as `YYYY-MM-DD`, local time).

## Part 1 — test and report (unattended)

1. **Start.**
   - Read the usage figures with `mcp__ccd_session_mgmt__get_usage` (load it with ToolSearch if needed). Note
     "Weekly · all models".
   - If the Mac is on battery it may sleep and cut the testers off (2026-12-22): start `caffeinate -i -t 7200 &`,
     note its process id, and stop it at the end of Part 1.
   - `git status --short` and `git log --oneline -3`: note them, touch nothing.
   - `node qa/data/generate.mjs`, `node qa/lib/server.mjs start`, `node qa/lib/log.mjs check`.
   - Delete `qa/runs/` folders older than 30 days.
2. **Health checks** (in the background while the agents work): `npm run typecheck`, `npx vitest run`,
   `(cd src-tauri && PATH="$HOME/.cargo/bin:$PATH" cargo test --lib)`. A failure is a bug at the top of the list.
3. **Read the log**: `node qa/lib/log.mjs list` and `coverage`.
4. **Start three agents at once** (Nir's choice of 2026-12-21, after the first run with six cost 11% of his week),
   one per area, in a single message. The six areas of `qa/areas.json` are covered in two halves on alternating
   mornings: *import, figure, journey* and *plot, analysis, export*. Take the half that was tested less recently
   (`log.mjs coverage`; when in doubt, the one not tested in the previous run). Give each the brief below,
   filled in with: the date and run folder, the server URL, the ten or so features of its area that were tested
   least recently, the items of its area already in the log (so it does not report them as new), and the items
   fixed in the last 14 days to check again.
5. **Merge what comes back** into the log:
   - found before → `log.mjs seen <id>` (and add what is new to the item's file);
   - new → `log.mjs new …`, then fill the file in properly;
   - a `done` item that is broken again → a new bug that names the old one;
   - record every feature tested with `log.mjs tested`.
6. **Confirm the bugs.** A bug is listed only if its script shows it twice in WebKit when you run it yourself.
   What cannot be confirmed stays in the log as `confidence=unsure` and is not listed.
7. **Choose the top three** from items with status `new`, `shown`, or `later` older than 30 days:
   - never a `declined` one; an item shown twice without an answer rests for 14 days;
   - rank by impact on the goal above, then by effort; a strong bold idea beats three nits;
   - a bug belongs in the top three only if fixing it needs Nir's decision or it is the most important thing
     found; ordinary bugs go in the bug list;
   - each needs a picture: a cropped screenshot of the problem, or for an idea a sketch of the proposed look
     (an SVG, ideally drawn over or beside a real screenshot).
8. **Write the page**: `report.json` → `report.mjs`. Texts are for a reader in a hurry:
   - `summary`: one or two plain lines, no jargon, no file names;
   - `detail`: what was tried, what happened, the proposed change, what it touches, open choices;
   - bug lines: one line each, worst first, at most ten (the rest stay in the log);
   - `reminders`: the texts that `node qa/lib/log.mjs reminders` prints (see "Reminders for Nir" below).
9. **Usage.** Read the figures again. This run's cost is the difference in "Weekly · all models" (Nir, 2026-12-22:
   that is his weekly budget; the per-model figure overstates it and must not be used for the alert) (if a figure
   reset during the run, record nothing and say so). `node qa/lib/log.mjs usage add <percent>`. If the result
   says `overLimit: true`, put this first in `notes` and in the chat message: the morning runs are above 10% of
   the weekly allowance, with the numbers, and the offer to run less often (twice a week).
10. **Show it.** Send `qa/runs/<date>/report.html` with `SendUserFile` (display `render`). Mark the three as
    shown: `log.mjs set <id> status=shown`, and the reminders on the page: `log.mjs reminders mentioned <id> …`.
    Stop the server. **Always state the usage** (Nir, 2026-12-22: keep track and remind him, every morning,
    whether or not it is over the limit): one line in the chat message and in `notes` with this run's cost, the
    total of the morning runs over the last 7 days, and the account's "Weekly · all models" figure now.
    Close with a short chat message: the three titles,
    the number of bugs, and "Reply with the numbers to build first". Then wait.

### Brief for each testing agent

> You are testing PlotFolio, a plotting app for researchers, as one of three testers in its regular check.
> Project folder: `<absolute path>`. Read "For the testing agents" in `qa/PLAYBOOK.md` and the comment block at
> the top of `qa/lib/app.mjs` before you start.
>
> **Your area: <name>.** <brief from areas.json>
> Date `<date>`; write only under `qa/runs/<date>/<area id>/`. The test server is running at `<url>`; do not
> start or stop it. Sample files: `qa/data/out/` (known answers in `truth.json`); yours are mainly `<data>`.
>
> Cover these first (least recently tested): <features>
> Check again (fixed recently): <items or "none">
> Already known in your area (report only as "seen again" unless you learned something new): <id + title list>
>
> Return the JSON described in the playbook, nothing else.

### For the testing agents

**How to test.** Work as a researcher with a deadline would: bring a file in, make the figure, shape it, get the
numbers, export. Use the real controls (buttons, menus, right-clicks, keys, drags) when the point is how the app
feels; use `storeEval` to set a scene up fast or read exact values back. Write small scripts
(`qa/runs/<date>/<area>/NN-name.mjs`, run with `node`) and look at your screenshots with the Read tool: many
problems are only visible in the picture.

**What to look for.**

- Wrong results: compare fits, statistics and tests with `truth.json`. A fitted value should lie within about
  three of its own standard errors of the value the data was made from; exact statistics (mean, SD, t, p, OLS)
  should agree to the digits shown.
- Things that break: an error in `app.errors`, a frozen page, a control that does nothing, a dialog that cannot
  be closed, undo that does not restore, lost data, an export that differs from the screen.
- Friction: more clicks than the job deserves, a next step that is not obvious, wording that needs a second
  read, a default every user will change, something a newcomer would expect and not find.
- Output quality: sizes in mm, text that stays text, clean structure, sharpness, file size.
- Ideas: what would make this job twice as easy, or the result clearly better? Say it even if it is large.

**Bug or suggestion.** A *bug* is a defect you can show: wrong number, crash, broken control, bad export, lost
data. Run its script twice before you call it confirmed. Everything else is a *suggestion*.

**Impact** (1–5): 5 = a wrong published number, lost work or a crash, or a change most users would feel in every
session · 4 = blocks or badly slows a common job · 3 = clear friction in a common job, or a break in a rare
one · 2 = polish · 1 = cosmetic. **Effort**: S = under an hour of coding, M = a few hours, L = a day or more.

**Limits.** Cover about ten features well instead of all of them thinly. Return at most six findings, strongest
first; leave out nits unless you found nothing else. Do not edit anything outside your run folder, do not open
any window, do not touch `qa/log/`. Other seeds of the data are welcome (`--seed N --out` your folder): name
the seed.

**Return exactly this JSON** (paths relative to the project folder):

```json
{
  "area": "analysis",
  "tested": [{ "feature": "as named in your brief, or a new one", "result": "ok", "note": "slope 0.020736 ± 0.00047, known 0.020736" }],
  "findings": [
    {
      "kind": "bug",
      "known_id": null,
      "title": "Short and specific",
      "summary": "One or two plain lines: what happens and why it matters to the user.",
      "impact": 4,
      "effort": "S",
      "confidence": "confirmed",
      "steps": "Exact steps, file, seed.",
      "expected": "…",
      "actual": "…",
      "idea": "For a suggestion: how it could work, and what the user gains.",
      "script": "qa/runs/2026-12-22/analysis/03-weighted-fit.mjs",
      "evidence": ["qa/runs/2026-12-22/analysis/03-weighted-fit.png"],
      "sketch": null
    }
  ],
  "couldNotTest": ["what, and why"]
}
```

## Part 2 — build what Nir approves

Nir's instruction of 2026-12-21, which stands for every morning: *"always commit the changes and push them to
GitHub as well as create the new downloadable files."* So after his reply there is nothing more to ask before
committing, pushing and releasing, as long as every check passes.

1. **Read the reply.** Numbers → `status=approved`, in his order. "no 2" → `declined`. "later 2" → `later`.
   Not mentioned → stays `shown`. The listed bugs are fixed too, after the approved items, unless he says to
   leave them.
2. **Look before editing.** `git status --short`. If files were changed by someone else (another chat may be at
   work), say so in one line and ask whether they go into the commit.
3. **Build each item**, approved ones first. Follow `AI_NOTES.md` (performance rules, exports stay identical
   unless the change is about them, rows fit the 260 px inspector, American English). If an approved idea
   needs a design choice that would be costly to get wrong, ask one short question before building it. Add or
   adjust unit tests where the change has logic.
4. **Check.** For each item: its script now passes, and a before / after picture from the invisible browser.
   Then all of: `npm run typecheck`, `npx vitest run`, `(cd src-tauri && PATH="$HOME/.cargo/bin:$PATH" cargo test --lib)`.
5. **If every check passes: release.**
   - Raise the patch version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`; update
     `AI_NOTES.md` where rules or behavior changed.
   - `npm run tauri build` in the background (about a minute; it also updates `Cargo.lock`). The app is
     `src-tauri/target/release/bundle/macos/PlotFolio.app`.
   - Commit on `main` (one commit per item where they separate cleanly; plain-language messages), `git push`,
     then `git tag vX.Y.Z && git push origin vX.Y.Z`. The tag starts the release workflow, which builds
     `PlotFolio.dmg` and `PlotFolio-Setup.exe`. Confirm it started: `gh run list --workflow release.yml --limit 1`.
   - If the push says "Invalid username or token", the GitHub sign-in has expired: ask Nir to run
     `gh auth login -h github.com`, then continue.
6. **If a check fails**: fix it, or take that item out. Never commit, push or release with a failing check; say
   plainly what failed.
7. **Close the loop.** `log.mjs set <id> status=done "<commit hash>"` for each item. Tell Nir, briefly: what
   changed (with the before / after pictures), the version, the release link, what could not be verified in the
   Mac app, and that he should quit and reopen PlotFolio to see it (`pgrep -x plotfolio` tells whether it is
   running).

8. **After a release, the release reminders.** `node qa/lib/log.mjs reminders --release` and say each one in the
   closing message.

## Reminders for Nir

Nir asked (2026-12-21) that two open matters be remembered and mentioned to him. They live in
`qa/reminders.json`; `log.mjs reminders` says which are due.

- **The weekly pass through the real Mac app** is not built. It goes on the morning page under "Still open"
  once a week until he decides. If he says yes: it needs a test build of the app with a WebDriver built in (see
  Tauri's WebDriver documentation), a data folder of its own so his real projects and recent files are not
  touched, and his agreement on the time, because a PlotFolio window appears on screen while it runs.
- **The browser version on nirlivne.com** is a hand-made copy of `dist/` in the website's repository
  (`plotfolio/app/`). Every release leaves it behind, so mention it after every release. Refresh it and publish
  the website only when he says yes that day.

When one is settled for good: `node qa/lib/log.mjs reminders done <id>`.
