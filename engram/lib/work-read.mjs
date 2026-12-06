// Work-provider read path — runs each configured provider command and joins the runs it reports to chain runs on disk.
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { commandFailure } from "./cmd-failure.mjs";
import { configSection, mergeKeys, deepFreeze } from "./app-paths-config.mjs";
import { runEngram } from "./engram-cli.mjs";
import { importChainApi } from "./chain-forward.mjs";
import { localProvider, LOCAL_PROVIDER_NAME } from "./local-board.mjs";

const {
  ChainError, newestTorch, blockedQuestion, questionHash, runSummary, listRunsAsync, withRunScopeAsync, runDirsIn,
  isRunDirPathInAnyRoot, runKey, isRunDir, isCleared, torchPath, driverPidPath, donePath, stopPath, closedPath,
} = await importChainApi();

const TIMEOUT_MS = 60000;
const MAX_OUT = 16 << 20;

export const DASHBOARD_DEFAULTS = deepFreeze({
  idle_timeout_ms: 60000,
  team: { enabled: false, bind: null, port: 4748, hosts: [] },
});

const PROVIDER_LISTS = ["work", "findings", "health", "starters"];

const isObject = (value) => value !== null && typeof value === "object";
const withoutNullish = (block) => Object.fromEntries(Object.entries(isObject(block) ? block : {}).filter(([, value]) => value != null));

function layerTeam(defaults, global, project) {
  if (project !== undefined && !isObject(project)) return defaults;
  return mergeKeys(defaults, withoutNullish(global), withoutNullish(project));
}

// A provider list has no default and a project value wins only when it is an array; anything else falls through to the global value.
function layerDashboard(defaults, global, project) {
  const section = mergeKeys(defaults, global, project);
  section.team = layerTeam(defaults.team, global?.team, project?.team);
  for (const key of PROVIDER_LISTS) section[key] = Array.isArray(project?.[key]) ? project[key] : global?.[key];
  return section;
}

export const dashboardConfig = configSection({ key: "dashboard", defaults: DASHBOARD_DEFAULTS, layer: layerDashboard });

export function commandProviders(cwd, key) {
  const list = dashboardConfig(cwd)[key];
  return (Array.isArray(list) ? list : [])
    .filter((p) => p && Array.isArray(p.command) && p.command.length && p.command.every((a) => typeof a === "string"))
    .map((p) => ({ name: String(p.name || p.command[0]), command: p.command, actions: providerActions(p.actions) }));
}

export const DEFAULT_ACTION_ARG = "^[A-Za-z0-9._/-]+$";

function providerActions(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [name, a] of Object.entries(raw)) {
    if (!a || typeof a !== "object" || !Array.isArray(a.command) || !a.command.length || !a.command.every((c) => typeof c === "string" && c)) continue;
    let arg = DEFAULT_ACTION_ARG;
    if (a.arg !== undefined) {
      if (typeof a.arg !== "string") continue;
      try { new RegExp(a.arg); } catch { continue; }
      arg = a.arg;
    }
    out[name] = { label: typeof a.label === "string" && a.label ? a.label : name, command: a.command, arg, team: a.team === true };
  }
  return out;
}

const teamSafe = (actions) => Object.entries(actions).filter(([, a]) => a.team).map(([action, a]) => ({ action, label: a.label, arg: a.arg }));

export const workProviders = (cwd) => commandProviders(cwd, "work");

const summaryLink = (s, cleared) => ({ key: runKey(s), state: s.state, latestGen: s.latestGen, cost: s.cost, cleared });

export function chainLink(runDir) {
  if (!isRunDirPathInAnyRoot(runDir) || !isRunDir(runDir)) return null;
  try {
    const s = runSummary(runDir);
    return summaryLink(s, isCleared(runDir));
  } catch (e) {
    if (e instanceof ChainError) return null;
    throw e;
  }
}

function linkRuns(node) {
  if (!node || typeof node !== "object") return node;
  return {
    ...node,
    runs: (Array.isArray(node.runs) ? node.runs : []).map((r) => ({ ...r, chain: chainLink(r.run_dir) })),
    children: (Array.isArray(node.children) ? node.children : []).map(linkRuns),
  };
}

function cleanVulns(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  return {
    ...v,
    title: typeof v.title === "string" && v.title.trim() ? v.title : "Vulns",
    error: typeof v.error === "string" && v.error ? v.error : null,
    groups: (Array.isArray(v.groups) ? v.groups : []).filter((g) => g && typeof g === "object" && !Array.isArray(g)).map(linkRuns),
  };
}

const declaredVocabulary = (out) => (out.vocabulary && typeof out.vocabulary === "object" && !Array.isArray(out.vocabulary) ? out.vocabulary : null);

function runProvider(p, cwd) {
  return new Promise((resolve) => {
    execFile(p.command[0], p.command.slice(1), { cwd, timeout: TIMEOUT_MS, maxBuffer: MAX_OUT, encoding: "utf8" }, async (err, stdout, stderr) => {
      const base = { name: p.name, command: p.command.join(" ") };
      if (err) return resolve({ ...base, ...commandFailure({ stderr, err }) });
      let out;
      try { out = JSON.parse(stdout); } catch { return resolve({ ...base, error: "provider printed something that is not JSON" }); }
      const board = out.board && typeof out.board === "object" && !Array.isArray(out.board) ? out.board : null;
      const vocabulary = declaredVocabulary(out);
      const { vulns, items } = await withRunScopeAsync(runDirsIn(out), () => ({ vulns: cleanVulns(out.vulns), items: (Array.isArray(out.items) ? out.items : []).map(linkRuns) }));
      resolve({ ...base, actions: Object.keys(p.actions), teamActions: teamSafe(p.actions), title: out.title || p.name, note: out.note || null, checked: out.checked || null, items, ...(vulns ? { vulns } : {}), ...(board ? { board } : {}), ...(vocabulary ? { vocabulary } : {}) });
    });
  });
}

const mtimeMs = (path) => { try { return statSync(path).mtimeMs; } catch { return null; } };

const ENTERED_PATH = { live: driverPidPath, done: donePath, stopped: stopPath, closed: closedPath };

function blockedEntry(runDir) {
  const torch = newestTorch(runDir);
  const question = torch && blockedQuestion(torch.body);
  return { question, questionHash: question ? questionHash(question) : null, enteredAt: torch && mtimeMs(torchPath(runDir, torch.n)) };
}

function localRun(r) {
  const enteredPath = ENTERED_PATH[r.state];
  const entered = r.state === "blocked" ? blockedEntry(r.dir) : { enteredAt: enteredPath ? mtimeMs(enteredPath(r.dir)) : null };
  return { ...r, ...entered, chain: summaryLink(r, false) };
}

const readableRuns = (runs) => runs.flatMap((r) => { try { return [localRun(r)]; } catch { return []; } });

export async function localState({ cwd = process.cwd(), runs = () => listRunsAsync({ all: true, skipUnreadable: true }), handoffs = () => runEngram(cwd, ["stash", "ls", "--all", "--json"]) } = {}) {
  try {
    const readable = readableRuns(await runs());
    return localProvider({ runs: readable, handoffs: await handoffs() });
  } catch (e) {
    return { name: LOCAL_PROVIDER_NAME, command: "", error: e.message };
  }
}

export async function workState(cwd) {
  const providers = workProviders(cwd);
  if (!providers.length) return { providers: [await localState({ cwd })] };
  return { providers: await Promise.all(providers.map((p) => runProvider(p, cwd))) };
}

const FINDINGS_TIMEOUT_MS = 300000;

const PROGRESS = /^progress (\d+)\/(\d+)(?: (.*))?$/;

function runFindings(p, cwd, onProgress = () => {}) {
  return new Promise((resolve) => {
    const child = execFile(p.command[0], p.command.slice(1), { cwd, env: { ...process.env, ENGRAM_PROGRESS: "1" }, timeout: FINDINGS_TIMEOUT_MS, maxBuffer: MAX_OUT, encoding: "utf8" }, (err, stdout, stderr) => {
      const base = { name: p.name, command: p.command.join(" ") };
      if (err) return resolve({ ...base, ...commandFailure({ stderr, err, skip: PROGRESS }) });
      let out;
      try { out = JSON.parse(stdout); } catch { return resolve({ ...base, error: "provider printed something that is not JSON" }); }
      if (!out || typeof out.total !== "object" || !Array.isArray(out.weeks)) return resolve({ ...base, error: "provider JSON has no total and weeks" });
      const vocabulary = declaredVocabulary(out);
      resolve({ ...base, total: out.total, weeks: out.weeks, ...(Array.isArray(out.days) ? { days: out.days } : {}), ...(vocabulary ? { vocabulary } : {}) });
    });
    let tail = "";
    child.stderr?.on("data", (chunk) => {
      const lines = (tail + chunk).split("\n");
      tail = lines.pop();
      for (const l of lines) {
        const m = PROGRESS.exec(l.trim());
        if (m) onProgress({ done: +m[1], total: +m[2], label: m[3] || "" });
      }
    });
  });
}

export async function findingsState(cwd, onProgress = () => {}) {
  const providers = commandProviders(cwd, "findings");
  return { at: Date.now(), providers: await Promise.all(providers.map((p) => runFindings(p, cwd, (prog) => onProgress(p.name, prog)))) };
}

// Never blocks: returns the last result plus the run in flight; keepWarm reruns ahead of expiry.
export function cachedFindings(cwd, { freshMs = 15 * 60000, keepWarm = false, state = findingsState } = {}) {
  let cache = null, pending = null, run = null, timer = null, failed = null;
  const declared = new Map();
  const refresh = () => {
    if (pending) return pending;
    const current = run = { started: Date.now(), progress: {} };
    return pending = state(cwd, (name, prog) => { current.progress[name] = prog; })
      .then((f) => { cache = holdingVocabularies(declared, f); failed = null; }, (e) => { failed = e.message; })
      .finally(() => {
        pending = null; run = null;
        if (!keepWarm) return;
        clearTimeout(timer);
        timer = setTimeout(refresh, Math.max(1000, Math.floor(freshMs * 0.9)));
        timer.unref?.();
      });
  };
  const get = ({ force = false } = {}) => {
    if (force || (cache ? Date.now() - cache.at >= freshMs : !failed)) refresh();
    return { ...(cache ?? { at: null, providers: null }), failed, refreshing: run && { elapsedMs: Date.now() - run.started, progress: run.progress } };
  };
  get.refresh = refresh;
  return get;
}

function holdingVocabularies(declared, work) {
  return { ...work, providers: work.providers.map((p) => {
    if (p.vocabulary) declared.set(p.name, p.vocabulary);
    else if (!p.error) declared.delete(p.name);
    else if (declared.has(p.name)) return { ...p, vocabulary: declared.get(p.name) };
    return p;
  }) };
}

export function cachedWork(cwd, freshMs = 50000) {
  let cache = null, pending = null;
  const declared = new Map();
  const refresh = () => pending ??= workState(cwd)
    .then((w) => holdingVocabularies(declared, w))
    .then((w) => { cache = { at: Date.now(), w }; return w; })
    .finally(() => { pending = null; });
  const work = () => {
    if (!cache) return refresh();
    if (Date.now() - cache.at >= freshMs) refresh();
    return cache.w;
  };
  work.refresh = refresh;
  work.renew = async () => { if (pending) await pending; return refresh(); };
  return work;
}
