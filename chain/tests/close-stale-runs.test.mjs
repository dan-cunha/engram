// close-stale-runs tool: the classification rule. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, utimesSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { listRuns } from "../lib/chain-runs.mjs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { classify, parseFlags, protectedRunDirs } from "../tools/close-stale-runs.mjs";
import { world, done, startRun } from "./chain-helpers.mjs";

const DAY = 86_400_000;

function aged(runDir, days, now) {
  writeFileSync(join(runDir, "driver.log"), "");
  const t = new Date(now - days * DAY);
  for (const f of readdirSync(runDir)) utimesSync(join(runDir, f), t, t);
}

const summaryOf = (runDir) => listRuns({ all: true }).find((s) => s.dir === runDir);

test("classify closes only stale, unprotected, unfinished runs and names the reason", () => {
  const w = world();
  const now = Date.now();
  const opts = { now, days: 7, protect: new Set() };

  const blocked = startRun(w);
  writeFileSync(join(blocked, "gen-1.torch.md"), "# g\n\n## Next   BLOCKED: which repo?\n");
  aged(blocked, 15, now);
  const b = classify(summaryOf(blocked), opts);
  assert.equal(b.action, "close");
  assert.match(b.reason, /open BLOCKED question untouched for 15 days.*which repo\?/);
  assert.equal(classify(summaryOf(blocked), { ...opts, protect: new Set([blocked]) }).action, "skip");

  const dead = startRun(w);
  aged(dead, 9, now);
  assert.match(classify(summaryOf(dead), opts).reason, /driver dead since \d{4}-\d\d-\d\d/);

  const recent = startRun(w);
  aged(recent, 2, now);
  assert.match(classify(summaryOf(recent), opts).why, /within 7 days/);

  const doneRun = startRun(w);
  aged(doneRun, 20, now);
  writeFileSync(join(doneRun, "DONE"), "");
  aged(doneRun, 20, now);
  assert.match(classify(summaryOf(doneRun), opts).why, /DONE present/);

  const stopped = startRun(w);
  aged(stopped, 20, now);
  writeFileSync(join(stopped, "STOP"), "");
  aged(stopped, 20, now);
  assert.equal(classify(summaryOf(stopped), opts).action, "skip");
  assert.match(classify(summaryOf(stopped), { ...opts, includeStopped: true }).reason, /stopped \(STOP written\)/);
  done(w);
});

test("parseFlags rejects --days and --protect-db without a value and keeps boolean flags", () => {
  assert.throws(() => parseFlags(["--protect-db"]), /--protect-db takes a value/);
  assert.throws(() => parseFlags(["--days", "--apply"]), /--days takes a value/);
  assert.deepEqual(parseFlags(["--apply", "--days", "3", "--protect-db", "/x/state.db", "--include-stopped"]), { apply: true, days: "3", "protect-db": "/x/state.db", "include-stopped": true });
});

test("protectedRunDirs reads only the listener tables the state.db has", () => {
  const dir = mkdtempSync(join(tmpdir(), "close-stale-"));
  const db = join(dir, "state.db");
  execFileSync("sqlite3", [db, "CREATE TABLE runs (run_dir TEXT, status TEXT); INSERT INTO runs VALUES ('/r/a', 'running'), ('/r/b', 'done'); CREATE TABLE qa_runs (run_dir TEXT, status TEXT); INSERT INTO qa_runs VALUES ('/r/c', 'blocked');"]);
  assert.deepEqual([...protectedRunDirs(db)].sort(), ["/r/a", "/r/c"]);
  rmSync(dir, { recursive: true, force: true });
});
