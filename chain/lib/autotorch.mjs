// Armed auto-torch runs: the run dir a handoff writes into and the notice that closes it.
import { existsSync } from "node:fs";
import { notify } from "./terminal.mjs";
import { nextAction } from "./chain-torch.mjs";
import { configSection, deepFreeze } from "./paths.mjs";
import * as vocabulary from "./autofire-vocabulary.mjs";
import { IN_PANE_PARK_LISTS } from "./wait-list.mjs";
import { paneKey } from "./pane-pending.mjs";
import { statePath, readState, isNestedSession, writeState } from "./autotorch-state.mjs";
import { createAutotorchRunDir } from "./autotorch-layout.mjs";
import { isRunDir, writeRunJson, writeTorch, torchPath, recordGenSession, readGenSessions, appendParked, markRunEnded, isRunEnded } from "./run-layout.mjs";

export const AUTOFIRE_DEFAULTS = deepFreeze({
  enabled: true,
  max_chain: 10,
  pause_cut_tokens: 150000,
  torch_requires_arm: true,
  inline_requires_arm: true,
  user_name: vocabulary.DEFAULT_USER_NAME,
  user_subject_pronoun: "they",
  user_possessive_pronoun: "their",
  arm_phrases: vocabulary.DEFAULT_ARM_PHRASES,
  ...IN_PANE_PARK_LISTS,
});

export const autofireConfig = configSection({ key: "autofire", defaults: AUTOFIRE_DEFAULTS });

export const cleanText = (value, fallback) => typeof value === "string" && value.trim() ? value.trim() : fallback;

export function autofireSection(cwd) {
  const section = autofireConfig(cwd);
  return { ...section, user_name: cleanText(section.user_name, AUTOFIRE_DEFAULTS.user_name) };
}

const genRecordedFor = (run, gen, ts) => readGenSessions(run).some((g) => g.n === gen && g.ts === ts) && existsSync(torchPath(run, gen));

function createRun({ cwd, key, body, maxChain, now }) {
  const runDir = createAutotorchRunDir(cwd);
  const goal = nextAction(body)?.text ?? body.split("\n").find((l) => l.trim()) ?? "auto-torch";
  writeRunJson(runDir, { kind: "autotorch", paneKey: key, goal, cwd, started: new Date(now).toISOString(), max_chain: maxChain });
  return runDir;
}

// Called by the PostToolUse hook right after a pane pended an auto torch (`ts` is its record's ts): when the pane is armed, records this generation in the run (creating it on the first handoff)
// and leaves `pended` in pane state for the next /clear's session to arm from. A generation already recorded for this ts is left alone.
export function pendHandoff({ body, ts, env = process.env, sessionId, cwd = process.cwd(), now = Date.now() }) {
  const key = paneKey(env);
  if (!key || isNestedSession(env, sessionId)) return null;
  const path = statePath(env, sessionId);
  const state = readState(path);
  if (!state.armed) return null;
  if (state.run && isRunDir(state.run) && genRecordedFor(state.run, state.gen, ts)) return null;
  const maxChain = autofireConfig(cwd).max_chain;
  const run = state.run && isRunDir(state.run) ? state.run : createRun({ cwd, key, body, maxChain, now });
  writeTorch(run, state.gen, body.trim());
  recordGenSession(run, state.gen, { session: sessionId || state.session, cwd, ts });
  appendParked(run, state.gen, state.parked);
  const pended = { ts, run, gen: state.gen + 1 };
  writeState(path, { ...state, run, parked: [], pended });
  return pended;
}

const REASONS = {
  cap: (s, max) => `max_chain (${max}) reached`,
  stop: () => "stopped from the dashboard",
  parked: (s) => `waiting on you: ${(s.parked[0]?.text ?? "").replace(/^[\s*]*Next[^:]*:\**\s*/, "").slice(0, 100)}`,
};

const SILENT_ENDS = new Set(["finished", "unfired"]);

export function endMessage(state, reason, max, held = null) {
  const heldNote = held ? `; held: "${held}"` : "";
  const verb = reason === "stop" ? "off" : "paused";
  return `auto-torch ${verb} after ${state.gen} generation${state.gen === 1 ? "" : "s"}: ${REASONS[reason](state, max)}${heldNote}`;
}

// `state` is the pane state as it stood when the run ended. One notice per run: a run dir already marked ended stays silent, and so does a run that merely finished or whose torch did not fire. Returns the notice sent, or null when none was.
export function endArmedRun({ state, reason, max, held = null, now = Date.now(), notifier = notify }) {
  const hasRun = state.run && isRunDir(state.run);
  if (hasRun) {
    if (isRunEnded(state.run)) return null;
    const cutIndex = held && reason === "cap" ? state.parked.findLastIndex((e) => e.text === held) : -1;
    appendParked(state.run, state.gen, state.parked.map((e, i) => (i === cutIndex ? { ...e, cutByCap: true } : e)));
    if (!markRunEnded(state.run, { reason, gens: state.gen, ts: now })) return null;
  }
  if (SILENT_ENDS.has(reason)) return null;
  const message = endMessage(state, reason, max, hasRun ? null : held);
  notifier(message);
  return message;
}

export function endRunSilently(state, reason, now = Date.now()) {
  if (state.run && isRunDir(state.run) && !isRunEnded(state.run)) {
    appendParked(state.run, state.gen, state.parked);
    markRunEnded(state.run, { reason, gens: state.gen, ts: now });
  }
}
