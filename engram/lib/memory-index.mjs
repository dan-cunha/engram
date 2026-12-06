import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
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
  return recordNames(storeDir).map((name) =>
    indexLine(name, summaryOf(readFileSync(join(storeDir, `${name}.md`), "utf8"))));
}

export function writeIndexLines(storeDir, lines) {
  mkdirSync(storeDir, { recursive: true });
  writeFileSync(join(storeDir, INDEX_FILE), lines.length ? lines.join("\n") + "\n" : "");
}

export function ensureIndexLines(storeDir) {
  const existing = readIndexLines(storeDir);
  if (existing) return existing;
  const generated = generateIndexLines(storeDir);
  if (generated.length) writeIndexLines(storeDir, generated);
  return generated;
}

export function setIndexEntry(storeDir, name, summary) {
  const kept = ensureIndexLines(storeDir).filter((line) => nameOfLine(line) !== name);
  writeIndexLines(storeDir, [...kept, indexLine(name, summary)].sort(byLineName));
}

export function hasIndexEntry(storeDir, name) {
  return (readIndexLines(storeDir) ?? []).some((line) => nameOfLine(line) === name);
}

export function removeIndexEntry(storeDir, name) {
  writeIndexLines(storeDir, ensureIndexLines(storeDir).filter((line) => nameOfLine(line) !== name));
}

function nameOfLine(line) {
  return line.match(INDEX_LINE)[1];
}

function byName(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byLineName(a, b) {
  return byName(nameOfLine(a), nameOfLine(b));
}
