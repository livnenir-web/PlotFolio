#!/usr/bin/env node
// Starts and stops the dev server for the tests (see qa/vite.config.mjs).
//   node qa/lib/server.mjs start   → prints the URL; reuses a server that is already up
//   node qa/lib/server.mjs stop    → stops the server this script started
//   node qa/lib/server.mjs url     → prints the URL if it is up, exits 1 if not
// No window opens: the server only serves pages to the invisible test browsers.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const STATE = join(ROOT, "qa", "runs", ".server.json");
const LOG = join(ROOT, "qa", "runs", ".server.log");

function readState() {
  try {
    return JSON.parse(readFileSync(STATE, "utf8"));
  } catch {
    return null;
  }
}

async function responds(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return r.ok && (await r.text()).includes("root");
  } catch {
    return false;
  }
}

/** The URL of the running test server, or null. */
export async function serverUrl() {
  const s = readState();
  return s && (await responds(s.url)) ? s.url : null;
}

export async function startServer() {
  const up = await serverUrl();
  if (up) return up;
  mkdirSync(dirname(STATE), { recursive: true });
  for (let port = 1431; port < 1441; port++) {
    const url = `http://127.0.0.1:${port}/`;
    if (await responds(url)) continue; // someone else's server: leave it alone, take the next port
    const out = openSync(LOG, "w");
    const child = spawn(process.execPath, [join(ROOT, "node_modules", "vite", "bin", "vite.js"), "--config", join("qa", "vite.config.mjs")], {
      cwd: ROOT,
      env: { ...process.env, QA_PORT: String(port) },
      detached: true,
      stdio: ["ignore", out, out],
    });
    child.unref();
    for (let i = 0; i < 80; i++) {
      await new Promise((r) => setTimeout(r, 250));
      if (await responds(url)) {
        writeFileSync(STATE, JSON.stringify({ pid: child.pid, port, url }));
        return url;
      }
      if (child.exitCode !== null) break; // the port was taken, or the config failed: try the next
    }
    try {
      process.kill(child.pid);
    } catch {
      /* already gone */
    }
  }
  throw new Error(`The test server did not start. See ${LOG}`);
}

export function stopServer() {
  const s = readState();
  if (!s) return false;
  try {
    process.kill(s.pid);
  } catch {
    /* already gone */
  }
  rmSync(STATE, { force: true });
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const cmd = process.argv[2];
  if (cmd === "start") console.log(await startServer());
  else if (cmd === "stop") console.log(stopServer() ? "stopped" : "not running");
  else if (cmd === "url") {
    const u = await serverUrl();
    if (!u) process.exit(1);
    console.log(u);
  } else {
    console.error("usage: node qa/lib/server.mjs start|stop|url");
    process.exit(2);
  }
  if (!existsSync(STATE) && cmd === "start") process.exit(1);
}
