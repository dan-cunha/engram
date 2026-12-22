#!/usr/bin/env node
// Stop hook: while armed (opt-in via "auto torch"; a stretch that finishes, parks or hits the cap pauses it, and only "auto torch off", a dashboard Stop or a fresh session disarms), when the final message ends in a `Next` line that needs no user input,
// block the stop so Claude runs it, inline or via torch:torch. A Next that needs the user is parked. Disarmed, nothing fires. Any failure allows the stop.
// A stop with no Next ends the stretch, unless the message closes with a `⏳ Queued:` line while background tasks are open or unreadable: that keeps the arm and the chain count.
import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lastContextTokensOfFile, tailOfFile } from "../lib/context-tokens.mjs";
import { findPane, notifyPane, badgePane } from "../lib/terminal-wave.mjs";
import { openTaskIds, runningTasksText, idsMeanOpen } from "../lib/open-tasks.mjs";
import { peekPendingAtStop } from "../lib/pane-pending.mjs";
import { FRESH_STATE, statePath, readState, writeState, stateMatchesFile } from "../lib/autotorch-state.mjs";
import { endArmedRun, autofireConfig } from "../lib/autotorch.mjs";
import { isStopped } from "../lib/run-layout.mjs";
import { findNext, findQueued, parkedStepsAbove, lastNextLine, parseNext, nextBody } from "../lib/next-parser.mjs";
import { policyOf, asksToCheckPattern, changeRequestMentionPattern, outwardActPattern } from "./autofire-patterns.mjs";
import { PARK_POLICY_NAME, firePolicyText } from "../lib/autofire-vocabulary.mjs";
import { appendDecisionLog, logHookError } from "../lib/autofire-log.mjs";
import { stopOutcome, withStatusLine } from "../lib/autofire-status.mjs";
import { paneKey } from "../lib/pane-pending.mjs";

// Workers spawned before an upgrade carry the old { wsh, block } job shape.
const withPane = (job) => ({ ...job, pane: job.pane ?? { wsh: job.wsh, block: job.block } });

const PANE_TIMEOUT_MS = 10000;
const NOTICE_CLAIM_MS = 2 * PANE_TIMEOUT_MS;

export { findNext, parkedStepsAbove };

const asksToCheckAt = (line, cfg) => line !== null && asksToCheckPattern(policyOf(cfg).user_name).test(nextBody(line));

export const asksUserToCheck = (message, cfg) => asksToCheckAt(lastNextLine(message), cfg);

export function autofireDisabled(env, cfg) {
  return env.ENGRAM_AUTOFIRE === "0" || cfg.enabled === false;
}

const REFERENCE_BEFORE = /\b(?:in|for|from|of|per|against|about)\s+(?:the\s+|this\s+|that\s+)?$/i;
const READ_ONLY_AFTER = /^(?:['’]s)?\s+(?:comments?|feedback|reviews?|threads?|suggestions?|diffs?|checks?|ci)\b/i;

const touchesChangeRequest = (text, policy) =>
  [...text.matchAll(changeRequestMentionPattern(policy))].some((m) => {
    const end = m.index + m[0].length;
    return !REFERENCE_BEFORE.test(text.slice(0, m.index)) && !READ_ONLY_AFTER.test(text.slice(end));
  });

const RM_COMMAND = /\brm\s+([^;&|\n]+)/g;
const OUTSIDE_PATH = /^(?:\/|~|\$HOME|\$\{HOME\}|\.\.(?:\/|$))|\/\.\.(?:\/|$)/;

const removesOutsideRepo = (text) =>
  [...text.matchAll(RM_COMMAND)].some((m) =>
    m[1].split(/\s+/).filter((a) => a && !a.startsWith("-")).some((a) => OUTSIDE_PATH.test(a.replace(/^["']|["'.,]+$/g, ""))));

const AUTOFIRE_BLOCK = "Stop hook feedback:\nNext auto-fire:";
const AUTOFIRE_BLOCK_RAW = JSON.stringify(AUTOFIRE_BLOCK).slice(1, -1);

export function noToolCallsSinceBlock(transcript) {
  const lines = transcript.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const isBlock = line.includes(AUTOFIRE_BLOCK_RAW);
    if (!isBlock && !line.includes('"tool_use"')) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec.isSidechain) continue;
    if (rec.type === "user" && typeof rec.message?.content === "string" && rec.message.content.startsWith(AUTOFIRE_BLOCK)) return true;
    if (rec.type === "assistant" && Array.isArray(rec.message?.content) && rec.message.content.some((b) => b?.type === "tool_use")) return false;
  }
  return false;
}

export function noToolCallsSinceBlockOfFile(path) {
  try { return noToolCallsSinceBlock(tailOfFile(path)); } catch { return false; }
}

const parkKey = (text) => nextBody(text).toLowerCase().replace(/\s+/g, " ").replace(/[.*\s]+$/, "");
const sameNext = (a, b) => a != null && parkKey(a) === parkKey(b);
export const needsUser = (text, cfg) => {
  const body = nextBody(text);
  const policy = policyOf(cfg);
  return outwardActPattern(policy).test(body) || touchesChangeRequest(body, policy) || removesOutsideRepo(body);
};

const torchReason = (text, { user_name: name }) => `Next auto-fire: run the torch:torch skill on this Next now, unless the ${PARK_POLICY_NAME} says it needs ${name}.\n${text}`;
const inlineReason = (text, { user_name: name }) => `Next auto-fire: run this Next now, inline (no torch), unless the ${PARK_POLICY_NAME} says it needs ${name}.\n${text}`;
const waveCheckFailedReason = (text) =>
  "Next auto-fire: the held torch could not auto-fire because the Wave check failed. " +
  "End the turn by closing with the held line below, copied verbatim as your last line, and do no other work.\n" + text;
const heldNotice = (text, ids) => ids === null
  ? `auto-torch: holding "${text}": could not read the session transcript to check background tasks.`
  : `auto-torch: holding "${text}" until background tasks finish (${runningTasksText(ids)}). Stop them to let it fire.`;
const capDroppedNotice = (text, max) => `auto-torch: dropped held "${text}": max_chain (${max}) reached; auto-torch paused.`;
const verifyFirstReason = ({ user_name: name }) =>
  `Next auto-fire: this Next asks ${name} to check or verify something. Try it first: run the check yourself (headless run, screenshot, log) and report what you saw. ` +
  `Only if it is a physical or credential step, leave it, batch it with everything else ${name} must do, and list what to watch for first.`;
const parkReason = (text, { user_name: name }) => `Next auto-fire: this Next needs ${name}, so do NOT run it. Park it per the ${PARK_POLICY_NAME}.\n${text}`;

// Pane state that survives a human turn: the arm and the run it belongs to.
const humanTurn = (s) => ({ ...FRESH_STATE, parked: [], armed: s.armed, run: s.run, gen: s.gen, session: s.session, handoffPrompt: s.handoffPrompt, policySession: s.policySession, pausedOn: s.pausedOn });
const runClosed = ({ verifyFirst, ...s }) => ({ ...s, run: null, gen: 1, parked: [], handoff: false, handoffPrompt: false, heldTorch: null, heldNoticed: null, waveCheckFailed: false, pended: null });
const stretchPaused = (s, pausedOn = s.pausedOn) => ({ ...runClosed(s), count: 0, lastNext: null, paused: true, pausedOn });
const stretchStopped = (s) => ({ ...runClosed(s), armed: false });
const parkedKeyOf = (parked) => (parked.length ? parkKey(parked.at(-1).text) : null);
const stretchRan = (s) => s.count > 0 || Boolean(s.run) || s.parked.length > 0;

function endedParked(current, steps, now) {
  const seen = new Set(current.parked.map((p) => parkKey(p.text)));
  const added = [];
  for (const text of steps) {
    if (!seen.has(parkKey(text))) {
      seen.add(parkKey(text));
      added.push({ text, ts: now });
    }
  }
  const parked = [...current.parked, ...added];
  return { verdict: null, state: stretchPaused(current, parkedKeyOf(parked)), end: "parked", endState: { ...current, parked } };
}

// A stop without stop_hook_active starts a human turn, which resets the chain, unless it is the session a torch handoff started or a notification turn.
export function stateAtStop(state, stopHookActive) {
  if (stopHookActive || state.notificationTurn) return state;
  return state.handoff ? { ...state, handoff: false } : humanTurn(state);
}

// `tokens` is the context size, or null when it is unknown (counts as below the cut); `tokensUnreadable` means the transcript could not be read at all, which counts as past the cut.
// Returns { verdict, state, end, endState?, notice?, noticeKind?, skipped?, skip?, blockedBy?, hold? }: a block or null, the new pane state or null to leave it, why an armed run ended (cap, stop, parked, finished) or null, the state endArmedRun should record when it differs from the pre-Stop state (a held torch cut by the cap),
// and a message for the user when a Next that wants a torch (a torch Next, or a plain one past the cut in an armed pane) is held for open tasks (noticeKind "hold"), or when a held Next is dropped at max_chain with no run open to record it (noticeKind "drop").
// The rest are facts for the status line: `skipped` when the hook stood down before reading anything (disabled, chain child, pending auto torch), `skip` when an armed Stop fired nothing because the Wave check failed, `blockedBy` when the block is the Wave-check-failed close-out, `hold` when this Stop put a Next on hold.
export function decide({ message, env, cfg, state, stopHookActive, tokens, tokensUnreadable = false, sessionId, canTorch, tasksOpen = () => false, openTaskIds = () => [], madeNoToolCalls = () => false, pendingAuto, stopped = false, now = Date.now() }) {
  const none = { verdict: null, state: null, end: null };
  const policy = policyOf(cfg);
  if (autofireDisabled(env, cfg) || env.ENGRAM_CHAIN_RUN || pendingAuto) return { ...none, skipped: true };
  const policyDue = !sessionId || state.policySession !== sessionId;
  const delivery = policyDue ? { policySession: sessionId ?? null } : {};
  const withPolicy = (reason) => (policyDue ? `${reason}\n\n${firePolicyText(policy)}` : reason);
  const quiet = state.notificationTurn && !stopHookActive;
  let current = stateAtStop(state, stopHookActive);
  if (current.armed && stopped) return { verdict: null, state: stretchStopped(current), end: "stop" };
  if (current.armed && quiet && current.paused) return none;
  if (!current.armed && cfg.torch_requires_arm !== false && (current.heldTorch || current.heldNoticed)) current = { ...current, heldTorch: null, heldNoticed: null };
  const parsed = parseNext(message);
  const next = parsed.next;
  if (current.heldTorch && next && (next.text !== current.heldTorch || !tasksOpen())) current = { ...current, heldTorch: null, heldNoticed: null };
  if (current.armed && current.heldTorch && !next && !tasksOpen()) {
    if (current.lastNext === current.heldTorch) return { verdict: null, state: { ...current, heldTorch: null, heldNoticed: null }, end: null };
    if (current.count >= cfg.max_chain) {
      return current.run || current.parked.length
        ? { verdict: null, state: stretchPaused(current), end: "cap", endState: { ...current, parked: [...current.parked, { text: current.heldTorch, ts: now }] } }
        : { verdict: null, state: stretchPaused(current), end: null, notice: capDroppedNotice(current.heldTorch, cfg.max_chain), noticeKind: "drop" };
    }
    if (!canTorch()) {
      return {
        verdict: { decision: "block", reason: waveCheckFailedReason(current.heldTorch) },
        state: { ...current, lastNext: current.heldTorch, heldTorch: null, heldNoticed: null, waveCheckFailed: true },
        end: null,
        blockedBy: "wave-check-failed",
      };
    }
    return {
      verdict: { decision: "block", reason: withPolicy(torchReason(current.heldTorch, policy)) },
      state: { ...current, count: current.count + 1, lastNext: current.heldTorch, handoff: true, heldTorch: null, heldNoticed: null, waveCheckFailed: false, pausedOn: null, ...delivery },
      end: null,
    };
  }
  if (current.armed && current.heldTorch && !next && !quiet && stopHookActive && !current.parked.length && openTaskIds()?.length) {
    return { verdict: null, state: current === state ? null : current, end: null };
  }
  if (!message) return quiet ? none : current.armed && stopHookActive && current.parked.length ? endedParked(current, [], now) : none;
  const idle = { verdict: null, state: current === state ? null : current, end: null };
  const asksCheck = asksToCheckAt(parsed.line, policy);
  const verifyFirstAllowed = !quiet && !stopHookActive && (current.armed || cfg.inline_requires_arm === false);
  if (verifyFirstAllowed && asksCheck) return { verdict: { decision: "block", reason: verifyFirstReason(policy) }, state: { ...current, verifyFirst: true }, end: null };
  if (!next) {
    const queued = findQueued(message) !== null;
    const tasksMeanOpen = () => idsMeanOpen(openTaskIds());
    if (quiet) {
      if (!current.armed || queued || tasksMeanOpen() || !stretchRan(current)) return none;
      return current.parked.length ? endedParked(current, [], now) : { verdict: null, state: stretchPaused(current), end: "finished" };
    }
    if (current.armed && queued && tasksMeanOpen()) {
      return stopHookActive ? idle : { ...idle, state: { ...current, heldTorch: null, heldNoticed: null } };
    }
    const end = current.armed && stretchRan(state) ? (current.parked.length ? "parked" : "finished") : null;
    return { verdict: null, state: end ? stretchPaused(humanTurn(current)) : humanTurn(current), end };
  }
  if (quiet && current.armed && current.parked.length) return endedParked(current, [...parsed.stepsAbove, next.text], now);
  const parks = needsUser(next.text, policy) || (current.verifyFirst === true && asksCheck);
  if (current.armed && parks && current.pausedOn === parkKey(next.text)) return idle;
  const wantsTorch = next.torch || tokensUnreadable || (tokens ?? 0) >= cfg.pause_cut_tokens;
  if (!current.armed && cfg.inline_requires_arm !== false && (parks || cfg.torch_requires_arm !== false || !wantsTorch)) return idle;
  const stepsAbove = parsed.stepsAbove;
  const repeated = sameNext(current.lastNext, next.text);
  if (parks && (repeated || current.parked.some((p) => parkKey(p.text) === parkKey(next.text)))) {
    return current.armed ? endedParked(current, stepsAbove, now) : idle;
  }
  const torchesWhatWasRunInline = next.torch && !current.handoff;
  if (repeated && current.waveCheckFailed) return idle;
  if (repeated && !torchesWhatWasRunInline) {
    if (!current.armed) return idle;
    return next.torch ? { verdict: null, state: stretchPaused(current), end: "unfired" } : endedParked(current, [...stepsAbove, next.text], now);
  }
  if (current.count >= cfg.max_chain) {
    if (!current.armed || (sameNext(current.heldTorch, next.text) && tasksOpen())) return idle;
    return { verdict: null, state: stretchPaused(current), end: "cap" };
  }
  if (stopHookActive && !quiet && ((parks && current.lastNext != null) || madeNoToolCalls())) {
    return current.armed
      ? { verdict: null, state: stretchPaused(current, parkKey(next.text)), end: "parked", endState: { ...current, lastNext: next.text, parked: [...current.parked, { text: next.text, ts: now }] } }
      : idle;
  }
  if (parks) {
    return {
      verdict: { decision: "block", reason: withPolicy(parkReason(next.text, policy)) },
      state: { ...current, count: current.count + 1, lastNext: next.text, parked: [...current.parked, { text: next.text, ts: now }], heldTorch: null, heldNoticed: null, waveCheckFailed: false, pausedOn: null, ...delivery },
      end: null,
    };
  }
  if (!current.armed && cfg.torch_requires_arm !== false && wantsTorch) return idle;
  if (wantsTorch && !canTorch()) return current.armed ? { ...idle, skip: "wave-check-failed" } : idle;
  const unreadableSizeAndTasks = tokensUnreadable && !next.torch && openTaskIds() === null;
  const tasksHold = wantsTorch && !unreadableSizeAndTasks && tasksOpen();
  if (tasksHold && (next.torch || current.armed)) {
    const noticed = current.heldNoticed === next.text;
    return {
      verdict: null,
      state: { ...current, heldTorch: next.text, heldNoticed: next.text },
      end: null,
      hold: true,
      ...(!noticed && { notice: heldNotice(next.text, openTaskIds()), noticeKind: "hold" }),
    };
  }
  const asTorch = wantsTorch && !tasksHold;
  return {
    verdict: { decision: "block", reason: withPolicy((asTorch ? torchReason : inlineReason)(next.text, policy)) },
    state: { ...current, count: current.count + 1, lastNext: next.text, handoff: current.handoff || asTorch, heldTorch: null, heldNoticed: null, waveCheckFailed: false, pausedOn: null, ...delivery },
    end: null,
  };
}

function contextSizeOf(input) {
  try { return { tokens: lastContextTokensOfFile(input.transcript_path), tokensUnreadable: false }; } catch { return { tokens: null, tokensUnreadable: true }; }
}

export function once(read) {
  let done = false;
  let value;
  return () => {
    if (!done) { value = read(); done = true; }
    return value;
  };
}

export function stopReads({ readIds, readPane }) {
  const ids = once(readIds);
  const pane = once(readPane);
  return {
    openTaskIds: ids,
    tasksOpen: () => idsMeanOpen(ids()),
    pane,
    canTorch: () => Boolean(pane()),
  };
}

// The held-torch notice lives beside the pane state, not in it: the detached notifier is the only writer, so it never races a Stop's state write.
// A record counts only for a hold that carried over from the previous Stop; any other hold gets a fresh notice and a fresh record.
const noticeFile = (statePathValue) => statePathValue.replace(/\.json$/, ".notice.json");

function readNotice(path) {
  try {
    const r = JSON.parse(readFileSync(path, "utf8"));
    return typeof r.text === "string" && typeof r.id === "string" ? { text: r.text, id: r.id, at: Number(r.at) || 0, noticed: r.noticed === true } : null;
  } catch { return null; }
}

function writeNotice(path, record) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(record));
  renameSync(tmp, path);
}

const noticeAlreadyHandled = (record, held, holdCarriedOver, now = Date.now()) =>
  Boolean(record && holdCarriedOver && record.text === held && (record.noticed || now - record.at < NOTICE_CLAIM_MS));

function readVerifyFirst(path) {
  try { return JSON.parse(readFileSync(path, "utf8")).verifyFirst === true; } catch { return false; }
}

function main() {
  let logContext = {};
  try {
    const input = JSON.parse(readFileSync(0, "utf8"));
    const env = process.env;
    const cwd = input.cwd || process.cwd();
    const cfg = autofireConfig(cwd);
    const path = statePath(env, input.session_id);
    const old = { ...readState(path), ...(readVerifyFirst(path) && { verifyFirst: true }) };
    const message = input.last_assistant_message;
    const next = findNext(message);
    logContext = { pane: paneKey(env), session: input.session_id ?? null };
    const reads = stopReads({ readIds: () => openTaskIds(input.transcript_path), readPane: () => findPane(env) });
    const result = decide({
      message, env, cfg,
      state: old,
      sessionId: input.session_id,
      stopHookActive: input.stop_hook_active === true,
      ...(next && !next.torch && contextSizeOf(input)),
      canTorch: reads.canTorch,
      tasksOpen: reads.tasksOpen,
      openTaskIds: reads.openTaskIds,
      madeNoToolCalls: once(() => noToolCallsSinceBlockOfFile(input.transcript_path)),
      pendingAuto: peekPendingAtStop({ env, cwd, transcriptPath: input.transcript_path })?.rec.auto === true,
      stopped: Boolean(old.armed && old.run && isStopped(old.run)),
    });
    const { verdict, state, end, endState, notice } = result;
    const written = state && { ...state, heldNoticed: null };
    if (written && !stateMatchesFile(path, written)) writeState(path, written);
    const held = (state ?? old).heldTorch;
    const noticePath = noticeFile(path);
    if (!held) rmSync(noticePath, { force: true });
    const noticeDue = Boolean(notice) && !noticeAlreadyHandled(readNotice(noticePath), held, stateAtStop(old, input.stop_hook_active === true).heldTorch === held);
    if (noticeDue && reads.pane()) {
      const id = randomUUID();
      if (held) writeNotice(noticePath, { text: held, id, at: Date.now(), noticed: false });
      const job = JSON.stringify({ pane: reads.pane(), notice, noticePath, id });
      try { spawn(process.execPath, [process.argv[1], "notify", job], { detached: true, stdio: "ignore", env }).on("error", () => {}).unref(); } catch {}
    }
    let endLine = null;
    if (end) { try { endLine = endArmedRun({ state: endState ?? old, held: endState?.heldTorch, reason: end, max: cfg.max_chain }); } catch (e) { logHookError(e, logContext); } }
    const outcome = stopOutcome({ result, endLine, noticeDue });
    if (outcome.decision && (old.armed || end || state?.armed)) {
      appendDecisionLog({ ...logContext, decision: outcome.decision, next: next?.text ?? null, armedBefore: Boolean(old.armed), armedAfter: Boolean((state ?? old).armed) });
    }
    const out = withStatusLine(verdict, outcome.line);
    if (out) console.log(JSON.stringify(out));
  } catch (e) { logHookError(e, logContext); }
}

async function notifyHeld({ pane, notice, noticePath, id }) {
  const notified = await notifyPane(pane, notice, { title: "torch", timeoutMs: PANE_TIMEOUT_MS });
  const recorded = readNotice(noticePath);
  if (recorded?.id === id) {
    if (notified) writeNotice(noticePath, { ...recorded, noticed: true });
    else rmSync(noticePath, { force: true });
  }
  if (notified) await badgePane(pane, { timeoutMs: PANE_TIMEOUT_MS });
}

if (invokedDirectly(import.meta.url)) {
  if (process.argv[2] === "notify") {
    try { notifyHeld(withPane(JSON.parse(process.argv[3]))).catch(() => {}); } catch {}
  } else main();
}
