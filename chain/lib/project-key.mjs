import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";

export const canonicalPath = (dir) => {
  try { return realpathSync.native(dir); } catch { return resolve(dir); }
};

export function projectKey(projectDir) {
  const canonical = canonicalPath(projectDir);
  return `${basename(canonical)}-${createHash("sha256").update(canonical).digest("hex").slice(0, 8)}`;
}
