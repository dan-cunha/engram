// The team write log: line shape, truncation, bounded newest-first tail, and writes that never throw.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { logTeamAction, readTeamActions } from "../lib/team-actions.mjs";
import { warmGlobalStoreDir } from "../lib/app-store-dirs.mjs";
import { commandProviders } from "../lib/work-read.mjs";

let base, saved, log;

before(() => {
  base = mkdtempSync(join(tmpdir(), "engram-team-log-"));
  saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
  log = join(base, "cfg", "engram", "team-actions.log");
  warmGlobalStoreDir();
});

after(() => {
  if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
  rmSync(base, { recursive: true, force: true });
});

test("no log yet reads as an empty tail", () => {
  assert.deepEqual(readTeamActions(), []);
});

test("a line carries at, who, from, action, run, text; who is cut to 80 and text to 200 characters", () => {
  logTeamAction({ who: "w".repeat(200), from: "::ffff:10.0.0.7", action: "answer", run: "app/20261106-100000", text: "t".repeat(500) }, new Date("2026-11-06T10:00:00.000Z"));
  logTeamAction({ who: " ", from: undefined, action: "work", run: "src/act", text: undefined });
  const [second, first] = readTeamActions();
  assert.deepEqual(first, { at: "2026-11-06T10:00:00.000Z", who: "w".repeat(80), from: "::ffff:10.0.0.7", action: "answer", run: "app/20261106-100000", text: "t".repeat(200) });
  assert.deepEqual([second.who, second.from, second.text], [null, null, null]);
});

test("the tail is the last 20 lines newest first, skips a torn line, and reads only the end of a large file", () => {
  rmSync(log);
  const pad = "x".repeat(2000);
  for (let i = 0; i < 100; i++) appendFileSync(log, JSON.stringify({ at: String(i), who: null, from: null, action: "answer", run: pad, text: null }) + "\n");
  appendFileSync(log, "{not json\n");
  appendFileSync(log, JSON.stringify({ at: "last", who: null, from: null, action: "answer", run: "r", text: null }) + "\n");
  const tail = readTeamActions();
  assert.equal(tail.length, 19);
  assert.equal(tail[0].at, "last");
  assert.equal(tail[1].at, "99");
  assert.ok(readFileSync(log).length > 200000);
});

test("a log that cannot be written is reported on stderr and never throws", () => {
  rmSync(join(base, "cfg"), { recursive: true, force: true });
  mkdirSync(join(base, "cfg"));
  writeFileSync(join(base, "cfg", "engram"), "a file where the store dir should be");
  const seen = [];
  const err = console.error;
  console.error = (m) => seen.push(m);
  try { assert.doesNotThrow(() => logTeamAction({ who: "a", action: "answer", run: "r", text: "t" })); } finally { console.error = err; }
  assert.match(seen[0], /could not record team action/);
  assert.deepEqual(readTeamActions(), []);
});

test("a provider action is team-safe only with team: true; anything else is false", () => {
  rmSync(join(base, "cfg"), { recursive: true, force: true });
  mkdirSync(join(base, "cfg", "engram"), { recursive: true });
  const act = (extra) => ({ command: ["x"], ...extra });
  writeFileSync(join(base, "cfg", "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "w", command: ["p"], actions: {
    yes: act({ team: true }), no: act({ team: false }), str: act({ team: "true" }), one: act({ team: 1 }), none: act({}),
  } }] } }));
  const [p] = commandProviders(base, "work");
  assert.deepEqual(Object.fromEntries(Object.entries(p.actions).map(([k, a]) => [k, a.team])), { yes: true, no: false, str: false, one: false, none: false });
});
