import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureIndexLines, removeIndexEntry, setIndexEntry } from "../lib/memory-index.mjs";

const MODULE_URL = new URL("../lib/memory-index.mjs", import.meta.url).href;

function withStore(fn) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "engram-index-"));
    try { await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
}

function record(dir, name, summary) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.md`), `---\nname: ${name}\n---\n${summary}\n`);
}

const indexOf = (dir) => readFileSync(join(dir, "INDEX.md"), "utf8");

test("ensureIndexLines adds a line for a record file added outside the save script", withStore((dir) => {
  record(dir, "a", "Fact a.");
  setIndexEntry(dir, "a", "Fact a.");
  record(dir, "b", "Fact b.");
  assert.deepEqual(ensureIndexLines(dir), ["- [a] Fact a.", "- [b] Fact b."]);
  assert.equal(indexOf(dir), "- [a] Fact a.\n- [b] Fact b.\n");
}));

test("ensureIndexLines drops lines whose record file is gone and duplicate lines", withStore((dir) => {
  record(dir, "a", "Fact a.");
  writeFileSync(join(dir, "INDEX.md"), "- [a] Fact a.\n- [a] Fact a.\n- [gone] Old.\n");
  assert.deepEqual(ensureIndexLines(dir), ["- [a] Fact a."]);
  assert.equal(indexOf(dir), "- [a] Fact a.\n");
}));

test("reconciling keeps the wording of lines whose record file still exists", withStore((dir) => {
  record(dir, "a", "File wording.");
  record(dir, "b", "Fact b.");
  writeFileSync(join(dir, "INDEX.md"), "- [a] Index wording.\n");
  assert.deepEqual(ensureIndexLines(dir), ["- [a] Index wording.", "- [b] Fact b."]);
}));

test("removeIndexEntry reconciles after the record file is deleted", withStore((dir) => {
  record(dir, "a", "Fact a.");
  record(dir, "b", "Fact b.");
  ensureIndexLines(dir);
  rmSync(join(dir, "a.md"));
  removeIndexEntry(dir);
  assert.equal(indexOf(dir), "- [b] Fact b.\n");
}));

test("concurrent saves each keep their own line", withStore(async (dir) => {
  const names = Array.from({ length: 16 }, (_, i) => `r${String(i).padStart(2, "0")}`);
  const script = `import { setIndexEntry } from ${JSON.stringify(MODULE_URL)};
import { writeFileSync } from "node:fs";
const [dir, name] = process.argv.slice(1);
writeFileSync(dir + "/" + name + ".md", "---\\nname: " + name + "\\n---\\nFact " + name + ".\\n");
setIndexEntry(dir, name, "Fact " + name + ".");`;
  await Promise.all(names.map((name) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, dir, name], { stdio: "inherit" });
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
  })));
  assert.equal(indexOf(dir), names.map((n) => `- [${n}] Fact ${n}.\n`).join(""));
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".tmp")), []);
}));

const runningAsRoot = process.getuid?.() === 0;

test("ensureIndexLines tolerates a subdirectory named like a record file", withStore((dir) => {
  record(dir, "a", "Fact a.");
  mkdirSync(join(dir, "x.md"));
  assert.deepEqual(ensureIndexLines(dir), ["- [a] Fact a."]);
}));

test("ensureIndexLines tolerates an unreadable record file", { skip: runningAsRoot }, withStore((dir) => {
  record(dir, "a", "Fact a.");
  record(dir, "b", "Fact b.");
  chmodSync(join(dir, "b.md"), 0o000);
  assert.deepEqual(ensureIndexLines(dir), ["- [a] Fact a."]);
}));

test("ensureIndexLines returns reconciled lines when the store is read-only", { skip: runningAsRoot }, withStore((dir) => {
  record(dir, "a", "Fact a.");
  chmodSync(dir, 0o500);
  try {
    assert.deepEqual(ensureIndexLines(dir), ["- [a] Fact a."]);
    assert.deepEqual(readdirSync(dir), ["a.md"]);
  } finally { chmodSync(dir, 0o700); }
}));

test("setIndexEntry under a differently cased name replaces the line of the on-disk file", withStore((dir) => {
  record(dir, "foo", "Old.");
  setIndexEntry(dir, "foo", "Old.");
  setIndexEntry(dir, "Foo", "New.");
  assert.equal(indexOf(dir), "- [foo] New.\n");
}));

test("ensureIndexLines heals a line with an empty summary", withStore((dir) => {
  record(dir, "a", "Fact a.");
  writeFileSync(join(dir, "INDEX.md"), "- [a] \n");
  assert.deepEqual(ensureIndexLines(dir), ["- [a] Fact a."]);
  assert.equal(indexOf(dir), "- [a] Fact a.\n");
}));

test("markdown files without record frontmatter are not indexed", withStore((dir) => {
  record(dir, "a", "Fact a.");
  writeFileSync(join(dir, "notes.md"), "Just some notes.\n");
  assert.deepEqual(ensureIndexLines(dir), ["- [a] Fact a."]);
}));
