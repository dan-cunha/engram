import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

test("repoSlug is a pure lookup: a legacy folder named by basename stays in place and is not read", () => withSandbox((base) => {
  const a = repo(base, "a");
  for (const root of [chainRoot(), autotorchRoot()]) {
    mkdirSync(join(root, "app", "20260101-000000"), { recursive: true });
    writeFileSync(join(root, "app", "20260101-000000", "run.json"), "{}");
  }
  const slug = repoSlug(a);
  assert.equal(existsSync(join(chainRoot(), "app", "20260101-000000", "run.json")), true);
  assert.equal(existsSync(join(autotorchRoot(), "app", "20260101-000000", "run.json")), true);
  assert.equal(existsSync(repoRunsDir(slug)), false);
  assert.equal(existsSync(join(autotorchRoot(), slug)), false);
}));
