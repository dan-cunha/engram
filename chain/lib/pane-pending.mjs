// Read-only look at the waiting torch `torch --pend` parks for a terminal pane (folder and file naming are in torch/SPEC.md).
// Auto-torch code reads it here and never claims or rewrites it: the claim belongs to the SessionStart handoff hook.
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { createHash } from "node:crypto";
import { configDir } from "./paths.mjs";

export const PENDING_MAX_AGE_MS = 60 * 60 * 1000;

export const CLAIMED_SUFFIX = ".claimed";

// Innermost multiplexer first: a tmux pane inside Wave is the pane that gets cleared.
export function paneKey(env = process.env) {
  for (const name of ["TMUX_PANE", "WAVETERM_BLOCKID", "TERM_SESSION_ID", "ITERM_SESSION_ID"]) {
    if (env[name]) return `${name}=${env[name]}`;
  }
  return null;
}

export function pendingDir() {
  return join(configDir(), "engram-torch-pending");
}

export function pendingPath(key) {
  return join(pendingDir(), `${createHash("sha256").update(key).digest("hex").slice(0, 16)}.json`);
}

export function peekPending({ env = process.env, now = Date.now() } = {}) {
  const key = paneKey(env);
  if (!key) return null;
  const path = pendingPath(key);
  let rec;
  try { rec = JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
  if (!rec || !(now - rec.ts < PENDING_MAX_AGE_MS)) return null;
  return { path, rec };
}

const tsInFile = (file) => {
  try { return JSON.parse(readFileSync(file, "utf8"))?.ts; } catch { return undefined; }
};

// True while the waiting torch with this ts is still parked, mid-claim, or was claimed by a session start that already finished:
// the claim leaves a `.claimed` mark carrying the ts, so the answer does not depend on which SessionStart hook ran first.
export function holdsWaitingTorch(ts, { env = process.env } = {}) {
  const key = paneKey(env);
  if (!key) return false;
  const path = pendingPath(key);
  if (tsInFile(path) === ts) return true;
  try { if (readFileSync(`${path}${CLAIMED_SUFFIX}`, "utf8") === String(ts)) return true; } catch {}
  try {
    const midClaim = `${basename(path)}.claim-`;
    return readdirSync(dirname(path)).some((name) => name.startsWith(midClaim) && tsInFile(join(dirname(path), name)) === ts);
  } catch { return false; }
}
