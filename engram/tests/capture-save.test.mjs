import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, symlinkSync, lstatSync, chmodSync, statSync, linkSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const SAVE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "skills", "capture", "save.mjs");

function scaffold() {
  const base = mkdtempSync(join(tmpdir(), "engram-save-"));
  const proj = join(base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  return { base, proj, cfg: join(base, "config"), globalStore: join(base, "config", "engram"), projectStore: join(proj, ".engram") };
}

const withScaffold = (fn) => () => {
  const s = scaffold();
  try { fn(s); } finally { rmSync(s.base, { recursive: true, force: true }); }
};

function save(s, args, stdin = "") {
  const r = spawnSync("node", [SAVE, ...args], {
    cwd: s.proj, input: stdin, encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: s.cfg, ENGRAM_ROOT: "" },
  });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

const read = (path) => readFileSync(path, "utf8");

test("writes the record with its name only, creates the store, and indexes it", withScaffold((s) => {
  const r = save(s, ["--scope", "project", "--name", "port"], "Dev server is on 5173.\nStarted by `npm run dev`.\n");
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /wrote .*port\.md/);
  assert.equal(read(join(s.projectStore, "port.md")), "---\nname: port\n---\nDev server is on 5173.\nStarted by `npm run dev`.\n");
  assert.equal(read(join(s.projectStore, "INDEX.md")), "- [port] Dev server is on 5173.\n");
}));

test("global scope writes under CLAUDE_CONFIG_DIR/engram", withScaffold((s) => {
  assert.equal(save(s, ["--scope", "global", "--name", "tabs"], "Sam uses tabs.").status, 0);
  assert.equal(read(join(s.globalStore, "INDEX.md")), "- [tabs] Sam uses tabs.\n");
}));

test("an index is generated first when the store has records but no INDEX.md, then kept sorted", withScaffold((s) => {
  mkdirSync(s.projectStore, { recursive: true });
  writeFileSync(join(s.projectStore, "old.md"), "---\nname: old\ntype: ref\nttl: 90d\n---\nOld fact.\n");
  assert.equal(save(s, ["--scope", "project", "--name", "aaa"], "New fact.").status, 0);
  assert.equal(read(join(s.projectStore, "INDEX.md")), "- [aaa] New fact.\n- [old] Old fact.\n");
  assert.equal(read(join(s.projectStore, "aaa.md")), "---\nname: aaa\n---\nNew fact.\n");
}));

test("refuses to overwrite without --replace; --replace rewrites the file and its index line", withScaffold((s) => {
  save(s, ["--scope", "project", "--name", "port"], "Old summary.");
  const refused = save(s, ["--scope", "project", "--name", "port"], "New summary.");
  assert.notEqual(refused.status, 0);
  assert.match(refused.err, /already exists.*--replace/);
  assert.match(read(join(s.projectStore, "port.md")), /Old summary\./);
  const replaced = save(s, ["--scope", "project", "--name", "port", "--replace"], "New summary.");
  assert.equal(replaced.status, 0);
  assert.match(replaced.out, /replaced/);
  assert.equal(read(join(s.projectStore, "INDEX.md")), "- [port] New summary.\n");
}));

test("--remove deletes the record and its index line, and fails for an unknown record", withScaffold((s) => {
  save(s, ["--scope", "project", "--name", "a"], "Fact a.");
  save(s, ["--scope", "project", "--name", "b"], "Fact b.");
  const r = save(s, ["--remove", "--scope", "project", "--name", "a"]);
  assert.equal(r.status, 0, r.err);
  assert.ok(!existsSync(join(s.projectStore, "a.md")));
  assert.equal(read(join(s.projectStore, "INDEX.md")), "- [b] Fact b.\n");
  assert.notEqual(save(s, ["--remove", "--scope", "project", "--name", "nope"]).status, 0);
}));

test("rejects bad slugs, scopes and empty bodies without writing", withScaffold((s) => {
  for (const name of ["../evil", "a/b", "a\\b", "..", ".hidden", "INDEX", "pending", "a b", ""]) {
    assert.notEqual(save(s, ["--scope", "project", "--name", name], "x").status, 0, name);
  }
  assert.notEqual(save(s, ["--scope", "team", "--name", "ok"], "x").status, 0);
  const typed = save(s, ["--scope", "project", "--name", "ok", "--type", "ref"], "x");
  assert.notEqual(typed.status, 0);
  assert.match(typed.err, /--type/);
  assert.notEqual(save(s, ["--scope", "project", "--name", "ok"], "  \n").status, 0);
  assert.notEqual(save(s, ["--scope", "project"], "x").status, 0);
  assert.ok(!existsSync(s.projectStore));
}));

test("a summary over 200 characters is refused with its length and nothing is written; 200 is accepted", withScaffold((s) => {
  const tooLong = save(s, ["--scope", "project", "--name", "long"], `${"a".repeat(201)}\nbody`);
  assert.notEqual(tooLong.status, 0);
  assert.match(tooLong.err, /200/);
  assert.match(tooLong.err, /201/);
  assert.ok(!existsSync(s.projectStore));
  assert.equal(save(s, ["--scope", "project", "--name", "fits"], `${"a".repeat(200)}\nbody`).status, 0);
}));

test("the summary limit counts characters, not UTF-16 units", withScaffold((s) => {
  const fits = save(s, ["--scope", "project", "--name", "fits"], `${"😀".repeat(200)}\nbody`);
  assert.equal(fits.status, 0, fits.err);
  const tooLong = save(s, ["--scope", "project", "--name", "long"], `${"😀".repeat(201)}\nbody`);
  assert.notEqual(tooLong.status, 0);
  assert.match(tooLong.err, /201 characters/);
}));

test("a CRLF index survives a save", withScaffold((s) => {
  mkdirSync(s.projectStore, { recursive: true });
  writeFileSync(join(s.projectStore, "old.md"), "---\nname: old\n---\nOld fact.\n");
  writeFileSync(join(s.projectStore, "mid.md"), "---\nname: mid\n---\nMid fact.\n");
  writeFileSync(join(s.projectStore, "INDEX.md"), "- [old] Old fact.\r\n- [mid] Mid fact.\r\n");
  assert.equal(save(s, ["--scope", "project", "--name", "new"], "New fact.").status, 0);
  assert.equal(read(join(s.projectStore, "INDEX.md")), "- [mid] Mid fact.\n- [new] New fact.\n- [old] Old fact.\n");
}));

test("--remove drops the index line even when the record file is already missing", withScaffold((s) => {
  save(s, ["--scope", "project", "--name", "a"], "Fact a.");
  save(s, ["--scope", "project", "--name", "b"], "Fact b.");
  rmSync(join(s.projectStore, "a.md"));
  const r = save(s, ["--remove", "--scope", "project", "--name", "a"]);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /already missing/);
  assert.equal(read(join(s.projectStore, "INDEX.md")), "- [b] Fact b.\n");
}));

test("creating the project store in a git repo adds .engram/ to its .gitignore", withScaffold((s) => {
  writeFileSync(join(s.proj, ".gitignore"), "node_modules");
  assert.equal(save(s, ["--scope", "project", "--name", "a"], "Fact a.").status, 0);
  assert.equal(read(join(s.proj, ".gitignore")), "node_modules\n.engram/\n");
  assert.equal(save(s, ["--scope", "project", "--name", "b"], "Fact b.").status, 0);
  assert.equal(read(join(s.proj, ".gitignore")), "node_modules\n.engram/\n");
}));

test("an existing .engram ignore line and the global store leave .gitignore unchanged", withScaffold((s) => {
  writeFileSync(join(s.proj, ".gitignore"), "# memory\n.engram\n");
  assert.equal(save(s, ["--scope", "project", "--name", "a"], "Fact a.").status, 0);
  assert.equal(read(join(s.proj, ".gitignore")), "# memory\n.engram\n");
  rmSync(join(s.proj, ".gitignore"));
  assert.equal(save(s, ["--scope", "global", "--name", "g"], "Global fact.").status, 0);
  assert.ok(!existsSync(join(s.proj, ".gitignore")));
}));

test("saving and replacing leave only the record and INDEX.md in the store", withScaffold((s) => {
  assert.equal(save(s, ["--scope", "project", "--name", "a"], "First.").status, 0);
  assert.equal(save(s, ["--scope", "project", "--name", "a", "--replace"], "Second.").status, 0);
  assert.deepEqual(readdirSync(s.projectStore).sort(), ["INDEX.md", "a.md"]);
  assert.equal(read(join(s.projectStore, "a.md")), "---\nname: a\n---\nSecond.\n");
}));

test("a failed rename removes the temp file", withScaffold((s) => {
  mkdirSync(join(s.projectStore, "a.md"), { recursive: true });
  const r = save(s, ["--scope", "project", "--name", "a", "--replace"], "Fact.");
  assert.notEqual(r.status, 0);
  assert.deepEqual(readdirSync(s.projectStore).filter((name) => name.endsWith(".tmp")), []);
}));

test("replacing a symlinked record writes through to its target", withScaffold((s) => {
  assert.equal(save(s, ["--scope", "project", "--name", "a"], "First.").status, 0);
  const target = join(s.base, "target.md");
  writeFileSync(target, "---\nname: a\n---\nFirst.\n");
  rmSync(join(s.projectStore, "a.md"));
  symlinkSync(target, join(s.projectStore, "a.md"));
  assert.equal(save(s, ["--scope", "project", "--name", "a", "--replace"], "Second.").status, 0);
  assert.ok(lstatSync(join(s.projectStore, "a.md")).isSymbolicLink());
  assert.equal(read(target), "---\nname: a\n---\nSecond.\n");
}));

test("replacing a hard-linked record updates the other link", withScaffold((s) => {
  assert.equal(save(s, ["--scope", "project", "--name", "a"], "First.").status, 0);
  const other = join(s.base, "other.md");
  linkSync(join(s.projectStore, "a.md"), other);
  assert.equal(save(s, ["--scope", "project", "--name", "a", "--replace"], "Second.").status, 0);
  assert.equal(read(other), "---\nname: a\n---\nSecond.\n");
}));

test("replacing a record keeps its file mode", withScaffold((s) => {
  assert.equal(save(s, ["--scope", "project", "--name", "a"], "First.").status, 0);
  chmodSync(join(s.projectStore, "a.md"), 0o600);
  assert.equal(save(s, ["--scope", "project", "--name", "a", "--replace"], "Second.").status, 0);
  assert.equal(statSync(join(s.projectStore, "a.md")).mode & 0o777, 0o600);
}));

test("a failed replace leaves the old record intact", withScaffold((s) => {
  assert.equal(save(s, ["--scope", "project", "--name", "a"], "First.").status, 0);
  chmodSync(s.projectStore, 0o500);
  try {
    const r = save(s, ["--scope", "project", "--name", "a", "--replace"], "Second.");
    assert.notEqual(r.status, 0);
  } finally {
    chmodSync(s.projectStore, 0o700);
  }
  assert.equal(read(join(s.projectStore, "a.md")), "---\nname: a\n---\nFirst.\n");
}));
