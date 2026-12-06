// The auto-torch root is computed in-process from the config dir; no run listing or chain command asks another process for it. Run: node --test tests/app-run-roots.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, readFileSync, existsSync } from "node:fs";
import { join, basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { writeRunJson } from "../lib/run-layout.mjs";
import { projectKey } from "../lib/project-key.mjs";
import { createAutotorchRunDir, autotorchRoot as layoutRoot } from "../lib/autotorch-layout.mjs";
import { autotorchRoot, allRunDirs, findRunDir, isRunDirPathInAnyRoot } from "../lib/app-run-roots.mjs";
import { listRuns } from "../lib/chain-runs.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function withConfigDir(fn) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "chain-app-roots-")));
  const proj = join(base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
  try { return fn(proj, base); } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
    rmSync(base, { recursive: true, force: true });
  }
}

const autotorchJson = (proj) => ({ kind: "autotorch", goal: "g", cwd: proj, started: new Date().toISOString(), max_chain: 10 });

test("the root the app reads is the one auto-torch runs are written under", () => withConfigDir((proj) => {
  assert.equal(autotorchRoot(), layoutRoot());
  const dir = createAutotorchRunDir(proj);
  writeRunJson(dir, autotorchJson(proj));
  assert.deepEqual(allRunDirs(), [dir]);
  assert.equal(findRunDir(projectKey(proj), basename(dir)), dir);
  assert.equal(isRunDirPathInAnyRoot(dir), true);
  assert.equal(listRuns({ cwd: proj }).length, 1);
}));

test("switching config dirs answers with the new location's root", () => {
  const roots = [];
  for (let i = 0; i < 2; i++) withConfigDir(() => { roots.push(autotorchRoot()); });
  assert.notEqual(roots[0], roots[1]);
  assert.ok(roots.every((r) => r.endsWith("/cfg/autotorch")));
});

test("the root answers when the process cwd has been deleted", () => withConfigDir((proj, base) => {
  const gone = join(base, "gone");
  mkdirSync(gone);
  const home = process.cwd();
  process.chdir(gone);
  rmSync(gone, { recursive: true });
  try {
    assert.throws(() => process.cwd());
    assert.equal(autotorchRoot(), join(process.env.CLAUDE_CONFIG_DIR, "autotorch"));
  } finally { process.chdir(home); }
}));

test("chain stop finds an auto-torch run without spawning anything", () => withConfigDir((proj, base) => {
  const dir = createAutotorchRunDir(proj);
  writeRunJson(dir, autotorchJson(proj));
  const log = join(base, "spawns.log");
  const r = childProcess.spawnSync(process.execPath, ["--import", join(ROOT, "tests", "spawn-log-preload.mjs"), join(ROOT, "lib", "cli.mjs"), "stop", basename(dir)], {
    cwd: proj, encoding: "utf8", env: { ...process.env, ENGRAM_SERVER_CWD: proj, SPAWN_LOG: log },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /STOP written/);
  assert.equal(existsSync(join(dir, "STOP")), true);
  assert.equal(existsSync(log) ? readFileSync(log, "utf8") : "", "");
}));
