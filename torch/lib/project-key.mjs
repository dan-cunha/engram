import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

export const canonicalPath = (dir) => {
  try { return realpathSync.native(dir); } catch { return resolve(dir); }
};

export function projectKey(projectDir) {
  const canonical = canonicalPath(projectDir);
  return `${basename(canonical)}-${createHash("sha256").update(canonical).digest("hex").slice(0, 8)}`;
}

const KEYED_FOLDER = /^(.+)-[0-9a-f]{8}$/;

const subfolders = (dir) => {
  try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; }
};

export const isUnderPath = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

export const ownerRootOf = (recorded, name) => {
  for (let dir = recorded; ; dir = dirname(dir)) {
    if (basename(dir) === name) return dir;
    if (dirname(dir) === dir) return recorded;
  }
};

// Read-only. An item whose recorded path still exists and is another project is never offered: it is a live project with the same folder name.
export function findLeftovers({ root, projectDir, itemsOf, recordedPath, resolvesHere }) {
  if (existsSync(join(root, projectKey(projectDir)))) return [];
  const name = basename(canonicalPath(projectDir));
  const groups = new Map();
  const count = (id, group) => groups.set(id, { ...group, count: (groups.get(id)?.count ?? 0) + 1 });
  for (const folder of subfolders(root)) {
    const legacy = folder === name;
    if (!legacy && KEYED_FOLDER.exec(folder)?.[1] !== name) continue;
    for (const item of itemsOf(join(root, folder))) {
      const recorded = recordedPath(item);
      if (typeof recorded !== "string" || !isAbsolute(recorded)) continue;
      const oldPath = ownerRootOf(recorded, name);
      if (!existsSync(oldPath)) count(`moved ${oldPath}`, { kind: "moved", oldPath });
      else if (legacy && resolvesHere(existsSync(recorded) ? recorded : oldPath)) count("unmigrated", { kind: "unmigrated", folder });
    }
  }
  return [...groups.values()];
}

const shellQuoted = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

export function leftoverNoticeLines(scans) {
  const merged = new Map();
  for (const group of scans.flatMap(findLeftovers)) {
    const id = group.kind === "moved" ? `moved ${group.oldPath}` : "unmigrated";
    merged.set(id, { ...group, count: (merged.get(id)?.count ?? 0) + group.count });
  }
  return [...merged.values()].map((g) => {
    const items = `${g.count} stored item${g.count === 1 ? "" : "s"}`;
    return g.kind === "moved"
      ? `note: ${items} recorded at ${g.oldPath}, which no longer exists, sit under this project's old storage folder; if this project moved from there, ask the user whether to adopt them, then run: chain migrate --from ${shellQuoted(g.oldPath)}`
      : `note: ${items} in the legacy "${g.folder}" storage folder belong to this project but were never migrated; ask the user whether to adopt them, then run: chain migrate`;
  });
}
