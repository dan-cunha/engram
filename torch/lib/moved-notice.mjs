import { readdirSync } from "node:fs";
import { join } from "node:path";
import { savedRoot, sharedProjectRoot } from "./paths.mjs";
import { parseStash } from "./stash.mjs";
import { leftoverNoticeLines, projectKey } from "./project-key.mjs";

const stashFilesIn = (dir) => {
  try { return readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => join(dir, f)); } catch { return []; }
};

const recordedProject = (abs) => {
  try { return parseStash(abs).project; } catch { return null; }
};

export function movedProjectNotice(cwd) {
  const projectDir = sharedProjectRoot(cwd);
  const key = projectKey(projectDir);
  const scan = { root: savedRoot(), projectDir, itemsOf: stashFilesIn, recordedPath: recordedProject, resolvesHere: (project) => projectKey(project) === key };
  return leftoverNoticeLines([scan]);
}

export const noticeMovedProject = (cwd) => movedProjectNotice(cwd).forEach((line) => console.error(line));
