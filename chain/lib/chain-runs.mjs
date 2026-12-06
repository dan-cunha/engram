import { existsSync, readdirSync, openSync, closeSync, statSync, readSync } from "node:fs";
import { join, basename, dirname } from "node:path";
import { execCwd } from "./run-cwd.mjs";
import {
  repoSlug, isRunDir, isCleared, isAutotorch, driverLogPath, driverPidPath, isStopped, isDone, isClosed, readClosed, presentMarkers,
  readEnded, isRunEnded, readGenSessions, readParked, torchPath, logPath, nextRepeatedPath, torchIndexes, logIndexes,
} from "./run-layout.mjs";
import { allRepoSlugs, allRepoRunsDirs } from "./app-run-roots.mjs";
import { statePathForKey, readState } from "./autotorch-state.mjs";
import { processAlive, readRun, cutThreshold, withCutMemo, prefetchPreparedCuts, chainConfig, readChildPid, readDriverPid, ChainError, generationName } from "./chain-core.mjs";
import { readDriverEvents, transcriptPath, dashboardMessages, attemptsOf, costSoFar, logState, summarizeAttempt } from "./chain-log.mjs";
import { readTorch, blockedState, closedReason, newestTorch, nextAction, isOpenBlock } from "./chain-torch.mjs";

// ---- read model ------------------------------------------------------------
// Shared by `chain status` and the dashboard; every helper tolerates missing or half-written files.

export function runSettings(run) {
  return { ...chainConfig(run.cwd), ...run.budgets };
}

export const DEFAULT_MAX_GENS = 10;
export const positiveInteger = (v) => (Number.isInteger(v) && v > 0 ? v : null);
export const positiveNumber = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

export function runLimits(runDir, run = readRun(runDir)) {
  const settings = runSettings(run);
  const recordedMaxGens = positiveInteger(settings.max_gens);
  return {
    recordedMaxGens,
    maxGens: recordedMaxGens ?? (newestTorch(runDir)?.n ?? 0) + DEFAULT_MAX_GENS,
    maxCost: positiveNumber(settings.max_cost_usd),
  };
}

const isAlive = (pid) => Boolean(pid && processAlive(pid));

export function generationState(runDir, n, { latest, childAlive, driverLines = readDriverEvents(runDir) }) {
  if (isAutotorch(runDir)) return autotorchGenState(runDir, n, { latest, live: childAlive });
  if (n === 0 && !existsSync(logPath(runDir, 0))) return "opener";
  const isLatest = n === latest;
  if (isLatest && childAlive) return "running";
  const body = readTorch(runDir, n);
  if (body !== null) {
    const blocked = blockedState(body);
    if (n === newestTorch(runDir)?.n && (closedReason(body) !== null || isClosed(runDir))) return "closed";
    if (blocked?.answered) return "answered";
    if (blocked && n === newestTorch(runDir)?.n) return "blocked";
    if (existsSync(nextRepeatedPath(runDir, n))) return "stopped";
    return "handed-off";
  }
  if (isLatest && isDone(runDir)) return "done";
  const outcomes = [
    [(e) => e.kind === "check-failed", "check-failed"],
    [(e) => e.kind === "generation-ended" && e.how === "timeout", "timed-out"],
    [(e) => e.kind === "generation-ended" && e.found === "stopped", "stopped"],
    [(e) => e.kind === "generation-ended" && e.how === "launch-error", "launch-error"],
    [(e) => e.kind === "gave-up", "gave-up"],
  ];
  for (const event of driverLines.filter((l) => l.gen === n).reverse()) {
    const hit = outcomes.find(([matches]) => matches(event));
    if (hit) return hit[1];
  }
  return "ended";
}

function latestLogIndex(runDir) {
  return logIndexes(runDir).at(-1) ?? null;
}

function torchSummary(runDir, n) {
  const body = readTorch(runDir, n);
  if (body === null) return null;
  const blocked = blockedState(body);
  return { body, next: nextAction(body)?.text ?? null, blocked: Boolean(blocked), answered: Boolean(blocked?.answered) };
}

const spanMs = (a) => {
  const ms = Date.parse(a.endedAt) - Date.parse(a.startedAt);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
};

// ---- auto-torch runs: generations are in-pane sessions the handoff hooks recorded ---------------

// Pane state is read once per scope: a run list reads every live auto-torch pane up front instead of one per run.
// A pane whose state cannot be read counts as one with no armed run, which is how an unreadable state file always read.
const UNKNOWN_PANE = { armed: false, run: null, gen: 1, parked: [] };

let paneScope = null;

function fetchPaneStates(keys) {
  return new Map(keys.map((key) => {
    try { return [key, readState(statePathForKey(key))]; } catch { return [key, UNKNOWN_PANE]; }
  }));
}

function withPaneStates(keys, fn) {
  if (paneScope) return fn();
  paneScope = keys.length ? fetchPaneStates(keys) : new Map();
  try { return fn(); } finally { paneScope = null; }
}

function paneState(key) {
  if (!paneScope) return fetchPaneStates([key]).get(key);
  if (!paneScope.has(key)) paneScope.set(key, fetchPaneStates([key]).get(key));
  return paneScope.get(key);
}

const paneKeysOf = (runDir, run) => (run.kind === "autotorch" && run.paneKey && !isRunEnded(runDir) ? [run.paneKey] : []);

const scoped = (keys, fn) => withCutMemo(() => withPaneStates([...new Set(keys)], fn));

// One scope for everything a poll reads about these runs: their pane states up front, each cwd's cut fallback once.
export function withRunScope(runDirs, fn) {
  return scoped(runDirs.flatMap((runDir) => { try { return paneKeysOf(runDir, readRun(runDir)); } catch { return []; } }), fn);
}

// withRunScope for a server request: each cwd's prepared cut is fetched first, without blocking, so a hung child stalls only this request.
export async function withRunScopeAsync(runDirs, fn) {
  const runs = runDirs.flatMap((runDir) => { try { return [{ runDir, run: readRun(runDir) }]; } catch { return []; } });
  const keys = [...new Set(runs.flatMap(({ runDir, run }) => paneKeysOf(runDir, run)))];
  const cuts = await prefetchPreparedCuts(runs.map(({ run }) => run.cwd));
  return withCutMemo(() => withPaneStates(keys, fn), cuts);
}

export function runDirsIn(value, found = []) {
  if (Array.isArray(value)) value.forEach((v) => runDirsIn(v, found));
  else if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      if (key === "run_dir" && typeof v === "string") found.push(v);
      else runDirsIn(v, found);
    }
  }
  return found;
}

const AUTOTORCH_ACTIVE_MS = 30 * 60 * 1000;

function autotorchLatest(runDir) {
  return Math.max(0, ...torchIndexes(runDir), ...readGenSessions(runDir).map((r) => r.n)) || null;
}

function sessionActivityMs(run, rec) {
  let at = rec.ts ?? 0;
  if (rec.session) {
    try { at = Math.max(at, statSync(transcriptPath(rec.cwd ?? run.cwd, rec.session)).mtimeMs); } catch {}
  }
  return at;
}

// Live while the pane is still armed on this run and its newest session has written recently.
export function autotorchLive(runDir, run = readRun(runDir), now = Date.now()) {
  if (isRunEnded(runDir) || isStopped(runDir)) return false;
  if (!run.paneKey) return false;
  const state = paneState(run.paneKey);
  if (!state.armed || state.run !== runDir) return false;
  const last = readGenSessions(runDir).at(-1);
  return Boolean(last) && now - sessionActivityMs(run, last) < AUTOTORCH_ACTIVE_MS;
}

function autotorchRunState(runDir) {
  const ended = readEnded(runDir);
  if (ended) return ended.reason === "stop" ? "stopped" : "ended";
  if (isStopped(runDir)) return "stopped";
  return autotorchLive(runDir) ? "live" : "ended";
}

function autotorchGenState(runDir, n, { latest, live }) {
  if (n === latest && live) return "running";
  if (existsSync(torchPath(runDir, n))) return "handed-off";
  if (n === latest && readEnded(runDir)?.reason === "stop") return "stopped";
  return "ended";
}

// Steps parked in the generation still running live only in pane state until the handoff or the end writes them out.
function autotorchParked(runDir, run) {
  const written = readParked(runDir);
  if (!run.paneKey || isRunEnded(runDir)) return written;
  const state = paneState(run.paneKey);
  const open = state.armed && state.run === runDir ? state.parked.map((p) => ({ gen: state.gen, text: p.text, ts: p.ts })) : [];
  return [...written, ...open];
}

function autotorchSummary(runDir, run) {
  const state = autotorchRunState(runDir);
  const ended = readEnded(runDir);
  const parked = autotorchParked(runDir, run);
  const latestGen = autotorchLatest(runDir);
  return {
    slug: basename(dirname(runDir)),
    run: basename(runDir),
    dir: runDir,
    kind: "autotorch",
    goal: run.goal,
    name: null,
    heading: null,
    check: null,
    cwd: run.cwd,
    worktree: null,
    started: run.started,
    active: lastActive(runDir),
    state,
    result: null,
    generations: latestGen ?? 0,
    latestGen,
    cost: 0,
    marks: presentMarkers(runDir),
    driverPid: null,
    driverAlive: false,
    childPid: null,
    childAlive: state === "live",
    cut: cutThreshold(run.cwd),
    model: null,
    effort: null,
    paneKey: run.paneKey ?? null,
    maxChain: run.max_chain ?? null,
    parked,
    ended,
    waiting: (ended?.reason === "parked" || ended?.reason === "cap") && parked.some((p) => !p.cutByCap),
  };
}

function autotorchGenerations(runDir, run) {
  const sessions = readGenSessions(runDir);
  const torches = torchIndexes(runDir);
  const latest = autotorchLatest(runDir);
  const live = autotorchRunState(runDir) === "live";
  const parked = autotorchParked(runDir, run);
  const summaries = [];
  for (let n = 1; n <= (latest ?? 0); n++) {
    const rec = sessions.find((r) => r.n === n) ?? null;
    summaries.push({
      n,
      state: autotorchGenState(runDir, n, { latest, live }),
      attempts: [],
      sessionId: rec?.session ?? null,
      startedAt: rec?.ts ? new Date(rec.ts).toISOString() : null,
      durationMs: 0,
      cost: 0,
      contextTokens: null,
      from: torches.findLast((i) => i < n) ?? null,
      torch: torchSummary(runDir, n),
      driverLines: [],
      messages: rec?.session ? dashboardMessages(rec.cwd ?? run.cwd, [rec.session]) : [],
      parked: parked.filter((p) => p.gen === n),
    });
  }
  return summaries;
}

// The file a generation's feed reads: the run's own log, or the in-pane session transcript for an auto-torch run.
export function generationLogFile(runDir, n) {
  if (!isAutotorch(runDir)) return logPath(runDir, n);
  const rec = readGenSessions(runDir).find((r) => r.n === n);
  return rec?.session ? transcriptPath(rec.cwd ?? readRun(runDir).cwd, rec.session) : logPath(runDir, n);
}

export function generationSummaries(runDir) {
  if (isAutotorch(runDir)) {
    const run = readRun(runDir);
    return scoped(paneKeysOf(runDir, run), () => autotorchGenerations(runDir, run));
  }
  const driverLines = readDriverEvents(runDir);
  const torches = torchIndexes(runDir);
  const seen = [...torches, ...logIndexes(runDir), ...driverLines.map((l) => l.gen).filter((g) => g !== null)];
  const latest = latestLogIndex(runDir);
  const childPid = readChildPid(runDir);
  const childAlive = isAlive(childPid);
  const cwd = execCwd(readRun(runDir));
  const summaries = [];
  for (let n = 0; n <= Math.max(-1, ...seen); n++) {
    const launches = launchSettings(driverLines, n);
    const attempts = attemptsOf(runDir, n).map((a, i) => ({ ...a, launch: launches[i] ?? null }));
    summaries.push({
      n,
      state: generationState(runDir, n, { latest, childAlive, driverLines }),
      attempts,
      sessionId: attempts.at(-1)?.sessionId ?? null,
      durationMs: attempts.reduce((sum, a) => sum + spanMs(a), 0),
      cost: attempts.reduce((sum, a) => sum + (a.cost ?? 0), 0),
      contextTokens: attempts.at(-1)?.contextTokens ?? null,
      from: torches.findLast((i) => i < n) ?? null,
      torch: torchSummary(runDir, n),
      driverLines: driverLines.filter((l) => l.gen === n).map(({ ts, kind, text, display }) => ({ ts, kind, text, display })),
      messages: dashboardMessages(cwd, attempts.map((a) => a.sessionId)),
    });
  }
  return summaries;
}

// The model and effort the driver passed to each attempt of generation n, read from its launch events.
function launchSettings(driverLines, n) {
  const out = [];
  for (const e of driverLines) {
    if (e.kind === "launch" && e.gen === n && e.model != null) out[e.attempt - 1] = { model: e.model, effort: e.effort ?? null };
  }
  return out;
}

const LAUNCH_GRACE_MS = 60_000;

function launching(runDir) {
  if ([driverPidPath, driverLogPath].some((path) => existsSync(path(runDir))) || logIndexes(runDir).length) return false;
  if (readDriverEvents(runDir).some((e) => e.kind === "refused")) return false;
  let started;
  try { started = Date.parse(readRun(runDir).started); } catch { return false; }
  return Date.now() - started < LAUNCH_GRACE_MS;
}

export function runState(runDir) {
  if (isAutotorch(runDir)) return scoped(paneKeysOf(runDir, readRun(runDir)), () => autotorchRunState(runDir));
  if (isAlive(readDriverPid(runDir))) return "live";
  if (isClosed(runDir)) return "closed";
  if (isDone(runDir)) return "done";
  if (isStopped(runDir)) return "stopped";
  const newest = newestTorch(runDir);
  if (newest && isOpenBlock(newest.body)) return "blocked";
  if (newest && existsSync(nextRepeatedPath(runDir, newest.n))) return "stopped";
  return launching(runDir) ? "live" : "dead";
}

function openerHeading(runDir) {
  const opener = readTorch(runDir, 0);
  return opener?.match(/^# (?:Torch:\s*)?(.+)$/m)?.[1].trim() ?? null;
}

function lastActive(runDir) {
  const times = readdirSync(runDir).map((f) => { try { return statSync(join(runDir, f)).mtimeMs; } catch { return 0; } });
  return new Date(Math.max(0, ...times)).toISOString();
}

const resultCache = new Map();
const RESULT_TAIL = 65536;

// First line of the last generation's final result; done logs never change, so each is read once.
export function finalResult(runDir) {
  const n = latestLogIndex(runDir);
  if (n == null) return null;
  const p = logPath(runDir, n);
  let st;
  try { st = statSync(p); } catch { return null; }
  const hit = resultCache.get(p);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.text;
  const len = Math.min(st.size, RESULT_TAIL);
  const buf = Buffer.alloc(len);
  const fd = openSync(p, "r");
  try { readSync(fd, buf, 0, len, st.size - len); } finally { closeSync(fd); }
  let text = null;
  for (const line of buf.toString("utf8").split("\n").reverse()) {
    if (!line.includes('"result"')) continue;
    try {
      const e = JSON.parse(line);
      if (e.type === "result" && typeof e.result === "string") { text = e.result.trim().split("\n")[0].slice(0, 400) || null; break; }
    } catch { /* a cut first line */ }
  }
  resultCache.set(p, { mtimeMs: st.mtimeMs, size: st.size, text });
  return text;
}

export function runSummary(runDir) {
  const run = readRun(runDir);
  if (run.kind === "autotorch") return scoped(paneKeysOf(runDir, run), () => autotorchSummary(runDir, run));
  const state = runState(runDir);
  const driverPid = readDriverPid(runDir);
  const childPid = readChildPid(runDir);
  const settings = runSettings(run);
  return {
    slug: basename(dirname(runDir)),
    run: basename(runDir),
    dir: runDir,
    goal: run.goal,
    name: run.name ?? null,
    heading: openerHeading(runDir),
    check: run.check,
    cwd: run.cwd,
    worktree: run.worktree ?? null,
    started: run.started,
    active: lastActive(runDir),
    state,
    result: state === "live" ? null : finalResult(runDir),
    generations: logIndexes(runDir).length,
    latestGen: latestLogIndex(runDir),
    cost: costSoFar(runDir),
    closed: readClosed(runDir),
    marks: presentMarkers(runDir),
    driverPid,
    driverAlive: isAlive(driverPid),
    childPid,
    childAlive: isAlive(childPid),
    cut: cutThreshold(run.cwd),
    model: settings.model ?? null,
    effort: settings.effort ?? null,
  };
}

function listedRunDirs({ cwd, all, skipUnreadable }) {
  const slugs = all ? allRepoSlugs() : [repoSlug(cwd)];
  const runDirs = [];
  const tolerated = (e) => e instanceof ChainError || skipUnreadable;
  for (const slug of slugs) {
    for (const repoDir of allRepoRunsDirs(slug)) {
      let names;
      try {
        if (!existsSync(repoDir) || !statSync(repoDir).isDirectory()) continue;
        names = readdirSync(repoDir);
      } catch (e) { if (!tolerated(e)) throw e; continue; }
      for (const run of names) {
        try {
          const runDir = join(repoDir, run);
          if (!isRunDir(runDir) || isCleared(runDir)) continue;
          runDirs.push(runDir);
        } catch (e) { if (!tolerated(e)) throw e; }
      }
    }
  }
  return runDirs;
}

function newestFirstSummaries(runDirs, skipUnreadable) {
  const tolerated = (e) => e instanceof ChainError || skipUnreadable;
  const runs = runDirs.flatMap((runDir) => {
    try { return [runSummary(runDir)]; } catch (e) { if (!tolerated(e)) throw e; return []; }
  });
  return runs.sort((a, b) => (a.run < b.run ? 1 : a.run > b.run ? -1 : 0));
}

export function listRuns({ cwd = process.cwd(), all = false, skipUnreadable = false } = {}) {
  const runDirs = listedRunDirs({ cwd, all, skipUnreadable });
  return withRunScope(runDirs, () => newestFirstSummaries(runDirs, skipUnreadable));
}

export async function listRunsAsync({ cwd = process.cwd(), all = false, skipUnreadable = false } = {}) {
  const runDirs = listedRunDirs({ cwd, all, skipUnreadable });
  return withRunScopeAsync(runDirs, () => newestFirstSummaries(runDirs, skipUnreadable));
}

function tokenTotals(a) {
  const totals = { cacheRead: 0, cacheCreate: 0, output: 0 };
  for (const u of a.usage.values()) {
    totals.cacheRead += u.cacheRead;
    totals.cacheCreate += u.cacheCreate;
    totals.output += u.output;
  }
  return totals;
}

export function liveSnapshot(runDir) {
  const n = latestLogIndex(runDir);
  if (n === null) return null;
  const run = readRun(runDir);
  const accumulators = logState(logPath(runDir, n)).attempts;
  const attempts = accumulators.map(summarizeAttempt);
  const current = attempts.at(-1);
  const last = accumulators.at(-1);
  const pid = readChildPid(runDir);
  const alive = isAlive(pid);
  const end = alive ? Date.now() : Date.parse(current?.endedAt);
  const elapsed = end - Date.parse(current?.startedAt);
  return {
    n,
    attempt: attempts.length,
    sessionId: current?.sessionId ?? null,
    name: generationName(runDir, n),
    pid,
    alive,
    contextTokens: current?.contextTokens ?? null,
    cut: cutThreshold(run.cwd),
    turns: current?.turns ?? 0,
    startedAt: current?.startedAt ?? null,
    elapsedMs: Number.isFinite(elapsed) ? elapsed : null,
    wallClockMs: runSettings(run).gen_wall_clock_hours * 3600_000,
    retries: Math.max(0, attempts.length - 1),
    lastSaid: last ? [...last.said] : [],
    currentTool: last ? ([...last.openTools.values()].at(-1) ?? null) : null,
    rateLimited: current?.rateLimited ?? false,
    cost: attempts.reduce((sum, a) => sum + (a.cost ?? 0), 0),
    tokens: last ? tokenTotals(last) : { cacheRead: 0, cacheCreate: 0, output: 0 },
  };
}
