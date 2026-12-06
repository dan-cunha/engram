// The dashboard CLI reads the stash state through the torch CLI and sends config autofire to chain. Run: node --test tests/torch-forward.test.mjs
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { BIN } from "./cli-helpers.mjs";
import { dashboardState } from "../lib/state.mjs";

const STUB_SOURCE = `import { readFileSync } from "node:fs";
const stdin = process.stdin.isTTY ? "" : readFileSync(0, "utf8");
process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), stdin, cwd: process.cwd(), torchCwd: process.env.TORCH_CWD, prog: process.env.TORCH_PROG }) + "\\n");
process.stderr.write("stub-stderr\\n");
process.exit(Number(process.env.STUB_EXIT || 0));
`;

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "torch-forward-"));
  const makeStub = (dir) => {
    mkdirSync(join(dir, "lib"), { recursive: true });
    const cli = join(dir, "lib", "cli.mjs");
    writeFileSync(cli, STUB_SOURCE);
    return cli;
  };
  const pluginRoot = join(base, "plugins", "engram");
  mkdirSync(pluginRoot, { recursive: true });
  const cfg = join(base, "cfg");
  mkdirSync(join(cfg, "plugins"), { recursive: true });
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return { base, pluginRoot, cfg, makeStub };
}

function runEngram(sb, args, { input = "", env = {} } = {}) {
  const proj = join(sb.base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  const r = spawnSync(BIN, args, {
    cwd: proj, input, encoding: "utf8",
    env: { ...process.env, HOME: sb.base, CLAUDE_CONFIG_DIR: sb.cfg, ...env },
  });
  const line = r.stdout.trim().split("\n").filter((l) => l.startsWith("{")).pop();
  return { code: r.status, stderr: r.stderr, stub: line ? JSON.parse(line) : null };
}

test("config autofire goes to the chain CLI, not torch", (t) => {
  const sb = sandbox(t);
  const stub = sb.makeStub(join(sb.base, "stub"));
  assert.equal(runEngram(sb, ["config", "autofire", "--json"], { env: { TORCH_CLI: stub } }).stub.argv, undefined);
});

test("state --json reports no stashes, with a one-line warning, when torch fails", (t) => {
  const sb = sandbox(t);
  const stub = sb.makeStub(join(sb.base, "stub"));
  const error = mock.method(console, "error", () => {});
  const previous = process.env.TORCH_CLI;
  process.env.TORCH_CLI = stub;
  process.env.STUB_EXIT = "2";
  try {
    const state = dashboardState(sb.base);
    assert.deepEqual([state.stashes, state.stashIndex], [[], []]);
    assert.equal(typeof state.globalStore, "string");
    assert.equal(error.mock.calls.length, 1);
    assert.match(error.mock.calls[0].arguments[0], /^dashboard state: stashes unavailable[^\n]*exited 2/);
  } finally {
    error.mock.restore();
    delete process.env.STUB_EXIT;
    if (previous === undefined) delete process.env.TORCH_CLI; else process.env.TORCH_CLI = previous;
  }
});

test("state --json asks torch to prune the stash index", (t) => {
  const sb = sandbox(t);
  const stub = sb.makeStub(join(sb.base, "stub"));
  const log = join(sb.base, "argv.log");
  writeFileSync(stub, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");\nconsole.log("[]");\n`);
  const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "lib", "cli.mjs"), "state", "--json"], {
    cwd: sb.base, encoding: "utf8", env: { ...process.env, HOME: sb.base, CLAUDE_CONFIG_DIR: sb.cfg, TORCH_CLI: stub },
  });
  assert.equal(r.status, 0, r.stderr);
  const calls = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(calls, [["stash", "ls", "--json"], ["stash", "ls", "--all", "--json", "--prune"]]);
});

