#!/usr/bin/env node
// The morning tests' memory: what was found (qa/log/items/*.md, one file per issue or suggestion), what was
// tested and when (qa/log/coverage.json), and what each run cost (qa/log/usage.json).
//
//   node qa/lib/log.mjs list [--status new,shown] [--kind bug|suggestion] [--area fit]   every item, strongest first
//   node qa/lib/log.mjs new bug|suggestion "Title" [key=value …]        make an item from the template; prints its path
//   node qa/lib/log.mjs set B-0003 status=done [impact=4 …] ["note for its history"]
//   node qa/lib/log.mjs seen B-0003                                     found again today
//   node qa/lib/log.mjs tested <area> "<feature>" ok|issue ["note"]     record that a feature was exercised today
//   node qa/lib/log.mjs coverage [area]                                 features, least recently tested first
//   node qa/lib/log.mjs usage [add <percent-of-week> ["note"]]          cost of the runs over the last 7 days
//   node qa/lib/log.mjs reminders [--release]                           what Nir asked to be reminded of and is due (qa/reminders.json)
//   node qa/lib/log.mjs reminders mentioned|done <id> …                 it was shown to him today / it is settled for good
//   node qa/lib/log.mjs check                                           every file readable and complete?
//
// Statuses: new (never shown) → shown (was in a morning list, no answer) → approved → done;
//           declined (never propose again), later (Nir: not now; may come back after 30 days), stale (no longer true).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LOG = join(dirname(fileURLToPath(import.meta.url)), "..", "log");
const ITEMS = join(LOG, "items");
const COVERAGE = join(LOG, "coverage.json");
const USAGE = join(LOG, "usage.json");
const FEATURES = join(dirname(fileURLToPath(import.meta.url)), "..", "areas.json");
const REMINDERS = join(dirname(fileURLToPath(import.meta.url)), "..", "reminders.json");
const REMINDER_STATE = join(LOG, "reminders.json");
const STATUSES = ["new", "shown", "approved", "done", "declined", "later", "stale"];
const FIELDS = ["id", "kind", "title", "area", "status", "impact", "effort", "confidence", "first_seen", "last_seen", "times_seen", "shown_on"];

const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = () => localDay(new Date());
const readJson = (path, fallback) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback);
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 1) + "\n");
};

function parse(text, file) {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${file}: no header block`);
  const head = {};
  for (const line of m[1].split("\n")) {
    const k = line.indexOf(":");
    if (k > 0) head[line.slice(0, k).trim()] = line.slice(k + 1).trim();
  }
  return { head, body: m[2] };
}
const render = (head, body) => `---\n${FIELDS.filter((k) => k in head).map((k) => `${k}: ${head[k]}`).join("\n")}\n---\n${body}`;

export function readItems() {
  if (!existsSync(ITEMS)) return [];
  return readdirSync(ITEMS)
    .filter((f) => f.endsWith(".md"))
    .map((f) => ({ file: join(ITEMS, f), ...parse(readFileSync(join(ITEMS, f), "utf8"), f) }));
}
function find(id) {
  const item = readItems().find((i) => i.head.id === id);
  if (!item) throw new Error(`No item ${id}`);
  return item;
}
function save(item, note) {
  const body = note ? item.body.replace(/\s*$/, "") + `\n- ${today()}: ${note}\n` : item.body;
  writeFileSync(item.file, render(item.head, body));
}
function nextId(kind) {
  const prefix = kind === "bug" ? "B" : "S";
  const used = readItems().map((i) => i.head.id).filter((id) => id.startsWith(prefix + "-")).map((id) => Number(id.slice(2)));
  return `${prefix}-${String(Math.max(0, ...used) + 1).padStart(4, "0")}`;
}
const keyValues = (args) => Object.fromEntries(args.filter((a) => /^[a-z_]+=/.test(a)).map((a) => [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]));
const flag = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === "list") {
    const status = flag(args, "--status")?.split(",");
    const kind = flag(args, "--kind");
    const area = flag(args, "--area");
    const rows = readItems()
      .filter((i) => (!status || status.includes(i.head.status)) && (!kind || i.head.kind === kind) && (!area || i.head.area === area))
      .sort((a, b) => Number(b.head.impact) - Number(a.head.impact) || a.head.id.localeCompare(b.head.id));
    for (const { head: h } of rows) console.log([h.id, h.status.padEnd(8), `impact ${h.impact}`, `effort ${h.effort}`, h.area.padEnd(11), `seen ${h.times_seen}× (last ${h.last_seen})`, h.shown_on && h.shown_on !== "[]" ? `shown ${h.shown_on}` : "", h.title].filter(Boolean).join("  "));
    console.log(`${rows.length} item(s)`);
  } else if (cmd === "new") {
    const [kind, title] = args;
    if (!["bug", "suggestion"].includes(kind) || !title) throw new Error('usage: new bug|suggestion "Title" [area=… impact=1-5 effort=S|M|L confidence=confirmed|likely|unsure]');
    const id = nextId(kind);
    const head = { id, kind, title, area: "general", status: "new", impact: 3, effort: "M", confidence: "likely", first_seen: today(), last_seen: today(), times_seen: 1, shown_on: "[]", ...keyValues(args.slice(2)) };
    mkdirSync(ITEMS, { recursive: true });
    const file = join(ITEMS, `${id}.md`);
    const body =
      kind === "bug"
        ? "\n## Summary\n\n(One or two plain lines: what goes wrong, and for whom.)\n\n## How to see it\n\n(Exact steps, the sample file, the seed; the script that shows it.)\n\n## Expected and actual\n\n## Evidence\n\n(Paths of screenshots / exported files under qa/runs/…)\n\n## History\n"
        : "\n## Summary\n\n(One or two plain lines: what to change, and what the user gains.)\n\n## Why it matters\n\n(What it does for: raw data → a publication-quality figure, quickly, without a manual.)\n\n## Detail\n\n(How it could work; what it touches in the code; open choices for Nir.)\n\n## Evidence\n\n(Paths of screenshots / illustrations under qa/runs/…)\n\n## History\n";
    writeFileSync(file, render(head, body + `- ${today()}: first found\n`));
    console.log(file);
  } else if (cmd === "set") {
    const item = find(args[0]);
    const kv = keyValues(args.slice(1));
    if (kv.status && !STATUSES.includes(kv.status)) throw new Error(`status must be one of ${STATUSES.join(", ")}`);
    if (kv.status === "shown") {
      const days = (item.head.shown_on ?? "[]").replace(/[[\]\s]/g, "").split(",").filter(Boolean);
      if (!days.includes(today())) days.push(today());
      item.head.shown_on = `[${days.join(", ")}]`;
    }
    Object.assign(item.head, kv);
    const note = args.slice(1).find((a) => !/^[a-z_]+=/.test(a));
    save(item, note ?? Object.entries(kv).map(([k, v]) => `${k} → ${v}`).join(", "));
    console.log(`${item.head.id}: ${Object.entries(kv).map(([k, v]) => `${k}=${v}`).join(" ")}`);
  } else if (cmd === "seen") {
    const item = find(args[0]);
    if (item.head.last_seen !== today()) item.head.times_seen = Number(item.head.times_seen) + 1;
    item.head.last_seen = today();
    save(item);
    console.log(`${item.head.id}: seen ${item.head.times_seen}×`);
  } else if (cmd === "tested") {
    const [area, feature, result, note] = args;
    if (!area || !feature || !["ok", "issue"].includes(result)) throw new Error('usage: tested <area> "<feature>" ok|issue ["note"]');
    const cov = readJson(COVERAGE, {});
    const key = `${area} / ${feature}`;
    cov[key] = { area, feature, last: today(), times: (cov[key]?.times ?? 0) + (cov[key]?.last === today() ? 0 : 1), result, note: note ?? cov[key]?.note ?? "" };
    writeJson(COVERAGE, cov);
    console.log(`${key}: ${result}`);
  } else if (cmd === "coverage") {
    const cov = readJson(COVERAGE, {});
    const areas = readJson(FEATURES, { areas: [] }).areas;
    const rows = [];
    for (const a of areas) for (const f of a.features) rows.push(cov[`${a.id} / ${f}`] ?? { area: a.id, feature: f, last: "never", times: 0, result: "", note: "" });
    for (const c of Object.values(cov)) if (!rows.some((r) => r.area === c.area && r.feature === c.feature)) rows.push(c);
    const shown = rows.filter((r) => !args[0] || r.area === args[0]).sort((a, b) => (a.last === "never" ? "" : a.last).localeCompare(b.last === "never" ? "" : b.last));
    for (const r of shown) console.log([r.area.padEnd(10), r.last.padEnd(10), `${r.times}×`.padEnd(4), (r.result || "").padEnd(5), r.feature, r.note ? `— ${r.note}` : ""].join("  "));
    console.log(`${shown.length} feature(s), ${shown.filter((r) => r.last === "never").length} never tested`);
  } else if (cmd === "usage") {
    const log = readJson(USAGE, []);
    if (args[0] === "add") {
      const percent = Number(args[1]);
      if (!Number.isFinite(percent)) throw new Error('usage: usage add <percent of the weekly limit this run used> ["note"]');
      log.push({ date: today(), percent, note: args[2] ?? "" });
      writeJson(USAGE, log);
    }
    const cutoff = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
    const week = log.filter((u) => u.date > cutoff);
    const total = week.reduce((s, u) => s + u.percent, 0);
    const perRun = week.length ? total / week.length : 0;
    console.log(JSON.stringify({ runsInLast7Days: week.length, percentOfWeekUsed: Number(total.toFixed(2)), averagePerRun: Number(perRun.toFixed(2)), projectedForSevenRuns: Number((perRun * 7).toFixed(2)), limit: 10, overLimit: total > 10 || perRun * 7 > 10 }));
  } else if (cmd === "reminders") {
    const list = readJson(REMINDERS, { reminders: [] }).reminders;
    const state = readJson(REMINDER_STATE, {});
    if (args[0] === "mentioned" || args[0] === "done") {
      for (const id of args.slice(1)) {
        if (!list.some((r) => r.id === id)) throw new Error(`No reminder ${id}`);
        state[id] = { ...state[id], last: today(), ...(args[0] === "done" ? { done: true } : {}) };
      }
      writeJson(REMINDER_STATE, state);
      console.log(`${args[0]}: ${args.slice(1).join(", ")}`);
    } else {
      // weekly ones are due a week after they were last shown; release ones whenever a release was just made
      const release = args.includes("--release");
      const weekAgo = localDay(new Date(Date.now() - 7 * 864e5));
      const due = list.filter((r) => !state[r.id]?.done && (r.when === "release" ? release : !release && (!state[r.id]?.last || state[r.id].last <= weekAgo)));
      console.log(JSON.stringify(due.map((r) => ({ id: r.id, text: r.text })), null, 1));
    }
  } else if (cmd === "check") {
    let bad = 0;
    for (const i of readItems()) {
      const missing = FIELDS.filter((k) => !(k in i.head));
      if (missing.length || !STATUSES.includes(i.head.status)) {
        bad++;
        console.log(`${i.file}: ${missing.length ? `missing ${missing.join(", ")}` : `bad status ${i.head.status}`}`);
      }
    }
    readJson(COVERAGE, {});
    readJson(USAGE, []);
    console.log(bad ? `${bad} problem(s)` : `ok: ${readItems().length} item(s)`);
    process.exit(bad ? 1 : 0);
  } else {
    console.error("commands: list, new, set, seen, tested, coverage, usage, reminders, check (see the top of qa/lib/log.mjs)");
    process.exit(2);
  }
} catch (e) {
  console.error(String(e.message ?? e));
  process.exit(1);
}
