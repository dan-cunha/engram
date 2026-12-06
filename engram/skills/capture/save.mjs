#!/usr/bin/env node
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { globalStoreDir, projectStoreDir } from "../../lib/paths-config.mjs";
import { ensureIndexLines, hasIndexEntry, removeIndexEntry, setIndexEntry, summaryOf } from "../../lib/memory-index.mjs";

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const RESERVED_SLUGS = new Set(["index", "pending"]);
const MAX_SUMMARY_CHARS = 200;

function fail(message) {
  process.stderr.write(`engram save: ${message}\n`);
  process.exit(1);
}

const { values } = (() => {
  try {
    return parseArgs({
      options: {
        scope: { type: "string" },
        name: { type: "string" },
        replace: { type: "boolean" },
        remove: { type: "boolean" },
      },
      strict: true,
    });
  } catch (error) {
    return fail(error.message);
  }
})();

if (values.scope !== "global" && values.scope !== "project") fail("--scope must be global or project");
if (!values.name || !SLUG.test(values.name) || values.name.includes("..") || RESERVED_SLUGS.has(values.name.toLowerCase())) {
  fail("--name must be a slug of letters, digits, '.', '_' or '-' (no path separators; not INDEX or PENDING)");
}

const storeDir = values.scope === "global" ? globalStoreDir() : projectStoreDir(process.cwd());
const recordPath = join(storeDir, `${values.name}.md`);

if (values.remove) {
  const fileExists = existsSync(recordPath);
  if (!fileExists && !hasIndexEntry(storeDir, values.name)) fail(`no ${values.scope} record named ${values.name}`);
  ensureIndexLines(storeDir);
  if (fileExists) rmSync(recordPath);
  removeIndexEntry(storeDir);
  console.log(fileExists
    ? `removed ${recordPath} and its INDEX.md line`
    : `${recordPath} was already missing; removed its INDEX.md line`);
  process.exit(0);
}

const exists = existsSync(recordPath);
if (exists && !values.replace) fail(`${recordPath} already exists; pass --replace to overwrite it`);

const body = readFileSync(0, "utf8").trim();
if (!body) fail("record body is empty; pipe it on stdin (first line is the one-line summary)");

const summary = summaryOf(body);
const summaryLength = [...summary].length;
if (summaryLength > MAX_SUMMARY_CHARS) {
  fail(`summary is ${summaryLength} characters; the limit is ${MAX_SUMMARY_CHARS}. Shorten the first line of the body.`);
}

function gitignoreProjectStore(storeDir) {
  const repoRoot = dirname(storeDir);
  if (!existsSync(join(repoRoot, ".git"))) return;
  const gitignore = join(repoRoot, ".gitignore");
  const current = existsSync(gitignore) ? readFileSync(gitignore, "utf8") : "";
  if (current.split("\n").some((line) => line.trim() === ".engram/" || line.trim() === ".engram")) return;
  appendFileSync(gitignore, `${current && !current.endsWith("\n") ? "\n" : ""}.engram/\n`);
}

function writeRecordAtomically(path, content) {
  const existing = existsSync(path) ? { target: realpathSync(path), stats: statSync(path) } : null;
  if (existing?.stats.nlink > 1) return writeFileSync(existing.target, content);
  const target = existing?.target ?? path;
  const tempPath = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(tempPath, content);
    if (existing) chmodSync(tempPath, existing.stats.mode & 0o7777);
    renameSync(tempPath, target);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

const createsProjectStore = values.scope === "project" && !existsSync(storeDir);
const frontmatter = ["---", `name: ${values.name}`, "---"];
ensureIndexLines(storeDir);
mkdirSync(storeDir, { recursive: true });
if (createsProjectStore) gitignoreProjectStore(storeDir);
writeRecordAtomically(recordPath, `${frontmatter.join("\n")}\n${body}\n`);
setIndexEntry(storeDir, values.name, summary);
console.log(`${exists ? "replaced" : "wrote"} ${recordPath} and its INDEX.md line`);
