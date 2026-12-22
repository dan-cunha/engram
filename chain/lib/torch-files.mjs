// Chain's side of the torch plugin's file formats. Everything here is defined in torch/SPEC.md; chain reads and writes the files itself and never runs a torch or engram command.
import { readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync, rmSync, statSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, basename, dirname, resolve } from "node:path";
import { configDir, globalStoreDir, sharedProjectRoot, readJsonObject, mergeKeys } from "./paths.mjs";
import { parseFrontmatter } from "./text.mjs";
import { projectKey } from "./project-key.mjs";
import { sameRunKey, slugOfKey } from "./run-keys.mjs";

const DEFAULT_CUT_THRESHOLD_TOKENS = 110000;
export const DEFAULT_MAX_TORCH_LINES = 15;

const TORCH_ROOT_MARKERS = [".engram", ".torch"];

export function torchMarkerRoot(cwd) {
  const start = resolve(cwd);
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) break;
  }
  for (let dir = start; ; dir = dirname(dir)) {
    if (TORCH_ROOT_MARKERS.some((marker) => existsSync(join(dir, marker)))) return dir;
    if (dirname(dir) === dir) break;
  }
  return start;
}

const torchProjectRoot = (cwd) => sharedProjectRoot(cwd, torchMarkerRoot(cwd));

export const nonBlankLines = (text) => text.split("\n").filter((l) => l.trim() !== "").length;

export const torchFit = (body, cap, lineCap = DEFAULT_MAX_TORCH_LINES) => {
  const n = body.trim().length;
  const lines = nonBlankLines(body);
  const charsOver = Math.max(0, n - cap);
  const linesOver = lineCap == null ? 0 : Math.max(0, lines - lineCap);
  return { n, cap, lines, lineCap, charsOver, linesOver, over: charsOver + linesOver };
};

function prepareLayer(torchFile, engramFile) {
  const torch = readJsonObject(torchFile);
  return Object.hasOwn(torch, "prepare") ? torch.prepare : readJsonObject(engramFile).prepare;
}

export function preparedCut(cwd) {
  const root = torchProjectRoot(cwd);
  const global = prepareLayer(join(configDir(), "torch", "config.json"), join(globalStoreDir(), "config.json"));
  const project = prepareLayer(join(root, ".torch", "config.json"), join(root, ".engram", "config.json"));
  return mergeKeys({ cut_threshold_tokens: DEFAULT_CUT_THRESHOLD_TOKENS }, global, project).cut_threshold_tokens;
}

export const savedRoot = () => join(configDir(), "torch", "saved");

export const retiredRoot = () => join(configDir(), "torch", "retired");

const savedDir = (cwd) => join(savedRoot(), projectKey(torchProjectRoot(cwd)));

const realOrNull = (p) => { try { return realpathSync(p); } catch { return null; } };

function sameProject(recorded, root) {
  const a = realOrNull(recorded), b = realOrNull(root);
  return a !== null && b !== null ? a === b : recorded === root;
}

export function parseSaved(abs) {
  const { fm, body } = parseFrontmatter(readFileSync(abs, "utf8"));
  const name = fm.name || basename(abs).replace(/\.md$/, "");
  return { abs, name, title: fm.title || name, project: fm.project || null, run: fm.run || null, kind: fm.kind || null, body };
}

const namesIn = (dir) => {
  try { return readdirSync(dir); } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
};

const savedFilesIn = (dir) => namesIn(dir).filter((f) => f.endsWith(".md")).sort().map((f) => join(dir, f));

const isDirectory = (path) => {
  try { return statSync(path).isDirectory(); } catch (e) {
    if (e.code === "ENOENT") return false;
    throw e;
  }
};

const ownerOf = (abs) => {
  try { return parseSaved(abs).project; } catch { return null; }
};

// Only files that name this project, name none, or name a path that is gone are this project's.
export function listSavedTorches(cwd) {
  const root = torchProjectRoot(cwd);
  return savedFilesIn(savedDir(cwd)).map(parseSaved).filter((s) => !s.project || realOrNull(s.project) === null || sameProject(s.project, root));
}

export function saveTorch(cwd, { name, title, body, run, kind }) {
  const dir = savedDir(cwd);
  const project = torchProjectRoot(cwd);
  mkdirSync(dir, { recursive: true });
  let savedName = name;
  let abs = join(dir, `${name}.md`);
  if (existsSync(abs)) {
    const owner = ownerOf(abs);
    if (owner && !sameProject(owner, project)) {
      savedName = `${name}-${createHash("sha1").update(project).digest("hex").slice(0, 6)}`;
      abs = join(dir, `${savedName}.md`);
    }
  }
  const frontmatter = [`title: ${title}`, `name: ${savedName}`, "scope: project", `last_verified: ${new Date().toISOString().slice(0, 10)}`, "ttl: 30d", `project: ${project}`];
  if (run) frontmatter.push(`run: ${run}`);
  if (kind) frontmatter.push(`kind: ${kind}`);
  writeFileSync(abs, `---\n${frontmatter.join("\n")}\n---\n${body.trim()}\n`);
  return abs;
}

export function dropSavedTorchesOfRun(runKey) {
  const ownFolder = slugOfKey(runKey);
  for (const folder of namesIn(savedRoot())) {
    const dir = join(savedRoot(), folder);
    if (!isDirectory(dir)) continue;
    for (const abs of savedFilesIn(dir)) {
      let run = null;
      try { run = parseSaved(abs).run; } catch {}
      if (run === runKey || (folder === ownFolder && sameRunKey(run, runKey))) rmSync(abs);
    }
  }
}
