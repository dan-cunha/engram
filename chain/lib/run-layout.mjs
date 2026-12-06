// The run directory, <configDir>/chain/<repoSlug>/<runStamp>/, where repoSlug is <folder name>-<hash of the project path>: every name in it is spelled here. Auto-torch runs written before they had their own root also sit under it.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, basename, dirname, isAbsolute, relative, sep } from "node:path";
import { configDir, findProjectRoot } from "./paths.mjs";
import { runKey, generationFile, generationIndex } from "./run-keys.mjs";
import { projectKey, claimedProjectDir } from "./project-key.mjs";

export { runKey };

export const DRIVER_EVENTS_FILE = "driver.jsonl";
const CONTRACT_FILE = "contract.md";
const DRIVER_LOG_FILE = "driver.log";
const HAND_NOTES_FILE = "hand-notes.log";

const text = (v) => (typeof v === "string" && v ? v : null);
const byNumber = (a, b) => a - b;

// ---- where runs live ------------------------------------------------------------

export function chainRoot() { return join(configDir(), "chain"); }

export const autotorchRoot = () => join(configDir(), "autotorch");

export function repoSlug(cwd) {
  const projectDir = findProjectRoot(cwd);
  claimedProjectDir(chainRoot(), projectDir);
  claimedProjectDir(autotorchRoot(), projectDir);
  return projectKey(projectDir);
}

export const repoRunsDir = (slug) => join(chainRoot(), slug);

export const runDirOf = (slug, run) => join(chainRoot(), slug, run);

export const runKeyOf = (runDir) => runKey({ slug: basename(dirname(runDir)), run: basename(runDir) });

export const repoSlugs = () => (existsSync(chainRoot()) ? readdirSync(chainRoot()) : []);

export function isRunDirUnder(root, runDir) {
  if (typeof runDir !== "string" || !isAbsolute(runDir)) return false;
  const rel = relative(root, runDir);
  return Boolean(rel) && !rel.startsWith("..") && !isAbsolute(rel) && rel.split(sep).length === 2;
}

function runStamp(now = new Date()) {
  return now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
}

export function freshRunDir(parent, suffix = "") {
  const stamp = runStamp();
  for (let attempt = 1; ; attempt++) {
    const dir = join(parent, `${attempt === 1 ? stamp : `${stamp}-${attempt}`}${suffix}`);
    try { mkdirSync(dir); return dir; }
    catch (e) { if (e.code !== "EEXIST") throw e; }
  }
}

export function createRunDir(cwd) {
  const parent = repoRunsDir(repoSlug(cwd));
  mkdirSync(parent, { recursive: true });
  return freshRunDir(parent);
}

// ---- run.json -------------------------------------------------------------------

export const runJsonPath = (runDir) => join(runDir, "run.json");

export const isRunDir = (runDir) => existsSync(runJsonPath(runDir));

export const readRunJson = (runDir) => JSON.parse(readFileSync(runJsonPath(runDir), "utf8"));

export function isAutotorch(runDir) {
  try { return readRunJson(runDir).kind === "autotorch"; } catch { return false; }
}

export function writeRunJson(runDir, run) {
  writeFileSync(runJsonPath(runDir), JSON.stringify(run, null, 2) + "\n");
}

// ---- run-level files ------------------------------------------------------------

const contractPath = (runDir) => join(runDir, CONTRACT_FILE);
const notesDir = (runDir) => join(runDir, "notes");

export const createToolsDir = (runDir) => mkdirSync(join(runDir, "tools"));

export const writeContract = (runDir, body) => writeFileSync(contractPath(runDir), body);

export const readContract = (runDir) => readFileSync(contractPath(runDir), "utf8");

export const driverLogPath = (runDir) => join(runDir, DRIVER_LOG_FILE);

export const handNotesPath = (runDir) => join(runDir, HAND_NOTES_FILE);

export const driverEventsPath = (runDir) => join(runDir, DRIVER_EVENTS_FILE);

export const pidPath = (runDir) => join(runDir, "child.pid");

export const driverPidPath = (runDir) => join(runDir, "driver.pid");

export const writeChildPid = (runDir, pid) => writeFileSync(pidPath(runDir), `${pid}\n`);

export const clearChildPid = (runDir) => rmSync(pidPath(runDir), { force: true });

export const writeDriverPid = (runDir, pid) => writeFileSync(driverPidPath(runDir), `${pid}\n`);

export const clearDriverPid = (runDir) => rmSync(driverPidPath(runDir), { force: true });

const isFile = (path) => { try { return statSync(path).isFile(); } catch { return false; } };

export function runFiles(runDir) {
  const files = [CONTRACT_FILE, DRIVER_LOG_FILE].filter((f) => isFile(join(runDir, f)));
  let notes = [];
  try { notes = readdirSync(notesDir(runDir)); } catch {}
  return [...files, ...notes.filter((f) => /^[\w.-]+\.md$/.test(f) && isFile(join(notesDir(runDir), f))).sort().map((f) => `notes/${f}`)];
}

// ---- markers --------------------------------------------------------------------

export const stopPath = (runDir) => join(runDir, "STOP");
export const donePath = (runDir) => join(runDir, "DONE");
export const closedPath = (runDir) => join(runDir, "CLOSED");
const answerPath = (runDir) => join(runDir, "ANSWER");
const clearedPath = (runDir) => join(runDir, "CLEARED");
const endedPath = (runDir) => join(runDir, "ENDED");

const stamped = () => `${new Date().toISOString()}\n`;

export const isStopped = (runDir) => existsSync(stopPath(runDir));
export const isDone = (runDir) => existsSync(donePath(runDir));
export const isClosed = (runDir) => existsSync(closedPath(runDir));
export const isCleared = (runDir) => existsSync(clearedPath(runDir));

export const writeStop = (runDir) => writeFileSync(stopPath(runDir), stamped());
export const writeCleared = (runDir) => writeFileSync(clearedPath(runDir), stamped());
export const writeAnswer = (runDir, answer) => writeFileSync(answerPath(runDir), answer + "\n");
export const clearDone = (runDir) => rmSync(donePath(runDir), { force: true });

export const presentMarkers = (runDir) => ({
  stop: existsSync(stopPath(runDir)),
  done: existsSync(donePath(runDir)),
  answer: existsSync(answerPath(runDir)),
  closed: existsSync(closedPath(runDir)),
});

export function readClosed(runDir) {
  let raw;
  try { raw = readFileSync(closedPath(runDir), "utf8"); } catch { return null; }
  try {
    const c = JSON.parse(raw);
    return { reason: typeof c.reason === "string" ? c.reason : null, ts: typeof c.ts === "string" ? c.ts : null, by: c.by === "generation" ? "generation" : "user" };
  } catch { return { reason: null, ts: null, by: "user" }; }
}

export const writeClosed = (runDir, { reason, by }) => writeFileSync(closedPath(runDir), JSON.stringify({ reason, ts: new Date().toISOString(), by }) + "\n");

export function readEnded(runDir) {
  try { return JSON.parse(readFileSync(endedPath(runDir), "utf8")); } catch { return null; }
}

export function isRunEnded(runDir) {
  return existsSync(endedPath(runDir));
}

// True only for the call that wrote the mark.
export function markRunEnded(runDir, { reason, gens, ts = Date.now() }) {
  if (isRunEnded(runDir)) return false;
  writeFileSync(endedPath(runDir), JSON.stringify({ reason, gens, ts }));
  return true;
}

// ---- generation files -----------------------------------------------------------

const generationPath = (runDir, n, kind) => join(runDir, generationFile(n, kind));
const indexesOf = (runDir, kind) => readdirSync(runDir).map((f) => generationIndex(f, kind)).filter((n) => n !== null);

export const torchPath = (runDir, n) => generationPath(runDir, n, "torch");
export const logPath = (runDir, n) => generationPath(runDir, n, "log");
export const errPath = (runDir, n) => generationPath(runDir, n, "err");
export const reviewPath = (runDir, n) => generationPath(runDir, n, "review");
export const triagePath = (runDir, n) => generationPath(runDir, n, "triage");
export const nextRepeatedPath = (runDir, n) => generationPath(runDir, n, "nextRepeated");
const cutToldPath = (runDir, n) => generationPath(runDir, n, "cutTold");
const sessionPath = (runDir, n) => generationPath(runDir, n, "session");

export const torchFileName = (n) => generationFile(n, "torch");

export const writeTorch = (runDir, n, body) => writeFileSync(torchPath(runDir, n), body + "\n");

export const markReview = (runDir, n) => writeFileSync(reviewPath(runDir, n), "");
export const markTriage = (runDir, n) => writeFileSync(triagePath(runDir, n), "");
export const markNextRepeated = (runDir, n) => writeFileSync(nextRepeatedPath(runDir, n), "");

export const isCutTold = (runDir, n) => existsSync(cutToldPath(runDir, n));
export const markCutTold = (runDir, n) => writeFileSync(cutToldPath(runDir, n), "");

export const torchIndexes = (runDir) => indexesOf(runDir, "torch").sort(byNumber);
export const triageIndexes = (runDir) => indexesOf(runDir, "triage");
export const reviewIndexes = (runDir) => indexesOf(runDir, "review");

export function generationLogs(runDir) {
  return readdirSync(runDir)
    .map((f) => ({ n: generationIndex(f, "log"), file: join(runDir, f) }))
    .filter((g) => g.n !== null)
    .sort((a, b) => a.n - b.n);
}

export const logIndexes = (runDir) => generationLogs(runDir).map((g) => g.n);

export function generationIndexes(runDir) {
  return [...new Set([...indexesOf(runDir, "log"), ...indexesOf(runDir, "torch")])].sort(byNumber);
}

// ---- auto-torch files -----------------------------------------------------------

const parkedPath = (runDir) => join(runDir, "parked.jsonl");

export function recordGenSession(runDir, n, { session, cwd, ts = Date.now() }) {
  writeFileSync(sessionPath(runDir, n), JSON.stringify({ n, session: session ?? null, cwd: cwd ?? null, ts }));
}

export function readGenSessions(runDir) {
  const out = [];
  let names = [];
  try { names = readdirSync(runDir); } catch {}
  for (const f of names) {
    const n = generationIndex(f, "session");
    if (n === null) continue;
    try {
      const r = JSON.parse(readFileSync(join(runDir, f), "utf8"));
      out.push({ n, session: text(r.session), cwd: text(r.cwd), ts: Number.isFinite(r.ts) ? r.ts : null });
    } catch {}
  }
  return out.sort((a, b) => a.n - b.n);
}

export function appendParked(runDir, gen, entries) {
  if (!entries?.length) return;
  appendFileSync(parkedPath(runDir), entries.map((e) => JSON.stringify({ gen, text: e.text, ts: e.ts, ...(e.cutByCap && { cutByCap: true }) })).join("\n") + "\n");
}

export function readParked(runDir) {
  let raw = "";
  try { raw = readFileSync(parkedPath(runDir), "utf8"); } catch { return []; }
  const out = [];
  for (const line of raw.split("\n")) {
    try {
      const e = JSON.parse(line);
      if (e && typeof e.text === "string") out.push({ gen: Number.isInteger(e.gen) ? e.gen : null, text: e.text, ts: Number.isFinite(e.ts) ? e.ts : null, ...(e.cutByCap === true && { cutByCap: true }) });
    } catch {}
  }
  return out;
}
