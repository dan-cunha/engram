// torch-autoclear Stop hook against a fake `wsh` on PATH. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, readdirSync, readFileSync, writeFileSync, realpathSync, chmodSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { promptIsEmpty, shouldFire } from "../hooks/torch-autoclear.mjs";
import { peekPending, markPendingFired } from "../lib/pending.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin", "torch");
const HOOK = join(ROOT, "hooks", "torch-autoclear.mjs");
const RULE = "─".repeat(120);
const screen = (input) => ["● done", "", "✻ Waiting for 2 background agents", "", RULE, input, RULE, "  ⏵⏵ bypass permissions on", ""].join("\n");
const EMPTY = screen("❯    ");
const TYPED = screen("❯ half a thought   ");

const FAKE_WSH = `#!/bin/bash
log() { printf '%s\\n' "$*" >> "$FAKE_WSH_LOG"; }
case "$1" in
  sendinput)
    if [ "$2" = "--help" ]; then
      log probe
      [ -n "$FAKE_WSH_NO_SENDINPUT" ] && exit 1
      exit 0
    fi
    exists=0; [ -e "$FAKE_WSH_PENDING" ] && exists=1
    log "sendinput $4 pending=$exists"
    if [ "$4" = '/clear' ] && [ -z "$FAKE_WSH_NEVER_CLAIM" ]; then
      (sleep 0.3; rm -f "$FAKE_WSH_PENDING") >/dev/null 2>&1 &
    fi ;;
  termscrollback) cat "$FAKE_WSH_SCREEN" ;;
  notify)
    if [ -n "$FAKE_WSH_NOTIFY_PID" ]; then echo $$ > "$FAKE_WSH_NOTIFY_PID"; exec sleep 300; fi
    log "notify $2"
    if [ -n "$FAKE_WSH_NOTIFY_HOLD" ]; then
      echo $$ > "$FAKE_WSH_NOTIFY_HOLD.pid"
      until [ -e "$FAKE_WSH_NOTIFY_HOLD" ]; do sleep 0.02; done
    fi
    [ -n "$FAKE_WSH_NOTIFY_FAIL" ] && exit 1
    exit 0 ;;
esac
`;

function scaffold({ screenText = EMPTY } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "engram-autoclear-")));
  const cfg = join(base, "cfg");
  const proj = join(base, "proj");
  const bin = join(base, "bin");
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "wsh"), FAKE_WSH);
  chmodSync(join(bin, "wsh"), 0o755);
  writeFileSync(join(base, "screen.txt"), screenText);
  return { base, cfg, proj, bin, log: join(base, "wsh.log"), screen: join(base, "screen.txt") };
}

function envFor(s, extra = {}) {
  const env = {
    ...process.env, CLAUDE_CONFIG_DIR: s.cfg, PATH: `${s.bin}:${process.env.PATH}`,
    WAVETERM_BLOCKID: "blk-1", FAKE_WSH_LOG: s.log, FAKE_WSH_SCREEN: s.screen,
    ENGRAM_AUTOCLEAR_SETTLE_MS: "50", ENGRAM_AUTOCLEAR_POLL_MS: "20",
    ENGRAM_AUTOCLEAR_GO_DELAY_MS: "20", ENGRAM_AUTOCLEAR_KEY_DELAY_MS: "10", ENGRAM_AUTOCLEAR_TIMEOUT_MS: "3000",
  };
  delete env.ENGRAM_CHAIN_RUN;
  delete env.TMUX;
  for (const v of ["TMUX_PANE", "TERM_SESSION_ID", "ITERM_SESSION_ID"]) delete env[v];
  const merged = { ...env, ...extra };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  return merged;
}

function pend(s, { auto = true, env = {} } = {}) {
  const e = envFor(s, env);
  const r = spawnSync(BIN, ["pend", ...(auto ? ["--auto"] : [])], { cwd: s.proj, input: "# t\n## Next\nSay hi.\n", env: e, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const dir = join(s.cfg, "engram-torch-pending");
  return join(dir, readdirSync(dir).find((f) => f.endsWith(".json")));
}

function runHook(s, pendingPath, env = {}, input = {}) {
  const e = envFor(s, { FAKE_WSH_PENDING: pendingPath, ...env });
  const r = spawnSync("node", [HOOK], { cwd: s.proj, input: JSON.stringify({ cwd: s.proj, hook_event_name: "Stop", ...input }), env: e, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  return r;
}

const calls = (s) => (existsSync(s.log) ? readFileSync(s.log, "utf8").split("\n").filter((l) => l && l !== "probe") : []);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(25); }
  return false;
}

const SLOW_SETTLE_MS = 300;
const NODE_SPAWN_BUDGET_MS = 500;
const settleWindow = () => sleep(NODE_SPAWN_BUDGET_MS + SLOW_SETTLE_MS);

test("promptIsEmpty reads the real Claude Code box: bare ❯ between two rules", () => {
  assert.equal(promptIsEmpty(EMPTY), true);
  assert.equal(promptIsEmpty(TYPED), false);
  assert.equal(promptIsEmpty(screen("❯ /cle")), false);
});

const REAL_BOX = (prompt, spinner = ["✻ Photosynthesizing… (30s · ↓ 2.2k tokens)", ""]) => [...spinner, RULE, prompt, RULE, "   Claude ·  main ● · Opus [1m] / xhigh ·  Lane", "   ███████░░░ 77%    Engram audit follow-up decision…", "  ⏵⏵ bypass permissions on (shift+tab to cycle) · ⧉ index · esc to interrupt", ""].join("\n");

test("promptIsEmpty reads the live box: trailing space or non-breaking space after ❯, with or without the spinner", () => {
  assert.equal(promptIsEmpty(REAL_BOX("❯ ")), true);
  assert.equal(promptIsEmpty(REAL_BOX("❯\u00a0")), true);
  assert.equal(promptIsEmpty(REAL_BOX("❯ ", [])), true);
  assert.equal(promptIsEmpty(REAL_BOX("❯ hello")), false);
});

test("promptIsEmpty reads a box whose top rule carries a right-aligned label, clipped or not", () => {
  const box = (topRule, prompt = "❯ ") => ["✻ Waiting", "", topRule, prompt, RULE, "  ⏵⏵ bypass permissions on", ""].join("\n");
  const bar = "─".repeat(150);
  assert.equal(promptIsEmpty(box(`${bar} ◉ xhigh · /effort ─`)), true);
  assert.equal(promptIsEmpty(box(`${bar} ◉ xhigh · /eff`)), true);
  assert.equal(promptIsEmpty(box(`${bar} ◉ xhigh · /effort ─`, "❯ hello")), false);
});

test("promptIsEmpty does not take a stray text line for a rule", () => {
  const stray = `${"─".repeat(10)} foo ❯ bar ─`;
  assert.equal(promptIsEmpty(["x", stray, "❯ ", RULE, ""].join("\n")), false);
});

test("promptIsEmpty fails closed on multi-line input, no box, or a lone rule", () => {
  assert.equal(promptIsEmpty(["x", RULE, "❯", "  more", RULE].join("\n")), false);
  assert.equal(promptIsEmpty(["❯ approved plan, go", "● ok", ""].join("\n")), false);
  assert.equal(promptIsEmpty(`${RULE}\n❯\n`), false);
  assert.equal(promptIsEmpty(""), false);
});

test("happy path: /clear, then go only after the pending file is gone", async () => {
  const s = scaffold();
  const p = pend(s);
  runHook(s, p);
  assert.equal(await waitFor(() => calls(s).length === 4), true, calls(s).join("|"));
  assert.deepEqual(calls(s), [
    "sendinput /clear pending=1", "sendinput \\r pending=1",
    "sendinput go pending=0", "sendinput \\r pending=0",
  ]);
});

test("no send when the input line is not empty; notifies instead", async () => {
  const s = scaffold({ screenText: TYPED });
  const p = pend(s);
  runHook(s, p);
  assert.equal(await waitFor(() => calls(s).some((c) => c.startsWith("notify"))), true);
  assert.deepEqual(calls(s).filter((c) => c.startsWith("sendinput")), []);
  assert.match(calls(s)[0], /\/clear/);
  assert.equal(existsSync(p), true);
});

test("timeout: /clear sent, no go, notifies", async () => {
  const s = scaffold();
  const p = pend(s);
  runHook(s, p, { FAKE_WSH_NEVER_CLAIM: "1", ENGRAM_AUTOCLEAR_TIMEOUT_MS: "200" });
  assert.equal(await waitFor(() => calls(s).some((c) => c.startsWith("notify"))), true);
  assert.deepEqual(calls(s).filter((c) => c.startsWith("sendinput")), ["sendinput /clear pending=1", "sendinput \\r pending=1"]);
});

const notifyCount = (s) => calls(s).filter((c) => c.startsWith("notify")).length;
const sendinputs = (s) => calls(s).filter((c) => c.startsWith("sendinput"));

test("a failed skipped notice keeps the fire and owes the notice; the next Stop sends only the notice", async () => {
  const s = scaffold({ screenText: TYPED });
  const p = pend(s);
  runHook(s, p, { FAKE_WSH_NOTIFY_FAIL: "1" });
  assert.equal(await waitFor(() => existsSync(`${p}.owed`)), true, calls(s).join("|"));
  assert.equal(existsSync(`${p}.fired`), true);
  assert.equal(readFileSync(`${p}.owed`, "utf8"), String(pendingTs(p)));
  writeFileSync(s.screen, EMPTY);
  runHook(s, p);
  assert.equal(await waitFor(() => !existsSync(`${p}.owed`)), true, calls(s).join("|"));
  assert.equal(notifyCount(s), 2);
  runHook(s, p);
  await settleWindow();
  assert.equal(notifyCount(s), 2, calls(s).join("|"));
  assert.deepEqual(sendinputs(s), []);
  assert.equal(existsSync(`${p}.fired`), true);
});

test("a still-failing owed notice stays owed and is retried on every later Stop", async () => {
  const s = scaffold({ screenText: TYPED });
  const p = pend(s);
  runHook(s, p, { FAKE_WSH_NOTIFY_FAIL: "1" });
  assert.equal(await waitFor(() => existsSync(`${p}.owed`)), true);
  for (const attempt of [2, 3]) {
    await waitFor(() => !existsSync(`${p}.noticing`));
    runHook(s, p, { FAKE_WSH_NOTIFY_FAIL: "1" });
    assert.equal(await waitFor(() => notifyCount(s) === attempt && !existsSync(`${p}.noticing`)), true, calls(s).join("|"));
  }
  assert.equal(existsSync(`${p}.owed`), true);
  assert.deepEqual(sendinputs(s), []);
});

test("a delivered skipped notice owes nothing and later Stops are silent", async () => {
  const s = scaffold({ screenText: TYPED });
  const p = pend(s);
  runHook(s, p);
  assert.equal(await waitFor(() => notifyCount(s) === 1), true);
  await settleWindow();
  assert.equal(existsSync(`${p}.owed`), false);
  assert.equal(existsSync(`${p}.fired`), true);
  runHook(s, p);
  await settleWindow();
  assert.equal(notifyCount(s), 1, calls(s).join("|"));
});

test("a failed notice after /clear was typed owes nothing, and no later Stop types again", async () => {
  const s = scaffold();
  const p = pend(s);
  runHook(s, p, { FAKE_WSH_NEVER_CLAIM: "1", ENGRAM_AUTOCLEAR_TIMEOUT_MS: "200", FAKE_WSH_NOTIFY_FAIL: "1" });
  assert.equal(await waitFor(() => notifyCount(s) === 1), true);
  await settleWindow();
  assert.equal(existsSync(`${p}.owed`), false);
  assert.equal(existsSync(`${p}.fired`), true);
  runHook(s, p);
  await settleWindow();
  assert.deepEqual(sendinputs(s), ["sendinput /clear pending=1", "sendinput \\r pending=1"]);
  assert.equal(notifyCount(s), 1);
});

test("Stops that overlap an owed-notice send share one notice", async () => {
  const s = scaffold({ screenText: TYPED });
  const p = pend(s);
  const hold = join(s.base, "hold");
  runHook(s, p, { FAKE_WSH_NOTIFY_FAIL: "1" });
  assert.equal(await waitFor(() => existsSync(`${p}.owed`)), true);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  await waitFor(() => !existsSync(`${p}.noticing`));
  runHook(s, p, { FAKE_WSH_NOTIFY_HOLD: hold });
  assert.equal(await waitFor(() => existsSync(`${hold}.pid`)), true);
  runHook(s, p, { FAKE_WSH_NOTIFY_HOLD: hold });
  runHook(s, p, { FAKE_WSH_NOTIFY_HOLD: hold });
  await settleWindow();
  assert.equal(notifyCount(s), 2, calls(s).join("|"));
  writeFileSync(hold, "");
  const pid = Number(readFileSync(`${hold}.pid`, "utf8"));
  assert.equal(await waitFor(() => !alive(pid)), true);
  assert.equal(await waitFor(() => !existsSync(`${p}.owed`)), true);
  assert.equal(notifyCount(s), 2);
});

test("a failed skipped notice for a superseded torch owes nothing", async () => {
  const s = scaffold({ screenText: TYPED });
  const p = pend(s);
  const hold = join(s.base, "hold");
  runHook(s, p, { FAKE_WSH_NOTIFY_HOLD: hold, FAKE_WSH_NOTIFY_FAIL: "1" });
  assert.equal(await waitFor(() => existsSync(`${hold}.pid`)), true);
  writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, "utf8")), ts: pendingTs(p) + 1 }));
  writeFileSync(hold, "");
  const pid = Number(readFileSync(`${hold}.pid`, "utf8"));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  assert.equal(await waitFor(() => !alive()), true);
  await settleWindow();
  assert.equal(existsSync(`${p}.owed`), false);
});

function assertSilent(s, p, env) {
  runHook(s, p, env);
  assert.equal(existsSync(`${p}.fired`), false);
  assert.equal(existsSync(`${p}.noticing`), false);
  assert.deepEqual(calls(s), []);
}

test("a plain (non-auto) pending file is left alone", () => {
  const s = scaffold();
  assertSilent(s, pend(s, { auto: false }));
});

test("no WAVETERM_BLOCKID: nothing", () => {
  const s = scaffold();
  const p = pend(s);
  assertSilent(s, p, { WAVETERM_BLOCKID: undefined });
  assert.equal(existsSync(p), true);
});

test("pending file keyed to another pane: nothing", () => {
  const s = scaffold();
  const p = pend(s);
  assertSilent(s, p, { WAVETERM_BLOCKID: "blk-2" });
});

test("inside tmux (TMUX set): nothing", () => {
  const s = scaffold();
  assertSilent(s, pend(s), { TMUX: "/tmp/tmux-501/default,1,0" });
});

test("chain generation (ENGRAM_CHAIN_RUN): nothing", () => {
  const s = scaffold();
  assertSilent(s, pend(s), { ENGRAM_CHAIN_RUN: "/some/run" });
});

test("old wsh without sendinput: nothing, file untouched", () => {
  const s = scaffold();
  const p = pend(s);
  assertSilent(s, p, { FAKE_WSH_NO_SENDINPUT: "1" });
  assert.equal(existsSync(`${p}.fired`), false);
});

test("a Stop in another project than the pended one: nothing, its claim would be refused", () => {
  const s = scaffold();
  const other = join(s.base, "other");
  mkdirSync(join(other, ".git"), { recursive: true });
  const p = pend(s);
  runHook(s, p, {}, { cwd: other });
  assert.equal(existsSync(`${p}.fired`), false);
  assert.deepEqual(calls(s), []);
});

test("a Stop in a folder inside the pended project still fires", async () => {
  const s = scaffold();
  const p = pend(s);
  const sub = join(s.proj, "src");
  mkdirSync(sub);
  runHook(s, p, {}, { cwd: sub });
  assert.equal(await waitFor(() => calls(s).length === 4), true, calls(s).join("|"));
});

test("a Stop after the session left its start folder matches the start folder, for the fire and the owed notice", async () => {
  const s = scaffold({ screenText: TYPED });
  const other = join(s.base, "other");
  mkdirSync(join(other, ".git"), { recursive: true });
  const p = pend(s);
  const input = { cwd: other, transcript_path: writeTranscript(s, { type: "user", cwd: s.proj }) };
  runHook(s, p, { FAKE_WSH_NOTIFY_FAIL: "1" }, input);
  assert.equal(await waitFor(() => existsSync(`${p}.owed`)), true, calls(s).join("|"));
  await waitFor(() => !existsSync(`${p}.noticing`));
  runHook(s, p, {}, input);
  assert.equal(await waitFor(() => !existsSync(`${p}.owed`)), true, calls(s).join("|"));
  assert.equal(notifyCount(s), 2);
});

test("a Stop from a session started in another project, now inside the pended one: nothing", () => {
  const s = scaffold();
  const other = join(s.base, "other");
  mkdirSync(join(other, ".git"), { recursive: true });
  const p = pend(s);
  runHook(s, p, {}, { cwd: s.proj, transcript_path: writeTranscript(s, { type: "user", cwd: other }) });
  assert.equal(existsSync(`${p}.fired`), false);
  assert.deepEqual(calls(s), []);
});

test("fires once: a second Stop before the clear lands does nothing", async () => {
  const s = scaffold();
  const p = pend(s);
  runHook(s, p, { ENGRAM_AUTOCLEAR_SETTLE_MS: String(SLOW_SETTLE_MS) });
  assert.equal(readFileSync(`${p}.fired`, "utf8"), String(JSON.parse(readFileSync(p, "utf8")).ts));
  runHook(s, p, { ENGRAM_AUTOCLEAR_SETTLE_MS: String(SLOW_SETTLE_MS) });
  const workerFinished = () => calls(s).at(-1) === "sendinput \\r pending=0";
  assert.equal(await waitFor(workerFinished), true, calls(s).join("|"));
  await settleWindow();
  assert.deepEqual(calls(s).filter((c) => c.startsWith("sendinput")).map((c) => c.split(" ")[1]), ["/clear", "\\r", "go", "\\r"]);
});

test("a fired sidecar makes shouldFire stand down", () => {
  const s = scaffold();
  pend(s);
  const env = envFor(s);
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = s.cfg;
  try {
    assert.ok(shouldFire({ env, input: {} }));
    const { path, rec } = peekPending({ env });
    markPendingFired(path, rec);
    assert.equal(shouldFire({ env, input: {} }), null);
  } finally { if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prev; }
});

function writeTranscript(s, ...records) {
  const path = join(s.base, "t.jsonl");
  writeFileSync(path, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return path;
}

const launch = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1" }] }, toolUseResult: { isAsync: true, status: "async_launched", agentId: "aaa" } };
const finished = { type: "user", message: { content: "<task-notification>\n<task-id>aaa</task-id>\n<status>completed</status>\n</task-notification>" }, origin: { kind: "task-notification" } };

test("open background tasks: no clear, and the pending torch stays armed for a later Stop", async () => {
  const s = scaffold();
  const p = pend(s);
  const open = writeTranscript(s, launch);
  runHook(s, p, {}, { transcript_path: open });
  assert.equal(await waitFor(() => calls(s).length === 1), true, calls(s).join("|"));
  assert.match(calls(s)[0], /^notify torch: auto \/clear held, background tasks still running: aaa/);
  assert.equal(existsSync(`${p}.fired`), false);
  const done = writeTranscript(s, launch, finished);
  runHook(s, p, {}, { transcript_path: done });
  const typed = () => calls(s).filter((c) => !c.startsWith("notify"));
  assert.equal(await waitFor(() => typed().length === 4), true, calls(s).join("|"));
});

test("open background tasks: the held notice goes out once per pending torch, which stays unfired", async () => {
  const s = scaffold();
  const p = pend(s);
  const open = writeTranscript(s, launch);
  runHook(s, p, {}, { transcript_path: open });
  assert.equal(await waitFor(() => existsSync(`${p}.noticed`)), true, calls(s).join("|"));
  runHook(s, p, {}, { transcript_path: open });
  await settleWindow();
  assert.equal(calls(s).filter((c) => c.startsWith("notify")).length, 1, calls(s).join("|"));
  assert.equal(existsSync(`${p}.fired`), false);
  const fresh = pend(s);
  const otherOpen = writeTranscript(s, { ...launch, toolUseResult: { ...launch.toolUseResult, agentId: "bbb" } });
  runHook(s, fresh, {}, { transcript_path: otherOpen });
  assert.equal(await waitFor(() => calls(s).some((c) => c.includes("bbb"))), true, calls(s).join("|"));
  assert.equal(calls(s).filter((c) => c.includes("aaa")).length, 1, calls(s).join("|"));
  assert.equal(calls(s).filter((c) => c.startsWith("notify")).length, 2, calls(s).join("|"));
});

test("a failed held notice leaves no noticed mark, so the next Stop retries it", async () => {
  const s = scaffold();
  const p = pend(s);
  const open = writeTranscript(s, launch);
  const notifies = () => calls(s).filter((c) => c.startsWith("notify")).length;
  runHook(s, p, { FAKE_WSH_NOTIFY_FAIL: "1" }, { transcript_path: open });
  assert.equal(await waitFor(() => notifies() === 1), true, calls(s).join("|"));
  await settleWindow();
  assert.equal(existsSync(`${p}.noticed`), false);
  runHook(s, p, {}, { transcript_path: open });
  assert.equal(await waitFor(() => notifies() === 2), true, calls(s).join("|"));
  assert.equal(await waitFor(() => existsSync(`${p}.noticed`)), true);
  runHook(s, p, {}, { transcript_path: open });
  await settleWindow();
  assert.equal(notifies(), 2, calls(s).join("|"));
});

const pendingTs = (path) => JSON.parse(readFileSync(path, "utf8")).ts;

test("a Stop that overlaps a slow notify sends no second notice", async () => {
  const s = scaffold();
  const p = pend(s);
  const open = writeTranscript(s, launch);
  const hold = join(s.base, "release");
  const notifies = () => calls(s).filter((c) => c.startsWith("notify")).length;
  runHook(s, p, { FAKE_WSH_NOTIFY_HOLD: hold }, { transcript_path: open });
  assert.equal(await waitFor(() => existsSync(`${hold}.pid`)), true, calls(s).join("|"));
  assert.equal(existsSync(`${p}.noticed`), false);
  runHook(s, p, {}, { transcript_path: open });
  writeFileSync(hold, "");
  assert.equal(await waitFor(() => existsSync(`${p}.noticed`)), true);
  await settleWindow();
  assert.equal(existsSync(`${p}.noticing`), false);
  assert.equal(notifies(), 1, calls(s).join("|"));
});

test("a claim left by a crashed notifier stops blocking once it is stale", async () => {
  const s = scaffold();
  const p = pend(s);
  const open = writeTranscript(s, launch);
  writeFileSync(`${p}.noticing`, String(pendingTs(p)));
  runHook(s, p, {}, { transcript_path: open });
  await settleWindow();
  assert.equal(calls(s).length, 0, "a fresh claim blocks");
  const anHourAgo = new Date(Date.now() - 3600 * 1000);
  utimesSync(`${p}.noticing`, anHourAgo, anHourAgo);
  runHook(s, p, {}, { transcript_path: open });
  assert.equal(await waitFor(() => existsSync(`${p}.noticed`)), true, calls(s).join("|"));
});

test("a late notifier leaves a newer torch's noticed mark alone", async () => {
  const s = scaffold();
  const p = pend(s);
  const open = writeTranscript(s, launch);
  const hold = join(s.base, "release");
  runHook(s, p, { FAKE_WSH_NOTIFY_HOLD: hold }, { transcript_path: open });
  assert.equal(await waitFor(() => existsSync(`${hold}.pid`)), true, calls(s).join("|"));
  const lateWsh = Number(readFileSync(`${hold}.pid`, "utf8"));
  rmSync(p);
  await sleep(5);
  const fresh = pend(s);
  const freshTs = String(pendingTs(fresh));
  runHook(s, fresh, {}, { transcript_path: open });
  assert.equal(await waitFor(() => existsSync(`${fresh}.noticed`)), true, calls(s).join("|"));
  assert.equal(readFileSync(`${fresh}.noticed`, "utf8"), freshTs);
  writeFileSync(hold, "");
  const alive = () => { try { process.kill(lateWsh, 0); return true; } catch { return false; } };
  assert.equal(await waitFor(() => !alive()), true);
  await settleWindow();
  assert.equal(readFileSync(`${fresh}.noticed`, "utf8"), freshTs);
});

test("a hung held-notice wsh is killed after the notify limit", async () => {
  const s = scaffold();
  const p = pend(s);
  const pidFile = join(s.base, "notify.pid");
  const open = writeTranscript(s, launch);
  runHook(s, p, { FAKE_WSH_NOTIFY_PID: pidFile, ENGRAM_AUTOCLEAR_NOTIFY_TIMEOUT_MS: "300" }, { transcript_path: open });
  assert.equal(await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== ""), true);
  const pid = Number(readFileSync(pidFile, "utf8"));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    assert.equal(await waitFor(() => !alive(), 3000), true, `notify pid ${pid} still running`);
  } finally { if (alive()) process.kill(pid, "SIGKILL"); }
});

async function assertHungSkippedNoticeKilled(notifyTimeoutMs, killWithinMs) {
  const s = scaffold({ screenText: TYPED });
  const p = pend(s);
  const pidFile = join(s.base, "notify.pid");
  runHook(s, p, { FAKE_WSH_NOTIFY_PID: pidFile, ENGRAM_AUTOCLEAR_NOTIFY_TIMEOUT_MS: notifyTimeoutMs });
  assert.equal(await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== ""), true);
  const pid = Number(readFileSync(pidFile, "utf8"));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    assert.equal(await waitFor(() => !alive(), killWithinMs), true, `notify pid ${pid} still running`);
  } finally { if (alive()) process.kill(pid, "SIGKILL"); }
}

test("a hung skipped-notice wsh is killed after the notify limit", async () => {
  await assertHungSkippedNoticeKilled("300", 3000);
});

test("a notify limit of 0 means the default, so a hung notice is still killed", async () => {
  await assertHungSkippedNoticeKilled("0", 14000);
});

test("a transcript path that cannot be read fails safe: no clear, still armed", async () => {
  const s = scaffold();
  const p = pend(s);
  runHook(s, p, {}, { transcript_path: s.base });
  assert.equal(await waitFor(() => calls(s).length === 1), true, calls(s).join("|"));
  assert.match(calls(s)[0], /^notify torch: auto \/clear held, could not read the session transcript/);
  assert.doesNotMatch(calls(s)[0], /still running/);
  assert.equal(await waitFor(() => existsSync(`${p}.noticed`)), true);
  runHook(s, p, {}, { transcript_path: s.base });
  const fresh = pend(s);
  runHook(s, fresh, {}, { transcript_path: writeTranscript(s, launch) });
  assert.equal(await waitFor(() => calls(s).some((c) => c.includes("still running"))), true, calls(s).join("|"));
  assert.equal(calls(s).filter((c) => c.includes("could not read")).length, 1, calls(s).join("|"));
  assert.equal(calls(s).length, 2, calls(s).join("|"));
  assert.equal(existsSync(`${fresh}.fired`), false);
});

test("a transcript path with no file yet means no tasks were launched: fires", async () => {
  const s = scaffold();
  const p = pend(s);
  runHook(s, p, {}, { transcript_path: join(s.base, "missing.jsonl") });
  assert.equal(await waitFor(() => calls(s).length === 4), true, calls(s).join("|"));
});

function findWshWithHome(home, path = "") {
  const script = `import { findWsh } from ${JSON.stringify(join(ROOT, "lib", "terminal-wave.mjs"))}; process.stdout.write(String(findWsh({ PATH: ${JSON.stringify(path)} })));`;
  return spawnSync("node", ["--input-type=module", "-e", script], { env: { ...process.env, HOME: home }, encoding: "utf8" }).stdout;
}

function installWsh(home, appDir) {
  const dir = join(home, "Library", "Application Support", appDir, "bin");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "wsh");
  writeFileSync(file, "#!/bin/sh\n");
  chmodSync(file, 0o755);
  return file;
}

test("findWsh fallback prefers Herd's wsh over official Wave's", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "engram-home-")));
  const official = installWsh(home, "waveterm");
  assert.equal(findWshWithHome(home), official);
  const herd = installWsh(home, "waveterm-herd");
  assert.equal(findWshWithHome(home), herd);
});

test("findWsh keeps PATH candidates ahead of the app-support fallbacks", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "engram-home-")));
  installWsh(home, "waveterm-herd");
  const pathDir = join(home, "bin");
  mkdirSync(pathDir);
  const onPath = join(pathDir, "wsh");
  writeFileSync(onPath, "#!/bin/sh\n");
  chmodSync(onPath, 0o755);
  assert.equal(findWshWithHome(home, pathDir), onPath);
});

const workerJob = (s, pendingPath, shape, extra = {}) => {
  const rec = { ts: JSON.parse(readFileSync(pendingPath, "utf8")).ts };
  const wsh = join(s.bin, "wsh");
  const handle = shape === "old" ? { wsh, block: "blk-1" } : { pane: { wsh, block: "blk-1" } };
  return { ...handle, pending: pendingPath, rec, ...extra };
};

function runWorker(s, mode, job, pendingPath) {
  const r = spawnSync("node", [HOOK, mode, JSON.stringify(job)], { cwd: s.proj, env: envFor(s, { FAKE_WSH_PENDING: pendingPath }), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return calls(s);
}

for (const [mode, screenText, extra] of [
  ["work", EMPTY, {}],
  ["work", TYPED, {}],
  ["notify", EMPTY, { message: "held for tasks" }],
  ["renotify", EMPTY, {}],
]) {
  test(`a ${mode} worker spawned with the old { wsh, block } job shape makes the same wsh calls as the pane shape (${screenText === TYPED ? "typed prompt" : "empty prompt"})`, () => {
    const results = ["pane", "old"].map((shape) => {
      const s = scaffold({ screenText });
      const p = pend(s);
      return runWorker(s, mode, workerJob(s, p, shape, extra), p);
    });
    assert.notDeepEqual(results[0], []);
    assert.deepEqual(results[1], results[0]);
  });
}
