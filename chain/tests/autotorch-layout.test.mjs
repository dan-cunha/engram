// Auto-torch runs have their own root; runs left under the chain root still list, resolve, stop and clear. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, existsSync, realpathSync, rmSync } from "node:fs";
import { join, basename } from "node:path";
import { tmpdir } from "node:os";
import { createRunDir, writeRunJson, chainRoot, isStopped, isCleared, runKeyOf } from "../lib/run-layout.mjs";
import { projectKey } from "../lib/project-key.mjs";
import { createAutotorchRunDir, AUTOTORCH_RUN_SUFFIX } from "../lib/autotorch-layout.mjs";
import { autotorchRoot, findRunDir, allRunDirs, isRunDirPathInAnyRoot } from "../lib/app-run-roots.mjs";
import { listRuns, runSummary } from "../lib/chain-runs.mjs";
import { resolveRun } from "../lib/chain-core.mjs";
import { stopRun, clearRun } from "../lib/chain-supervisor.mjs";

function withSandbox(fn) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "engram-at-layout-")));
  const proj = join(base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
  try { return fn(proj); } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
    rmSync(base, { recursive: true, force: true });
  }
}

const autotorchJson = (proj) => ({ kind: "autotorch", goal: "Run the tests.", cwd: proj, started: new Date().toISOString(), max_chain: 10 });
const chainJson = (proj) => ({ goal: "g", cwd: proj, started: new Date().toISOString(), check: "true" });

function legacyAutotorchRun(proj, name = "20260101-000000") {
  const dir = join(chainRoot(), projectKey(proj), name);
  mkdirSync(dir, { recursive: true });
  writeRunJson(dir, autotorchJson(proj));
  return dir;
}

test("a new auto-torch run lands under the auto-torch root, not the chain root", () => withSandbox((proj) => {
  const dir = createAutotorchRunDir(proj);
  assert.equal(dir.startsWith(join(autotorchRoot(), projectKey(proj)) + "/"), true);
  assert.equal(basename(dir).endsWith(AUTOTORCH_RUN_SUFFIX), true);
  assert.equal(existsSync(chainRoot()), false);
  assert.equal(autotorchRoot().startsWith(process.env.CLAUDE_CONFIG_DIR), true);
}));

test("a chain run and an auto-torch run made in the same second get different run keys", () => withSandbox((proj) => {
  const chainDir = createRunDir(proj);
  writeRunJson(chainDir, chainJson(proj));
  const autotorchDir = createAutotorchRunDir(proj);
  writeRunJson(autotorchDir, autotorchJson(proj));
  assert.notEqual(runKeyOf(chainDir), runKeyOf(autotorchDir));
  assert.equal(findRunDir(projectKey(proj), basename(chainDir)), chainDir);
  assert.equal(findRunDir(projectKey(proj), basename(autotorchDir)), autotorchDir);
}));

test("listRuns shows new, legacy and chain runs together, for this repo and for all", () => withSandbox((proj) => {
  const legacy = legacyAutotorchRun(proj);
  const fresh = createAutotorchRunDir(proj);
  writeRunJson(fresh, autotorchJson(proj));
  const chain = createRunDir(proj);
  writeRunJson(chain, chainJson(proj));
  for (const options of [{ cwd: proj }, { cwd: proj, all: true }]) {
    const runs = listRuns(options);
    assert.deepEqual(runs.map((r) => r.dir).sort(), [legacy, fresh, chain].sort());
    assert.deepEqual(runs.map((r) => r.kind ?? "chain").sort(), ["autotorch", "autotorch", "chain"]);
    assert.equal(new Set(runs.map((r) => `${r.slug}/${r.run}`)).size, 3);
  }
  assert.equal(allRunDirs().length, 3);
}));

test("a legacy auto-torch run resolves, reads, stops and clears; so does a new one", () => withSandbox((proj) => {
  const legacy = legacyAutotorchRun(proj);
  const fresh = createAutotorchRunDir(proj);
  writeRunJson(fresh, autotorchJson(proj));
  for (const dir of [legacy, fresh]) {
    assert.equal(findRunDir(projectKey(proj), basename(dir)), dir);
    assert.equal(resolveRun(basename(dir), proj), dir);
    assert.equal(isRunDirPathInAnyRoot(dir), true);
    assert.equal(runSummary(dir).kind, "autotorch");
    stopRun(dir);
    assert.equal(isStopped(dir), true);
    assert.equal(runSummary(dir).state, "stopped");
    clearRun(dir, { dropStashes: () => {} });
    assert.equal(isCleared(dir), true);
  }
  assert.deepEqual(listRuns({ cwd: proj }), []);
}));

test("a path outside both roots is not a run dir path", () => withSandbox((proj) => {
  assert.equal(isRunDirPathInAnyRoot(join(proj, "proj", "x")), false);
  assert.equal(isRunDirPathInAnyRoot(join(autotorchRoot(), projectKey(proj))), false);
}));

test("resolveRun names both roots it looked in when a bare name matches nothing", () => withSandbox((proj) => {
  assert.throws(() => resolveRun("20260101-000000-auto", proj), (e) => {
    assert.ok(e.message.includes(join(chainRoot(), projectKey(proj), "20260101-000000-auto")), e.message);
    assert.ok(e.message.includes(join(autotorchRoot(), projectKey(proj), "20260101-000000-auto")), e.message);
    return true;
  });
}));
