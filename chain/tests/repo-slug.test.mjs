import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { repoSlug, repoRunsDir, chainRoot, createRunDir, autotorchRoot } from "../lib/run-layout.mjs";

function withSandbox(fn) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "chain-repo-slug-")));
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
  try { return fn(base); } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
    rmSync(base, { recursive: true, force: true });
  }
}

const repo = (base, parent) => {
  const dir = join(base, parent, "app");
  mkdirSync(join(dir, ".git"), { recursive: true });
  return dir;
};

test("two repos with the same folder name get different run directories", () => withSandbox((base) => {
  const a = repo(base, "a");
  const b = repo(base, "b");
  assert.notEqual(repoSlug(a), repoSlug(b));
  assert.match(repoSlug(a), /^app-[0-9a-f]{8}$/);
  assert.equal(repoSlug(a), repoSlug(join(a, ".git")));
  assert.notEqual(createRunDir(a).split("/").at(-2), createRunDir(b).split("/").at(-2));
}));

test("legacy chain and auto-torch folders named by basename are claimed by the first repo and not seen by the second", () => withSandbox((base) => {
  const a = repo(base, "a");
  const b = repo(base, "b");
  for (const root of [chainRoot(), autotorchRoot()]) {
    mkdirSync(join(root, "app", "20260101-000000"), { recursive: true });
    writeFileSync(join(root, "app", "20260101-000000", "run.json"), "{}");
  }
  const first = repoSlug(a);
  assert.equal(readFileSync(join(repoRunsDir(first), "20260101-000000", "run.json"), "utf8"), "{}");
  assert.equal(existsSync(join(autotorchRoot(), first, "20260101-000000")), true);
  assert.equal(existsSync(join(chainRoot(), "app")), false);
  assert.equal(existsSync(join(autotorchRoot(), "app")), false);
  const second = repoSlug(b);
  assert.equal(existsSync(repoRunsDir(second)), false);
  assert.equal(existsSync(join(autotorchRoot(), second)), false);
}));
