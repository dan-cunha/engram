import { readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, resolve, basename } from "node:path";
import { homedir } from "node:os";
import { claimedProjectDir } from "./project-key.mjs";

export function configDir() {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
}

export function globalStoreDir() {
  return join(configDir(), "engram");
}

export const ROOT_MARKERS = [".engram", ".torch"];

export function findProjectRoot(cwd = process.cwd()) {
  const start = resolve(cwd);
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) break;
  }
  for (let dir = start; ; dir = dirname(dir)) {
    if (ROOT_MARKERS.some((marker) => existsSync(join(dir, marker)))) return dir;
    if (dirname(dir) === dir) break;
  }
  return start;
}

function mainCheckoutOfLinkedWorktree(root) {
  const marker = join(root, ".git");
  if (!existsSync(marker) || !statSync(marker).isFile()) return null;
  const match = readFileSync(marker, "utf8").match(/^gitdir: (.+)\s*$/m);
  if (!match) return null;
  const gitdir = resolve(root, match[1].trim());
  const commonFile = join(gitdir, "commondir");
  if (!existsSync(commonFile)) return null;
  const common = resolve(gitdir, readFileSync(commonFile, "utf8").trim());
  return basename(common) === ".git" ? dirname(common) : null;
}

export function sharedProjectRoot(cwd) {
  if (process.env.ENGRAM_ROOT) return resolve(process.env.ENGRAM_ROOT);
  const root = findProjectRoot(cwd);
  return mainCheckoutOfLinkedWorktree(root) ?? root;
}

export function projectStoreDir(cwd = process.cwd()) {
  return join(sharedProjectRoot(cwd), ".engram");
}

export const savedRoot = () => join(configDir(), "torch", "saved");

export const savedDirOf = (projectDir) => claimedProjectDir(savedRoot(), projectDir);

export const savedDir = (cwd) => savedDirOf(sharedProjectRoot(cwd));

export const retiredRoot = () => join(configDir(), "torch", "retired");

export const retiredDirOf = (projectDir) => claimedProjectDir(retiredRoot(), projectDir);

export const retiredDir = (cwd) => retiredDirOf(sharedProjectRoot(cwd));

export const torchConfigFiles = (cwd) => ({
  global: join(configDir(), "torch", "config.json"),
  project: join(sharedProjectRoot(cwd), ".torch", "config.json"),
});

const engramConfigFiles = (cwd) => ({
  global: join(globalStoreDir(), "config.json"),
  project: join(projectStoreDir(cwd), "config.json"),
});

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

function layerSource(layer, key, torchFiles, engramFiles) {
  const torch = readJsonObject(torchFiles[layer]);
  if (Object.hasOwn(torch, key)) return { value: torch[key], file: torchFiles[layer] };
  const engram = readJsonObject(engramFiles[layer]);
  if (Object.hasOwn(engram, key)) return { value: engram[key], file: engramFiles[layer] };
  const legacyOnly = existsSync(engramFiles[layer]) && !existsSync(torchFiles[layer]);
  return { value: undefined, file: legacyOnly ? engramFiles[layer] : torchFiles[layer] };
}

export function configSection({ key, defaults, layer = mergeKeys }) {
  return (cwd) => {
    const torchFiles = torchConfigFiles(cwd);
    const engramFiles = engramConfigFiles(cwd);
    const global = layerSource("global", key, torchFiles, engramFiles);
    const project = layerSource("project", key, torchFiles, engramFiles);
    return layer(structuredClone(defaults), structuredClone(global.value), structuredClone(project.value), { global: global.file, project: project.file });
  };
}
