// engram must load with no torch or chain plugin beside it. Run: node --test tests/engram-alone.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, cpSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ENGRAM_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let base;
let copy;

before(() => {
  base = mkdtempSync(join(tmpdir(), "engram-alone-"));
  copy = join(base, "engram");
  cpSync(ENGRAM_ROOT, copy, { recursive: true, filter: (src) => !src.includes("node_modules") });
  mkdirSync(join(base, "cfg", "plugins"), { recursive: true });
});

after(() => rmSync(base, { recursive: true, force: true }));

function run(args, input = "") {
  const env = { ...process.env, HOME: base, CLAUDE_CONFIG_DIR: join(base, "cfg") };
  for (const name of ["TORCH_CLI", "CHAIN_CLI", "ENGRAM_PANE_SESSION", "CLAUDE_ENV_FILE", "TMUX_PANE", "WAVETERM_BLOCKID", "TERM_SESSION_ID", "ITERM_SESSION_ID"]) delete env[name];
  return spawnSync(process.execPath, args, { cwd: base, input, encoding: "utf8", env });
}

test("engram alone, with no torch or chain sibling, runs the CLI", () => {
  const r = run([join(copy, "lib", "handoff-cli.mjs"), "help"]);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /ERR_MODULE_NOT_FOUND/);
});

test("engram alone, the memory loader exits 0 and says nothing for an empty store", () => {
  const r = run([join(copy, "loader", "loader.mjs")], JSON.stringify({ hook_event_name: "SessionStart", cwd: base }));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "");
});
