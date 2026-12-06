import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export const INDEX_FILE = "INDEX.md";
const NON_RECORD_FILES = new Set([INDEX_FILE, "PENDING.md"]);
const INDEX_LINE = /^- \[([^\]]+)\] (.*)$/;

export function recordNames(storeDir) {
  return readRecords(storeDir).map((record) => record.name);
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
  try {
    return readFileSync(join(storeDir, INDEX_FILE), "utf8").split(/\r?\n/).filter((line) => INDEX_LINE.test(line));
  } catch {
    return null;
  }
}

function writeIndexLines(storeDir, lines) {
  mkdirSync(storeDir, { recursive: true });
  const indexPath = join(storeDir, INDEX_FILE);
  const tmpPath = `${indexPath}.${process.pid}.tmp`;
  try {
    writeFileSync(tmpPath, lines.length ? lines.join("\n") + "\n" : "");
    renameSync(tmpPath, indexPath);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
}

export function ensureIndexLines(storeDir) {
  const existing = readIndexLines(storeDir);
  const records = readRecords(storeDir);
  if (existing && sameNames(existing, records.map((record) => record.name)) && existing.every(hasSummary)) return existing;
  if (!existing && records.length === 0) return [];
  try {
    return syncIndex(storeDir, new Map());
  } catch {
    return buildIndexLines(records, new Map(), existing ?? []);
  }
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

function readRecords(storeDir) {
  let files;
  try {
    files = readdirSync(storeDir);
  } catch {
    return [];
  }
  return files
    .filter((file) => file.endsWith(".md") && !NON_RECORD_FILES.has(file))
    .map((file) => file.slice(0, -".md".length))
    .sort(byName)
    .flatMap((name) => {
      try {
        const text = readFileSync(join(storeDir, `${name}.md`), "utf8");
        return isRecord(text) ? [{ name, text }] : [];
      } catch {
        return [];
      }
    });
}

function isRecord(text) {
  const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return frontmatter !== null && /^name:/m.test(frontmatter[1]);
}

function buildIndexLines(records, overrides, existing) {
  const wording = new Map(existing.filter(hasSummary).map((line) => [nameOfLine(line), line]));
  const overrideTargets = new Map([...overrides].map(([name, summary]) => [resolveName(records, name), summary]));
  return records.map(({ name, text }) => {
    if (overrideTargets.has(name)) return indexLine(name, overrideTargets.get(name));
    return wording.get(name) ?? indexLine(name, summaryOf(text));
  });
}

function resolveName(records, name) {
  if (records.some((record) => record.name === name)) return name;
  return records.find((record) => record.name.toLowerCase() === name.toLowerCase())?.name ?? name;
}

const MAX_SETTLE_PASSES = 10;

// Two sessions can each list the record files before the other's file exists. Re-deriving after
// our own rename means the last writer always sees every file that was on disk before its rename.
// Settling compares against what is on disk, not what we wrote, so a concurrent writer's stale line
// for our own entry is corrected. A record file read mid-write has an empty summary; empty wording
// is never kept, so the next pass heals it.
function syncIndex(storeDir, overrides) {
  let lines = buildIndexLines(readRecords(storeDir), overrides, readIndexLines(storeDir) ?? []);
  for (let pass = 0; pass < MAX_SETTLE_PASSES; pass++) {
    writeIndexLines(storeDir, lines);
    const onDisk = readIndexLines(storeDir) ?? [];
    const settled = buildIndexLines(readRecords(storeDir), overrides, onDisk);
    if (settled.join("\n") === onDisk.join("\n")) return settled;
    lines = settled;
  }
  return readIndexLines(storeDir) ?? lines;
}

function hasSummary(line) {
  return line.match(INDEX_LINE)[2].trim() !== "";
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

