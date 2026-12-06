// engram chain tests — the driver's structured event file and the readers that consume it. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, appendFileSync, mkdirSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDriverEvents } from "../lib/chain-log.mjs";
import { generationState, generationSummaries } from "../lib/chain-runs.mjs";
import { runChain } from "../lib/chain-supervisor.mjs";
import { driverEvent, appendDriverEvent } from "../lib/driver-events.mjs";
import { world, done, startRun, result, heredoc, call, harness } from "./chain-helpers.mjs";

const T0 = "2026-10-12T10:00:00.000Z";

function eventsDir(events) {
  const runDir = mkdtempSync(join(tmpdir(), "engram-events-"));
  for (const [kind, fields] of events) appendDriverEvent(runDir, driverEvent(kind, fields, T0));
  return runDir;
}

const ended = (gen, how, extra = {}) => ["generation-ended", { gen, attempt: 1, how, exit: 0, found: "none", overcap: false, why: "ended without a hand-off", spent: 0.1, ...extra }];

test("the driver writes driver.jsonl directly, so a foreground run has events and no driver.log", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { retries_per_gen: 1 } });
  call(w, 1, { out: [result(0.1)] });
  call(w, 2, { out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "gave-up", generations: 1 });
  assert.equal(existsSync(join(runDir, "driver.log")), false);

  const events = readDriverEvents(runDir);
  assert.deepEqual(events.map((e) => e.kind), ["launch", "generation-ended", "retrying", "launch", "generation-ended", "gave-up"]);
  assert.deepEqual(events.filter((e) => e.kind === "launch").map((e) => [e.gen, e.attempt, e.from]), [[1, 1, 0], [1, 2, 0]]);
  assert.deepEqual(events.map((e) => e.text), h.logs);
  assert.ok(events.every((e) => e.gen === 1 && typeof e.ts === "string"));

  assert.equal(generationState(runDir, 1, { latest: 1, childAlive: false }), "gave-up");
  const g1 = generationSummaries(runDir)[1];
  assert.equal(g1.state, "gave-up");
  assert.deepEqual(g1.driverLines.map((l) => l.kind), events.map((e) => e.kind));
  assert.equal(g1.driverLines[0].display, h.logs[0].replace("generation 1 attempt 1: ", ""));
  assert.equal(g1.driverLines[2].display, "retrying generation 1 in 30s");
  const [launch] = events;
  assert.deepEqual(g1.attempts.map((a) => a.launch), [{ model: launch.model, effort: launch.effort }]);
  done(w);
});

test("a check-failed DONE and a later pass come from events alone", async () => {
  const w = world();
  const marker = join(w.base, "marker");
  const runDir = startRun(w, { check: `test -f '${marker}'` });
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), "# g\n\n## Next   again\n## Moved  x"), out: [result(0.1)] });
  call(w, 2, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  call(w, 3, { sh: `touch '${marker}' '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  assert.deepEqual(await runChain(runDir, harness().opts), { outcome: "done", generations: 3 });
  assert.equal(existsSync(join(runDir, "driver.log")), false);

  assert.equal(generationState(runDir, 2, { latest: 3, childAlive: false }), "check-failed");
  assert.equal(generationState(runDir, 3, { latest: 3, childAlive: false }), "done");
  const gens = generationSummaries(runDir);
  assert.equal(gens[2].state, "check-failed");
  assert.deepEqual(gens[2].driverLines.map((l) => l.kind), ["launch", "generation-ended", "check-failed"]);
  done(w);
});

test("a refused start is recorded as an event too", async () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "STOP"), "");
  const h = harness();
  assert.equal((await runChain(runDir, h.opts)).outcome, "refused");
  const [refused] = readDriverEvents(runDir);
  assert.equal(refused.kind, "refused");
  assert.equal(refused.gen, null);
  assert.equal(refused.text, h.logs[0]);
  done(w);
});

test("generationState reads the five outcomes from events with the old precedence, newest event first", () => {
  const runDir = eventsDir([
    ["check-failed", { gen: 4, code: 1 }],
    ended(5, "timeout"),
    ended(6, "exit", { found: "stopped", exit: 143 }),
    ended(7, "launch-error", { error: "spawn claude ENOENT" }),
    ended(8, "timeout"),
    ["gave-up", { gen: 8, attempts: 4 }],
    ended(9, "exit", { exit: 1 }),
    ["retrying", { gen: 9, attempt: 1, seconds: 30 }],
    ended(11, "launch-error", { error: "spawn claude ENOENT", found: "stopped" }),
    ended(12, "timeout", { found: "stopped" }),
    ["stopped", {}],
    ["next-repeated", { gen: 13, of: 12, next: "stopped here", runDir: "/x" }],
  ]);
  for (const n of [4, 5, 6, 7, 8, 9, 10, 11, 12, 13]) writeFileSync(join(runDir, `gen-${n}.jsonl`), "");
  const state = (n) => generationState(runDir, n, { latest: 14, childAlive: false });
  assert.equal(state(4), "check-failed");
  assert.equal(state(5), "timed-out");
  assert.equal(state(6), "stopped");
  assert.equal(state(7), "launch-error");
  assert.equal(state(8), "gave-up");
  assert.equal(state(9), "ended");
  assert.equal(state(10), "ended");
  assert.equal(state(11), "stopped");
  assert.equal(state(12), "timed-out");
  assert.equal(state(13), "ended");
  rmSync(runDir, { recursive: true, force: true });
});

test("only the newest outcome event of a generation counts", () => {
  const runDir = eventsDir([ended(3, "timeout"), ["gave-up", { gen: 3, attempts: 2 }], ended(3, "exit", { exit: 1 })]);
  assert.equal(generationState(runDir, 3, { latest: 4, childAlive: false }), "gave-up");
  rmSync(runDir, { recursive: true, force: true });
});

test("generationSummaries reaches a generation seen only in driver events", () => {
  const w = world();
  const runDir = startRun(w);
  appendDriverEvent(runDir, driverEvent("launch", { gen: 2, attempt: 1, from: 1, cut: 5, model: "opus", effort: "medium" }, T0));
  const summaries = generationSummaries(runDir);
  assert.deepEqual(summaries.map((g) => g.n), [0, 1, 2]);
  assert.deepEqual(summaries[2].driverLines.map((l) => l.kind), ["launch"]);
  done(w);
});

test("each attempt's model and effort come from the launch event with its attempt number", () => {
  const w = world();
  const runDir = startRun(w);
  const init = (session) => JSON.stringify({ type: "system", subtype: "init", session_id: session });
  writeFileSync(join(runDir, "gen-1.jsonl"), `${init("a")}\n${init("b")}\n`);
  appendDriverEvent(runDir, driverEvent("launch", { gen: 1, attempt: 1, from: 0, cut: 1, model: "opus", effort: "medium" }, T0));
  appendDriverEvent(runDir, driverEvent("launch", { gen: 1, attempt: 2, from: 0, cut: 1, model: "sonnet", effort: null }, T0));
  assert.deepEqual(generationSummaries(runDir)[1].attempts.map((a) => a.launch), [{ model: "opus", effort: "medium" }, { model: "sonnet", effort: null }]);
  done(w);
});

const T_OLD = "2026-10-11T09:00:00.000Z";

test("a torn last line in driver.jsonl is ignored", () => {
  const runDir = eventsDir([["blocked", { gen: 2 }]]);
  appendDriverEvent(runDir, driverEvent("done", { gen: 2, checked: false }, T0));
  writeFileSync(join(runDir, "driver.jsonl"), `${readFileSync(join(runDir, "driver.jsonl"), "utf8")}{"ts":"${T0}","ki`);
  assert.deepEqual(readDriverEvents(runDir).map((e) => e.kind), ["blocked", "done"]);
  rmSync(runDir, { recursive: true, force: true });
});

test("a torn line costs only itself: the complete event appended right after it is still read", () => {
  const runDir = eventsDir([["blocked", { gen: 2 }]]);
  appendFileSync(join(runDir, "driver.jsonl"), `{"ts":"${T0}","ki`);
  appendDriverEvent(runDir, driverEvent("done", { gen: 2, checked: false }, T0));
  appendDriverEvent(runDir, driverEvent("stopped", {}, T0));
  assert.deepEqual(readDriverEvents(runDir).map((e) => e.kind), ["blocked", "done", "stopped"]);
  rmSync(runDir, { recursive: true, force: true });
});

test("a new detached run writes the same lines to both files and none is doubled", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { retries_per_gen: 1 } });
  call(w, 1, { out: [result(0.1)] });
  call(w, 2, { out: [result(0.1)] });
  const lines = [];
  const log = (text, ts) => { lines.push(`${ts} ${text}`); appendFileSync(join(runDir, "driver.log"), `${ts} ${text}\n`); };
  await runChain(runDir, { ...harness().opts, log });
  const jsonlEvents = readFileSync(join(runDir, "driver.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, jsonlEvents.length);
  const events = readDriverEvents(runDir);
  assert.deepEqual(events, jsonlEvents);
  done(w);
});

test("a line a human appends to hand-notes.log shows as a note on the generation running at its time", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { retries_per_gen: 1 } });
  call(w, 1, { out: [result(0.1)] });
  call(w, 2, { out: [result(0.1)] });
  await runChain(runDir, harness().opts);
  const before = readDriverEvents(runDir);
  const noteAt = new Date(Date.parse(before.at(-1).ts) + 1000).toISOString();
  appendFileSync(join(runDir, "hand-notes.log"), "no stamp on this line\n");
  appendFileSync(join(runDir, "hand-notes.log"), `${noteAt} salvaged by hand: reran the migration\n`);
  const after = readDriverEvents(runDir);
  assert.deepEqual(after.slice(0, -1), before);
  assert.deepEqual(after.at(-1), { ts: noteAt, kind: "note", gen: 1, text: "salvaged by hand: reran the migration", display: "salvaged by hand: reran the migration" });
  done(w);
});

const at = (seconds) => new Date(Date.parse(T0) + seconds * 1000).toISOString();
const launch1 = (ts) => driverEvent("launch", { gen: 1, attempt: 1, from: 0, cut: 5, model: "opus", effort: null }, ts);
const notesOf = (runDir, ...lines) => writeFileSync(join(runDir, "hand-notes.log"), lines.join(""));
const withEvents = (events) => {
  const runDir = mkdtempSync(join(tmpdir(), "engram-events-"));
  for (const e of events) appendDriverEvent(runDir, e);
  return runDir;
};

test("driver.log is never read for notes: a stamped line there that no event matches is not a note", () => {
  const launch = launch1(T0);
  const runDir = withEvents([launch]);
  writeFileSync(join(runDir, "driver.log"), `${launch.ts} ${launch.text}\n${at(9)} a line from a failed driver.jsonl write\n`);
  assert.deepEqual(readDriverEvents(runDir).map((e) => e.kind), ["launch"]);
  rmSync(runDir, { recursive: true, force: true });
});

test("a note never reorders structured events: a clock that stepped back, or a malformed first ts, keeps file order", () => {
  const events = [launch1(at(10)), driverEvent("gave-up", { gen: 1, attempts: 1 }, at(5))];
  const runDir = withEvents(events);
  const before = readDriverEvents(runDir).map((e) => e.kind);
  notesOf(runDir, `${at(12)} after both\n`, `${at(10)} at the first event\n`);
  assert.deepEqual(readDriverEvents(runDir).map((e) => e.kind), ["launch", "gave-up", "note", "note"]);
  assert.deepEqual(before, ["launch", "gave-up"]);
  rmSync(runDir, { recursive: true, force: true });

  const malformed = withEvents([launch1("not a time"), driverEvent("gave-up", { gen: 1, attempts: 1 }, T0)]);
  notesOf(malformed, `${at(3)} still shown\n`);
  assert.deepEqual(readDriverEvents(malformed).map((e) => [e.kind, e.gen]), [["launch", 1], ["gave-up", 1], ["note", 1]]);
  rmSync(malformed, { recursive: true, force: true });
});

test("a CRLF-saved note shows, without its carriage return", () => {
  const launch = launch1(T0);
  const runDir = withEvents([launch]);
  notesOf(runDir, `${at(4)} edited on windows\r\n`);
  assert.deepEqual(readDriverEvents(runDir).map((e) => [e.kind, e.text]), [["launch", launch.text], ["note", "edited on windows"]]);
  rmSync(runDir, { recursive: true, force: true });
});

test("a note takes the earlier real generation when the newest event has no gen key", () => {
  const runDir = mkdtempSync(join(tmpdir(), "engram-events-"));
  const noGen = { ts: at(2), kind: "stopped", text: "STOP present; exiting", display: "STOP present; exiting" };
  writeFileSync(join(runDir, "driver.jsonl"), [launch1(T0), noGen].map((e) => `${JSON.stringify(e)}\n`).join(""));
  notesOf(runDir, `${at(5)} by hand\n`);
  assert.equal(readDriverEvents(runDir).at(-1).gen, 1);
  rmSync(runDir, { recursive: true, force: true });
});

test("a run with only a driver.log has no driver events, and a refused event stands alone", async () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "driver.log"), `${T_OLD} generation 1 attempt 1: launching from gen-0.torch.md, cut 150000, model opus, effort default\n`);
  assert.deepEqual(readDriverEvents(runDir), []);
  writeFileSync(join(runDir, "STOP"), "");
  assert.equal((await runChain(runDir, harness().opts)).outcome, "refused");
  assert.deepEqual(readDriverEvents(runDir).map((e) => [e.gen, e.kind]), [[null, "refused"]]);
  done(w);
});

test("a failed append to driver.jsonl does not stop the driver: the human line is still logged, and the failure is reported once", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { retries_per_gen: 1 } });
  mkdirSync(join(runDir, "driver.jsonl"));
  call(w, 1, { out: [result(0.1)] });
  call(w, 2, { out: [result(0.1)] });
  const h = harness();
  const stderr = [];
  const realError = console.error;
  console.error = (line) => stderr.push(line);
  try {
    assert.deepEqual(await runChain(runDir, h.opts), { outcome: "gave-up", generations: 1 });
  } finally {
    console.error = realError;
  }
  assert.equal(h.logs.length, 6);
  assert.match(h.logs.at(-1), /^generation 1 gave up after 2 attempts$/);
  assert.equal(stderr.length, 1);
  assert.match(stderr[0], /cannot append to driver\.jsonl/);
  done(w);
});

test("rendered wording is unchanged: the sentences the loop has always logged", () => {
  const text = (kind, fields) => driverEvent(kind, fields, T0).text;
  assert.equal(text("launch", { gen: 2, attempt: 1, from: 1, cut: 5000, model: "opus", effort: null }), "generation 2 attempt 1: launching from gen-1.torch.md, cut 5000, model opus, effort default");
  assert.equal(text("generation-ended", { gen: 1, attempt: 1, how: "exit", exit: 0, found: "torch", overcap: true, why: null, spent: 0.75 }), "generation 1 exit 0; torch (over cap, by path); spent $0.75");
  assert.equal(text("generation-ended", { gen: 1, attempt: 1, how: "idle-killed", found: "done", overcap: false, why: null, spent: 0 }), "generation 1 idle after a torch or DONE and a result, SIGTERM; done; spent $0.00");
  assert.equal(text("generation-ended", { gen: 7, attempt: 1, how: "launch-error", error: "spawn claude ENOENT", found: "none", overcap: false, why: "ended without a hand-off", spent: 0 }), "generation 7 launch error: spawn claude ENOENT; none (ended without a hand-off); spent $0.00");
  assert.equal(text("done", { gen: 3, checked: true }), "generation 3 DONE; check passed");
  assert.equal(text("check-failed", { gen: 4, code: 1 }), "generation 4 wrote DONE but the check exited 1; next generation gets the output");
});

test("a note stamp needs a zone: Z or an offset is read, a bare local time is ignored", () => {
  const runDir = withEvents([launch1(T0)]);
  notesOf(runDir, "2026-10-12T10:05:00 no zone\n", "2026-10-12T10:06:00Z with Z\n", "2026-10-12T05:07:00-05:00 with offset\n", "2026-10-12T12:08:00+0200 compact offset\n");
  assert.deepEqual(readDriverEvents(runDir).filter((e) => e.kind === "note").map((e) => e.text), ["with Z", "with offset", "compact offset"]);
  rmSync(runDir, { recursive: true, force: true });
});
