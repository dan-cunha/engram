import { readdirSync } from "node:fs";
import { join } from "node:path";
import { findProjectRoot } from "./paths.mjs";
import { chainRoot, autotorchRoot, repoSlug, isRunDir, readRunJson } from "./run-layout.mjs";
import { leftoverNoticeLines, projectKey } from "./project-key.mjs";

const runDirsIn = (folder) => {
  try { return readdirSync(folder).map((run) => join(folder, run)).filter(isRunDir); } catch { return []; }
};

const recordedCwd = (runDir) => {
  try { return readRunJson(runDir).cwd; } catch { return null; }
};

export function movedProjectNotice(cwd) {
  const projectDir = findProjectRoot(cwd);
  const key = projectKey(projectDir);
  const scanOf = (root) => ({ root, projectDir, itemsOf: runDirsIn, recordedPath: recordedCwd, resolvesHere: (runCwd) => repoSlug(runCwd) === key });
  return leftoverNoticeLines([scanOf(chainRoot()), scanOf(autotorchRoot())]);
}

export const noticeMovedProject = (cwd) => movedProjectNotice(cwd).forEach((line) => console.error(line));
