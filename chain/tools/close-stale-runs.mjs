#!/usr/bin/env node
// Close chain runs that are neither finished nor live and have been idle for N days. Dry run unless --apply.
// usage: close-stale-runs.mjs [--apply] [--days 7] [--include-stopped] [--protect-db <my-watcher state.db>]
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { listRuns } from "../lib/chain-runs.mjs";
import { isAutotorch, writeClosed } from "../lib/run-layout.mjs";
import { newestTorch, blockedQuestion } from "../lib/chain-torch.mjs";

const DAY_MS = 86_400_000;
const FINISHED_MARKS = ["DONE", "CLEARED", "ENDED", "CLOSED"];
const LISTENER_TABLES = ["runs", "qa_runs", "rework_runs", "respond_runs"];
const LISTENER_ACTIVE = ["queued", "launching", "running", "blocked", "qa-review"];

export function protectedRunDirs(db) {
  if (!db) return new Set();
  const dirs = new Set();
  const present = new Set(execFileSync("sqlite3", ["-readonly", db, "SELECT name FROM sqlite_master WHERE type = 'table'"], { encoding: "utf8" }).split("\n").map((l) => l.trim()));
  for (const table of LISTENER_TABLES.filter((t) => present.has(t))) {
    const sql = `SELECT run_dir FROM ${table} WHERE run_dir IS NOT NULL AND run_dir != '' AND status IN (${LISTENER_ACTIVE.map((s) => `'${s}'`).join(",")})`;
    const out = execFileSync("sqlite3", ["-readonly", db, sql], { encoding: "utf8" });
    for (const line of out.split("\n")) if (line.trim()) dirs.add(line.trim());
  }
  return dirs;
}

const dayText = (iso, now) => `${Math.floor((now - Date.parse(iso)) / DAY_MS)} days`;
const clip = (text, n) => (text.length > n ? `${text.slice(0, n)}...` : text);

export function classify(summary, { now, days, protect, includeStopped = false }) {
  if (isAutotorch(summary.dir)) return { action: "skip", why: "autotorch run" };
  const mark = FINISHED_MARKS.find((m) => existsSync(join(summary.dir, m)));
  if (mark) return { action: "skip", why: `${mark} present` };
  if (summary.state === "live") return { action: "skip", why: "live driver" };
  const idleMs = now - Date.parse(summary.active);
  if (!(idleMs >= days * DAY_MS)) return { action: "skip", why: `active within ${days} days` };
  if (protect.has(summary.dir)) return { action: "skip", why: "tracked by an active my-watcher row" };
  if (summary.state === "blocked") {
    const torch = newestTorch(summary.dir);
    const question = torch && blockedQuestion(torch.body);
    return { action: "close", reason: `open BLOCKED question untouched for ${dayText(summary.active, now)} (since ${summary.active.slice(0, 10)})${question ? `: ${clip(question, 160)}` : ""}` };
  }
  if (summary.state === "dead") return { action: "close", reason: `driver dead since ${summary.active.slice(0, 10)} (${dayText(summary.active, now)} idle), no DONE` };
  if (summary.state === "stopped" && includeStopped) return { action: "close", reason: `stopped (STOP written) and untouched for ${dayText(summary.active, now)} (since ${summary.active.slice(0, 10)})` };
  return { action: "skip", why: `${summary.state} (an explicit stop is already terminal)` };
}

export function staleRuns({ days = 7, protect = new Set(), now = Date.now(), includeStopped = false } = {}) {
  return listRuns({ all: true, skipUnreadable: true }).map((summary) => ({ summary, ...classify(summary, { now, days, protect, includeStopped }) }));
}

const VALUE_FLAGS = ["days", "protect-db"];

export function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const key = argv[i].slice(2);
    const hasValue = argv[i + 1] !== undefined && !argv[i + 1].startsWith("--");
    if (VALUE_FLAGS.includes(key) && !hasValue) throw new Error(`--${key} takes a value`);
    flags[key] = hasValue ? argv[++i] : true;
  }
  return flags;
}

function main(argv) {
  let flags;
  try { flags = parseFlags(argv); } catch (e) { console.error(e.message); process.exit(1); }
  const days = flags.days === undefined ? 7 : Number(flags.days);
  if (!(days >= 0)) { console.error("--days takes a number"); process.exit(1); }
  const db = typeof flags["protect-db"] === "string" ? flags["protect-db"] : null;
  if (db && !existsSync(db)) { console.error(`--protect-db ${db} does not exist`); process.exit(1); }
  const protect = protectedRunDirs(db);
  const rows = staleRuns({ days, protect, includeStopped: flags["include-stopped"] === true });
  const closing = rows.filter((r) => r.action === "close");
  for (const r of closing) {
    if (flags.apply === true) writeClosed(r.summary.dir, { reason: r.reason, by: "user" });
    console.log([r.summary.dir, r.summary.name ?? "-", r.summary.state, r.reason].join("\t"));
  }
  const skipped = {};
  for (const r of rows.filter((x) => x.action === "skip")) skipped[r.why] = (skipped[r.why] ?? 0) + 1;
  const byState = {};
  for (const r of closing) byState[r.summary.state] = (byState[r.summary.state] ?? 0) + 1;
  console.error(`${flags.apply === true ? "closed" : "would close"} ${closing.length} of ${rows.length} runs ${JSON.stringify(byState)}; skipped ${JSON.stringify(skipped)}${db ? `; protected ${protect.size} listener run dirs` : "; no --protect-db given, my-watcher rows not consulted"}`);
}

if (invokedDirectly(import.meta.url)) main(process.argv.slice(2));
