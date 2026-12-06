import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export const INDEX_FILE = "INDEX.md";
const NON_RECORD_FILES = new Set([INDEX_FILE, "PENDING.md"]);
const INDEX_LINE = /^- \[([^\]]+)\] (.*)$/;

export function recordNames(storeDir) {
  if (!existsSync(storeDir)) return [];
  return readdirSync(storeDir)
    .filter((file) => file.endsWith(".md") && !NON_RECORD_FILES.has(file))
    .map((file) => file.slice(0, -".md".length))
    .sort(byName);
}

export function bodyOf(recordText) {
  return recordText.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

export function summaryOf(recordText) {
  const firstLine = bodyOf(recordText).split(/\r?\n/).find((line) => line.trim() !== "");
  return firstLine ? firstLine.trim() : "";
}

export function indexLine(name, summary) {
  return `- [${name}] ${summary}`;
}

export function readIndexLines(storeDir) {
  const indexPath = join(storeDir, INDEX_FILE);
  if (!existsSync(indexPath)) return null;
  return readFileSync(indexPath, "utf8").split(/\r?\n/).filter((line) => INDEX_LINE.test(line));
}

export function generateIndexLines(storeDir) {
  return buildIndexLines(storeDir, new Map(), []);
}

export function writeIndexLines(storeDir, lines) {
  mkdirSync(storeDir, { recursive: true });
  const indexPath = join(storeDir, INDEX_FILE);
  const tmpPath = `${indexPath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, lines.length ? lines.join("\n") + "\n" : "");
  renameSync(tmpPath, indexPath);
}

export function ensureIndexLines(storeDir) {
  const existing = readIndexLines(storeDir);
  const names = recordNames(storeDir);
  if (existing && sameNames(existing, names)) return existing;
  if (!existing && names.length === 0) return [];
  return syncIndex(storeDir, new Map());
}

export function setIndexEntry(storeDir, name, summary) {
  syncIndex(storeDir, new Map([[name, summary]]));
}

export function hasIndexEntry(storeDir, name) {
  return (readIndexLines(storeDir) ?? []).some((line) => nameOfLine(line) === name);
}

export function removeIndexEntry(storeDir) {
  syncIndex(storeDir, new Map());
}

function buildIndexLines(storeDir, overrides, existing) {
  const wording = new Map(existing
    .filter((line) => line.match(INDEX_LINE)[2].trim() !== "")
    .map((line) => [nameOfLine(line), line]));
  return recordNames(storeDir).flatMap((name) => {
    if (overrides.has(name)) return [indexLine(name, overrides.get(name))];
    if (wording.has(name)) return [wording.get(name)];
    try {
      return [indexLine(name, summaryOf(readFileSync(join(storeDir, `${name}.md`), "utf8")))];
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  });
}

const MAX_SETTLE_PASSES = 10;

// Two sessions can each list the record files before the other's file exists. Re-deriving after
// our own rename means the last writer always sees every file that was on disk before its rename.
// A record file read mid-write has an empty summary; empty wording is never kept, so the next pass heals it.
function syncIndex(storeDir, overrides) {
  let lines = buildIndexLines(storeDir, overrides, readIndexLines(storeDir) ?? []);
  for (let pass = 0; pass < MAX_SETTLE_PASSES; pass++) {
    writeIndexLines(storeDir, lines);
    const settled = buildIndexLines(storeDir, overrides, readIndexLines(storeDir) ?? []);
    if (settled.join("\n") === lines.join("\n")) break;
    lines = settled;
  }
  return lines;
}

function sameNames(lines, names) {
  return lines.length === names.length && lines.every((line, i) => nameOfLine(line) === names[i]);
}

function nameOfLine(line) {
  return line.match(INDEX_LINE)[1];
}

function byName(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

