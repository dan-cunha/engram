import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDriverEvents } from "../../chain/lib/chain-log.mjs";
import { driverEvent, appendDriverEvent } from "../../chain/lib/driver-events.mjs";
import { runTranscript } from "../lib/transcript.mjs";

const T0 = "2026-10-12T10:00:00.000Z";

function eventsDir(events) {
  const runDir = mkdtempSync(join(tmpdir(), "engram-events-"));
  for (const [kind, fields] of events) appendDriverEvent(runDir, driverEvent(kind, fields, T0));
  return runDir;
}

const ended = (gen, how, extra = {}) => ["generation-ended", { gen, attempt: 1, how, exit: 0, found: "none", overcap: false, why: "ended without a hand-off", spent: 0.1, ...extra }];
const at = (seconds) => new Date(Date.parse(T0) + seconds * 1000).toISOString();
const launch1 = (ts) => driverEvent("launch", { gen: 1, attempt: 1, from: 0, cut: 5, model: "opus", effort: null }, ts);
const notesOf = (runDir, ...lines) => writeFileSync(join(runDir, "hand-notes.log"), lines.join(""));
const withEvents = (events) => {
  const runDir = mkdtempSync(join(tmpdir(), "engram-events-"));
  for (const e of events) appendDriverEvent(runDir, e);
  return runDir;
};

test("a note on a run with no generation event is a run-level note in the transcript", () => {
  const refused = driverEvent("refused", { reason: "STOP present" }, T0);
  const runDir = withEvents([refused]);
  notesOf(runDir, `${at(60)} restarted by hand\n`);
  assert.deepEqual(readDriverEvents(runDir).at(-1), { ts: at(60), kind: "note", gen: null, text: "restarted by hand", display: "restarted by hand" });
  assert.deepEqual(runTranscript(runDir, "/x").notes, [{ ts: at(60), text: "restarted by hand" }]);
  rmSync(runDir, { recursive: true, force: true });
});

test("runTranscript reads launch, end and outcome lines from events, without cost, and keeps STOP as a run note", () => {
  const runDir = eventsDir([
    ["launch", { gen: 1, attempt: 1, from: 0, cut: 5, model: "opus", effort: null }],
    ended(1, "exit", { found: "torch", why: null, spent: 1.5 }),
    ["triage-generation", { gen: 2, from: 1 }],
    ["launch", { gen: 2, attempt: 1, from: 1, cut: 5, model: "opus", effort: null }],
    ["retrying", { gen: 2, attempt: 1, seconds: 30 }],
    ended(2, "timeout", { spent: 2.25 }),
    ["gave-up", { gen: 2, attempts: 2 }],
    ["review-generation", { gen: 3, stalled: 3 }],
    ["stopped", {}],
  ]);
  for (const n of [1, 2, 3]) writeFileSync(join(runDir, `gen-${n}.jsonl`), "");
  const { generations, notes } = runTranscript(runDir, "/x");
  const [g1, g2, g3] = generations;
  assert.deepEqual([g1.startedAt, g1.endedAt], [T0, T0]);
  assert.deepEqual(g1.outcome, [{ ts: T0, text: "generation 1 exit 0; torch" }]);
  assert.equal(g2.startedAt, T0);
  assert.equal(g2.endedAt, null);
  assert.deepEqual(g2.outcome.map((o) => o.text), [
    "retrying generation 2 in 30s",
    "generation 2 killed at the wall-clock cap; none (ended without a hand-off)",
    "generation 2 gave up after 2 attempts",
  ]);
  assert.deepEqual([g3.startedAt, g3.endedAt], [null, null]);
  assert.deepEqual(g3.outcome.map((o) => o.text), ["generation 3 is a review generation: no Done-when clause moved for 3 generations"]);
  assert.deepEqual(notes, [{ ts: T0, text: "STOP present; exiting" }]);
  rmSync(runDir, { recursive: true, force: true });
});

test("a note stamped before the first event is shown first, and notes show on a run with no driver.jsonl events", () => {
  const launch = launch1(at(10));
  const runDir = withEvents([launch]);
  notesOf(runDir, `${at(1)} before anything\n`);
  assert.deepEqual(readDriverEvents(runDir).map((e) => [e.kind, e.text]), [["note", "before anything"], ["launch", launch.text]]);
  rmSync(runDir, { recursive: true, force: true });

  const bare = mkdtempSync(join(tmpdir(), "engram-events-"));
  notesOf(bare, `${at(1)} orphan\n`, `${at(2)} second\n`);
  assert.deepEqual(readDriverEvents(bare).map((e) => [e.kind, e.gen, e.text]), [["note", null, "orphan"], ["note", null, "second"]]);
  assert.deepEqual(runTranscript(bare, "/x").notes, [{ ts: at(1), text: "orphan" }, { ts: at(2), text: "second" }]);
  rmSync(bare, { recursive: true, force: true });
});

test("runTranscript shows a note edited after it was first read", () => {
  const runDir = withEvents([]);
  notesOf(runDir, `${at(1)} first\n`);
  assert.deepEqual(runTranscript(runDir, "/x").notes.map((n) => n.text), ["first"]);
  notesOf(runDir, `${at(1)} first\n`, `${at(2)} added later\n`);
  assert.deepEqual(runTranscript(runDir, "/x").notes.map((n) => n.text), ["first", "added later"]);
  notesOf(runDir, `${at(1)} first, edited\n`, `${at(2)} added later\n`);
  assert.deepEqual(runTranscript(runDir, "/x").notes.map((n) => n.text), ["first, edited", "added later"]);
  rmSync(runDir, { recursive: true, force: true });
});
