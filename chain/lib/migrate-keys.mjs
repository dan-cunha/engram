import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { join, basename, dirname, resolve } from "node:path";
import { ChainError } from "./chain-core.mjs";
import { chainRoot, autotorchRoot, isRunDir, isAutotorch, readRunJson, writeRunJson, repoSlug } from "./run-layout.mjs";
import { liveDriverPid } from "./chain-supervisor.mjs";
import { autotorchLive } from "./chain-runs.mjs";
import { savedRoot, retiredRoot, parseSaved, torchMarkerRoot } from "./torch-files.mjs";
import { findProjectRoot, sharedProjectRoot } from "./paths.mjs";
import { projectKey, canonicalPath, isUnderPath, ownerRootOf } from "./project-key.mjs";

const entriesOf = (dir) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

const subdirs = (dir) => entriesOf(dir).filter((e) => e.isDirectory()).map((e) => e.name);

const markdownFiles = (dir) => entriesOf(dir).filter((e) => e.isFile() && e.name.endsWith(".md")).map((e) => e.name);

const runDirsIn = (root) => subdirs(root).flatMap((folder) => subdirs(join(root, folder)).map((run) => join(root, folder, run))).filter(isRunDir);

function isLive(runDir) {
  try { return isAutotorch(runDir) ? autotorchLive(runDir) : liveDriverPid(runDir) !== null; } catch { return false; }
}

function assertNoLiveRun() {
  const live = [...runDirsIn(chainRoot()), ...runDirsIn(autotorchRoot())].filter(isLive);
  if (live.length) throw new ChainError(`${live.length} run${live.length > 1 ? "s are" : " is"} live, so nothing was moved: ${live.join(", ")}. Stop ${live.length > 1 ? "them" : "it"} first, then run migrate again`);
}

function runHome(runDir, folder) {
  let cwd;
  try { cwd = readRunJson(runDir).cwd; } catch { return { reason: "run.json unreadable" }; }
  if (typeof cwd !== "string" || !cwd) return { reason: "run.json records no cwd" };
  if (existsSync(cwd)) return { key: repoSlug(cwd) };
  const owner = ownerRootOf(cwd, folder);
  return existsSync(owner) ? { key: repoSlug(owner) } : { reason: `recorded cwd ${cwd} no longer exists` };
}

function torchHome(file, folder) {
  let project;
  try { project = parseSaved(file).project; } catch { return { reason: "torch file unreadable" }; }
  if (!project) return { reason: "no project recorded" };
  if (existsSync(project)) return { key: projectKey(project) };
  const owner = ownerRootOf(project, folder);
  return existsSync(owner) ? { key: projectKey(owner) } : { reason: `recorded project ${project} no longer exists` };
}

function recordedCwd(runDir) {
  try { return readRunJson(runDir).cwd; } catch { return null; }
}

function recordedProject(file) {
  try { return parseSaved(file).project; } catch { return null; }
}

const torchProjectRoot = (cwd) => sharedProjectRoot(cwd, torchMarkerRoot(cwd));

function rehomeRun(runDir, rebase, projectRoot) {
  const run = readRunJson(runDir);
  const place = (path) => {
    const rel = typeof path === "string" ? rebase(path) : null;
    return rel === null ? path : join(projectRoot, rel);
  };
  const worktree = run.worktree && typeof run.worktree === "object" ? { worktree: { ...run.worktree, path: place(run.worktree.path) } } : {};
  writeRunJson(runDir, { ...run, cwd: place(run.cwd), ...worktree });
}

function rehomeTorch(file, _rebase, projectRoot) {
  const raw = readFileSync(file, "utf8");
  const frontmatter = raw.match(/^---\n[\s\S]*?\n---/)?.[0];
  if (!frontmatter) return;
  writeFileSync(file, frontmatter.replace(/^project:.*$/m, `project: ${projectRoot}`) + raw.slice(frontmatter.length));
}

const RUNS = { itemsOf: subdirs, homeOf: runHome, recordedPath: recordedCwd, rootOf: findProjectRoot, rehome: rehomeRun };
const TORCHES = { itemsOf: markdownFiles, homeOf: torchHome, recordedPath: recordedProject, rootOf: torchProjectRoot, rehome: rehomeTorch };

const ROOTS = [
  { label: "chain", dir: chainRoot, ...RUNS },
  { label: "autotorch", dir: autotorchRoot, ...RUNS },
  { label: "torch/saved", dir: savedRoot, ...TORCHES },
  { label: "torch/retired", dir: retiredRoot, ...TORCHES },
];

const ancestorsOf = (path) => {
  const chain = [];
  for (let dir = resolve(path); ; dir = dirname(dir)) {
    chain.push(dir);
    if (dirname(dir) === dir) return chain;
  }
};

const folderKeysRecordedPath = (root, itemPath, folder) => {
  const recorded = root.recordedPath(itemPath);
  return typeof recorded === "string" && ancestorsOf(recorded).some((dir) => projectKey(dir) === folder);
};

function deepestExisting(path) {
  let dir = resolve(path);
  const tail = [];
  while (!existsSync(dir) && dirname(dir) !== dir) {
    tail.unshift(basename(dir));
    dir = dirname(dir);
  }
  return { head: canonicalPath(dir), tail };
}

const canonicalLoose = ({ head, tail }) => join(head, ...tail);

const swappedCase = (s) => s.replace(/[a-z]/gi, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));

function caseInsensitiveAt(dir) {
  const swapped = swappedCase(dir);
  if (swapped === dir) return false;
  try { return realpathSync.native(swapped) === dir; } catch { return false; }
}

function rebaser(from) {
  const old = deepestExisting(from);
  const oldPath = canonicalLoose(old);
  const fold = caseInsensitiveAt(old.head) ? (s) => s.toLowerCase() : (s) => s;
  return (recorded) => {
    const path = canonicalLoose(deepestExisting(recorded));
    return isUnderPath(fold(path), fold(oldPath)) ? path.slice(oldPath.length) : null;
  };
}

function moveItem(root, folder, item, key, notMoved) {
  const toDir = join(root.dir(), key);
  if (existsSync(join(toDir, item))) { notMoved(`${root.label}/${key}/${item} already exists`); return false; }
  mkdirSync(toDir, { recursive: true });
  renameSync(join(root.dir(), folder, item), join(toDir, item));
  return true;
}

function reportMoved(root, folder, moved, lines) {
  for (const [key, items] of moved) lines.push(`moved ${root.label}/${folder} -> ${root.label}/${key}: ${items.join(", ")}`);
  if (moved.size) { try { rmdirSync(join(root.dir(), folder)); } catch {} }
}

function migrateFolder(root, folder, lines) {
  const from = join(root.dir(), folder);
  const moved = new Map();
  for (const item of root.itemsOf(from)) {
    const itemPath = join(from, item);
    const home = root.homeOf(itemPath, folder);
    const notMoved = (reason) => lines.push(`not moved ${root.label}/${folder}/${item}: ${reason}`);
    if (home.reason) { if (!folderKeysRecordedPath(root, itemPath, folder)) notMoved(home.reason); continue; }
    if (home.key === folder) continue;
    if (moveItem(root, folder, item, home.key, notMoved)) moved.set(home.key, [...(moved.get(home.key) ?? []), item]);
  }
  reportMoved(root, folder, moved, lines);
}

function adoptFolder(root, folder, rebase, projectRoot, lines) {
  const dir = join(root.dir(), folder);
  const key = projectKey(projectRoot);
  const adopted = root.itemsOf(dir).filter((item) => {
    const recorded = root.recordedPath(join(dir, item));
    return typeof recorded === "string" && rebase(recorded) !== null;
  });
  const notMoved = (item) => (reason) => lines.push(`not moved ${root.label}/${folder}/${item}: ${reason}`);
  const moved = adopted.filter((item) => moveItem(root, folder, item, key, notMoved(item)));
  for (const item of moved) root.rehome(join(root.dir(), key, item), rebase, projectRoot);
  reportMoved(root, folder, new Map(moved.length ? [[key, moved]] : []), lines);
}

export function migrateProjectKeys() {
  assertNoLiveRun();
  const lines = [];
  for (const root of ROOTS) for (const folder of subdirs(root.dir())) migrateFolder(root, folder, lines);
  return lines.length ? lines : ["nothing to migrate"];
}

export function adoptMovedProject(from, cwd) {
  if (existsSync(from)) throw new ChainError(`${from} still exists, so it is a live project and not a moved one; nothing was moved`);
  assertNoLiveRun();
  const lines = [];
  const rebase = rebaser(from);
  for (const root of ROOTS) {
    const projectRoot = root.rootOf(cwd);
    const key = projectKey(projectRoot);
    for (const folder of subdirs(root.dir())) if (folder !== key) adoptFolder(root, folder, rebase, projectRoot, lines);
  }
  return lines.length ? lines : [`nothing recorded at ${from} to move`];
}
