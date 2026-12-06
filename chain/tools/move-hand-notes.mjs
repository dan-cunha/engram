#!/usr/bin/env node
// One-time move of hand notes out of driver.log into each run's hand-notes file. Dry run unless --apply.
// A note is what the old reader inferred: a stamped driver.log line, newer than the first driver.jsonl event, that no event rendered.
// driver.log is never modified; a run that already has a hand-notes file is left alone.
// usage: move-hand-notes.mjs [--apply]
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { driverJsonlEvents } from "../lib/chain-log.mjs";
import { chainRoot, isRunDir, driverLogPath, handNotesPath } from "../lib/run-layout.mjs";

const LOG_LINE_BREAK = /\r?\n/;
const STAMPED_LINE = /^(\d{4}-\d\d-\d\dT\S+)\s+(.*)$/;

export function inferredHandNotes(events, driverLog) {
  if (!events.length) return [];
  const rendered = new Map(events.map((e) => {
    const [first, ...continuation] = `${e.ts} ${e.text}`.split(LOG_LINE_BREAK);
    return [first, continuation.length];
  }));
  const firstAt = Date.parse(events.find((e) => Number.isFinite(Date.parse(e.ts)))?.ts);
  const notes = [];
  let continuationLeft = 0;
  for (const line of driverLog.split(LOG_LINE_BREAK)) {
    if (continuationLeft > 0) { continuationLeft--; continue; }
    if (rendered.has(line)) { continuationLeft = rendered.get(line); continue; }
    const stamped = STAMPED_LINE.exec(line);
    if (stamped && Date.parse(stamped[1]) >= firstAt) notes.push(line);
  }
  return notes;
}

const subdirs = (dir) => readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(dir, d.name));

export function runDirs(root = chainRoot()) {
  let slugs = [];
  try { slugs = subdirs(root); } catch {}
  const runs = [];
  const unreadable = [];
  for (const slug of slugs) {
    try { runs.push(...subdirs(slug).filter(isRunDir)); } catch (e) { unreadable.push(failure(slug, e)); }
  }
  return { runs, unreadable };
}

const failure = (runDir, e) => ({ runDir, notes: 0, status: `failed: ${e.code ?? e.message}` });

export function moveHandNotes(runDir, { apply }) {
  let notes;
  try {
    notes = inferredHandNotes(driverJsonlEvents(runDir), readFileSync(driverLogPath(runDir), "utf8"));
  } catch (e) {
    return e.code === "ENOENT" && e.path === driverLogPath(runDir) ? { runDir, notes: 0, status: "no driver.log" } : failure(runDir, e);
  }
  if (!notes.length) return { runDir, notes: 0, status: "no notes" };
  if (!apply) return { runDir, notes: notes.length, status: existsSync(handNotesPath(runDir)) ? "skipped: hand-notes file exists" : "would write" };
  try { writeFileSync(handNotesPath(runDir), notes.join("\n") + "\n", { flag: "wx" }); }
  catch (e) { return e.code === "EEXIST" ? { runDir, notes: notes.length, status: "skipped: hand-notes file exists" } : failure(runDir, e); }
  return { runDir, notes: notes.length, status: "wrote" };
}

function main(argv) {
  const apply = argv.includes("--apply");
  const { runs, unreadable } = runDirs();
  const rows = [...runs.map((dir) => moveHandNotes(dir, { apply })), ...unreadable];
  const failed = rows.filter((r) => r.status.startsWith("failed"));
  for (const r of rows.filter((x) => x.notes || failed.includes(x))) console.log([r.runDir, r.notes, r.status].join("\t"));
  const moved = rows.filter((r) => r.status === (apply ? "wrote" : "would write"));
  const existing = rows.filter((r) => r.status.startsWith("skipped"));
  console.error(`${apply ? "wrote" : "would write"} ${moved.reduce((n, r) => n + r.notes, 0)} notes in ${moved.length} of ${rows.length} runs; ${existing.length} runs skipped for an existing hand-notes file; ${failed.length} failed`);
  if (failed.length) process.exitCode = 1;
}

if (invokedDirectly(import.meta.url)) main(process.argv.slice(2));
