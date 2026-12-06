import { readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function configDir() {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
}

export function globalStoreDir() {
  return join(configDir(), "engram");
}

export function findProjectRoot(cwd = process.cwd()) {
  const start = resolve(cwd);
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) break;
  }
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".engram"))) return dir;
    if (dirname(dir) === dir) break;
  }
  return start;
}

export function projectStoreDir(cwd = process.cwd()) {
  if (process.env.ENGRAM_ROOT) return join(resolve(process.env.ENGRAM_ROOT), ".engram");
  const root = findProjectRoot(cwd);
  const marker = join(root, ".git");
  if (existsSync(marker) && statSync(marker).isFile()) {
    const match = readFileSync(marker, "utf8").match(/^gitdir: (.+)\s*$/m);
    if (match) {
      const gitdir = resolve(root, match[1].trim());
      const commonFile = join(gitdir, "commondir");
      if (existsSync(commonFile)) {
        const common = resolve(gitdir, readFileSync(commonFile, "utf8").trim());
        if (basename(common) === ".git") return join(dirname(common), ".engram");
      }
    }
  }
  return join(root, ".engram");
}

function parseJsonObject(p) {
  try {
    const v = JSON.parse(readFileSync(p, "utf8"));
    return { value: v && typeof v === "object" && !Array.isArray(v) ? v : {} };
  } catch { return null; }
}

const parsedFiles = new Map();
const RECENT_MTIME_MS = 2000;

function readJsonObject(p) {
  let stat;
  try { stat = statSync(p, { bigint: true }); } catch { parsedFiles.delete(p); return {}; }
  const settled = Date.now() - Number(stat.mtimeNs / 1_000_000n) >= RECENT_MTIME_MS;
  const cached = parsedFiles.get(p);
  if (settled && cached && cached.mtimeNs === stat.mtimeNs && cached.ctimeNs === stat.ctimeNs && cached.ino === stat.ino && cached.size === stat.size) return cached.value;
  const parsed = parseJsonObject(p);
  if (!parsed || !settled) { parsedFiles.delete(p); return parsed ? parsed.value : {}; }
  parsedFiles.set(p, { mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs, ino: stat.ino, size: stat.size, value: parsed.value });
  return parsed.value;
}

export function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

export const mergeKeys = (defaults, global, project) => ({ ...defaults, ...(global || {}), ...(project || {}) });

export function configSection({ key, defaults, layer = mergeKeys }) {
  return (cwd) => {
    const files = { global: join(globalStoreDir(), "config.json"), project: join(projectStoreDir(cwd), "config.json") };
    const global = readJsonObject(files.global);
    const project = readJsonObject(files.project);
    return layer(structuredClone(defaults), structuredClone(global[key]), structuredClone(project[key]), files);
  };
}

export { PLUGIN_ROOT };
