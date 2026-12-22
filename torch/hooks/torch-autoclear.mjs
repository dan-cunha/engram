#!/usr/bin/env node
// Stop hook: after `/torch` pends an `auto` torch, types `/clear` then `go` into this Wave pane.
// The hook only decides and spawns; the detached worker (same file, argv "work") does the typing.
import { readFileSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { peekPendingAtStop, markPendingFired, unmarkPendingFired, pendingFired, pendingNoticed, claimPendingNotice, settlePendingNotice, pendingNoticeOwed, markPendingNoticeOwed, settleOwedNotice } from "../lib/pending.mjs";
import { findPane, withPane, readPaneText, typeText, pressEnter, notifyPane } from "../lib/terminal.mjs";
import { openTaskIds, runningTasksText, idsMeanOpen } from "../lib/open-tasks.mjs";

const RULE = /^─{10,}(?: [^─❯]+(?: ─+)?)?$/;
const EMPTY_PROMPT = /^❯$/;
const NOTIFY_CLAIM_SLACK_MS = 5000;
const DEFAULT_NOTIFY_TIMEOUT_MS = 10000;
const NOTIFY_MESSAGE = "torch: auto /clear skipped. Type /clear, then go.";
const heldMessage = (ids) => ids === null
  ? "torch: auto /clear held, could not read the session transcript to check background tasks. Type /clear, then go."
  : `torch: auto /clear held, background tasks ${runningTasksText(ids)}. Stop them to let it fire, or type /clear, then go.`;

// Claude Code draws the input as one `❯` line between two `─` rules; a rule can carry a right-aligned label such as `◉ xhigh · /effort ─`.
// Anything else, or no box found, is not empty.
export function promptIsEmpty(scrollback) {
  const lines = scrollback.split("\n").map((l) => l.trimEnd()).slice(-30);
  const rules = lines.flatMap((l, i) => (RULE.test(l) ? [i] : []));
  if (rules.length < 2) return false;
  const [top, bottom] = rules.slice(-2);
  return bottom - top === 2 && EMPTY_PROMPT.test(lines[top + 1]);
}

export function shouldFire({ env, input }) {
  if (env.ENGRAM_CHAIN_RUN) return null;
  const found = peekPendingAtStop({ env, cwd: input?.cwd, transcriptPath: input?.transcript_path });
  if (!found || found.rec.auto !== true || pendingFired(found.path, found.rec)) return null;
  const pane = findPane(env);
  if (!pane) return null;
  const taskIds = openTaskIds(input?.transcript_path);
  return { ...found, pane, taskIds, held: idsMeanOpen(taskIds) };
}

export function owedNotice({ env, input }) {
  if (env.ENGRAM_CHAIN_RUN) return null;
  const found = peekPendingAtStop({ env, cwd: input?.cwd, transcriptPath: input?.transcript_path });
  if (!found || found.rec.auto !== true || !pendingFired(found.path, found.rec) || !pendingNoticeOwed(found.path, found.rec)) return null;
  const pane = findPane(env);
  return pane ? { ...found, pane } : null;
}

const spawnWorker = (mode, job) => spawn(process.execPath, [process.argv[1], mode, JSON.stringify(job)], { detached: true, stdio: "ignore", env: process.env });

function resendSkippedNotice(input) {
  const owed = owedNotice({ env: process.env, input });
  if (!owed) return;
  if (!claimPendingNotice(owed.path, owed.rec, { staleMs: notifyTimeoutMs() + NOTIFY_CLAIM_SLACK_MS })) return;
  const rec = { ts: owed.rec.ts };
  spawnWorker("renotify", { pane: owed.pane, pending: owed.path, rec })
    .on("error", () => settleOwedNotice(owed.path, rec, false)).unref();
}

function hook() {
  let input = {};
  try { input = JSON.parse(readFileSync(0, "utf8")); } catch {}
  const fire = shouldFire({ env: process.env, input });
  if (!fire) return resendSkippedNotice(input);
  const rec = { ts: fire.rec.ts };
  if (fire.held) {
    if (pendingNoticed(fire.path, fire.rec)) return;
    if (!claimPendingNotice(fire.path, fire.rec, { staleMs: notifyTimeoutMs() + NOTIFY_CLAIM_SLACK_MS })) return;
    spawnWorker("notify", { pane: fire.pane, message: heldMessage(fire.taskIds), pending: fire.path, rec })
      .on("error", () => settlePendingNotice(fire.path, fire.rec, false)).unref();
    return;
  }
  markPendingFired(fire.path, fire.rec);
  spawnWorker("work", { pane: fire.pane, pending: fire.path, rec })
    .on("error", () => unmarkPendingFired(fire.path, fire.rec)).unref();
}

const delay = (envName, fallback) => (/^\d+$/.test(process.env[envName] ?? "") ? Number(process.env[envName]) : fallback);
const notifyTimeoutMs = () => delay("ENGRAM_AUTOCLEAR_NOTIFY_TIMEOUT_MS", DEFAULT_NOTIFY_TIMEOUT_MS) || DEFAULT_NOTIFY_TIMEOUT_MS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sendNotice = (pane, message) => notifyPane(pane, message, { title: "torch", timeoutMs: notifyTimeoutMs() });

async function notifyHeld({ pane, message, pending, rec }) {
  const sent = await sendNotice(pane, message);
  settlePendingNotice(pending, rec, sent);
}

async function renotifySkipped({ pane, pending, rec }) {
  const sent = await sendNotice(pane, NOTIFY_MESSAGE);
  settleOwedNotice(pending, rec, sent);
}

async function work({ pane, pending, rec }) {
  // Text and Enter go as separate writes: a one-chunk burst can be read as a paste and not submit.
  const type = async (text) => {
    if (!(await typeText(pane, text))) return false;
    await sleep(delay("ENGRAM_AUTOCLEAR_KEY_DELAY_MS", 150));
    return pressEnter(pane);
  };
  const notify = () => sendNotice(pane, NOTIFY_MESSAGE);
  const notifySkipped = async () => {
    if (!(await notify())) markPendingNoticeOwed(pending, rec);
  };
  await sleep(delay("ENGRAM_AUTOCLEAR_SETTLE_MS", 1500));
  const scrollback = await readPaneText(pane);
  if (scrollback === null || !promptIsEmpty(scrollback)) return notifySkipped();
  if (!(await type("/clear"))) return notifySkipped();
  const deadline = Date.now() + delay("ENGRAM_AUTOCLEAR_TIMEOUT_MS", 20000);
  while (existsSync(pending)) {
    if (Date.now() > deadline) return notify();
    await sleep(delay("ENGRAM_AUTOCLEAR_POLL_MS", 200));
  }
  await sleep(delay("ENGRAM_AUTOCLEAR_GO_DELAY_MS", 500));
  await type("go");
}

if (invokedDirectly(import.meta.url)) {
  try {
    const job = () => withPane(JSON.parse(process.argv[3]));
    if (process.argv[2] === "work") work(job()).catch(() => {});
    else if (process.argv[2] === "renotify") renotifySkipped(job()).catch(() => {});
    else if (process.argv[2] === "notify") notifyHeld(job()).catch(() => {});
    else hook();
  } catch {}
}
