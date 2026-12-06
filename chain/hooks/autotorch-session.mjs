#!/usr/bin/env node
// SessionStart hook for auto-torch: re-arms the pane on /clear from the `pended` mark the Stop hook left in pane state, disarms on every other new session,
// and marks the session's Bash env as nested. It never reads the waiting-torch file, so it does not depend on whether session-handoff.mjs claimed it first.
// Never throws into the session: any failure exits 0 silently.
import { appendFileSync, readFileSync } from "node:fs";
import { paneKey } from "../lib/pane-pending.mjs";
import { claimPended, statePath, readState, writeState, isNestedSession, sessionIdentity, NESTED_MARKER } from "../lib/autotorch-state.mjs";
import { endRunSilently, autofireConfig, cleanText } from "../lib/autotorch.mjs";
import { autofireDisabled } from "./next-autofire.mjs";
import { armedContext, DEFAULT_USER_NAME } from "../lib/autofire-vocabulary.mjs";

function armFromPane({ source, env, sessionId, cwd, maxChain }) {
  if (source !== "clear") return null;
  try {
    const claimed = claimPended({ env, sessionId, cwd });
    return claimed && `auto-torch armed (gen ${claimed.gen}/${maxChain})`;
  } catch {
    return null;
  }
}

// Claude Code applies CLAUDE_ENV_FILE to the session's Bash env, so a `claude -p` it spawns inherits the marker while a session the user starts from the pane's shell does not.
// An unknown identity still writes a marker, one that equals no real identity, so a child claude reads as nested.
function markSession({ env, sessionId }) {
  if (!env.CLAUDE_ENV_FILE || isNestedSession(env, sessionId)) return;
  const line = `export ${NESTED_MARKER}=${sessionIdentity(env, sessionId) || "unknown"}`;
  let existing = "";
  try { existing = readFileSync(env.CLAUDE_ENV_FILE, "utf8"); } catch {}
  const lastMarker = existing.split("\n").findLast((l) => l.startsWith(`export ${NESTED_MARKER}=`));
  if (lastMarker !== line) appendFileSync(env.CLAUDE_ENV_FILE, `${line}\n`);
}

const paneStateIgnored = ({ env, sessionId, cfg }) => env.ENGRAM_CHAIN_RUN || isNestedSession(env, sessionId) || !paneKey(env) || autofireDisabled(env, cfg);

function armedPaneOnCompact({ env, source, sessionId, cfg }) {
  if (source !== "compact" || paneStateIgnored({ env, sessionId, cfg })) return false;
  return readState(statePath(env, sessionId)).armed === true;
}

const armedHookOutput = (cfg) => ({ hookEventName: "SessionStart", additionalContext: armedContext(cleanText(cfg.user_name, DEFAULT_USER_NAME)) });

function disarmFreshSession({ env, source, sessionId, cfg }) {
  if (paneStateIgnored({ env, sessionId, cfg })) return;
  const path = statePath(env, sessionId);
  const state = readState(path);
  if (source === "resume" && state.session === sessionId) return;
  writeState(path, { ...state, armed: false, handoff: false, handoffPrompt: false, run: null, gen: 1, parked: [], heldTorch: null, heldNoticed: null, waveCheckFailed: false, pended: null, session: sessionId ?? state.session });
  endRunSilently(state, "finished");
}

function sessionStartOutput({ source, cwd, sessionId, env = process.env }) {
  const cfg = autofireConfig(cwd);
  const armedNote = armFromPane({ source, env, sessionId, cwd, maxChain: cfg.max_chain });
  if (!armedNote && ["startup", "resume", "clear"].includes(source)) {
    try { disarmFreshSession({ env, source, sessionId, cfg }); } catch {}
  }
  try { markSession({ env, sessionId }); } catch {}
  if (armedNote) return { systemMessage: armedNote, hookSpecificOutput: armedHookOutput(cfg) };
  try {
    if (armedPaneOnCompact({ env, source, sessionId, cfg })) return { hookSpecificOutput: armedHookOutput(cfg) };
  } catch {}
  return null;
}

function readEvent() {
  let stdin = "";
  try { stdin = readFileSync(0, "utf8"); } catch {}
  try { return JSON.parse(stdin || "{}"); } catch { return {}; }
}

function main() {
  const ev = readEvent();
  if ((ev.hook_event_name || "SessionStart") !== "SessionStart") return;
  const output = sessionStartOutput({ source: ev.source, cwd: ev.cwd || process.cwd(), sessionId: ev.session_id });
  if (output) process.stdout.write(JSON.stringify(output));
}

try { main(); } catch { process.exit(0); }
