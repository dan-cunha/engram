// move-hand-notes tool: the one-time move of inferred hand notes from driver.log to hand-notes.log. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { driverEvent, appendDriverEvent } from "../lib/driver-events.mjs";
import { readDriverEvents } from "../lib/chain-log.mjs";
import { inferredHandNotes, moveHandNotes, runDirs } from "../tools/move-hand-notes.mjs";
import { world, done, startRun } from "./chain-helpers.mjs";

const TOOL = fileURLToPath(new URL("../tools/move-hand-notes.mjs", import.meta.url));
const T0 = "2026-10-12T10:00:00.000Z";
const at = (seconds) => new Date(Date.parse(T0) + seconds * 1000).toISOString();
const launch = driverEvent("launch", { gen: 1, attempt: 1, from: 0, cut: 5, model: "opus", effort: null }, T0);
const fatal = driverEvent("fatal", { message: `Command failed: git status\nfatal: not a git repository\n${at(5)} looks stamped` }, at(2));
const lineOf = (e) => `${e.ts} ${e.text}\n`;

function runWith(w, { events = [launch, fatal], driverLog }) {
  const runDir = startRun(w);
  for (const e of events) appendDriverEvent(runDir, e);
  if (driverLog !== undefined) writeFileSync(join(runDir, "driver.log"), driverLog);
  return runDir;
}

test("inferredHandNotes takes stamped lines no event rendered, skips continuation lines, unstamped lines and lines older than the first event", () => {
  const log = [`${at(-60)} predates driver.jsonl\n`, lineOf(launch), "no stamp here\n", lineOf(fatal), `${at(9)} a real note\r\n`, `${at(10)} a driver line whose jsonl write failed\n`].join("");
  assert.deepEqual(inferredHandNotes([launch, fatal], log), [`${at(9)} a real note`, `${at(10)} a driver line whose jsonl write failed`]);
  assert.deepEqual(inferredHandNotes([], log), []);
});

test("dry run reports and writes nothing; apply writes the notes verbatim, leaves driver.log alone and the reader then shows them", () => {
  const w = world();
  const driverLog = [lineOf(launch), lineOf(fatal), `${at(9)} salvaged by hand\n`].join("");
  const runDir = runWith(w, { driverLog });
  const notesFile = join(runDir, "hand-notes.log");

  assert.deepEqual(moveHandNotes(runDir, { apply: false }), { runDir, notes: 1, status: "would write" });
  assert.equal(existsSync(notesFile), false);
  assert.deepEqual(readDriverEvents(runDir).map((e) => e.kind), ["launch", "fatal"]);

  assert.deepEqual(moveHandNotes(runDir, { apply: true }), { runDir, notes: 1, status: "wrote" });
  assert.equal(readFileSync(notesFile, "utf8"), `${at(9)} salvaged by hand\n`);
  assert.equal(readFileSync(join(runDir, "driver.log"), "utf8"), driverLog);
  assert.deepEqual(readDriverEvents(runDir).map((e) => [e.kind, e.text]), [["launch", launch.text], ["fatal", fatal.text], ["note", "salvaged by hand"]]);
  done(w);
});

test("an existing hand-notes file is never overwritten, in a dry run or with apply", () => {
  const w = world();
  const runDir = runWith(w, { driverLog: `${lineOf(launch)}${at(9)} from the log\n` });
  writeFileSync(join(runDir, "hand-notes.log"), `${at(20)} typed already\n`);
  assert.equal(moveHandNotes(runDir, { apply: false }).status, "skipped: hand-notes file exists");
  assert.equal(moveHandNotes(runDir, { apply: true }).status, "skipped: hand-notes file exists");
  assert.equal(readFileSync(join(runDir, "hand-notes.log"), "utf8"), `${at(20)} typed already\n`);
  done(w);
});

test("runs with no driver.log, no driver.jsonl or no stray lines are left alone", () => {
  const w = world();
  const noLog = runWith(w, {});
  const noEvents = runWith(w, { events: [], driverLog: `${at(9)} only a log\n` });
  const clean = runWith(w, { driverLog: lineOf(launch) });
  for (const [dir, status] of [[noLog, "no driver.log"], [noEvents, "no notes"], [clean, "no notes"]]) {
    assert.equal(moveHandNotes(dir, { apply: true }).status, status);
    assert.equal(existsSync(join(dir, "hand-notes.log")), false);
  }
  done(w);
});

test("the command line is a dry run unless --apply, and totals every run under the chain root", () => {
  const w = world();
  const first = runWith(w, { driverLog: `${lineOf(launch)}${at(9)} one\n${at(11)} two\n` });
  runWith(w, { driverLog: lineOf(launch) });
  const run = (...args) => execFileSync(process.execPath, [TOOL, ...args], { env: { ...process.env, CLAUDE_CONFIG_DIR: w.cfg }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(existsSync(join(first, "hand-notes.log")), false);
  assert.equal(run(), `${first}\t2\twould write\n`);
  assert.equal(run("--apply"), `${first}\t2\twrote\n`);
  assert.equal(readFileSync(join(first, "hand-notes.log"), "utf8"), `${at(9)} one\n${at(11)} two\n`);
  done(w);
});

test("a driver.log that cannot be read is a failure, not a missing file", { skip: process.getuid?.() === 0 }, () => {
  const w = world();
  const runDir = runWith(w, { driverLog: `${lineOf(launch)}${at(9)} one\n` });
  chmodSync(join(runDir, "driver.log"), 0o000);
  try {
    assert.deepEqual(moveHandNotes(runDir, { apply: true }), { runDir, notes: 0, status: "failed: EACCES" });
    assert.equal(existsSync(join(runDir, "hand-notes.log")), false);
  } finally { chmodSync(join(runDir, "driver.log"), 0o644); }
  done(w);
});

test("an unreadable slug directory is reported and the scan goes on to the other slugs", { skip: process.getuid?.() === 0 }, () => {
  const w = world();
  const runDir = runWith(w, { driverLog: lineOf(launch) });
  const locked = join(w.cfg, "chain", "locked");
  mkdirSync(locked);
  chmodSync(locked, 0o000);
  try {
    const { runs, unreadable } = runDirs(join(w.cfg, "chain"));
    assert.deepEqual(runs, [runDir]);
    assert.deepEqual(unreadable, [{ runDir: locked, notes: 0, status: "failed: EACCES" }]);
  } finally { chmodSync(locked, 0o755); }
  done(w);
});
