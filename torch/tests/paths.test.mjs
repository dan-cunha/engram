import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { existsSync, readFileSync } from "node:fs";
import { projectKey } from "../lib/project-key.mjs";
import { findProjectRoot, projectStoreDir, torchConfigFiles, savedDir, savedRoot, retiredRoot, retiredDir } from "../lib/paths.mjs";

const mk = (...parts) => { const dir = join(...parts); mkdirSync(dir, { recursive: true }); return dir; };
const tmp = (prefix) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));

function withEngramRoot(value, fn) {
  const prev = process.env.ENGRAM_ROOT;
  if (value === undefined) delete process.env.ENGRAM_ROOT; else process.env.ENGRAM_ROOT = value;
  try { return fn(); } finally {
    if (prev === undefined) delete process.env.ENGRAM_ROOT; else process.env.ENGRAM_ROOT = prev;
  }
}

test("ENGRAM_ROOT moves the project config and the engram store, and leaves checkout identity alone", () => {
  const base = tmp("torch-root-");
  const override = tmp("torch-override-");
  try {
    mk(base, ".git");
    withEngramRoot(override, () => {
      assert.equal(findProjectRoot(base), base);
      assert.equal(torchConfigFiles(base).project, join(override, ".torch", "config.json"));
      assert.equal(projectStoreDir(base), join(override, ".engram"));
    });
  } finally {
    rmSync(base, { recursive: true, force: true });
    rmSync(override, { recursive: true, force: true });
  }
});

test("a linked git worktree reads the main checkout's project config and store, but keeps its own checkout identity", () => {
  const base = tmp("torch-worktree-");
  try {
    const repo = mk(base, "repo");
    const gitdir = mk(repo, ".git", "worktrees", "feature");
    const worktree = mk(repo, ".worktrees", "feature");
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitdir}\n`);
    writeFileSync(join(gitdir, "commondir"), "../..\n");
    const deep = mk(worktree, "src");
    withEngramRoot(undefined, () => {
      assert.equal(findProjectRoot(deep), worktree);
      assert.equal(torchConfigFiles(deep).project, join(repo, ".torch", "config.json"));
      assert.equal(projectStoreDir(deep), join(repo, ".engram"));
    });
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("a .torch directory marks the project root when no .git is above it", () => {
  const base = tmp("torch-marker-");
  try {
    mk(base, ".torch");
    const deep = mk(base, "a", "b");
    withEngramRoot(undefined, () => {
      assert.equal(findProjectRoot(deep), base);
      assert.equal(torchConfigFiles(deep).project, join(base, ".torch", "config.json"));
    });
  } finally { rmSync(base, { recursive: true, force: true }); }
});

function withConfigDir(fn) {
  const base = tmp("torch-saved-key-");
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
  try { return fn(base); } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prev;
    rmSync(base, { recursive: true, force: true });
  }
}

test("two projects with the same folder name get different saved and retired folders", () => withConfigDir((base) => {
  const a = mk(base, "a", "app");
  const b = mk(base, "b", "app");
  mk(a, ".git"); mk(b, ".git");
  assert.notEqual(savedDir(a), savedDir(b));
  assert.notEqual(retiredDir(a), retiredDir(b));
  assert.match(savedDir(a), /\/saved\/app-[0-9a-f]{8}$/);
  assert.equal(savedDir(a), savedDir(join(a, ".git")));
}));

test("saved and retired lookups are pure: a legacy folder named by basename stays in place and is not read", () => withConfigDir((base) => {
  const a = mk(base, "a", "app");
  mk(a, ".git");
  for (const root of [savedRoot(), retiredRoot()]) {
    mk(root, "app");
    writeFileSync(join(root, "app", "wip.md"), "kept");
  }
  assert.equal(existsSync(savedDir(a)), false);
  assert.equal(existsSync(retiredDir(a)), false);
  assert.equal(readFileSync(join(savedRoot(), "app", "wip.md"), "utf8"), "kept");
  assert.equal(readFileSync(join(retiredRoot(), "app", "wip.md"), "utf8"), "kept");
}));

test("a path spelled in the wrong case keys like the true-case path on a case-insensitive volume", () => withConfigDir((base) => {
  const dir = mk(base, "CaseT");
  const miscased = join(base, "caset");
  if (!existsSync(miscased)) return;
  assert.equal(projectKey(miscased), projectKey(dir));
}));
