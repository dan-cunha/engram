// Where the app finds runs: the chain root plus the auto-torch root.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { autotorchRoot } from "./autotorch-layout.mjs";
import { chainRoot, repoRunsDir, isRunDir, isRunDirUnder } from "./run-layout.mjs";

export { autotorchRoot };

const roots = () => [chainRoot(), autotorchRoot()];

const readNames = (dir) => { try { return readdirSync(dir); } catch { return []; } };

export const allRepoRunsDirs = (slug) => [repoRunsDir(slug), join(autotorchRoot(), slug)];

export const allRepoSlugs = () => [...new Set(roots().flatMap(readNames))];

export function allRunDirs() {
  return allRepoSlugs().flatMap((slug) => allRepoRunsDirs(slug).flatMap((repoDir) => readNames(repoDir).map((run) => join(repoDir, run))));
}

export function findRunDir(slug, run) {
  const dirs = allRepoRunsDirs(slug).map((repoDir) => join(repoDir, run));
  return dirs.find(isRunDir) ?? dirs[0];
}

export const isRunDirPathInAnyRoot = (runDir) => roots().some((root) => isRunDirUnder(root, runDir));
