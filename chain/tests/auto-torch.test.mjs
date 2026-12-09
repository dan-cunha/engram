// Armed auto-torch end to end: arm hook, Stop hook, torch pend, handoff claim, run dir, and the dashboard's read of it. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, realpathSync, chmodSync, utimesSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { decideArm } from "../hooks/auto-torch-arm.mjs";
import { endArmedRun, endRunSilently } from "../lib/autotorch.mjs";
import { readParked } from "../lib/run-layout.mjs";
import { autotorchRoot } from "../lib/autotorch-layout.mjs";
import { readState, writeState, pruneStaleState, STATE_RETENTION_MS } from "../lib/autotorch-state.mjs";
import { armedContext } from "../lib/autofire-vocabulary.mjs";
import { policyOf } from "../hooks/autofire-patterns.mjs";
import { transcriptPath } from "../lib/chain-log.mjs";
import { listRuns, runSummary, generationSummaries, generationState, runState } from "../lib/chain-runs.mjs";
import { stopRun, clearRun } from "../lib/chain-supervisor.mjs";
import { projectKey } from "../lib/project-key.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STOP_HOOK = join(ROOT, "hooks", "next-autofire.mjs");
const ARM_HOOK = join(ROOT, "hooks", "auto-torch-arm.mjs");
const HANDOFF = join(ROOT, "..", "torch", "hooks", "session-handoff.mjs");
const AUTOTORCH_SESSION = join(ROOT, "hooks", "autotorch-session.mjs");
const PEND_HOOK = join(ROOT, "hooks", "autotorch-pend.mjs");
const TORCH_BIN = join(ROOT, "..", "torch", "bin", "torch");

const PANE = { WAVETERM_BLOCKID: "blk-at" };
const PENDED = { ts: Date.now(), run: "/r", gen: 2 };
const NEXT = "Next 🔦 (migrate): run the migration tests.";
const TORCH_BODY = "# migrate\n\n## Next\nRun the migration tests.\n";
const CLEAN = ["ENGRAM_PANE_SESSION", "CLAUDE_ENV_FILE", "ENGRAM_CHAIN_RUN", "ENGRAM_AUTOFIRE", "TMUX", "TMUX_PANE", "TERM_SESSION_ID", "ITERM_SESSION_ID", "WAVETERM_BLOCKID", "CLAUDE_CODE_SESSION_ID", "CLAUDE_PID"];

function scaffold(config) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "engram-autotorch-")));
  const cfg = join(base, "cfg");
  const proj = join(base, "proj");
  const bin = join(base, "bin");
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(proj, ".engram"), { recursive: true });
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "wsh"), '#!/bin/bash\necho "$@" >> "$WSH_LOG"\nexit 0\n');
  chmodSync(join(bin, "wsh"), 0o755);
  if (config) writeFileSync(join(proj, ".engram", "config.json"), JSON.stringify(config));
  const t = join(base, "t.jsonl");
  writeFileSync(t, JSON.stringify({ type: "assistant", message: { model: "m", usage: { input_tokens: 1000 }, content: [] } }) + "\n");
  return { base, cfg, proj, bin, log: join(base, "wsh.log"), t };
}

const envOf = (s, extra = {}) => {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: s.cfg, PATH: `${s.bin}:${process.env.PATH}`, WSH_LOG: s.log };
  for (const v of CLEAN) delete env[v];
  return { ...env, CLAUDE_ENV_FILE: join(s.base, "claude-env.sh"), ...PANE, ...extra };
};

function node(script, s, input, extra) {
  const r = spawnSync("node", [script], { cwd: s.proj, input: JSON.stringify({ cwd: s.proj, ...input }), env: envOf(s, extra), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

const prompt = (s, text, session = "s1", extra) => node(ARM_HOOK, s, { session_id: session, prompt: text }, extra);
const stop = (s, message, session = "s1", extra = {}) => node(STOP_HOOK, s, { session_id: session, last_assistant_message: message, transcript_path: s.t, ...extra });
const HOOKS = { claim: HANDOFF, arm: AUTOTORCH_SESSION };

function load(s, session, source = "clear", extra, order = ["claim", "arm"]) {
  const outputs = order.map((name) => node(HOOKS[name], s, { hook_event_name: "SessionStart", source, session_id: session }, extra));
  const byName = Object.fromEntries(order.map((name, i) => [name, outputs[i]]));
  const messages = ["claim", "arm"].map((name) => byName[name]?.systemMessage).filter(Boolean);
  if (!byName.claim && !messages.length) return null;
  return { ...byName.claim, ...(messages.length && { systemMessage: messages.join("\n\n") }) };
}

function pendCli(s, session, body = TORCH_BODY, args = ["--auto"], extra = {}) {
  const r = spawnSync(TORCH_BIN, ["--pend", ...args, "--recap", "did a thing"], { cwd: s.proj, input: body, env: envOf(s, { CLAUDE_CODE_SESSION_ID: session, ...extra }), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r;
}

const pendCommand = (args) => `engram torch --pend ${args.join(" ")} --recap "$(cat <<'RECAP'\nwhat happened\nRECAP\n)" <<'TORCH'\n${TORCH_BODY}TORCH`;
const afterPend = (s, session, args = ["--auto"], extra) => node(PEND_HOOK, s, { hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: pendCommand(args) }, session_id: session }, extra);

function pend(s, session, body = TORCH_BODY, args = ["--auto"], extra = {}) {
  const r = pendCli(s, session, body, args, extra);
  afterPend(s, session, args, extra);
  return r;
}

const paneState = (s) => {
  const dir = join(s.cfg, "engram-autofire");
  return JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), "utf8"));
};
const wshLog = (s) => (existsSync(s.log) ? readFileSync(s.log, "utf8") : "");
const notices = (s) => wshLog(s).split("\n").filter((l) => l.startsWith("notify"));

function withConfig(s, fn) {
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = s.cfg;
  try { return fn(); } finally { if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prev; }
}

function runDirOf(s) {
  const repo = join(s.cfg, "autotorch", projectKey(s.proj));
  return join(repo, readdirSync(repo)[0]);
}

test("a torch Next held for an open agent fires on the notification turn once the agent has finished", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  const launch = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1" }] }, toolUseResult: { isAsync: true, status: "async_launched", agentId: "aaa" } };
  const done = { type: "attachment", attachment: { type: "queued_command", commandMode: "task-notification", origin: null, prompt: "<task-notification>\n<task-id>aaa</task-id>\n<status>completed</status>\n</task-notification>" } };
  const write = (...recs) => writeFileSync(s.t, recs.map((r) => JSON.stringify(r)).join("\n") + "\n");
  write(launch);
  assert.deepEqual(stop(s, `Done.\n\n${NEXT}`), { systemMessage: "auto-torch: holding \"Next 🔦 (migrate): run the migration tests.\" until background tasks finish (still running: aaa). Stop them to let it fire." });
  assert.match(paneState(s).heldTorch, /^Next/);
  const notice = "<task-notification>\n<task-id>aaa</task-id>\n<status>completed</status>\n</task-notification>";
  prompt(s, notice);
  write(launch);
  assert.equal(stop(s, "Still waiting."), null);
  assert.match(paneState(s).heldTorch, /^Next/);
  write(launch, done);
  assert.match(stop(s, "Agent finished.").reason, /torch:torch/);
  assert.deepEqual([paneState(s).heldTorch, paneState(s).handoff], [null, true]);
});

function oneHandoff(s, from, to) {
  assert.match(stop(s, `Done.\n\n${NEXT}`, from, { stop_hook_active: from !== "s1" }).reason, /torch:torch/);
  pend(s, from);
  return load(s, to);
}

test("decideArm: a human prompt clears a held torch, a bare task notification keeps it", () => {
  const held = { count: 0, lastNext: null, handoff: false, armed: true, handoffPrompt: false, run: null, gen: 1, session: null, parked: [], heldTorch: "Next 🔦 x: y" };
  assert.equal(decideArm({ prompt: "carry on", sessionId: "a", state: held }).state.heldTorch, null);
  assert.equal(decideArm({ prompt: "auto torch off", sessionId: "a", state: held }).state.heldTorch, null);
  const notice = "<task-notification>\n<task-id>aaa</task-id>\n<status>completed</status>\n</task-notification>";
  assert.equal(decideArm({ prompt: notice, sessionId: "a", state: held }).state.heldTorch, "Next 🔦 x: y");
});

test("decideArm: arm phrase arms, only an off phrase disarms, every other prompt keeps the arm", () => {
  const fresh = { count: 0, lastNext: null, handoff: false, armed: false, handoffPrompt: false, run: null, gen: 1, session: null, parked: [] };
  assert.equal(decideArm({ prompt: "auto torch", sessionId: "a", state: fresh }).message, "auto-torch armed");
  assert.equal(decideArm({ prompt: "AutoTorch", sessionId: "a", state: fresh }).state.armed, true);
  assert.equal(decideArm({ prompt: "auto-torch", sessionId: "a", state: fresh }).state.armed, true);
  assert.deepEqual(decideArm({ prompt: "hello", sessionId: "a", state: fresh }).state, { ...fresh, notificationTurn: false });
  const armed = { ...fresh, armed: true, run: "/r" };
  const phrasings = ["auto torch off", "auto-torch off", "autotorch off", "Please AUTO TORCH OFF now", "turn off auto torch", "turn auto torch off", "auto torch: off",
    "disable autotorch", "stop auto-torch", "auto torch stop", "Auto-Torch: disable"];
  for (const phrase of phrasings) {
    const off = decideArm({ prompt: phrase, sessionId: "a", state: armed });
    assert.equal(off.message, "auto-torch off", phrase);
    assert.equal(off.state.armed, false, phrase);
    assert.equal(off.ended, armed, phrase);
  }
  const offWhileUnarmed = decideArm({ prompt: "auto torch off", sessionId: "a", state: fresh });
  assert.deepEqual([offWhileUnarmed.message, offWhileUnarmed.state.armed, offWhileUnarmed.ended], [null, false, null]);
  for (const other of ["hello", "go", "actually, change of plans", "auto torch", "auto torch, then stop at the deploy step", "stop at the deploy step, auto torch", "auto torch: stop at the deploy step"]) {
    const kept = decideArm({ prompt: other, sessionId: "a", state: armed });
    assert.deepEqual([kept.state.armed, kept.state.run, kept.ended], [true, "/r", null], other);
  }
  const handedOff = { ...armed, handoffPrompt: true };
  const go = decideArm({ prompt: "go", sessionId: "b", state: handedOff });
  assert.deepEqual([go.message, go.state.armed, go.state.handoffPrompt, go.state.session], [null, true, false, "b"]);
  const other = decideArm({ prompt: "something else", sessionId: "b", state: handedOff });
  assert.deepEqual([other.state.armed, other.state.handoffPrompt, other.message], [true, false, null]);
  assert.deepEqual(decideArm({ prompt: "/clear", sessionId: "b", state: { ...armed, pended: PENDED } }).state, { ...armed, pended: PENDED, notificationTurn: false });
  const ignored = decideArm({ prompt: "auto torch", sessionId: "b", state: { ...armed, pended: PENDED } });
  assert.deepEqual([ignored.state, ignored.message], [{ ...armed, pended: PENDED, notificationTurn: false }, null]);
  const off = decideArm({ prompt: "auto torch off", sessionId: "b", state: { ...armed, pended: PENDED } });
  assert.deepEqual([off.state.armed, off.state.pended], [false, null]);
});

test("a torch verdict with no pend leaves no handoff behind: Sam's next prompt starts a fresh chain, so the first Next is not capped", () => {
  const s = scaffold({ autofire: { max_chain: 3 } });
  prompt(s, "auto torch");
  assert.match(stop(s, "Next: step a").reason, /inline/);
  assert.match(stop(s, "Next: step b", "s1", { stop_hook_active: true }).reason, /inline/);
  assert.match(stop(s, "Next 🔦 (x): step c", "s1", { stop_hook_active: true }).reason, /torch:torch/);
  assert.deepEqual([paneState(s).count, paneState(s).handoff], [3, true]);
  assert.equal(prompt(s, "never mind, carry on"), null);
  assert.equal(paneState(s).handoff, false);
  assert.match(stop(s, "Next: step d").reason, /inline/);
  assert.equal(paneState(s).count, 1);
  assert.equal(notices(s).length, 0);
});

test("auto torch off typed while an auto handoff is pending disarms the pane, and the handoff claim does not re-arm it", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  pend(s, "s1");
  const run = runDirOf(s);
  assert.equal(prompt(s, "auto torch off", "s1").systemMessage, "auto-torch off");
  assert.equal(paneState(s).armed, false);
  assert.equal(JSON.parse(readFileSync(join(run, "ENDED"), "utf8")).reason, "disarmed");
  const claimed = load(s, "s2");
  assert.match(claimed.systemMessage, /Last session: did a thing/);
  assert.equal(claimed.systemMessage.includes("auto-torch armed"), false);
  assert.match(claimed.hookSpecificOutput.additionalContext, /Run the migration tests/);
  assert.equal(paneState(s).armed, false);
  assert.equal(stop(s, `Done.\n\n${NEXT}`, "s2"), null);
});

function armedWithOpenRun(s) {
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  pend(s, "s1");
  const run = runDirOf(s);
  load(s, "s2");
  assert.equal(paneState(s).armed, true);
  return run;
}

const stateFile = (s) => {
  const dir = join(s.cfg, "engram-autofire");
  return join(dir, readdirSync(dir).find((f) => /^[0-9a-f]+\.json$/.test(f)));
};

test("a brand-new session (startup) disarms, closes the open run, drops the held torch and the pended handoff", () => {
  const s = scaffold();
  const run = armedWithOpenRun(s);
  pend(s, "s2");
  writeFileSync(stateFile(s), JSON.stringify({ ...paneState(s), heldTorch: NEXT, heldNoticed: NEXT }));
  load(s, "s3", "startup");
  const state = paneState(s);
  assert.deepEqual([state.armed, state.run, state.gen, state.parked, state.heldTorch, state.heldNoticed], [false, null, 1, [], null, null]);
  assert.equal(JSON.parse(readFileSync(join(run, "ENDED"), "utf8")).reason, "finished");
  assert.equal(state.pended, null);
  assert.equal(load(s, "s4", "clear").systemMessage.includes("auto-torch armed"), false);
  assert.equal(paneState(s).armed, false);
  assert.equal(stop(s, `Done.\n\n${NEXT}`, "s4"), null);
});

test("startup disarms the pane even when CLAUDE_ENV_FILE is missing", () => {
  const s = scaffold();
  const run = armedWithOpenRun(s);
  load(s, "s3", "startup", { CLAUDE_ENV_FILE: undefined });
  assert.deepEqual([paneState(s).armed, paneState(s).run], [false, null]);
  assert.equal(JSON.parse(readFileSync(join(run, "ENDED"), "utf8")).reason, "finished");
});

test("startup leaves the pane alone under a chain run, a nested session or autofire disabled", () => {
  const cases = [{ ENGRAM_CHAIN_RUN: "/x" }, { ENGRAM_PANE_SESSION: "1" }, { ENGRAM_AUTOFIRE: "0" }];
  for (const extra of cases) {
    const s = scaffold();
    const run = armedWithOpenRun(s);
    load(s, "s3", "startup", extra);
    assert.deepEqual([paneState(s).armed, paneState(s).run, paneState(s).gen], [true, run, 2], JSON.stringify(extra));
    assert.equal(existsSync(join(run, "ENDED")), false, JSON.stringify(extra));
  }
});

const envFile = (s) => join(s.base, "claude-env.sh");
const marker = (s) => readFileSync(envFile(s), "utf8").match(/^export ENGRAM_PANE_SESSION=(.*)$/m)?.[1];

test("every SessionStart marks the session's Bash env with its claude process, so the marker survives /clear and a child claude reads as nested", () => {
  const s = scaffold();
  load(s, "s1", "startup", { CLAUDE_PID: "4242" });
  load(s, "s2", "clear", { CLAUDE_PID: "4242" });
  assert.deepEqual(readFileSync(envFile(s), "utf8").match(/^export ENGRAM_PANE_SESSION=.*$/gm), ["export ENGRAM_PANE_SESSION=4242"]);
  load(s, "s3", "startup", { CLAUDE_PID: "5151" });
  assert.deepEqual(readFileSync(envFile(s), "utf8").match(/^export ENGRAM_PANE_SESSION=.*$/gm), ["export ENGRAM_PANE_SESSION=4242", "export ENGRAM_PANE_SESSION=5151"]);
});

test("a session resuming after another took the env file re-exports its own marker, so the last export names the live session", () => {
  const s = scaffold();
  load(s, "s1", "startup");
  load(s, "s2", "clear");
  load(s, "s1", "resume");
  load(s, "s1", "resume");
  assert.deepEqual(readFileSync(envFile(s), "utf8").match(/^export ENGRAM_PANE_SESSION=.*$/gm), ["export ENGRAM_PANE_SESSION=s1", "export ENGRAM_PANE_SESSION=s2", "export ENGRAM_PANE_SESSION=s1"]);
});

test("without CLAUDE_PID the marker falls back to the hook's session id, then to the env session id, then to a marker that reads as nested", () => {
  const withInput = scaffold();
  load(withInput, "s1", "startup");
  assert.equal(marker(withInput), "s1");
  const withEnv = scaffold();
  node(AUTOTORCH_SESSION, withEnv, { hook_event_name: "SessionStart", source: "startup" }, { CLAUDE_CODE_SESSION_ID: "env-sid" });
  assert.equal(marker(withEnv), "env-sid");
  const bare = scaffold();
  node(AUTOTORCH_SESSION, bare, { hook_event_name: "SessionStart", source: "startup" });
  assert.equal(marker(bare), "unknown");
  prompt(bare, "auto torch");
  const before = readFileSync(stateFile(bare), "utf8");
  pend(bare, "n1", TORCH_BODY, ["--auto"], { ENGRAM_PANE_SESSION: "unknown" });
  assert.equal(readFileSync(stateFile(bare), "utf8"), before);
  assert.equal(existsSync(join(bare.cfg, "autotorch")), false);
});

test("a nested session's SessionStart does not re-mark its Bash env as its own pane session", () => {
  const s = scaffold();
  load(s, "n1", "startup", { ENGRAM_PANE_SESSION: "4242", CLAUDE_PID: "9999" });
  assert.equal(existsSync(envFile(s)), false);
});

test("a child claude whose env carries the parent's CLAUDE_CODE_SESSION_ID equal to the marker is still nested in its hooks: the hook input's session id decides", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  const before = readFileSync(stateFile(s), "utf8");
  const child = { ENGRAM_PANE_SESSION: "s1", CLAUDE_CODE_SESSION_ID: "s1" };
  assert.equal(prompt(s, "auto torch off", "n1", child), null);
  assert.equal(node(STOP_HOOK, s, { session_id: "n1", last_assistant_message: "Done.\n\nNext: run the unit tests.", transcript_path: s.t }, child), null);
  assert.equal(readFileSync(stateFile(s), "utf8"), before);
});

test("a pend --auto records the run and the generation in pane state across /clear, even though Bash still carries the old CLAUDE_CODE_SESSION_ID", () => {
  const s = scaffold();
  const pane = { CLAUDE_PID: "4242" };
  load(s, "s1", "startup", pane);
  prompt(s, "auto torch", "s1", pane);
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  pend(s, "s1", TORCH_BODY, ["--auto"], { ENGRAM_PANE_SESSION: marker(s), ...pane });
  load(s, "s2", "clear", pane);
  assert.equal(marker(s), "4242");
  assert.match(stop(s, "Done.\n\nNext 🔦 (migrate): run the integration tests.", "s2").reason, /torch:torch/);
  pendCli(s, "s1", TORCH_BODY, ["--auto"], { ENGRAM_PANE_SESSION: marker(s), ...pane });
  afterPend(s, "s2", ["--auto"], { ENGRAM_PANE_SESSION: marker(s), ...pane });
  const state = paneState(s);
  const [file] = readdirSync(join(s.cfg, "engram-torch-pending")).filter((f) => f.endsWith(".json"));
  const record = JSON.parse(readFileSync(join(s.cfg, "engram-torch-pending", file), "utf8"));
  assert.deepEqual([state.gen, existsSync(state.run)], [2, true]);
  assert.deepEqual(state.pended, { ts: record.ts, run: state.run, gen: 3 });
  assert.equal(JSON.parse(readFileSync(join(state.run, "gen-2.session.json"), "utf8")).session, "s2");
});

test("a child claude with its own pid is nested for the pend Stop hook even though it inherits the parent's marker", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  const before = readFileSync(stateFile(s), "utf8");
  pend(s, "n1", TORCH_BODY, ["--auto"], { ENGRAM_PANE_SESSION: "4242", CLAUDE_PID: "9999" });
  assert.equal(readFileSync(stateFile(s), "utf8"), before);
});

test("default is unarmed in a pane: with no pane state nothing fires, and a missing state file reads as unarmed", () => {
  const s = scaffold();
  assert.equal(existsSync(join(s.cfg, "engram-autofire")), false);
  assert.equal(stop(s, `Done.\n\n${NEXT}`), null);
  assert.equal(readState(join(s.base, "missing.json")).armed, false);
  assert.equal(readState(join(s.base, "session-missing.json")).armed, false);
});

test("a session with no pane id arms into its session-keyed state, a new session starts unarmed, and an inline Next fires", () => {
  const s = scaffold();
  const noPane = { WAVETERM_BLOCKID: undefined };
  const inlineNext = "Done.\n\nNext: run the unit tests.";
  const stopS1 = () => node(STOP_HOOK, s, { session_id: "s1", last_assistant_message: inlineNext, transcript_path: s.t }, noPane);
  const sessionFiles = () => readdirSync(join(s.cfg, "engram-autofire")).filter((f) => f.startsWith("session-"));
  assert.equal(stopS1(), null);
  assert.equal(prompt(s, "auto torch", "s1", noPane).systemMessage, "auto-torch armed");
  const [file] = sessionFiles();
  assert.equal(readState(join(s.cfg, "engram-autofire", file)).armed, true);
  assert.equal(stopS1().decision, "block");
  const resumed = node(AUTOTORCH_SESSION, s, { hook_event_name: "SessionStart", source: "resume", session_id: "s1" }, noPane);
  assert.equal(resumed, null);
  assert.equal(readState(join(s.cfg, "engram-autofire", file)).armed, true);
  assert.equal(node(AUTOTORCH_SESSION, s, { hook_event_name: "SessionStart", source: "startup", session_id: "s2" }, noPane), null);
  assert.equal(sessionFiles().length, 1);
  assert.equal(node(STOP_HOOK, s, { session_id: "s2", last_assistant_message: inlineNext, transcript_path: s.t }, noPane), null);
  assert.equal(prompt(s, "auto torch off", "s1", noPane).systemMessage, "auto-torch off");
  assert.equal(readState(join(s.cfg, "engram-autofire", file)).armed, false);
});

test("an armed no-pane session's /clear into a new session id leaves the new session unarmed, and a torch Next without a Wave pane is skipped without disarming", () => {
  const s = scaffold();
  const noPane = { WAVETERM_BLOCKID: undefined };
  const stateDir = join(s.cfg, "engram-autofire");
  const armedFiles = () => readdirSync(stateDir).filter((f) => readState(join(stateDir, f)).armed);
  prompt(s, "auto torch", "s1", noPane);
  const skipped = node(STOP_HOOK, s, { session_id: "s1", last_assistant_message: `Done.\n\n${NEXT}`, transcript_path: s.t }, noPane);
  assert.equal(skipped.decision, undefined);
  assert.equal(armedFiles().length, 1);
  node(AUTOTORCH_SESSION, s, { hook_event_name: "SessionStart", source: "clear", session_id: "s2" }, noPane);
  assert.equal(armedFiles().length, 1);
  assert.equal(node(STOP_HOOK, s, { session_id: "s2", last_assistant_message: "Done.\n\nNext: run the unit tests.", transcript_path: s.t }, noPane), null);
  assert.equal(prompt(s, "auto torch off", "s2", noPane), null);
  assert.equal(armedFiles().length, 1);
});

test("a no-pane startup writes no state file for a session that never armed, and with no pane and no session id the hooks do nothing", () => {
  const s = scaffold();
  const noPane = { WAVETERM_BLOCKID: undefined };
  for (const source of ["startup", "clear", "resume"]) node(AUTOTORCH_SESSION, s, { hook_event_name: "SessionStart", source, session_id: "headless" }, noPane);
  node(AUTOTORCH_SESSION, s, { hook_event_name: "SessionStart", source: "startup" }, noPane);
  assert.equal(node(ARM_HOOK, s, { prompt: "auto torch" }, noPane), null);
  assert.equal(existsSync(join(s.cfg, "engram-autofire")), false);
});

test("pruneStaleState removes an old armed session-keyed file but keeps an old armed pane file", () => {
  const s = scaffold();
  const dir = join(s.cfg, "engram-autofire");
  const now = Date.now();
  const old = new Date(now - STATE_RETENTION_MS - 60_000);
  const armed = { ...readState(join(dir, "none")), armed: true };
  for (const name of ["current.json", "session-0123456789abcdef.json", "0123456789abcdef.json"]) {
    writeState(join(dir, name), armed);
    utimesSync(join(dir, name), old, old);
  }
  pruneStaleState(join(dir, "current.json"), now);
  assert.deepEqual(readdirSync(dir).sort(), ["0123456789abcdef.json", "current.json"]);
});

test("a nested claude -p (marker inherited) never fires, resets or pends into the parent pane's state", () => {
  const s = scaffold();
  const nested = { ENGRAM_PANE_SESSION: "1" };
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  const before = readFileSync(stateFile(s), "utf8");
  assert.equal(prompt(s, "auto torch off", "n1", nested), null);
  assert.equal(node(STOP_HOOK, s, { session_id: "n1", last_assistant_message: "Done.\n\nNext: run the unit tests.", transcript_path: s.t }, nested), null);
  assert.equal(readFileSync(stateFile(s), "utf8"), before);
  pend(s, "n1", TORCH_BODY, ["--auto"], nested);
  assert.equal(readFileSync(stateFile(s), "utf8"), before);
  assert.equal(load(s, "n1", "clear", nested)?.systemMessage?.includes("auto-torch armed") ?? false, false);
  assert.equal(readFileSync(stateFile(s), "utf8"), before);
});

test("a state file below the current version reads unarmed with its other fields kept, a current armed one stays armed, an unreadable file fails closed", () => {
  const s = scaffold();
  const file = join(s.base, "pane.json");
  for (const version of [undefined, 1]) {
    writeFileSync(file, JSON.stringify({ armed: true, version, count: 3, gen: 2, run: "/r" }));
    const old = readState(file);
    assert.deepEqual([old.armed, old.count, old.gen, old.run], [false, 3, 2, "/r"], String(version));
  }
  assert.equal(prompt(s, "auto torch").systemMessage, "auto-torch armed");
  assert.equal(JSON.parse(readFileSync(stateFile(s), "utf8")).version, 2);
  assert.equal(readState(stateFile(s)).armed, true);
  writeFileSync(stateFile(s), JSON.stringify({ armed: true, version: 1, count: 3 }));
  assert.equal(stop(s, `Done.\n\n${NEXT}`), null);
  assert.equal(prompt(s, "auto torch").systemMessage, "auto-torch armed");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  assert.equal(prompt(s, "auto torch off").systemMessage, "auto-torch off");
  const off = JSON.parse(readFileSync(stateFile(s), "utf8"));
  assert.deepEqual([off.armed, off.version], [false, 2]);
  prompt(s, "an ordinary prompt");
  assert.equal(stop(s, `Done.\n\n${NEXT}`), null);
  assert.equal(readState(stateFile(s)).armed, false);
  writeFileSync(file, "{not json");
  assert.equal(readState(file).armed, false);
  writeFileSync(file, "");
  assert.equal(readState(file).armed, false);
});

test("a corrupt pane state file disarms the pane: the Stop hook fires nothing", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  writeFileSync(stateFile(s), "{not json");
  assert.equal(stop(s, `Done.\n\n${NEXT}`), null);
});

test("a prompt that leaves the pane state as it was does not rewrite the state file", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  const file = stateFile(s);
  const long = new Date(Math.floor((Date.now() - 3_600_000) / 1000) * 1000);
  utimesSync(file, long, long);
  prompt(s, "carry on");
  prompt(s, "another ordinary prompt");
  assert.equal(statSync(file).mtimeMs, long.getTime());
  prompt(s, "auto torch off");
  assert.notEqual(statSync(file).mtimeMs, long.getTime());
});

test("a prompt clears the raw per-turn verifyFirst flag even when the normalized state is unchanged", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  const file = stateFile(s);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), verifyFirst: true }));
  prompt(s, "carry on");
  const after = JSON.parse(readFileSync(file, "utf8"));
  assert.equal("verifyFirst" in after, false);
  assert.equal(after.armed, true);
});

test("pruneStaleState removes idle unarmed state files and keeps the current, recent and armed ones", () => {
  const s = scaffold();
  const dir = join(s.cfg, "engram-autofire");
  const now = Date.now();
  const old = new Date(now - STATE_RETENTION_MS - 60_000);
  const make = (name, state, mtime) => {
    writeState(join(dir, name), state);
    utimesSync(join(dir, name), mtime, mtime);
  };
  const armed = { ...readState(join(dir, "none")), armed: true };
  const unarmed = readState(join(dir, "none"));
  make("current.json", unarmed, old);
  make("stale-unarmed.json", unarmed, old);
  make("stale-armed.json", armed, old);
  make("recent-unarmed.json", unarmed, new Date(now));
  pruneStaleState(join(dir, "current.json"), now);
  assert.deepEqual(readdirSync(dir).sort(), ["current.json", "recent-unarmed.json", "stale-armed.json"]);
});

test("pruneStaleState drops a notice file only together with its pane's stale state file, and old leftover tmp files", () => {
  const s = scaffold();
  const dir = join(s.cfg, "engram-autofire");
  const now = Date.now();
  const old = new Date(now - STATE_RETENTION_MS - 60_000);
  const fresh = readState(join(dir, "none"));
  const make = (name, content) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), content);
    utimesSync(join(dir, name), old, old);
  };
  const state = (armed) => JSON.stringify({ ...fresh, armed, version: 2 });
  make("current.json", state(false));
  make("current.notice.json", "{}");
  make("armed.json", state(true));
  make("armed.notice.json", "{}");
  make("stale.json", state(false));
  make("stale.notice.json", "{}");
  make("orphan.notice.json", "{}");
  make("stale.json.123.tmp", "{");
  writeFileSync(join(dir, "recent.json.456.tmp"), "{");
  pruneStaleState(join(dir, "current.json"), now);
  assert.deepEqual(readdirSync(dir).sort(), ["armed.json", "armed.notice.json", "current.json", "current.notice.json", "orphan.notice.json", "recent.json.456.tmp"]);
});

test("writeState goes through tmp and rename: no partial file is left beside the state", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.deepEqual(readdirSync(join(s.cfg, "engram-autofire")).filter((f) => f.endsWith(".tmp")), []);
});

test("the arm is opt-in: an arm phrase arms, and it carries across its own torch handoff, ordinary prompts and compact until the stretch ends", () => {
  const s = scaffold();
  assert.equal(stop(s, `Done.\n\n${NEXT}`), null);
  assert.equal(prompt(s, "carry on"), null);
  assert.equal(stop(s, "Done.\n\nNext: run the unit tests."), null);
  assert.equal(prompt(s, "auto torch").systemMessage, "auto-torch armed");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  pend(s, "s1");
  load(s, "s2", "clear");
  prompt(s, "go", "s2");
  prompt(s, "carry on with the next thing", "s2");
  load(s, "s2", "compact");
  assert.equal(paneState(s).armed, true);
  assert.match(stop(s, "Done.\n\nNext: run the unit tests.", "s2").reason, /run this Next now/);
  assert.equal(prompt(s, "auto torch off", "s2").systemMessage, "auto-torch off");
  assert.equal(paneState(s).armed, false);
  assert.equal(stop(s, "Done.\n\nNext: run the unit tests again.", "s2"), null);
  assert.equal(prompt(s, "auto torch", "s2").systemMessage, "auto-torch armed");
  assert.equal(paneState(s).armed, true);
});

test("the new arm phrases \"auto next\", \"auto-next\" and \"autonext\" arm, and their off forms disarm", () => {
  const s = scaffold();
  for (const phrase of ["auto next", "Go AUTO-NEXT", "autonext"]) {
    assert.equal(prompt(s, phrase).systemMessage, "auto-torch armed", phrase);
    assert.equal(paneState(s).armed, true, phrase);
    for (const off of ["auto next off", "turn off auto next", "auto-next off", "disable autonext"]) {
      prompt(s, phrase);
      assert.equal(prompt(s, off).systemMessage, "auto-torch off", off);
      assert.equal(paneState(s).armed, false, off);
    }
  }
});

test("clear with no pending auto torch disarms the pane and closes the open run silently", () => {
  const s = scaffold();
  const run = armedWithOpenRun(s);
  assert.equal(load(s, "s3", "clear"), null);
  const state = paneState(s);
  assert.deepEqual([state.armed, state.run, state.gen, state.parked, state.heldTorch], [false, null, 1, [], null]);
  assert.equal(JSON.parse(readFileSync(join(run, "ENDED"), "utf8")).reason, "finished");
  assert.equal(notices(s).length, 0);
});

test("clear that claims a plain pending torch also disarms", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  pend(s, "s1", TORCH_BODY, []);
  const claimed = load(s, "s2", "clear");
  assert.match(claimed.hookSpecificOutput.additionalContext, /Run the migration tests/);
  assert.equal(paneState(s).armed, false);
});

test("resume keeps the arm only for the session the pane was armed in", () => {
  const s = scaffold();
  const run = armedWithOpenRun(s);
  load(s, "s2", "resume");
  assert.deepEqual([paneState(s).armed, paneState(s).run], [true, run]);
  assert.equal(existsSync(join(run, "ENDED")), false);
  load(s, "s9", "resume");
  assert.deepEqual([paneState(s).armed, paneState(s).run], [false, null]);
  assert.equal(JSON.parse(readFileSync(join(run, "ENDED"), "utf8")).reason, "finished");
});

test("compact leaves the arm and the open run alone", () => {
  const s = scaffold();
  const run = armedWithOpenRun(s);
  load(s, "s2", "compact");
  load(s, "s9", "compact");
  assert.deepEqual([paneState(s).armed, paneState(s).run], [true, run]);
  assert.equal(existsSync(join(run, "ENDED")), false);
});

test("a pending auto torch claimed on clear arms the pane, even after an auto torch off and a re-arm", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  pend(s, "s1");
  assert.match(load(s, "s2", "clear").systemMessage, /auto-torch armed/);
  assert.equal(paneState(s).armed, true);
  prompt(s, "auto torch off", "s2");
  assert.equal(paneState(s).armed, false);
  prompt(s, "auto torch", "s2");
  pend(s, "s2");
  assert.match(load(s, "s3", "clear").systemMessage, /auto-torch armed/);
  assert.equal(paneState(s).armed, true);
});

test("the arm hook skips chain runs", () => {
  const s = scaffold();
  assert.equal(prompt(s, "auto torch", "s1", { ENGRAM_CHAIN_RUN: "/x" }), null);
  assert.equal(existsSync(join(s.cfg, "engram-autofire")), false);
});

test("a handoff while disarmed pends no run and arms nothing on /clear, though the torch itself still loads", () => {
  const s = scaffold();
  prompt(s, "auto torch off");
  pend(s, "s1");
  assert.equal(existsSync(join(s.cfg, "autotorch")), false);
  const claimed = load(s, "s2");
  assert.match(claimed.hookSpecificOutput.additionalContext, /Run the migration tests/);
  assert.equal(claimed.systemMessage.includes("auto-torch"), false);
  assert.equal(existsSync(join(s.cfg, "engram-autofire")) ? paneState(s).armed : false, false);
});

test("a non-auto pend does not carry the arm even when the pane is armed", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  pend(s, "s1", TORCH_BODY, []);
  assert.equal(existsSync(join(s.cfg, "autotorch")), false);
});

test("the arm survives two handoffs, each recorded in one run dir; an ordinary human prompt keeps the arm and the off phrase disarms", () => {
  const s = scaffold();
  assert.equal(prompt(s, "auto torch please").systemMessage, "auto-torch armed");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);

  pend(s, "s1");
  const run = runDirOf(s);
  const meta = JSON.parse(readFileSync(join(run, "run.json"), "utf8"));
  assert.deepEqual([meta.kind, meta.goal, meta.max_chain, meta.paneKey, meta.cwd], ["autotorch", "Run the migration tests.", 10, "WAVETERM_BLOCKID=blk-at", s.proj]);
  assert.match(meta.started, /^\d{4}-\d\d-\d\dT/);
  assert.equal(readFileSync(join(run, "gen-1.torch.md"), "utf8"), TORCH_BODY);
  assert.equal(JSON.parse(readFileSync(join(run, "gen-1.session.json"), "utf8")).session, "s1");

  const claimed = load(s, "s2");
  assert.match(claimed.systemMessage, /^Last session: did a thing\n\nTorch:[\s\S]*\n\nauto-torch armed \(gen 2\/10\)$/);
  assert.deepEqual([paneState(s).armed, paneState(s).handoffPrompt, paneState(s).gen], [true, true, 2]);
  assert.equal(JSON.parse(readFileSync(join(run, "gen-2.session.json"), "utf8")).session, "s2");

  assert.equal(prompt(s, "go", "s2"), null);
  assert.deepEqual([paneState(s).armed, paneState(s).handoffPrompt], [true, false]);
  assert.match(stop(s, "Done.\n\nNext 🔦 (more): run the next ones.", "s2").reason, /torch:torch/);
  assert.equal(paneState(s).count, 2);

  pend(s, "s2", "# migrate 2\n\n## Next\nRun the next ones.\n");
  assert.equal(readdirSync(join(s.cfg, "autotorch", projectKey(s.proj))).length, 1);
  assert.match(load(s, "s3").systemMessage, /auto-torch armed \(gen 3\/10\)/);
  assert.equal(prompt(s, "go", "s3"), null);
  assert.equal(paneState(s).armed, true);
  assert.equal(readdirSync(run).filter((f) => /^gen-\d+\.(torch\.md|session\.json)$/.test(f)).length, 5);

  assert.equal(prompt(s, "actually, change of plans", "s3"), null);
  assert.equal(paneState(s).armed, true);
  assert.equal(existsSync(join(run, "ENDED")), false);

  assert.equal(prompt(s, "auto torch off", "s3").systemMessage, "auto-torch off");
  assert.equal(paneState(s).armed, false);
  assert.equal(JSON.parse(readFileSync(join(run, "ENDED"), "utf8")).reason, "disarmed");
  assert.equal(stop(s, `Done.\n\n${NEXT}`, "s3"), null);
  assert.equal(notices(s).length, 0);
});

test("the typed go keeps the arm, and so does a first prompt that is not go after a handoff", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  oneHandoff(s, "s1", "s2");
  assert.equal(prompt(s, "wait, do this instead", "s2"), null);
  assert.deepEqual([paneState(s).armed, paneState(s).handoffPrompt], [true, false]);
});

test("/clear typed while a handoff is pending does not disarm", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  pend(s, "s1");
  assert.equal(prompt(s, "/clear", "s1"), null);
  assert.equal(paneState(s).armed, true);
});

test("the chain count carries across handoffs, so max_chain caps the whole armed run, pauses and notifies once; the next turn starts a fresh chain", () => {
  const s = scaffold({ autofire: { max_chain: 3 } });
  prompt(s, "auto torch");
  oneHandoff(s, "s1", "s2");
  prompt(s, "go", "s2");
  assert.match(stop(s, "Next: step a", "s2").reason, /inline/);
  assert.equal(paneState(s).count, 2);
  assert.match(stop(s, "Next: step b", "s2", { stop_hook_active: true }).reason, /inline/);
  assert.deepEqual(stop(s, "Next: step c", "s2", { stop_hook_active: true }), { systemMessage: "auto-torch paused after 2 generations: max_chain (3) reached" });
  assert.equal(paneState(s).armed, true);
  assert.equal(paneState(s).run, null);
  const lines = notices(s);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /auto-torch paused after 2 generations: max_chain \(3\) reached/);
  assert.equal(JSON.parse(readFileSync(join(runDirOf(s), "ENDED"), "utf8")).reason, "cap");
  assert.match(stop(s, "Next: step d", "s2").reason, /inline/);
  assert.deepEqual([paneState(s).armed, paneState(s).count], [true, 1]);
  assert.equal(notices(s).length, 1);
});

test("a STOP in the active run ends it and disarms: no verdict, one notice, run marked ended", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  oneHandoff(s, "s1", "s2");
  prompt(s, "go", "s2");
  withConfig(s, () => stopRun(runDirOf(s)));
  assert.deepEqual(stop(s, `Done.\n\n${NEXT}`, "s2"), { systemMessage: "auto-torch off after 2 generations: stopped from the dashboard" });
  assert.deepEqual([paneState(s).armed, paneState(s).run], [false, null]);
  assert.match(notices(s).join("\n"), /auto-torch off after 2 generations: stopped from the dashboard/);
  assert.equal(notices(s).length, 1);
  assert.equal(withConfig(s, () => runSummary(runDirOf(s))).state, "stopped");
  assert.equal(stop(s, `Done.\n\n${NEXT}`, "s2"), null);
});

test("parked Nexts: parked in the generation, recorded in the run, and the repeat ends the run with one notice", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  oneHandoff(s, "s1", "s2");
  prompt(s, "go", "s2");
  assert.match(stop(s, "Next: push main to GitLab.", "s2").reason, /do NOT run it/);
  assert.equal(paneState(s).parked.length, 1);
  assert.deepEqual(stop(s, "Parked above.\nNext: push main to GitLab.", "s2", { stop_hook_active: true }), { systemMessage: "auto-torch paused after 2 generations: waiting on you: push main to GitLab." });
  const run = runDirOf(s);
  const parked = readFileSync(join(run, "parked.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(parked.map((p) => [p.gen, p.text]), [[2, "Next: push main to GitLab."]]);
  assert.equal(notices(s).length, 1);
  assert.match(notices(s)[0], /paused after 2 generations: waiting on you: push main to GitLab\./);
  assert.equal(JSON.parse(readFileSync(join(run, "ENDED"), "utf8")).reason, "parked");
  assert.deepEqual([paneState(s).armed, paneState(s).run, paneState(s).gen, paneState(s).parked], [true, null, 1, []]);
});

test("after a park ends the run the pane stays armed: the user's answer fires the next Next, which opens a fresh run dir", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  oneHandoff(s, "s1", "s2");
  prompt(s, "go", "s2");
  const firstRun = runDirOf(s);
  assert.match(stop(s, "Next: push main to GitLab.", "s2").reason, /do NOT run it/);
  assert.deepEqual(stop(s, "Parked above.\nNext: push main to GitLab.", "s2", { stop_hook_active: true }), { systemMessage: "auto-torch paused after 2 generations: waiting on you: push main to GitLab." });
  assert.equal(JSON.parse(readFileSync(join(firstRun, "ENDED"), "utf8")).reason, "parked");

  assert.equal(prompt(s, "yes, go ahead and push it myself", "s2"), null);
  assert.equal(paneState(s).armed, true);
  assert.match(stop(s, `Pushed.\n\n${NEXT}`, "s2").reason, /torch:torch/);
  assert.equal(paneState(s).armed, true);

  pend(s, "s2");
  const runs = readdirSync(join(s.cfg, "autotorch", projectKey(s.proj)));
  assert.equal(runs.length, 2);
  const secondRun = join(s.cfg, "autotorch", projectKey(s.proj), runs.find((r) => join(s.cfg, "autotorch", projectKey(s.proj), r) !== firstRun));
  assert.equal(existsSync(join(secondRun, "ENDED")), false);
  assert.equal(readFileSync(join(secondRun, "gen-1.torch.md"), "utf8"), TORCH_BODY);
  assert.equal(notices(s).length, 1);
});

test("an inline-only stretch with no run dir that ends on a stop with no Next pauses without a notice", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, "Next: run the unit tests.").reason, /inline/);
  assert.equal(stop(s, "All green.", "s1", { stop_hook_active: true }), null);
  assert.deepEqual([paneState(s).armed, paneState(s).paused], [true, true]);
  assert.equal(notices(s).length, 0);
  assert.equal(existsSync(join(s.cfg, "chain")), false);
  prompt(s, "go on", "s1");
  assert.match(stop(s, "Next: run the unit tests again.", "s1").reason, /inline/);
  assert.equal(notices(s).length, 0);
});

test("an inline-only stretch that parks a Next needing Sam ends and pauses with one notice", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, "Next: push main to GitLab.").reason, /do NOT run it/);
  assert.deepEqual(stop(s, "Parked above.\nNext: push main to GitLab.", "s1", { stop_hook_active: true }), { systemMessage: "auto-torch paused after 1 generation: waiting on you: push main to GitLab." });
  assert.equal(paneState(s).armed, true);
  assert.equal(notices(s).length, 1);
  assert.match(notices(s)[0], /auto-torch paused after 1 generation: waiting on you: push main to GitLab\./);
});

test("an inline-only stretch that hits max_chain ends and pauses with one notice", () => {
  const s = scaffold({ autofire: { max_chain: 1 } });
  prompt(s, "auto torch");
  assert.match(stop(s, "Next: step a").reason, /inline/);
  assert.deepEqual(stop(s, "Next: step b", "s1", { stop_hook_active: true }), { systemMessage: "auto-torch paused after 1 generation: max_chain (1) reached" });
  assert.equal(paneState(s).armed, true);
  assert.equal(notices(s).length, 1);
  assert.match(notices(s)[0], /auto-torch paused after 1 generation: max_chain \(1\) reached/);
});

test("an empty stop after a parked step ends the armed run on parked steps", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  oneHandoff(s, "s1", "s2");
  prompt(s, "go", "s2");
  stop(s, "Next: merge the MR.", "s2");
  assert.deepEqual(stop(s, "", "s2", { stop_hook_active: true }), { systemMessage: "auto-torch paused after 2 generations: waiting on you: merge the MR." });
  assert.match(notices(s)[0], /waiting on you: merge the MR\./);
});

test("a parked step in the first generation is kept in the pane state and written when the run opens", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, "Next: open a PR.").reason, /do NOT run it/);
  assert.match(stop(s, `Next: run the tests.\n\n${NEXT}`, "s1", { stop_hook_active: true }).reason, /torch:torch/);
  pend(s, "s1");
  const parked = readFileSync(join(runDirOf(s), "parked.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(parked.map((p) => [p.gen, p.text]), [[1, "Next: open a PR."]]);
  assert.equal(paneState(s).parked.length, 0);
});

test("dashboard read: runSummary, generationSummaries, listRuns, and state follow the armed run", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  oneHandoff(s, "s1", "s2");
  prompt(s, "go", "s2");
  const transcript = withConfig(s, () => transcriptPath(s.proj, "s2"));
  mkdirSync(dirname(transcript), { recursive: true });
  writeFileSync(transcript, [
    { type: "queue-operation", operation: "enqueue", timestamp: "2026-11-23T10:00:00Z", content: '<cross-session-message from-name="engram dashboard">\nkeep going\n</cross-session-message>' },
    { type: "queue-operation", operation: "dequeue", timestamp: "2026-11-23T10:00:05Z" },
  ].map((e) => JSON.stringify(e)).join("\n") + "\n");
  stop(s, "Next: push main.", "s2");

  withConfig(s, () => {
    const [summary] = listRuns({ cwd: s.proj });
    assert.equal(summary.kind, "autotorch");
    assert.equal(summary.state, "live");
    assert.deepEqual([summary.generations, summary.latestGen, summary.maxChain, summary.childAlive], [2, 2, 10, true]);
    assert.equal(summary.goal, "Run the migration tests.");
    assert.deepEqual(summary.parked.map((p) => [p.gen, p.text]), [[2, "Next: push main."]]);
    assert.equal(summary.waiting, false);
    assert.equal(runSummary(join(autotorchRoot(), projectKey(s.proj), summary.run)).slug, projectKey(s.proj));

    const gens = generationSummaries(summary.dir);
    assert.deepEqual(gens.map((g) => [g.n, g.state, g.sessionId]), [[1, "handed-off", "s1"], [2, "running", "s2"]]);
    assert.equal(gens[0].torch.next, "Run the migration tests.");
    assert.equal(gens[1].torch, null);
    assert.equal(gens[1].from, 1);
    assert.deepEqual(gens[1].messages.map((m) => [m.text, m.state]), [["keep going", "delivered"]]);
    assert.equal(generationState(summary.dir, 2, { latest: 2, childAlive: true }), "running");

    assert.deepEqual(stop(s, "Next: push main.", "s2", { stop_hook_active: true }), { systemMessage: "auto-torch paused after 2 generations: waiting on you: push main." });
    assert.equal(runSummary(summary.dir).state, "ended");
    assert.deepEqual(runSummary(summary.dir).parked.map((p) => [p.gen, p.text]), [[2, "Next: push main."]]);
    assert.equal(runSummary(summary.dir).waiting, true);
    assert.deepEqual(generationSummaries(summary.dir).map((g) => g.state), ["handed-off", "ended"]);
    assert.deepEqual(generationSummaries(summary.dir)[1].parked.map((p) => p.text), ["Next: push main."]);
    clearRun(summary.dir);
    assert.equal(listRuns({ cwd: s.proj }).length, 0);
  });
});

test("an armed run whose pane lapsed or whose session went quiet reads as ended", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  oneHandoff(s, "s1", "s2");
  withConfig(s, () => {
    const dir = runDirOf(s);
    assert.equal(runState(dir), "live");
    writeFileSync(join(dir, "gen-2.session.json"), JSON.stringify({ n: 2, session: "s2", cwd: s.proj, ts: Date.now() - 2 * 3600_000 }));
    assert.equal(runState(dir), "ended");
  });
});

test("decideArm: a bare task-notification submission changes nothing but the turn's origin", () => {
  const armed = { count: 2, lastNext: "Next: x", handoff: false, armed: true, handoffPrompt: false, run: "/r", gen: 1, session: "a", parked: [], notificationTurn: false };
  const block = "<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>t1</tool-use-id>\n<output-file>/tmp/o</output-file>\n</task-notification>";
  const notification = `\n  ${block}\n`;
  const origin = (state) => ({ state: { ...state, notificationTurn: true }, message: null, ended: null });
  assert.deepEqual(decideArm({ prompt: notification, sessionId: "b", state: armed }), origin(armed));
  assert.deepEqual(decideArm({ prompt: `${block}\n${block}`, sessionId: "b", state: armed }), origin(armed));
  assert.deepEqual(decideArm({ prompt: notification, sessionId: "b", state: { ...armed, handoffPrompt: true } }), origin({ ...armed, handoffPrompt: true }));
  assert.deepEqual(decideArm({ prompt: notification, sessionId: "b", state: { ...armed, armed: false } }), origin({ ...armed, armed: false }));
  assert.deepEqual(decideArm({ prompt: notification, sessionId: "b", state: { ...armed, pended: PENDED } }), origin({ ...armed, pended: PENDED }));
});

test("decideArm: a human prompt queued with a notification runs the normal logic on the remaining text", () => {
  const fresh = { count: 0, lastNext: null, handoff: false, armed: false, handoffPrompt: false, run: null, gen: 1, session: null, parked: [], notificationTurn: true };
  const block = "<task-notification>\n<task-id>b1</task-id>\n</task-notification>";
  const armedNow = decideArm({ prompt: `${block}\nauto torch`, sessionId: "a", state: fresh });
  assert.deepEqual([armedNow.message, armedNow.state.armed, armedNow.state.notificationTurn], ["auto-torch armed", true, false]);
  const armed = { ...fresh, armed: true, run: "/r" };
  const off = decideArm({ prompt: `${block}\n${block}\nstatus?`, sessionId: "a", state: armed });
  assert.deepEqual([off.message, off.state.armed, off.state.notificationTurn, off.ended], [null, true, false, null]);
  const offBehind = decideArm({ prompt: `${block}\nauto torch off`, sessionId: "a", state: armed });
  assert.deepEqual([offBehind.message, offBehind.state.armed, offBehind.state.notificationTurn, offBehind.ended], ["auto-torch off", false, false, armed]);
  assert.equal(decideArm({ prompt: `auto torch off ${block}`, sessionId: "a", state: armed }).message, "auto-torch off");
  const noText = decideArm({ prompt: "auto torch", sessionId: "a", state: { ...fresh, armed: false } });
  assert.equal(noText.state.notificationTurn, false);
});

test("decideArm: an image-only or empty prompt and an unterminated notification tag count as human", () => {
  const armed = { count: 0, lastNext: null, handoff: false, armed: true, handoffPrompt: false, run: "/r", gen: 1, session: "a", parked: [], notificationTurn: true };
  for (const prompt of ["", undefined, "   ", "hello <task-notification>"]) {
    const r = decideArm({ prompt, sessionId: "a", state: armed });
    assert.deepEqual([r.message, r.state.armed, r.state.notificationTurn], [null, true, false]);
  }
  const unarmed = decideArm({ prompt: "", sessionId: "a", state: { ...armed, armed: false } });
  assert.equal(unarmed.state.notificationTurn, false);
});

test("endArmedRun names a held torch in the notice only when no run dir recorded it", () => {
  const state = { gen: 2, run: null, parked: [{ text: "Next: x", ts: 1 }] };
  const held = "Next 🔦 (migrate): run the tests.";
  const seen = [];
  endArmedRun({ state, reason: "cap", max: 3, held, notifier: (m) => seen.push(m) });
  assert.equal(seen[0], `auto-torch paused after 2 generations: max_chain (3) reached; held: "${held}"`);
  const runDir = mkdtempSync(join(tmpdir(), "engram-end-run-"));
  writeFileSync(join(runDir, "run.json"), "{}");
  endArmedRun({ state: { ...state, run: runDir }, reason: "cap", max: 3, held, notifier: (m) => seen.push(m) });
  assert.equal(seen[1], "auto-torch paused after 2 generations: max_chain (3) reached");
  endArmedRun({ state, reason: "cap", max: 3, notifier: (m) => seen.push(m) });
  assert.equal(seen[2], "auto-torch paused after 2 generations: max_chain (3) reached");
});

test("a held torch cut by the cap is parked with cutByCap, and earlier parked steps stay plain", () => {
  const runDir = mkdtempSync(join(tmpdir(), "engram-cap-run-"));
  writeFileSync(join(runDir, "run.json"), "{}");
  const held = "Next 🔦 (migrate): run the tests.";
  const state = { gen: 3, run: runDir, parked: [{ text: "Next: open an MR.", ts: 1 }, { text: held, ts: 2 }] };
  endArmedRun({ state, held, reason: "cap", max: 3, notifier: () => {} });
  assert.deepEqual(readParked(runDir), [
    { gen: 3, text: "Next: open an MR.", ts: 1 },
    { gen: 3, text: held, ts: 2, cutByCap: true },
  ]);
  const lines = readFileSync(join(runDir, "parked.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal("cutByCap" in lines[0], false);
});

test("a second endArmedRun on an ended run appends no parked entries and stays silent", () => {
  const runDir = mkdtempSync(join(tmpdir(), "engram-twice-run-"));
  writeFileSync(join(runDir, "run.json"), "{}");
  const state = { gen: 2, run: runDir, parked: [{ text: "Next: open an MR.", ts: 1 }] };
  const seen = [];
  assert.equal(endArmedRun({ state, reason: "parked", max: 3, notifier: (m) => seen.push(m) }), "auto-torch paused after 2 generations: waiting on you: open an MR.");
  assert.equal(endArmedRun({ state, reason: "parked", max: 3, notifier: (m) => seen.push(m) }), null);
  assert.equal(readParked(runDir).length, 1);
  assert.deepEqual(seen, ["auto-torch paused after 2 generations: waiting on you: open an MR."]);
});

test("endRunSilently on an ended run appends no parked entries, even when ENDED is empty", () => {
  const runDir = mkdtempSync(join(tmpdir(), "engram-silent-twice-run-"));
  writeFileSync(join(runDir, "run.json"), "{}");
  const state = { gen: 2, run: runDir, parked: [{ text: "Next: open an MR.", ts: 1 }] };
  endRunSilently(state, "stop");
  endRunSilently(state, "stop");
  assert.equal(readParked(runDir).length, 1);
  const halfWritten = mkdtempSync(join(tmpdir(), "engram-half-ended-run-"));
  writeFileSync(join(halfWritten, "run.json"), "{}");
  writeFileSync(join(halfWritten, "ENDED"), "");
  endArmedRun({ state: { ...state, run: halfWritten }, reason: "parked", max: 3, notifier: () => {} });
  endRunSilently({ ...state, run: halfWritten }, "stop");
  assert.equal(readParked(halfWritten).length, 0);
});

test("a held torch is tagged cutByCap only when the run ended on the cap", () => {
  const runDir = mkdtempSync(join(tmpdir(), "engram-noncap-run-"));
  writeFileSync(join(runDir, "run.json"), "{}");
  const held = "Next 🔦 (migrate): run the tests.";
  endArmedRun({ state: { gen: 3, run: runDir, parked: [{ text: held, ts: 2 }] }, held, reason: "stop", max: 3, notifier: () => {} });
  assert.deepEqual(readParked(runDir), [{ gen: 3, text: held, ts: 2 }]);
});

test("a run ended by the cap is not waiting on you even with a cap-cut entry", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  oneHandoff(s, "s1", "s2");
  const run = runDirOf(s);
  endArmedRun({ state: { gen: 2, run, parked: [{ text: "Next 🔦 x: y", ts: 1 }] }, held: "Next 🔦 x: y", reason: "cap", max: 2, notifier: () => {} });
  withConfig(s, () => {
    const summary = runSummary(run);
    assert.deepEqual(summary.parked.map((p) => [p.text, p.cutByCap]), [["Next 🔦 x: y", true]]);
    assert.equal(summary.waiting, false);
  });
});

test("a run ended by the cap is waiting on you when an ordinary parked step sits beside the cap-cut one", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  oneHandoff(s, "s1", "s2");
  const run = runDirOf(s);
  const held = "Next 🔦 x: y";
  endArmedRun({ state: { gen: 2, run, parked: [{ text: "Next: open an MR.", ts: 1 }, { text: held, ts: 2 }] }, held, reason: "cap", max: 2, notifier: () => {} });
  withConfig(s, () => {
    const summary = runSummary(run);
    assert.deepEqual(summary.parked.map((p) => [p.text, p.cutByCap]), [["Next: open an MR.", undefined], [held, true]]);
    assert.equal(summary.waiting, true);
  });
});

test("a run ended by the cap with no parked steps is not waiting on you", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  oneHandoff(s, "s1", "s2");
  const run = runDirOf(s);
  endArmedRun({ state: { gen: 2, run, parked: [] }, reason: "cap", max: 2, notifier: () => {} });
  withConfig(s, () => assert.equal(runSummary(run).waiting, false));
});

test("a run ended by a stop, a finish, or a disarm does not wait on you despite an ordinary parked step", () => {
  const ends = [
    ["stop", (state) => endArmedRun({ state, reason: "stop", max: 3, notifier: () => {} })],
    ["finished", (state) => endArmedRun({ state, reason: "finished", max: 3, notifier: () => {} })],
    ["disarmed", (state) => endRunSilently(state, "disarmed")],
  ];
  for (const [reason, end] of ends) {
    const s = scaffold();
    prompt(s, "auto torch");
    oneHandoff(s, "s1", "s2");
    const run = runDirOf(s);
    end({ gen: 2, run, parked: [{ text: "Next: open an MR.", ts: 1 }] });
    withConfig(s, () => {
      const summary = runSummary(run);
      assert.deepEqual([summary.ended.reason, summary.parked.map((p) => p.text), summary.waiting], [reason, ["Next: open an MR."], false], reason);
    });
  }
});

const waitingRecord = (s) => {
  const dir = join(s.cfg, "engram-torch-pending");
  const [file] = readdirSync(dir).filter((f) => f.endsWith(".json"));
  return JSON.parse(readFileSync(join(dir, file), "utf8"));
};

test("torch --pend --auto only parks the torch: the PostToolUse hook records the pend in pane state, once per waiting record", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  pendCli(s, "s1");
  assert.deepEqual([paneState(s).pended, paneState(s).run, existsSync(join(s.cfg, "autotorch"))], [null, null, false]);
  assert.equal(waitingRecord(s).autotorch, undefined);

  afterPend(s, "s1");
  const first = paneState(s);
  assert.deepEqual(first.pended, { ts: waitingRecord(s).ts, run: first.run, gen: 2 });
  assert.equal(readFileSync(join(first.run, "gen-1.torch.md"), "utf8"), TORCH_BODY);
  assert.equal(JSON.parse(readFileSync(join(first.run, "gen-1.session.json"), "utf8")).session, "s1");

  writeFileSync(join(first.run, "gen-1.torch.md"), "sentinel");
  writeFileSync(stateFile(s), JSON.stringify({ ...first, pended: null, version: 2 }));
  afterPend(s, "s1");
  assert.equal(paneState(s).pended, null);
  assert.equal(readFileSync(join(first.run, "gen-1.torch.md"), "utf8"), "sentinel");

  pendCli(s, "s1", "# again\n\n## Next\nRun it again.\n");
  afterPend(s, "s1");
  assert.deepEqual(paneState(s).pended, { ts: waitingRecord(s).ts, run: first.run, gen: 2 });
  assert.notEqual(paneState(s).pended.ts, first.pended.ts);
  assert.match(readFileSync(join(first.run, "gen-1.torch.md"), "utf8"), /Run it again/);
});

test("the torch binary's own --pend --auto line parks the torch and the PostToolUse hook records the pend", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  const r = spawnSync(TORCH_BIN, ["--recap", "did a thing", "--pend", "--auto"], { cwd: s.proj, input: TORCH_BODY, env: envOf(s, { CLAUDE_CODE_SESSION_ID: "s1" }), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /pended torch/);
  assert.equal(waitingRecord(s).auto, true);
  node(PEND_HOOK, s, { hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: `${TORCH_BIN} --recap x --pend --auto <<'T'\nbody\nT` }, session_id: "s1" });
  assert.equal(paneState(s).pended.ts, waitingRecord(s).ts);
});

test("the pend hook matches the launcher forms and ignores heredoc text, other commands and other tools", async () => {
  const { pendsAutoTorch } = await import("../hooks/autotorch-pend.mjs");
  for (const yes of ["engram torch --pend --auto", "/p/torch/bin/torch --pend --auto --recap x", "cd x && engram torch --recap r --pend --auto", "cat t | engram torch --pend --auto", "engram torch --pend --auto --recap \"$(cat <<'R'\nr --pend\nR\n)\" <<'T'\nbody\nT"]) {
    assert.equal(pendsAutoTorch(yes), true, yes);
  }
  for (const no of ["engram torch --pend", "engram torch --draft --auto", "engram torch --pend --autopilot", "grep pend notes.md", "engram torch --pend <<'T'\nrun torch --pend --auto\nT"]) {
    assert.equal(pendsAutoTorch(no), false, no);
  }
  const s = scaffold();
  prompt(s, "auto torch");
  pendCli(s, "s1");
  node(PEND_HOOK, s, { hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { command: pendCommand(["--auto"]) }, session_id: "s1" });
  node(PEND_HOOK, s, { hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "ls" }, session_id: "s1" });
  assert.equal(paneState(s).pended, null);
});

test("the Stop hook no longer records anything: an Esc before Stop still arms the next /clear", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  pend(s, "s1");
  const armed = paneState(s);
  assert.deepEqual([armed.pended?.gen, existsSync(armed.run)], [2, true]);
  const claimed = load(s, "s2");
  assert.match(claimed.systemMessage, /auto-torch armed \(gen 2\/10\)/);
  assert.deepEqual([paneState(s).armed, paneState(s).handoffPrompt, paneState(s).pended], [true, true, null]);
});

test("an arm given after an auto torch was pended does not carry that older torch across /clear", () => {
  const s = scaffold();
  pend(s, "s1");
  assert.equal(prompt(s, "auto torch").systemMessage, "auto-torch armed");
  stop(s, "Done.", "s1", { stop_hook_active: true });
  const claimed = load(s, "s2");
  assert.match(claimed.hookSpecificOutput.additionalContext, /Run the migration tests/);
  assert.equal(claimed.systemMessage.includes("auto-torch armed"), false);
  assert.deepEqual([paneState(s).armed, paneState(s).pended, existsSync(join(s.cfg, "autotorch"))], [false, null, false]);
});

test("a plain pend that replaces the pended auto torch does not arm /clear, in either hook order", () => {
  for (const order of [["claim", "arm"], ["arm", "claim"]]) {
    const s = scaffold();
    prompt(s, "auto torch");
    pend(s, "s1");
    pend(s, "s1", "# plain\n\n## Next\nSay hi.\n", []);
    const claimed = load(s, "s2", "clear", undefined, order);
    assert.match(claimed.hookSpecificOutput.additionalContext, /Say hi/);
    assert.equal(claimed.systemMessage.includes("auto-torch armed"), false, order.join());
    assert.deepEqual([paneState(s).armed, paneState(s).pended], [false, null], order.join());
  }
});

test("a stale pended mark does not block \"auto torch\": the arm phrase arms and the mark is dropped", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  pend(s, "s1");
  const state = paneState(s);
  writeFileSync(stateFile(s), JSON.stringify({ ...state, version: 2, pended: { ...state.pended, ts: Date.now() - 2 * 60 * 60 * 1000 } }));
  assert.equal(prompt(s, "auto torch").systemMessage, "auto-torch armed");
  assert.equal(paneState(s).pended, null);
  const stale = { ...state, pended: { ...state.pended, ts: 1000 } };
  const decided = decideArm({ prompt: "auto torch off", sessionId: "s1", state: stale, now: 1000 + 60 * 60 * 1000 });
  assert.deepEqual([decided.message, decided.state.pended], ["auto-torch off", null]);
  assert.equal(decideArm({ prompt: "carry on", sessionId: "s1", state: stale, now: 1000 + 60 * 60 * 1000 - 1 }).state.pended.ts, 1000);
  assert.equal(decideArm({ prompt: "carry on", sessionId: "s1", state: stale, now: 1000 + 60 * 60 * 1000 }).state.pended, null);
});

test("the pend hook records nothing for an unarmed pane or a plain waiting torch, and skips chain runs", () => {
  const unarmed = scaffold();
  pend(unarmed, "s1");
  assert.equal(existsSync(join(unarmed.cfg, "engram-autofire")), false);
  assert.equal(existsSync(join(unarmed.cfg, "autotorch")), false);

  const plain = scaffold();
  prompt(plain, "auto torch");
  pendCli(plain, "s1", TORCH_BODY, []);
  afterPend(plain, "s1", ["--auto"]);
  assert.deepEqual([paneState(plain).pended, existsSync(join(plain.cfg, "autotorch"))], [null, false]);

  const chain = scaffold();
  prompt(chain, "auto torch");
  pend(chain, "s1", TORCH_BODY, ["--auto"], { ENGRAM_CHAIN_RUN: "/x" });
  assert.deepEqual([paneState(chain).pended, existsSync(join(chain.cfg, "autotorch"))], [null, false]);
});

test("a pended mark older than the waiting torch's lifetime does not arm /clear: the pane disarms", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  pend(s, "s1");
  const state = paneState(s);
  writeFileSync(stateFile(s), JSON.stringify({ ...state, version: 2, pended: { ...state.pended, ts: Date.now() - 2 * 60 * 60 * 1000 } }));
  const claimed = load(s, "s2");
  assert.equal(claimed.systemMessage.includes("auto-torch armed"), false);
  assert.deepEqual([paneState(s).armed, paneState(s).pended, paneState(s).run], [false, null, null]);
});

test("a manual torch and /clear in an unarmed pane starts the new session on its Next and leaves the pane unarmed", () => {
  const s = scaffold();
  pend(s, "s1", TORCH_BODY, []);
  const claimed = load(s, "s2");
  assert.match(claimed.hookSpecificOutput.additionalContext, /Run the migration tests/);
  assert.match(claimed.systemMessage, /^Last session: did a thing\n\nTorch:/);
  assert.equal(stop(s, `Done.\n\n${NEXT}`, "s2"), null);
});

test("session-handoff never touches pane state, and autotorch-session never touches the waiting torch", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  pend(s, "s1");
  const pendingDir = join(s.cfg, "engram-torch-pending");
  const waiting = readdirSync(pendingDir).map((f) => [f, readFileSync(join(pendingDir, f), "utf8")]);
  const stateBefore = readFileSync(stateFile(s), "utf8");

  const armOnly = node(AUTOTORCH_SESSION, s, { hook_event_name: "SessionStart", source: "clear", session_id: "s2" });
  assert.match(armOnly.systemMessage, /^auto-torch armed \(gen 2\/10\)$/);
  assert.equal(armOnly.hookSpecificOutput.hookEventName, "SessionStart");
  assert.deepEqual(readdirSync(pendingDir).map((f) => [f, readFileSync(join(pendingDir, f), "utf8")]), waiting);

  const stateAfterArm = readFileSync(stateFile(s), "utf8");
  assert.notEqual(stateAfterArm, stateBefore);
  const claimOnly = node(HANDOFF, s, { hook_event_name: "SessionStart", source: "clear", session_id: "s2" });
  assert.match(claimOnly.hookSpecificOutput.additionalContext, /Run the migration tests/);
  assert.equal(claimOnly.systemMessage.includes("auto-torch"), false);
  assert.equal(readFileSync(stateFile(s), "utf8"), stateAfterArm);
});

test("the two SessionStart hooks give the same outcome for a /clear in an armed pane, claim-first or arm-first", () => {
  const outcome = (order) => {
    const s = scaffold();
    prompt(s, "auto torch");
    assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
    pend(s, "s1");
    const run = runDirOf(s);
    const out = load(s, "s2", "clear", undefined, order);
    const state = paneState(s);
    const pendingDir = join(s.cfg, "engram-torch-pending");
    return {
      state: { ...state, run: state.run === run, session: state.session },
      context: out.hookSpecificOutput.additionalContext,
      message: out.systemMessage,
      waitingTorchLeft: existsSync(pendingDir) ? readdirSync(pendingDir) : [],
      runFiles: readdirSync(run).sort(),
    };
  };
  const claimFirst = outcome(["claim", "arm"]);
  const armFirst = outcome(["arm", "claim"]);
  assert.deepEqual(armFirst, claimFirst);
  assert.deepEqual([claimFirst.state.armed, claimFirst.state.gen, claimFirst.state.handoffPrompt, claimFirst.state.run, claimFirst.state.pended], [true, 2, true, true, null]);
  assert.match(claimFirst.message, /Last session: did a thing[\s\S]*auto-torch armed \(gen 2\/10\)/);
  assert.deepEqual(claimFirst.waitingTorchLeft.map((f) => f.replace(/^[0-9a-f]+/, "")), [".json.claimed"]);
});

test("the two SessionStart hooks give the same outcome for a /clear that has no auto torch to carry, in either order", () => {
  const outcome = (order) => {
    const s = scaffold();
    armedWithOpenRun(s);
    pend(s, "s2", TORCH_BODY, []);
    const out = load(s, "s3", "clear", undefined, order);
    const { run, ...state } = paneState(s);
    return { state, run, context: out.hookSpecificOutput.additionalContext, message: out.systemMessage };
  };
  const claimFirst = outcome(["claim", "arm"]);
  assert.deepEqual(outcome(["arm", "claim"]), claimFirst);
  assert.deepEqual([claimFirst.state.armed, claimFirst.run, claimFirst.state.pended], [false, null, null]);
});

const armedText = (name) => armedContext({ ...policyOf({}), user_name: name });

test("the armed text names the user, holds the park policy once and does not leak another name", () => {
  const text = armedText("Sam");
  assert.match(text, /^Next auto-fire is armed in this pane\. When your final message ends in a `Next:` line/);
  assert.match(text, /without waiting for Sam's go, inline for a plain `Next:` and through `torch:torch` for a `Next 🔦` line\./);
  assert.equal(text.split("If this Next needs Sam (").length, 2);
  assert.match(text, /The arm carries across its own handoffs and is disarmed only when Sam says "auto torch off" or a fresh session starts; a parked, finished or capped stretch only pauses it, and only a human turn resumes it\.$/);
});

test("the arming prompt gives the model the armed text with the configured name; an off or unarmed prompt gives it nothing", () => {
  const unnamed = scaffold();
  const armed = prompt(unnamed, "auto torch");
  assert.equal(armed.systemMessage, "auto-torch armed");
  assert.deepEqual(armed.hookSpecificOutput, { hookEventName: "UserPromptSubmit", additionalContext: armedText("the user") });
  assert.equal("hookSpecificOutput" in prompt(unnamed, "auto torch off"), false);
  assert.equal(prompt(unnamed, "hello"), null);
  const named = scaffold({ autofire: { user_name: "Sam" } });
  assert.equal(prompt(named, "auto torch").hookSpecificOutput.additionalContext, armedText("Sam"));
  const alex = scaffold({ autofire: { user_name: "Alex" } });
  const alexArmed = prompt(alex, "auto torch");
  assert.equal(alexArmed.hookSpecificOutput.additionalContext, armedText("Alex"));
  assert.equal(alexArmed.hookSpecificOutput.additionalContext.includes("Sam"), false);
  assert.equal(prompt(alex, "carry on"), null);
});

test("a blank, padded or non-string user name is cleaned before it reaches the armed text", () => {
  const armedWith = (user_name) => prompt(scaffold({ autofire: { user_name } }), "auto torch").hookSpecificOutput.additionalContext;
  for (const junk of ["", "   ", null, 42]) assert.equal(armedWith(junk), armedText("the user"));
  assert.equal(armedWith("  Alex "), armedText("Alex"));
  const s = scaffold({ autofire: { user_name: "  Alex " } });
  prompt(s, "auto torch");
  assert.equal(node(AUTOTORCH_SESSION, s, { hook_event_name: "SessionStart", source: "compact", session_id: "s1" }).hookSpecificOutput.additionalContext, armedText("Alex"));
  const blank = scaffold({ autofire: { user_name: "" } });
  prompt(blank, "auto torch");
  assert.equal(node(AUTOTORCH_SESSION, blank, { hook_event_name: "SessionStart", source: "compact", session_id: "s1" }).hookSpecificOutput.additionalContext, armedText("the user"));
});

test("a /compact in an armed pane gives the model the armed text again and leaves pane state alone; an unarmed pane gets nothing", () => {
  const compact = (s) => node(AUTOTORCH_SESSION, s, { hook_event_name: "SessionStart", source: "compact", session_id: "s1" });
  const armed = scaffold({ autofire: { user_name: "Alex" } });
  prompt(armed, "auto torch");
  const before = paneState(armed);
  assert.deepEqual(compact(armed), { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: armedText("Alex") } });
  assert.deepEqual(paneState(armed), before);
  const unarmed = scaffold({ autofire: { user_name: "Alex" } });
  prompt(unarmed, "hello");
  assert.equal(compact(unarmed), null);
  assert.equal(compact(scaffold({ autofire: { user_name: "Alex" } })), null);
});

test("the arm prompt, a /clear re-arm and an armed /compact record the session that holds the policy; a resume and an unarmed compact clear it", () => {
  const sessionStart = (s, source, session) => node(AUTOTORCH_SESSION, s, { hook_event_name: "SessionStart", source, session_id: session });
  const s = scaffold();
  prompt(s, "auto torch", "s1");
  assert.equal(paneState(s).policySession, "s1");
  sessionStart(s, "compact", "s1");
  assert.equal(paneState(s).policySession, "s1");
  sessionStart(s, "resume", "s1");
  assert.deepEqual([paneState(s).armed, paneState(s).policySession], [true, null]);
  sessionStart(s, "compact", "s1");
  assert.equal(paneState(s).policySession, "s1");
  pend(s, "s1");
  sessionStart(s, "clear", "s2");
  assert.deepEqual([paneState(s).armed, paneState(s).policySession], [true, "s2"]);
  prompt(s, "auto torch off", "s2");
  sessionStart(s, "compact", "s2");
  assert.equal(paneState(s).policySession, null);
});

test("a resumed armed session gets the park policy in full on its first fire, then only the pointer", () => {
  const s = scaffold();
  prompt(s, "auto torch");
  node(AUTOTORCH_SESSION, s, { hook_event_name: "SessionStart", source: "resume", session_id: "s1" });
  const first = stop(s, "Done.\n\nNext: run the migration tests.");
  assert.match(first.reason, /Local work is not a reason to park/);
  const second = stop(s, "Done.\n\nNext: run the follow-up tests.", "s1", { stop_hook_active: true });
  assert.match(second.reason, /auto-fire park policy/);
  assert.doesNotMatch(second.reason, /Local work is not a reason to park/);
});

test("a /clear re-arm gives the model the armed text; a startup or a /clear with nothing pended gives it nothing", () => {
  const s = scaffold({ autofire: { user_name: "Alex" } });
  prompt(s, "auto torch");
  assert.match(stop(s, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  pend(s, "s1");
  assert.equal(node(AUTOTORCH_SESSION, s, { hook_event_name: "SessionStart", source: "startup", session_id: "s2" }), null);
  const fresh = scaffold({ autofire: { user_name: "Alex" } });
  assert.equal(node(AUTOTORCH_SESSION, fresh, { hook_event_name: "SessionStart", source: "clear", session_id: "s2" }), null);
  const armed = scaffold({ autofire: { user_name: "Alex" } });
  prompt(armed, "auto torch");
  assert.match(stop(armed, `Done.\n\n${NEXT}`).reason, /torch:torch/);
  pend(armed, "s1");
  const rearmed = node(AUTOTORCH_SESSION, armed, { hook_event_name: "SessionStart", source: "clear", session_id: "s2" });
  assert.match(rearmed.systemMessage, /^auto-torch armed \(gen 2\/10\)$/);
  assert.deepEqual(rearmed.hookSpecificOutput, { hookEventName: "SessionStart", additionalContext: armedText("Alex") });
});
