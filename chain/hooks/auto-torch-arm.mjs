#!/usr/bin/env node
// UserPromptSubmit hook: Next auto-fire is off until a prompt commands "auto torch" (or "auto next") on its own first or last line, or a prompt states a standing go ("continue until you need me") anywhere outside a question, negation, quote or code; it stays armed until a prompt says "auto torch off" or the stretch ends.
// A background task's <task-notification> block is not human: a submission of nothing else changes only the turn's origin.
// Every other human prompt, including the `go` typed after a handoff's /clear, keeps the arm. Any failure leaves the prompt alone.
import { readFileSync } from "node:fs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { PENDING_MAX_AGE_MS } from "../lib/pane-pending.mjs";
import { statePath, readState, writeState, pruneStaleState, stateMatchesFile, isNestedSession, hasStateKey } from "../lib/autotorch-state.mjs";
import { endRunSilently, autofireConfig } from "../lib/autotorch.mjs";
import { autofireDisabled } from "./next-autofire.mjs";
import { policyOf, armPatterns } from "./autofire-patterns.mjs";
import { armedContext } from "../lib/autofire-vocabulary.mjs";

const ARMED_MESSAGE = "auto-torch armed";
const GO = /^\s*go\s*$/i;
const TASK_NOTIFICATION = /<task-notification>[\s\S]*?<\/task-notification>/g;

// Returns { state, message, ended }: state is the new pane state; ended is the state of a run this prompt closed.
// state.notificationTurn records whether this prompt was a bare task notification, for the Stop hook.
export function decideArm({ prompt, sessionId, state: recorded, cfg, now = Date.now() }) {
  const state = recorded.pended && !(now - recorded.pended.ts < PENDING_MAX_AGE_MS) ? { ...recorded, pended: null } : recorded;
  const raw = String(prompt ?? "");
  const text = raw.replace(TASK_NOTIFICATION, "");
  const notificationTurn = text !== raw && !text.trim();
  const decision = notificationTurn ? { state: null, message: null, ended: null } : decideHuman({ text, sessionId, state, patterns: armPatterns(policyOf(cfg)) });
  return { ...decision, state: { ...(decision.state ?? state), notificationTurn } };
}

function decideHuman({ text, sessionId, state, patterns: { arm, off } }) {
  if (state.handoffPrompt && GO.test(text)) return { state: { ...state, handoffPrompt: false, session: sessionId ?? state.session }, message: null, ended: null };
  const settled = { ...state, handoff: false, handoffPrompt: false, heldTorch: null, heldNoticed: null, session: sessionId ?? state.session };
  if (off.test(text)) {
    if (!state.armed) return { state: state.handoffPrompt ? settled : null, message: null, ended: null };
    return { state: { ...settled, armed: false, run: null, gen: 1, parked: [], pended: null }, message: "auto-torch off", ended: state };
  }
  if (state.pended) return { state: null, message: null, ended: null };
  if (arm.test(text)) {
    const fresh = state.armed ? settled : { ...settled, armed: true, count: 0, lastNext: null, handoff: false, run: null, gen: 1, parked: [] };
    return { state: { ...fresh, policySession: sessionId ?? null }, message: ARMED_MESSAGE, ended: null };
  }
  if (!state.armed) return { state: state.handoffPrompt || state.handoff ? settled : null, message: null, ended: null };
  return { state: settled, message: null, ended: null };
}

function main() {
  try {
    const input = JSON.parse(readFileSync(0, "utf8"));
    const env = process.env;
    if (env.ENGRAM_CHAIN_RUN || isNestedSession(env, input.session_id) || !hasStateKey(env, input.session_id)) return;
    const cfg = autofireConfig(input.cwd || process.cwd());
    if (autofireDisabled(env, cfg)) return;
    const path = statePath(env, input.session_id);
    const recorded = readState(path);
    const { state, message, ended } = decideArm({
      prompt: input.prompt,
      sessionId: input.session_id,
      state: recorded,
      cfg,
    });
    if (state && !stateMatchesFile(path, state)) {
      writeState(path, state);
      pruneStaleState(path);
    }
    if (ended) { try { endRunSilently(ended, "disarmed"); } catch {} }
    if (message) console.log(JSON.stringify({ systemMessage: message, ...(message === ARMED_MESSAGE && { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: armedContext(policyOf(cfg)) } }) }));
  } catch {}
}

if (invokedDirectly(import.meta.url)) main();
