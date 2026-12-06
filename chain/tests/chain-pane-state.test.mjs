// The run list reads every auto-torch pane's state from the state files in-process. Run: node --test tests/chain-pane-state.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRunDir, writeRunJson } from "../lib/run-layout.mjs";
import { FRESH_STATE, statePathForKey, writeState } from "../lib/autotorch-state.mjs";
import { listRuns, runSummary } from "../lib/chain-runs.mjs";

function withSandbox(fn) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "chain-pane-state-")));
  const proj = join(base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
  try { return fn(proj); } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
    rmSync(base, { recursive: true, force: true });
  }
}

const autotorchRun = (proj, paneKey) => {
  const dir = createRunDir(proj);
  writeRunJson(dir, { kind: "autotorch", paneKey, goal: "g", cwd: proj, started: new Date().toISOString(), max_chain: 10 });
  return dir;
};

test("listRuns and runSummary read each auto-torch run's pane state from its state file", () => withSandbox((proj) => {
  const dirs = ["TMUX_PANE=%1", "TMUX_PANE=%2"].map((key) => autotorchRun(proj, key));
  writeState(statePathForKey("TMUX_PANE=%1"), { ...FRESH_STATE, armed: true, run: dirs[0], gen: 2 });
  const listed = listRuns({ cwd: proj });
  assert.equal(listed.length, 2);
  assert.ok(listed.every((r) => r.kind === "autotorch"));
  assert.equal(runSummary(dirs[0]).kind, "autotorch");
}));

test("a run list with no auto-torch pane reads no pane state", () => withSandbox((proj) => {
  const dir = createRunDir(proj);
  writeRunJson(dir, { goal: "g", cwd: proj, started: new Date().toISOString(), check: "true" });
  writeFileSync(join(dir, "contract.md"), "x");
  assert.equal(listRuns({ cwd: proj }).length, 1);
}));
