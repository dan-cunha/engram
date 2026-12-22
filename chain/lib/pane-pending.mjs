// Read-only look at the waiting torch `torch --pend` parks for a terminal pane (folder and file naming are in torch/SPEC.md).
// Auto-torch code reads it here and never claims or rewrites it: the claim belongs to the SessionStart handoff hook.
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, dirname, basename, resolve, relative, isAbsolute } from "node:path";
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

export function canonicalPath(p) {
  try { return realpathSync(p); } catch { return resolve(p); }
}

// The one rule for "this session may take this waiting torch": same folder, or one inside the other. A record with no stored cwd belongs to any session in the pane.
export function recordInProject(rec, cwd) {
  if (typeof rec?.cwd !== "string" || typeof cwd !== "string") return true;
  const inside = (outer, inner) => { const rel = relative(outer, inner); return !rel.startsWith("..") && !isAbsolute(rel); };
  const parked = canonicalPath(rec.cwd);
  const session = canonicalPath(cwd);
  return inside(parked, session) || inside(session, parked);
}

export function peekPending({ env = process.env, now = Date.now(), cwd } = {}) {
  const key = paneKey(env);
  if (!key) return null;
  const path = pendingPath(key);
  let rec;
  try { rec = JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
  if (!rec || !(now - rec.ts < PENDING_MAX_AGE_MS) || !recordInProject(rec, cwd)) return null;
  return { path, rec };
}

export function firstCwd(path) {
  try {
    for (const line of readFileSync(path, "utf8").split("\n", 200)) {
      if (!line.trim()) continue;
      try { const d = JSON.parse(line); if (d.cwd) return d.cwd; } catch {}
    }
  } catch {}
  return null;
}

// A Stop hook's cwd follows the shell's `cd`; the record holds the folder the session started in.
export function peekPendingAtStop({ env, cwd, transcriptPath }) {
  const found = peekPending({ env });
  return found && recordInProject(found.rec, firstCwd(transcriptPath) || cwd) ? found : null;
}

const recordAt = (file) => {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return undefined; }
};

const tsInFile = (file) => recordAt(file)?.ts;

// True while the waiting torch with this ts is still parked, mid-claim, or was claimed by a session start that already finished:
// the claim leaves a `.claimed` mark carrying the ts, so the answer does not depend on which SessionStart hook ran first.
// A file still parked counts only for a session in its project: any other session's claim is refused, so it never takes the torch.
export function holdsWaitingTorch(ts, { env = process.env, cwd } = {}) {
  const key = paneKey(env);
  if (!key) return false;
  const path = pendingPath(key);
  const parked = recordAt(path);
  if (parked?.ts === ts) return recordInProject(parked, cwd);
  try { if (readFileSync(`${path}${CLAIMED_SUFFIX}`, "utf8") === String(ts)) return true; } catch {}
  try {
    const midClaim = `${basename(path)}.claim-`;
    return readdirSync(dirname(path)).some((name) => name.startsWith(midClaim) && tsInFile(join(dirname(path), name)) === ts);
  } catch { return false; }
}
