// Pane-keyed auto-torch state: arm, chain count, parked steps.
import { readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync, statSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { configDir } from "./paths.mjs";
import { paneKey, holdsWaitingTorch, PENDING_MAX_AGE_MS } from "./pane-pending.mjs";
import { isRunDir, recordGenSession } from "./run-layout.mjs";

export const FRESH_STATE = { count: 0, lastNext: null, handoff: false, armed: false, handoffPrompt: false, run: null, gen: 1, session: null, parked: [], notificationTurn: false, heldTorch: null, heldNoticed: null, waveCheckFailed: false, pended: null, policySession: null, paused: false, pausedOn: null };

// Files below version 2 predate the opt-in arm and read as unarmed, which wipes the arms the old default-on wrote.
const STATE_VERSION = 2;
const SESSION_FILE = "session-";

export const NESTED_MARKER = "ENGRAM_PANE_SESSION";

// The marker names the claude process whose Bash env holds it: CLAUDE_PID, which Claude Code sets to its own pid in every hook and Bash env and which survives /clear.
// A `claude -p` launched from that Bash inherits the marker but has a pid of its own, and must never touch its parent pane's state.
// Without CLAUDE_PID the session id stands in: the hook's own input id first, because a child can inherit its parent's CLAUDE_CODE_SESSION_ID.
export const sessionIdentity = (env, sessionId) => env.CLAUDE_PID || sessionId || env.CLAUDE_CODE_SESSION_ID;

export const isNestedSession = (env = process.env, sessionId) => Boolean(env[NESTED_MARKER]) && env[NESTED_MARKER] !== sessionIdentity(env, sessionId);

export const hasStateKey = (env, sessionId) => Boolean(paneKey(env) || sessionId);

export function statePath(env, sessionId) {
  const pane = isNestedSession(env, sessionId) ? null : paneKey(env);
  return pane ? statePathForKey(pane) : statePathForKey(`session=${sessionId}`, SESSION_FILE);
}

export function statePathForKey(key, prefix = "") {
  return join(configDir(), "engram-autofire", `${prefix}${createHash("sha256").update(key).digest("hex").slice(0, 16)}.json`);
}

const text = (v) => (typeof v === "string" && v ? v : null);

const pendedOf = (p) => (p && Number.isFinite(p.ts) && typeof p.run === "string" && Number.isInteger(p.gen) && p.gen > 0 ? { ts: p.ts, run: p.run, gen: p.gen } : null);

// Nothing is armed until a prompt says "auto torch" or a torch handoff claims the pane.
export function readState(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { ...FRESH_STATE, parked: [] };
  }
  try {
    const s = JSON.parse(raw);
    return {
      count: Number.isInteger(s.count) ? s.count : 0,
      lastNext: typeof s.lastNext === "string" ? s.lastNext : null,
      handoff: s.handoff === true,
      armed: s.version >= STATE_VERSION && s.armed === true,
      handoffPrompt: s.handoffPrompt === true,
      run: text(s.run),
      gen: Number.isInteger(s.gen) && s.gen > 0 ? s.gen : 1,
      session: text(s.session),
      notificationTurn: s.notificationTurn === true,
      heldTorch: text(s.heldTorch),
      heldNoticed: text(s.heldNoticed),
      waveCheckFailed: s.waveCheckFailed === true,
      pended: pendedOf(s.pended),
      policySession: text(s.policySession),
      paused: s.paused === true,
      pausedOn: text(s.pausedOn),
      parked: Array.isArray(s.parked) ? s.parked.filter((p) => p && typeof p.text === "string").map((p) => ({ text: p.text, ts: Number.isFinite(p.ts) ? p.ts : 0 })) : [],
    };
  } catch {
    return { ...FRESH_STATE, parked: [] };
  }
}

export function writeState(path, state) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...state, version: STATE_VERSION }));
  renameSync(tmp, path);
}

// Compares against the raw file, so a key outside the normalized shape, an older version or a corrupt file counts as a difference.
// A missing file matches a state equal to what reading it yields, so an ordinary prompt in an unarmed pane writes nothing.
export function stateMatchesFile(path, state) {
  let raw;
  try { raw = readFileSync(path, "utf8"); } catch { return isDeepStrictEqual(state, readState(path)); }
  try { return isDeepStrictEqual(JSON.parse(raw), { ...state, version: STATE_VERSION }); } catch { return false; }
}

export const STATE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

const NOTICE_SUFFIX = ".notice.json";
const TMP_FILE = /\.json\.\d+\.tmp$/;

const sameFile = (a, b) => a.mtimeMs === b.mtimeMs && a.ino === b.ino && a.size === b.size;

// A state file is only a candidate once it is idle and unarmed: an armed pane that goes unprompted keeps its file, and an unarmed one reads the same as no file.
// A session-keyed file is never reused once its session is gone, so it goes when idle even if armed.
// Its notice file goes with it and never on its own. Residual race: a write landing between the last stat and the rm is still lost.
export function pruneStaleState(keepPath, now = Date.now()) {
  const dir = dirname(keepPath);
  let names;
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    const path = join(dir, name);
    if (path === keepPath) continue;
    try {
      if (TMP_FILE.test(name)) {
        if (now - statSync(path).mtimeMs > STATE_RETENTION_MS) rmSync(path, { force: true });
        continue;
      }
      if (!name.endsWith(".json") || name.endsWith(NOTICE_SUFFIX)) continue;
      const seen = statSync(path);
      if (now - seen.mtimeMs <= STATE_RETENTION_MS || (readState(path).armed && !name.startsWith(SESSION_FILE)) || !sameFile(seen, statSync(path))) continue;
      rmSync(path);
      rmSync(join(dir, name.replace(/\.json$/, NOTICE_SUFFIX)), { force: true });
    } catch {}
  }
}

// The one place a handoff touches pane state on the new session's side: re-arm and mark the next prompt as the handoff `go`.
export function claimHandoff({ env, sessionId, cwd, rec, now = Date.now() }) {
  const path = statePath(env, sessionId);
  const state = readState(path);
  const gen = Number.isInteger(rec.gen) && rec.gen > 0 ? rec.gen : state.gen + 1;
  writeState(path, { ...state, armed: true, handoffPrompt: true, handoff: true, run: rec.run, gen, session: sessionId ?? null, parked: [], heldTorch: null, heldNoticed: null, pended: null });
  if (rec.run && isRunDir(rec.run)) recordGenSession(rec.run, gen, { session: sessionId, cwd, ts: now });
  return { gen };
}

// Arms only for the waiting torch the pend was recorded for: still parked, or claimed by session-handoff in either hook order.
// A newer plain pend replacing the file, or a claim by another session, leaves nothing to arm from.
export function claimPended({ env, sessionId, cwd, now = Date.now() }) {
  const { armed, pended } = readState(statePath(env, sessionId));
  if (!armed || !pended || !(now - pended.ts < PENDING_MAX_AGE_MS) || !holdsWaitingTorch(pended.ts, { env, cwd })) return null;
  return claimHandoff({ env, sessionId, cwd, rec: pended, now });
}
