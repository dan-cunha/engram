import { createHash } from "node:crypto";
import { existsSync, realpathSync, renameSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const canonicalPath = (dir) => {
  try { return realpathSync(dir); } catch { return resolve(dir); }
};

export function projectKey(projectDir) {
  const canonical = canonicalPath(projectDir);
  return `${basename(canonical)}-${createHash("sha256").update(canonical).digest("hex").slice(0, 8)}`;
}

// Before folders were keyed by path they were named by basename alone; the first project to ask claims that folder, so a same-named project later starts empty.
export function claimedProjectDir(root, projectDir) {
  const keyed = join(root, projectKey(projectDir));
  const legacy = join(root, basename(resolve(projectDir)));
  if (legacy !== keyed && !existsSync(keyed) && existsSync(legacy)) {
    try { renameSync(legacy, keyed); } catch {}
  }
  return keyed;
}
