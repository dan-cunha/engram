// A torch that crosses /clear by itself: `torch --pend` parks it here, keyed by the
// terminal pane, and the SessionStart handoff hook claims it once the cleared session starts.
import { writeFileSync, readFileSync, renameSync, rmSync, mkdirSync, realpathSync, readdirSync, statSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { randomBytes } from "node:crypto";
import { paneKey, pendingDir, pendingPath, peekPending, PENDING_MAX_AGE_MS, CLAIMED_SUFFIX } from "./pane-pending.mjs";

export { paneKey, pendingDir, pendingPath, peekPending, PENDING_MAX_AGE_MS };

const STRAY_MIN_AGE_MS = 60 * 1000;

const SIDECAR_SUFFIXES = [".noticed", ".noticing", ".fired", ".owed"];

const SWEPT_SUFFIXES = [...SIDECAR_SUFFIXES, CLAIMED_SUFFIX];

function canonical(p) {
  try { return realpathSync(p); } catch { return resolve(p); }
}

// Never throws. Stray tmp/claim files are spared while young: a live claim or write owns them.
export function sweepPending(now = Date.now()) {
  try {
    const dir = pendingDir();
    for (const name of readdirSync(dir)) {
      const file = join(dir, name);
      try {
        const ageOfMtime = now - statSync(file).mtimeMs;
        if (/\.(tmp|claim)-/.test(name)) {
          if (ageOfMtime > STRAY_MIN_AGE_MS) rmSync(file, { force: true });
        } else if (SWEPT_SUFFIXES.some((suffix) => name.endsWith(suffix))) {
          if (!(ageOfMtime < PENDING_MAX_AGE_MS)) rmSync(file, { force: true });
        } else if (name.endsWith(".json")) {
          let ts = null;
          try { ts = JSON.parse(readFileSync(file, "utf8")).ts; } catch {}
          const age = typeof ts === "number" ? now - ts : ageOfMtime;
          if (!(age < PENDING_MAX_AGE_MS)) rmSync(file, { force: true });
        }
      } catch {}
    }
  } catch {}
}

export function writePending(body, { env = process.env, cwd = process.cwd(), now = Date.now(), auto = false, recap = "" } = {}) {
  const key = paneKey(env);
  if (!key) return null;
  sweepPending(now);
  const path = pendingPath(key);
  mkdirSync(pendingDir(), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, JSON.stringify({ key, cwd: canonical(cwd), ts: now, body, ...(recap.trim() && { recap: recap.trim() }), ...(auto && { auto: true }) }));
  renameSync(tmp, path);
  return path;
}

function sameProject(parked, session) {
  const inside = (outer, inner) => { const rel = relative(outer, inner); return !rel.startsWith("..") && !isAbsolute(rel); };
  return inside(parked, session) || inside(session, parked);
}

function parkedForOtherProject(path, cwd) {
  let parked;
  try { parked = JSON.parse(readFileSync(path, "utf8"))?.cwd; } catch { return false; }
  return typeof parked === "string" && !sameProject(canonical(parked), canonical(cwd));
}

// Rename-then-read-then-delete: only the session whose rename succeeds ever sees the body and recap.
// A pane reused for another project leaves the waiting torch untouched for the project it was parked in.
export function claimPending({ env = process.env, now = Date.now(), cwd = process.cwd() } = {}) {
  const key = paneKey(env);
  if (!key) return null;
  sweepPending(now);
  const path = pendingPath(key);
  if (parkedForOtherProject(path, cwd)) return null;
  const claimed = `${path}.claim-${process.pid}-${randomBytes(4).toString("hex")}`;
  try { renameSync(path, claimed); } catch { return null; }
  let rec = null;
  try { rec = JSON.parse(readFileSync(claimed, "utf8")); } catch {}
  if (rec) writeSidecar(path, CLAIMED_SUFFIX, rec);
  rmSync(claimed, { force: true });
  if (rec) for (const suffix of SIDECAR_SUFFIXES) if (sidecarMatches(path, suffix, rec)) rmSync(sidecarPath(path, suffix), { force: true });
  if (!rec || typeof rec.body !== "string" || !rec.body.trim()) return null;
  if (!(now - rec.ts < PENDING_MAX_AGE_MS)) return null;
  return { body: rec.body, recap: typeof rec.recap === "string" ? rec.recap : "" };
}

export function markPendingFired(path, rec) {
  writeSidecar(path, ".fired", rec);
}

export function unmarkPendingFired(path, rec) {
  try { if (sidecarMatches(path, ".fired", rec)) rmSync(sidecarPath(path, ".fired"), { force: true }); } catch {}
}

export function pendingFired(path, rec) {
  return sidecarMatches(path, ".fired", rec);
}

// Sidecars keyed by the record's ts, never a rewrite of the pending file: a rewrite would resurrect a torch the handoff hook claimed in between.
const sidecarPath = (path, suffix) => `${path}${suffix}`;

function writeSidecar(path, suffix, rec) {
  const target = sidecarPath(path, suffix);
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, String(rec.ts));
  renameSync(tmp, target);
}

function sidecarMatches(path, suffix, rec) {
  try { return readFileSync(sidecarPath(path, suffix), "utf8") === String(rec.ts); } catch { return false; }
}

export function pendingNoticed(path, rec) {
  return sidecarMatches(path, ".noticed", rec);
}

export function markPendingNoticed(path, rec) {
  writeSidecar(path, ".noticed", rec);
}

export function claimPendingNotice(path, rec, { staleMs, now = Date.now() }) {
  const target = sidecarPath(path, ".noticing");
  for (let attempt = 0; attempt < 2; attempt++) {
    try { writeFileSync(target, String(rec.ts), { flag: "wx" }); return true; } catch (err) {
      if (err.code !== "EEXIST") return false;
    }
    if (sidecarMatches(path, ".noticing", rec)) {
      let age = Infinity;
      try { age = now - statSync(target).mtimeMs; } catch {}
      if (age < staleMs) return false;
    }
    rmSync(target, { force: true });
  }
  return false;
}

// Acts only while the pending record is still the one that was noticed: a late notifier must not touch a newer torch's sidecars.
export function settlePendingNotice(path, rec, delivered) {
  let current;
  try { current = JSON.parse(readFileSync(path, "utf8")); } catch { return; }
  if (current?.ts !== rec.ts) return;
  if (delivered) writeSidecar(path, ".noticed", rec);
  if (sidecarMatches(path, ".noticing", rec)) rmSync(sidecarPath(path, ".noticing"), { force: true });
}

// The skipped-notice owed mark: the auto /clear was skipped and its notice has not been delivered yet. The fire itself stays marked.
export function pendingNoticeOwed(path, rec) {
  return sidecarMatches(path, ".owed", rec);
}

export function markPendingNoticeOwed(path, rec) {
  if (pendingTs(path) === rec.ts) writeSidecar(path, ".owed", rec);
}

// Like settlePendingNotice, a late notifier must not touch a newer torch's sidecars.
export function settleOwedNotice(path, rec, delivered) {
  if (pendingTs(path) !== rec.ts) return;
  if (delivered && sidecarMatches(path, ".owed", rec)) rmSync(sidecarPath(path, ".owed"), { force: true });
  if (sidecarMatches(path, ".noticing", rec)) rmSync(sidecarPath(path, ".noticing"), { force: true });
}

function pendingTs(path) {
  try { return JSON.parse(readFileSync(path, "utf8"))?.ts; } catch { return undefined; }
}
