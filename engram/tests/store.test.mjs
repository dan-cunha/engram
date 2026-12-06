// engram store-layer unit tests. Exercises findProjectRoot resolution directly.
// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { findProjectRoot, projectStoreDir } from "../lib/paths-config.mjs";
import { deriveTitle, clip } from "../lib/text.mjs";

function mk(...parts) {
  const p = join(...parts);
  mkdirSync(p, { recursive: true });
  return p;
}

test("findProjectRoot: .engram at cwd", () => {
  const base = mkdtempSync(join(tmpdir(), "engram-root-"));
  mk(base, ".engram");
  assert.equal(findProjectRoot(base), base);
  rmSync(base, { recursive: true, force: true });
});

test("findProjectRoot: walks up to nearest .engram ancestor", () => {
  const base = mkdtempSync(join(tmpdir(), "engram-root-"));
  mk(base, ".engram");
  const deep = mk(base, "a", "b", "c");
  assert.equal(findProjectRoot(deep), base);
  rmSync(base, { recursive: true, force: true });
});

test("findProjectRoot: nested repository does not inherit its parent store", () => {
  const base = mkdtempSync(join(tmpdir(), "engram-root-"));
  mk(base, ".engram");                 // real project store
  const nested = mk(base, "plugins", "engram");
  mk(nested, ".git");                  // plugin's own repo checkout
  assert.equal(findProjectRoot(nested), nested);
  assert.equal(projectStoreDir(nested), join(nested, ".engram"));
  rmSync(base, { recursive: true, force: true });
});

test("findProjectRoot: falls back to .git when no store exists", () => {
  const base = mkdtempSync(join(tmpdir(), "engram-root-"));
  mk(base, ".git");
  const deep = mk(base, "src", "lib");
  assert.equal(findProjectRoot(deep), base);
  rmSync(base, { recursive: true, force: true });
});

test("findProjectRoot: no marker → cwd", () => {
  const base = mkdtempSync(join(tmpdir(), "engram-root-"));
  const deep = mk(base, "x", "y");
  assert.equal(findProjectRoot(deep), deep);
  rmSync(base, { recursive: true, force: true });
});

test("deriveTitle: goal line, label-stripped, length-capped at a word boundary", () => {
  assert.equal(deriveTitle("# cut handoffs to torches\n\n## Next ..."), "cut handoffs to torches");
  assert.equal(deriveTitle("Handoff: PROJ-1 do the thing"), "PROJ-1 do the thing");
  assert.equal(deriveTitle("/goal Done when: PROJ-1 tests pass\n\nNext ..."), "PROJ-1 tests pass");
  const long = deriveTitle("# " + "alpha beta gamma delta ".repeat(6));
  assert.ok(long.length <= 57 && long.endsWith("…"), `capped with ellipsis: ${long}`);
  assert.ok(!long.includes("  "), "whitespace collapsed");
  assert.equal(deriveTitle(""), "untitled");
});

test("clip: bounds a line at a word boundary", () => {
  assert.equal(clip("abc", 10), "abc", "short passes through");
  assert.ok(clip("a".repeat(50), 10).endsWith("…"), "long ellipsized");
});

test("findProjectRoot: ENGRAM_ROOT overrides only the memory store", () => {
  const base = mkdtempSync(join(tmpdir(), "engram-root-"));
  mk(base, ".engram");                          // would resolve here by walk-up
  const override = mkdtempSync(join(tmpdir(), "engram-override-"));
  const prev = process.env.ENGRAM_ROOT;
  process.env.ENGRAM_ROOT = override;
  try {
    assert.equal(findProjectRoot(base), base, "store override does not change checkout identity");
    assert.equal(projectStoreDir(base), join(override, ".engram"));
  } finally {
    if (prev === undefined) delete process.env.ENGRAM_ROOT;
    else process.env.ENGRAM_ROOT = prev;
  }
  rmSync(base, { recursive: true, force: true });
  rmSync(override, { recursive: true, force: true });
});


test("worktree shares its common repository store, not its checkout identity", () => {
  const base = mkdtempSync(join(tmpdir(), "engram-worktree-"));
  try {
    const repo = mk(base, "repo");
    const gitdir = mk(repo, ".git", "worktrees", "feature");
    const worktree = mk(repo, ".worktrees", "feature");
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitdir}\n`);
    writeFileSync(join(gitdir, "commondir"), "../..\n");
    const deep = mk(worktree, "src");
    assert.equal(findProjectRoot(deep), worktree);
    assert.equal(projectStoreDir(deep), join(repo, ".engram"));
  } finally { rmSync(base, { recursive: true, force: true }); }
});
