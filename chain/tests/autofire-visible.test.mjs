import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { stopOutcome, withStatusLine } from "../lib/autofire-status.mjs";
import { appendDecisionLog, logHookError, MAX_LOG_BYTES } from "../lib/autofire-log.mjs";

const IDLE = { verdict: null, state: null, end: null };
const outcome = (result, extra) => stopOutcome({ result: { ...IDLE, ...result }, ...extra });
const BLOCK = { decision: "block", reason: "r" };

test("an end line is exactly what endArmedRun sent, and nothing when it sent nothing", () => {
  assert.deepEqual(outcome({ end: "finished" }, { endLine: "auto-torch paused after 1 generation: no further Next" }), { decision: "end:finished", line: "auto-torch paused after 1 generation: no further Next" });
  assert.deepEqual(outcome({ end: "cap" }, { endLine: null }), { decision: "end:cap", line: null });
});

test("a stand-down prints nothing and logs nothing, even over a carried-over hold", () => {
  assert.deepEqual(outcome({ skipped: true, hold: true, notice: "n", noticeKind: "hold" }, { noticeDue: true }), { decision: null, line: null });
});

test("a hold prints its notice only when the notice is due, and always logs hold", () => {
  const hold = { hold: true, notice: 'auto-torch: holding "x" until background tasks finish (still running: a). Stop them to let it fire.', noticeKind: "hold" };
  assert.deepEqual(outcome(hold, { noticeDue: true }), { decision: "hold", line: hold.notice });
  assert.deepEqual(outcome(hold, { noticeDue: false }), { decision: "hold", line: null });
  assert.deepEqual(outcome({ hold: true }, { noticeDue: true }), { decision: "hold", line: null });
});

test("a cap-dropped held Next is a drop, not a hold", () => {
  const notice = 'auto-torch: dropped held "x": max_chain (3) reached; auto-torch paused.';
  assert.deepEqual(outcome({ notice, noticeKind: "drop" }, { noticeDue: true }), { decision: "drop:cap", line: notice });
  assert.deepEqual(outcome({ notice, noticeKind: "drop" }, { noticeDue: false }), { decision: "drop:cap", line: null });
});

test("a Wave-check skip is a skip; a Wave-check block is a block with its own line", () => {
  assert.deepEqual(outcome({ skip: "wave-check-failed" }), { decision: "skip:wave-check-failed", line: "auto-torch skipped: Wave check failed" });
  const blocked = outcome({ verdict: BLOCK, blockedBy: "wave-check-failed" });
  assert.equal(blocked.decision, "block:wave-check-failed");
  assert.match(blocked.line, /^auto-torch: Wave check failed; the held Next could not auto-fire/);
  assert.deepEqual(withStatusLine(BLOCK, blocked.line), { ...BLOCK, systemMessage: blocked.line });
});

test("a plain fire or idle stop adds no message", () => {
  assert.deepEqual(outcome({ verdict: BLOCK }), { decision: "block", line: null });
  assert.deepEqual(outcome({}), { decision: "idle", line: null });
  assert.equal(withStatusLine(null, null), null);
  assert.deepEqual(withStatusLine(null, "m"), { systemMessage: "m" });
});

test("the decision log appends a JSON line and survives an unwritable path", () => {
  const dir = mkdtempSync(join(tmpdir(), "autofire-log-"));
  const path = join(dir, "sub", "decisions.jsonl");
  assert.equal(appendDecisionLog({ decision: "end:finished", next: null }, path), true);
  assert.equal(appendDecisionLog({ decision: "idle" }, path), true);
  const lines = readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].decision, "end:finished");
  assert.ok(lines[0].ts);

  const blocker = join(dir, "file");
  writeFileSync(blocker, "x");
  assert.equal(appendDecisionLog({ decision: "idle" }, join(blocker, "nested", "decisions.jsonl")), false);
});

test("logHookError records the message and the first stack frame", () => {
  const dir = mkdtempSync(join(tmpdir(), "autofire-log-"));
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    assert.equal(logHookError(new Error("boom"), { pane: "p" }), true);
    const [line] = readFileSync(join(dir, "engram-autofire-log", "decisions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(line.decision, "error");
    assert.equal(line.error, "boom");
    assert.equal(line.pane, "p");
    assert.match(line.at, /^at /);
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
  }
});

test("the decision log keeps the newest half when it passes the size cap, and never throws", () => {
  const dir = mkdtempSync(join(tmpdir(), "autofire-log-"));
  const path = join(dir, "decisions.jsonl");
  const line = (n) => JSON.stringify({ n, pad: "x".repeat(990) }) + "\n";
  const count = Math.ceil(MAX_LOG_BYTES / line(0).length) + 5;
  writeFileSync(path, Array.from({ length: count }, (_, n) => line(n)).join(""));
  assert.ok(statSync(path).size > MAX_LOG_BYTES);

  assert.equal(appendDecisionLog({ decision: "newest" }, path), true);
  const kept = readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(statSync(path).size <= MAX_LOG_BYTES / 2);
  assert.equal(kept.at(-1).decision, "newest");
  assert.equal(kept.at(-2).n, count - 1);
  assert.deepEqual(kept.slice(0, -1).map((r) => r.n), Array.from({ length: kept.length - 1 }, (_, i) => count - (kept.length - 1) + i));
  assert.ok(kept.length > 100);
});
