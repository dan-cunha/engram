import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync } from "node:fs";
import { join, basename, resolve } from "node:path";
import { ChainError } from "./chain-core.mjs";
import { chainRoot, autotorchRoot, isRunDir, isAutotorch, readRunJson, repoSlug } from "./run-layout.mjs";
import { liveDriverPid } from "./chain-supervisor.mjs";
import { autotorchLive } from "./chain-runs.mjs";
import { savedRoot, retiredRoot, parseSaved } from "./torch-files.mjs";
import { projectKey } from "./project-key.mjs";

const KEYED_SUFFIX = /-[0-9a-f]{8}$/;

const entriesOf = (dir) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

const subdirs = (dir) => entriesOf(dir).filter((e) => e.isDirectory()).map((e) => e.name);

const files = (dir) => entriesOf(dir).filter((e) => e.isFile()).map((e) => e.name);

const runDirsIn = (root) => subdirs(root).flatMap((folder) => subdirs(join(root, folder)).map((run) => join(root, folder, run))).filter(isRunDir);

function isLive(runDir) {
  try { return isAutotorch(runDir) ? autotorchLive(runDir) : liveDriverPid(runDir) !== null; } catch { return false; }
}

function assertNoLiveRun() {
  const live = [...runDirsIn(chainRoot()), ...runDirsIn(autotorchRoot())].filter(isLive);
  if (live.length) throw new ChainError(`${live.length} run${live.length > 1 ? "s are" : " is"} live, so nothing was moved: ${live.join(", ")}. Stop ${live.length > 1 ? "them" : "it"} first, then run migrate again`);
}

const homeOf = (projectDir, key) => ({ key, names: new Set([basename(resolve(projectDir)), key.replace(KEYED_SUFFIX, "")]) });

function runHome(runDir) {
  let cwd;
  try { cwd = readRunJson(runDir).cwd; } catch { return { reason: "run.json unreadable" }; }
  if (typeof cwd !== "string" || !cwd) return { reason: "run.json records no cwd" };
  if (!existsSync(cwd)) return { reason: `recorded cwd ${cwd} no longer exists` };
  return homeOf(cwd, repoSlug(cwd));
}

function torchHome(file) {
  let project;
  try { project = parseSaved(file).project; } catch { return { reason: "torch file unreadable" }; }
  if (!project) return { reason: "no project recorded" };
  if (!existsSync(project)) return { reason: `recorded project ${project} no longer exists` };
  return homeOf(project, projectKey(project));
}

const ROOTS = [
  { label: "chain", dir: chainRoot, itemsOf: subdirs, homeOf: runHome },
  { label: "autotorch", dir: autotorchRoot, itemsOf: subdirs, homeOf: runHome },
  { label: "torch/saved", dir: savedRoot, itemsOf: files, homeOf: torchHome },
  { label: "torch/retired", dir: retiredRoot, itemsOf: files, homeOf: torchHome },
];

function migrateFolder(root, folder, lines) {
  const from = join(root.dir(), folder);
  const looksKeyed = KEYED_SUFFIX.test(folder);
  const moved = new Map();
  for (const item of root.itemsOf(from)) {
    const home = root.homeOf(join(from, item));
    const notMoved = (reason) => lines.push(`not moved ${root.label}/${folder}/${item}: ${reason}`);
    if (home.reason) { if (!looksKeyed) notMoved(home.reason); continue; }
    if (home.key === folder || (looksKeyed && !home.names.has(folder))) continue;
    const toDir = join(root.dir(), home.key);
    if (existsSync(join(toDir, item))) { notMoved(`${root.label}/${home.key}/${item} already exists`); continue; }
    mkdirSync(toDir, { recursive: true });
    renameSync(join(from, item), join(toDir, item));
    moved.set(home.key, [...(moved.get(home.key) ?? []), item]);
  }
  for (const [key, items] of moved) lines.push(`moved ${root.label}/${folder} -> ${root.label}/${key}: ${items.join(", ")}`);
  if (moved.size) { try { rmdirSync(from); } catch {} }
}

export function migrateProjectKeys() {
  assertNoLiveRun();
  const lines = [];
  for (const root of ROOTS) for (const folder of subdirs(root.dir())) migrateFolder(root, folder, lines);
  return lines.length ? lines : ["nothing to migrate"];
}
