// chain and torch must load with no engram plugin beside them. Run: node --test tests/chain-alone.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, cpSync, rmSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const CHAIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const keepSource = (src) => !src.includes("node_modules");
let base;
let chain;
let proj;

before(() => {
  base = mkdtempSync(join(tmpdir(), "chain-alone-"));
  chain = join(base, "chain");
  cpSync(CHAIN_ROOT, chain, { recursive: true, filter: keepSource });
  cpSync(join(CHAIN_ROOT, "..", "torch"), join(base, "torch"), { recursive: true, filter: keepSource });
  proj = join(base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(base, "cfg", "plugins"), { recursive: true });
});

after(() => rmSync(base, { recursive: true, force: true }));

function run(args, input = "") {
  const env = { ...process.env, HOME: base, CLAUDE_CONFIG_DIR: join(base, "cfg"), PATH: "/usr/bin:/bin", TMUX_PANE: "" };
  for (const name of ["TORCH_CLI", "ENGRAM_PANE_SESSION", "CLAUDE_ENV_FILE", "TMUX_PANE", "WAVETERM_BLOCKID", "TERM_SESSION_ID", "ITERM_SESSION_ID"]) delete env[name];
  return spawnSync(process.execPath, args, { cwd: proj, input, encoding: "utf8", env });
}

test("chain and torch alone: no engram folder exists beside them", () => {
  assert.equal(existsSync(join(base, "engram")), false);
});

test("chain alone answers help and the autotorch commands", () => {
  const cli = join(chain, "lib", "cli.mjs");
  const help = run([cli, "help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.doesNotMatch(help.stderr, /ERR_MODULE_NOT_FOUND/);
  assert.equal(JSON.parse(run([cli, "autotorch-root", "--json"]).stdout).root, join(base, "cfg", "autotorch"));
  assert.equal(JSON.parse(run([cli, "config", "autofire", "--json"]).stdout).enabled, true);
  assert.deepEqual(JSON.parse(run([cli, "autotorch-state", "--json", "k"]).stdout).k.armed, false);
});

test("chain alone lists no runs without shelling out to engram", () => {
  const r = run([join(chain, "lib", "cli.mjs"), "status"]);
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stderr, /ENOENT|project directory missing|ERR_MODULE_NOT_FOUND/);
});

for (const hook of ["next-autofire", "auto-torch-arm", "autotorch-pend", "autotorch-session"]) {
  test(`chain alone, the ${hook} hook exits 0 and says nothing`, () => {
    const payload = JSON.stringify({ hook_event_name: "SessionStart", source: "startup", tool_name: "Bash", tool_input: { command: "ls" }, prompt: "hello", session_id: "alone", cwd: proj, stop_hook_active: false, last_assistant_message: "Done.\n\nNext: run the tests." });
    const r = run([join(chain, "hooks", `${hook}.mjs`)], payload);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, "");
    assert.equal(r.stdout, "");
  });
}
