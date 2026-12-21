#!/usr/bin/env node
// Builds the morning page from a run's report.json: one HTML file with its pictures inside it.
//
//   node qa/lib/report.mjs qa/runs/2026-12-22/report.json      → writes report.html beside it and prints its path
//
// report.json:
// {
//   "date": "2026-12-22",
//   "tested": "One line: what was exercised this morning.",
//   "top": [                                   // exactly three, strongest first
//     { "id": "S-0004", "kind": "suggestion" | "bug", "title": "…", "summary": "One or two plain lines.",
//       "gain": "What the user gains, in a few words.", "effort": "S" | "M" | "L",
//       "image": "shots/x.png",                // a screenshot, path relative to report.json …
//       "illustration": "sketch.svg",          // … or a drawn sketch (an .svg file, or SVG text), or both
//       "caption": "What the picture shows.",
//       "detail": "More, for the fold. Blank line = new paragraph, lines starting with - are a list, **bold**, `code`." }
//   ],
//   "bugs": [ { "id": "B-0007", "line": "One line: what is wrong and where." } ],   // every confirmed bug, worst first
//   "notes": ["Anything Nir must know: a failed check, the usage alert."],
//   "reminders": ["Texts from `node qa/lib/log.mjs reminders`: open matters Nir asked to be reminded of."],
//   "usage": { "run": 1.4, "week": 6.2, "limit": 10 }                              // percent of the weekly allowance
// }
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";

const src = process.argv[2];
if (!src) {
  console.error("usage: node qa/lib/report.mjs <path to report.json>");
  process.exit(2);
}
const dir = dirname(resolve(src));
const r = JSON.parse(readFileSync(src, "utf8"));
const problems = [];

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`(.+?)`/g, "<code>$1</code>");
function prose(text) {
  return String(text ?? "")
    .trim()
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
      if (lines.length && lines.every((l) => /^[-•]\s+/.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^[-•]\s+/, ""))}</li>`).join("")}</ul>`;
      return `<p>${lines.map(inline).join("<br>")}</p>`;
    })
    .join("\n");
}
function picture(item) {
  const parts = [];
  if (item.image) {
    const path = join(dir, item.image);
    if (!existsSync(path)) problems.push(`${item.id}: picture not found: ${item.image}`);
    else {
      const type = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".gif": "image/gif" }[extname(path).toLowerCase()] ?? "image/png";
      parts.push(`<img alt="${esc(item.caption ?? item.title)}" src="data:${type};base64,${readFileSync(path).toString("base64")}">`);
    }
  }
  if (item.illustration) {
    const text = item.illustration.trim().startsWith("<") ? item.illustration : existsSync(join(dir, item.illustration)) ? readFileSync(join(dir, item.illustration), "utf8") : null;
    if (text === null) problems.push(`${item.id}: illustration not found: ${item.illustration}`);
    else parts.push(`<div class="sketch">${text.replace(/<\?xml[^>]*\?>/, "").replace(/<script[\s\S]*?<\/script>/gi, "")}</div>`);
  }
  if (!parts.length) problems.push(`${item.id}: no picture (give "image" or "illustration")`);
  return parts.length ? `<figure>${parts.join("")}${item.caption ? `<figcaption>${inline(item.caption)}</figcaption>` : ""}</figure>` : "";
}

if (!Array.isArray(r.top) || r.top.length !== 3) problems.push(`"top" must hold exactly three items (it holds ${r.top?.length ?? 0})`);
const EFFORT = { S: "Small change", M: "Medium change", L: "Large change" };
const cards = (r.top ?? [])
  .map(
    (t, i) => `
<section class="card">
  <div class="head"><span class="num">${i + 1}</span><div><h2>${inline(t.title)}</h2>
  <div class="tags"><span class="tag ${t.kind === "bug" ? "bug" : "idea"}">${t.kind === "bug" ? "Issue" : "Suggestion"}</span><span class="tag">${esc(EFFORT[t.effort] ?? t.effort ?? "")}</span><span class="id">${esc(t.id)}</span></div></div></div>
  <p class="summary">${inline(t.summary)}</p>
  ${t.gain ? `<p class="gain"><strong>Gain:</strong> ${inline(t.gain)}</p>` : ""}
  ${picture(t)}
  <details><summary>More detail</summary>${prose(t.detail)}</details>
</section>`,
  )
  .join("\n");
const bugs = (r.bugs ?? []).length
  ? `<section class="bugs"><h2>Bugs found <span class="count">${r.bugs.length}</span></h2><p class="hint">These get fixed after the items you approve, unless you say to leave one.</p><ol>${r.bugs.map((b) => `<li><span class="id">${esc(b.id)}</span> ${inline(b.line)}</li>`).join("")}</ol></section>`
  : `<section class="bugs"><h2>Bugs found</h2><p class="hint">None confirmed this morning.</p></section>`;
const notes = (r.notes ?? []).length ? `<section class="notes">${r.notes.map((n) => `<p>${inline(n)}</p>`).join("")}</section>` : "";
const reminders = (r.reminders ?? []).length ? `<section class="notes"><h2>Still open</h2><ul>${r.reminders.map((n) => `<li>${inline(n)}</li>`).join("")}</ul></section>` : "";
const u = r.usage;
const usage = u && Number.isFinite(u.run) ? `<p class="usage${u.week > u.limit ? " over" : ""}">This run used about ${u.run}% of your weekly allowance; the morning runs of the last 7 days ${u.week}% (your limit for them: ${u.limit}%).</p>` : "";
const longDate = new Date(`${r.date}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });

const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>PlotFolio — ${esc(r.date)}</title>
<style>
:root{--bg:#f6f6f4;--card:#fff;--ink:#1d1d1f;--soft:#6b6b70;--line:#e3e3e0;--accent:#0a6fd6;--bug:#b3261e;--bugbg:#fdeceb;--ideabg:#e8f1fc}
@media (prefers-color-scheme:dark){:root{--bg:#18181a;--card:#222225;--ink:#f2f2f3;--soft:#a0a0a6;--line:#35353a;--accent:#5aa9ff;--bug:#ff8a80;--bugbg:#3a2220;--ideabg:#1c2c40}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
main{max-width:820px;margin:0 auto;padding:28px 20px 60px}
header h1{font-size:24px;margin:0 0 2px;letter-spacing:-.01em}header p{margin:0;color:var(--soft)}
.reply{margin:16px 0 22px;padding:11px 14px;border:1px solid var(--line);border-left:3px solid var(--accent);border-radius:8px;background:var(--card)}
.card,.bugs,.notes{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px 20px;margin:0 0 16px}
.head{display:flex;gap:12px;align-items:flex-start}.num{flex:none;width:30px;height:30px;border-radius:50%;background:var(--accent);color:#fff;font-weight:650;display:grid;place-items:center}
h2{font-size:18px;margin:2px 0 4px;line-height:1.3}.tags{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.tag{font-size:12px;padding:1px 8px;border-radius:99px;background:var(--bg);border:1px solid var(--line);color:var(--soft)}.tag.bug{background:var(--bugbg);color:var(--bug);border-color:transparent}.tag.idea{background:var(--ideabg);color:var(--accent);border-color:transparent}
.id{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--soft)}
.summary{font-size:16px;margin:12px 0 6px}.gain{margin:0 0 10px;color:var(--soft)}
figure{margin:12px 0 4px}figure img,.sketch svg{display:block;max-width:100%;height:auto;border:1px solid var(--line);border-radius:8px;background:#fff}.sketch+img,img+.sketch{margin-top:8px}
figcaption{font-size:13px;color:var(--soft);margin-top:6px}
details{margin-top:10px;border-top:1px solid var(--line);padding-top:8px}summary{cursor:pointer;color:var(--accent);font-weight:550}details p,details ul{margin:8px 0}details ul{padding-left:20px}
code{font:13px ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--bg);padding:1px 4px;border-radius:4px}
.bugs h2{margin:0 0 2px}.count{font-size:13px;font-weight:500;color:var(--bug);background:var(--bugbg);border-radius:99px;padding:1px 8px;vertical-align:2px}
.bugs ol{margin:8px 0 0;padding-left:22px}.bugs li{margin:4px 0}.hint{margin:0;color:var(--soft);font-size:13px}
.notes p{margin:4px 0}.notes h2{margin:0 0 4px}.notes ul{margin:4px 0 0;padding-left:20px}.notes li{margin:4px 0}.usage{color:var(--soft);font-size:13px;margin:14px 2px 0}.usage.over{color:var(--bug);font-weight:600}
</style></head><body><main>
<header><h1>PlotFolio, ${esc(longDate)}</h1><p>${inline(r.tested ?? "")}</p></header>
<p class="reply">Reply in the chat with the numbers to build first, for example <strong>1 and 3</strong>. Add <strong>no 2</strong> to drop one for good, or <strong>later 2</strong> to see it again another time.</p>
${notes}
${cards}
${bugs}
${reminders}
${usage}
</main></body></html>
`;
const out = join(dir, "report.html");
writeFileSync(out, html);
console.log(out);
if (problems.length) {
  console.error("Fix before showing it:\n- " + problems.join("\n- "));
  process.exit(1);
}
