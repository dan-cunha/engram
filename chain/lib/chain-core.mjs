import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";
import { configSection, deepFreeze } from "./paths.mjs";
import { deriveTitle } from "./text.mjs";
import { preparedCut } from "./torch-files.mjs";
import { findRunDir, allRepoRunsDirs } from "./app-run-roots.mjs";
import { noticeMovedProject } from "./moved-notice.mjs";
import { repoSlug, repoRunsDir, isRunDir, readRunJson, isAutotorch, pidPath, driverPidPath } from "./run-layout.mjs";

export class ChainError extends Error {}

export const CHAIN_DEFAULTS = deepFreeze({
  model: "opus",
  effort: "medium",
  cut: 200000,
  torch_max_chars: 3500,
  torch_max_lines: 15,
  gen_wall_clock_hours: 3,
  retries_per_gen: 3,
  notify_every_gens: 5,
  stall_review_gens: 2,
  free_disk_floor_gb: 15,
  exclusive_processes: [],
  contract_extra: [],
});

export const chainConfig = configSection({ key: "chain", defaults: CHAIN_DEFAULTS });

export function readRun(runDir) {
  try { return readRunJson(runDir); }
  catch { throw new ChainError(`${runDir} is not a chain run (no readable run.json)`); }
}

export function resolveRun(arg, cwd = process.cwd()) {
  const repoDir = repoRunsDir(repoSlug(cwd));
  if (arg) {
    const named = !isAbsolute(arg) && !arg.includes("/");
    const dir = named ? findRunDir(repoSlug(cwd), arg) : resolve(cwd, arg);
    if (!isRunDir(dir)) {
      noticeMovedProject(cwd);
      const looked = named ? allRepoRunsDirs(repoSlug(cwd)).map((d) => join(d, arg)) : [dir];
      throw new ChainError(`no chain run "${arg}" (looked in ${looked.join(" and ")})`);
    }
    return dir;
  }
  const runs = existsSync(repoDir) ? readdirSync(repoDir).filter((d) => isRunDir(join(repoDir, d)) && !isAutotorch(join(repoDir, d))).sort() : [];
  if (!runs.length) {
    noticeMovedProject(cwd);
    throw new ChainError(`no chain runs for ${repoSlug(cwd)} under ${repoDir}`);
  }
  return join(repoDir, runs.at(-1));
}

export function generationName(runDir, n) {
  const run = readRun(runDir);
  const title = typeof run.name === "string" && run.name.trim() ? run.name.trim() : deriveTitle(run.goal);
  return `${title} · g${n}`;
}

export function readChildPid(runDir) {
  try { return Number(readFileSync(pidPath(runDir), "utf8").trim()) || null; } catch { return null; }
}

export function readDriverPid(runDir) {
  try { return Number(readFileSync(driverPidPath(runDir), "utf8").trim()) || null; } catch { return null; }
}

let cutMemo = null;

export function withCutMemo(fn, prefetched = []) {
  if (cutMemo) return fn();
  cutMemo = new Map(prefetched);
  try { return fn(); } finally { cutMemo = null; }
}

function memoizedPreparedCut(cwd) {
  if (cutMemo?.has(cwd)) return cutMemo.get(cwd);
  const cut = preparedCut(cwd);
  cutMemo?.set(cwd, cut);
  return cut;
}

function configuredCut(cwd) {
  const env = process.env.CUT_THRESHOLD_TOKENS;
  return env && /^\d+$/.test(env) ? Number(env) : chainConfig(cwd).cut;
}

export function cutThreshold(cwd, override) {
  if (override) return override;
  return configuredCut(cwd) ?? memoizedPreparedCut(cwd);
}

export async function prefetchPreparedCuts(cwds) {
  return [...new Set(cwds)].filter((cwd) => { try { return configuredCut(cwd) == null; } catch { return false; } }).map((cwd) => [cwd, preparedCut(cwd)]);
}

export function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
