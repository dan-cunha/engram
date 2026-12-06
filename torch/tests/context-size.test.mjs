// hooks/context-size.mjs: silent under the cut, one pause line at or over it, at most once per user prompt.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, symlinkSync, rmSync, existsSync, openSync, writeSync, closeSync, ftruncateSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { lastContextTokens, contextLine } from "../hooks/context-size.mjs";
import { tailOfFile, scanTail, TAIL_BYTES } from "../lib/transcript-tail.mjs";

const HOOK = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "hooks", "context-size.mjs");

const turn = (u, extra = {}) => JSON.stringify({ type: "assistant", message: { usage: u }, ...extra });

const tempDirs = [];
after(() => {
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

function transcript(lines) {
  const d = tempDir("torch-ctx-");
  const p = join(d, "t.jsonl");
  writeFileSync(p, lines.join("\n") + "\n");
  return p;
}

const STATE = tempDir("torch-ctx-state-");

function hookEnv(overrides = {}) {
  const env = { ...process.env };
  for (const name of ["PAUSE_TOKENS", "STATE_DIR"]) {
    delete env[`TORCH_${name}`];
    delete env[`LANE_${name}`];
  }
  return { ...env, ...overrides };
}

function run(path, cut, extra = {}) {
  return execFileSync("node", [HOOK], {
    input: JSON.stringify({ transcript_path: path, ...extra }),
    encoding: "utf8",
    env: hookEnv({ TORCH_PAUSE_TOKENS: String(cut), TORCH_STATE_DIR: STATE }),
  });
}

test("sums the last main-thread assistant usage, skipping sidechains", () => {
  const t = [
    turn({ input_tokens: 1, cache_read_input_tokens: 50000, cache_creation_input_tokens: 0 }),
    turn({ input_tokens: 2, cache_read_input_tokens: 90000, cache_creation_input_tokens: 1000 }),
    turn({ input_tokens: 9, cache_read_input_tokens: 999999 }, { isSidechain: true }),
    JSON.stringify({ type: "user", message: { content: "hi" } }),
  ].join("\n");
  assert.equal(lastContextTokens(t), 91002);
});

test("no usage record yields null and no line", () => {
  assert.equal(lastContextTokens('{"type":"user"}\n'), null);
  assert.equal(contextLine(null, 110000), null);
});

test("cut of 0 disables the line", () => {
  assert.equal(contextLine(500000, 0), null);
});

test("silent below the cut", () => {
  const p = transcript([turn({ input_tokens: 5, cache_read_input_tokens: 100000 })]);
  assert.equal(run(p, 110000), "");
});

test("one additionalContext line at or over the cut", () => {
  const p = transcript([turn({ input_tokens: 5, cache_read_input_tokens: 131995 })]);
  const out = JSON.parse(run(p, 110000));
  assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(out.hookSpecificOutput.additionalContext, /^torch: context 132k ≥ pause cut 110k — finish everything the user's latest message authorized — every tool call, agent, and verification it needs, including every remaining instance of the same cause and the direct follow-through of what this turn changed — then close with `Next:` and stop; the user's go, or an armed Next auto-fire hook if the chain plugin is installed, runs it\. Different work closes with Next 🔦 \(new session\)\. No torch unless the user asks\.$/);
});

test("unreadable transcript is silent", () => {
  assert.equal(run("/nonexistent/t.jsonl", 110000), "");
});

test("a far-over-cut context never mentions torch:prepare or a hard cut", () => {
  const line = contextLine(500000, 110000);
  assert.match(line, /pause cut 110k/);
  assert.doesNotMatch(line, /(?:engram|torch):prepare|hard cut/);
});

test("skips synthetic and zero-usage records", () => {
  const t = [
    turn({ input_tokens: 3, cache_read_input_tokens: 120000 }),
    JSON.stringify({ type: "assistant", message: { model: "<synthetic>", usage: { input_tokens: 0 } } }),
    turn({ input_tokens: 0, cache_read_input_tokens: 0 }),
  ].join("\n");
  assert.equal(lastContextTokens(t), 120003);
});

test("PostToolUse emits once per user prompt, and a new prompt re-arms it", () => {
  const p = transcript([turn({ input_tokens: 5, cache_read_input_tokens: 131995 })]);
  const s = { session_id: "s-once" };
  const ups = JSON.parse(run(p, 110000, { ...s, hook_event_name: "UserPromptSubmit" }));
  assert.equal(ups.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.equal(run(p, 110000, { ...s, hook_event_name: "PostToolUse" }), "");
  const q = transcript([turn({ input_tokens: 5, cache_read_input_tokens: 90000 })]);
  assert.equal(run(q, 110000, { ...s, hook_event_name: "UserPromptSubmit" }), "");
  const post = JSON.parse(run(p, 110000, { ...s, hook_event_name: "PostToolUse" }));
  assert.equal(post.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(post.hookSpecificOutput.additionalContext, /pause cut 110k/);
  assert.equal(run(p, 110000, { ...s, hook_event_name: "PostToolUse" }), "");
});

test("PostToolUse below the cut is silent", () => {
  const p = transcript([turn({ input_tokens: 5, cache_read_input_tokens: 100000 })]);
  assert.equal(run(p, 110000, { session_id: "s-below", hook_event_name: "PostToolUse" }), "");
});

test("defaults to a 150k cut when no pause-token variable is set", () => {
  const p = transcript([turn({ input_tokens: 5, cache_read_input_tokens: 140000 })]);
  const env = hookEnv({ TORCH_STATE_DIR: STATE });
  const quiet = execFileSync("node", [HOOK], { input: JSON.stringify({ transcript_path: p }), encoding: "utf8", env });
  assert.equal(quiet, "");
  const q = transcript([turn({ input_tokens: 5, cache_read_input_tokens: 151000 })]);
  const out = JSON.parse(execFileSync("node", [HOOK], { input: JSON.stringify({ transcript_path: q }), encoding: "utf8", env }));
  assert.match(out.hookSpecificOutput.additionalContext, /pause cut 150k/);
});

test("TORCH_PAUSE_TOKENS and TORCH_STATE_DIR take precedence over the LANE_ names", () => {
  const p = transcript([turn({ input_tokens: 5, cache_read_input_tokens: 70000 })]);
  const laneState = tempDir("torch-ctx-lane-state-");
  const env = hookEnv({ TORCH_PAUSE_TOKENS: "60000", TORCH_STATE_DIR: STATE, LANE_PAUSE_TOKENS: "900000", LANE_STATE_DIR: laneState });
  const input = JSON.stringify({ transcript_path: p, session_id: "s-prec", hook_event_name: "UserPromptSubmit" });
  const out = JSON.parse(execFileSync("node", [HOOK], { input, encoding: "utf8", env }));
  assert.match(out.hookSpecificOutput.additionalContext, /pause cut 60k/);
  assert.equal(existsSync(join(STATE, "torch-context-size-s-prec")), true);
  assert.equal(existsSync(join(laneState, "torch-context-size-s-prec")), false);
});

test("an invalid TORCH_PAUSE_TOKENS falls through to a valid LANE_PAUSE_TOKENS", () => {
  const p = transcript([turn({ input_tokens: 5, cache_read_input_tokens: 125000 })]);
  const env = hookEnv({ TORCH_PAUSE_TOKENS: "120k", LANE_PAUSE_TOKENS: "120000", TORCH_STATE_DIR: STATE });
  const out = JSON.parse(execFileSync("node", [HOOK], { input: JSON.stringify({ transcript_path: p }), encoding: "utf8", env }));
  assert.match(out.hookSpecificOutput.additionalContext, /pause cut 120k/);
});

test("runs main when invoked through a symlink to the hook", () => {
  const linkDir = tempDir("torch-ctx-link-");
  const p = transcript([turn({ input_tokens: 5, cache_read_input_tokens: 131995 })]);
  try {
    const link = join(linkDir, "context-size.mjs");
    symlinkSync(HOOK, link);
    const out = JSON.parse(execFileSync("node", [link], {
      input: JSON.stringify({ transcript_path: p }),
      encoding: "utf8",
      env: hookEnv({ TORCH_PAUSE_TOKENS: "110000", TORCH_STATE_DIR: STATE }),
    }));
    assert.match(out.hookSpecificOutput.additionalContext, /pause cut 110k/);
  } finally {
    rmSync(linkDir, { recursive: true, force: true });
  }
});

const filler = (bytes) => JSON.stringify({ type: "user", message: { content: "x".repeat(bytes) } });

test("a transcript larger than the tail window still yields the last usage record", () => {
  const lines = [turn({ input_tokens: 1 }), ...Array.from({ length: 5 }, () => filler(TAIL_BYTES / 4)), turn({ input_tokens: 777 })];
  const p = transcript(lines);
  assert.ok(lines.join("\n").length > TAIL_BYTES * 1.2);
  assert.equal(lastContextTokens(tailOfFile(p)), 777);
  assert.match(run(p, 500), /context 1k ≥ pause cut 1k/);
});

test("a window that cuts the first line mid-JSON drops that partial line", () => {
  const lines = [turn({ input_tokens: 999 }), turn({ input_tokens: 42 }), turn({ input_tokens: 0 })];
  const p = transcript(lines);
  const lastTwo = lines[1].length + 1 + lines[2].length + 1;
  const tail = tailOfFile(p, lastTwo + 10);
  assert.equal(tail, lines[1] + "\n" + lines[2] + "\n");
  assert.equal(lastContextTokens(tail), 42);
});

test("a window that starts exactly on a line boundary keeps the whole first line", () => {
  const lines = [turn({ input_tokens: 999 }), turn({ input_tokens: 42 })];
  const p = transcript(lines);
  assert.equal(tailOfFile(p, lines[1].length + 1), lines[1] + "\n");
});

test("a usage record farther back than the tail window is still found by the hook", () => {
  const p = transcript([turn({ input_tokens: 777 }), filler(TAIL_BYTES + TAIL_BYTES / 4)]);
  assert.equal(lastContextTokens(tailOfFile(p)), null);
  assert.match(run(p, 500), /context 1k ≥ pause cut 1k/);
});

test("scanTail widens past a usage record that fits only in the cut line", () => {
  const p = transcript([turn({ input_tokens: 999 }), filler(200)]);
  assert.equal(tailOfFile(p, 150), "");
  assert.equal(scanTail(p, lastContextTokens, 150), 999);
});

test("scanTail returns null once the whole file holds no usage record", () => {
  const p = transcript([filler(200), filler(300)]);
  assert.equal(scanTail(p, lastContextTokens, 100), null);
});

test("the hook reads only a bounded tail of a transcript too big to read whole", () => {
  const p = join(tempDir("torch-ctx-huge-"), "t.jsonl");
  const fd = openSync(p, "w");
  const hugeBytes = 600 * 1024 * 1024;
  ftruncateSync(fd, hugeBytes);
  writeSync(fd, "\n" + turn({ input_tokens: 777 }) + "\n", hugeBytes - 200);
  closeSync(fd);
  assert.match(run(p, 500), /context 1k ≥ pause cut 1k/);
});
