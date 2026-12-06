// engram forwards resume/fit/torch/stash/config prepare to the torch CLI. Run: node --test tests/torch-alias-forward.test.mjs
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, cpSync, readFileSync, realpathSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { findTorchCli, forwardToTorch, torchJson } from "../lib/torch-forward.mjs";

const BIN = resolve(dirname(fileURLToPath(import.meta.url)), "..", "bin", "engram");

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

test("engram stash passes argv, stdin, stderr and the exit code through to the torch CLI", (t) => {
  const sb = sandbox(t);
  const stub = sb.makeStub(join(sb.base, "stub"));
  const r = runEngram(sb, ["stash", "--yes", "--title=a b", "body text"], { input: "piped", env: { TORCH_CLI: stub, STUB_EXIT: "3" } });
  assert.equal(r.code, 3);
  assert.deepEqual(r.stub.argv, ["stash", "--yes", "--title=a b", "body text"]);
  assert.equal(r.stub.stdin, "piped");
  assert.match(r.stderr, /stub-stderr/);
});

test("resume, fit and config prepare are forwarded to the torch CLI", (t) => {
  const sb = sandbox(t);
  const stub = sb.makeStub(join(sb.base, "stub"));
  writeFileSync(join(dirname(stub), "commands.mjs"), `export const handoffCommands = () => [];
export const configPrepareCommand = (prog) => ({ name: "config", order: 21, flags: { json: "bool" }, usage: prog + " config prepare --json" });
`);
  const env = { TORCH_CLI: stub };
  assert.deepEqual(runEngram(sb, ["resume", "wip", "--json"], { env }).stub.argv, ["resume", "wip", "--json"]);
  assert.deepEqual(runEngram(sb, ["fit", "--max", "10", "x"], { env }).stub.argv, ["fit", "--max", "10", "x"]);
  assert.deepEqual(runEngram(sb, ["config", "prepare", "--json"], { env }).stub.argv, ["config", "prepare", "--json"]);
});

test("engram config is an unknown command when the torch CLI registers no config command", (t) => {
  const sb = sandbox(t);
  const stub = sb.makeStub(join(sb.base, "stub"));
  const r = runEngram(sb, ["config"], { env: { TORCH_CLI: stub } });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /unknown command: config/);
  assert.doesNotMatch(r.stderr, /undefined/);
});

test("engram torch reaches the torch CLI with its command word, and the torch CLI is told to speak as engram", (t) => {
  const sb = sandbox(t);
  const stub = sb.makeStub(join(sb.base, "stub"));
  const r = runEngram(sb, ["torch", "--draft", "--session", "abc"], { env: { TORCH_CLI: stub } });
  assert.deepEqual(r.stub.argv, ["torch", "--draft", "--session", "abc"]);
  assert.equal(r.stub.prog, "engram");
});

test("the torch CLI runs in the directory engram acts on", (t) => {
  const sb = sandbox(t);
  const stub = sb.makeStub(join(sb.base, "stub"));
  const elsewhere = join(sb.base, "elsewhere");
  mkdirSync(elsewhere);
  const r = runEngram(sb, ["fit", "x"], { env: { TORCH_CLI: stub, ENGRAM_SERVER_CWD: elsewhere } });
  assert.equal(r.stub.torchCwd, elsewhere);
});

test("TORCH_CLI may point at an executable bin as well as a cli.mjs", (t) => {
  const sb = sandbox(t);
  const bin = join(sb.base, "torch-bin");
  writeFileSync(bin, '#!/usr/bin/env bash\necho "{\\"argv\\":[\\"$*\\"],\\"stdin\\":\\"\\",\\"cwd\\":\\"\\"}"\nexit 4\n');
  chmodSync(bin, 0o755);
  const r = runEngram(sb, ["fit", "a", "b"], { env: { TORCH_CLI: bin } });
  assert.equal(r.code, 4);
  assert.deepEqual(r.stub.argv, ["fit a b"]);
});

test("TORCH_CLI wins over the sibling plugin", (t) => {
  const sb = sandbox(t);
  sb.makeStub(join(sb.base, "plugins", "torch"));
  const override = sb.makeStub(join(sb.base, "override"));
  assert.equal(findTorchCli({ env: { TORCH_CLI: override }, pluginRoot: sb.pluginRoot, configHome: sb.cfg }).path, override);
  assert.equal(findTorchCli({ env: {}, pluginRoot: sb.pluginRoot, configHome: sb.cfg }).path, join(sb.pluginRoot, "..", "torch", "lib", "cli.mjs"));
});

test("a TORCH_CLI that does not exist falls through to the sibling", (t) => {
  const sb = sandbox(t);
  sb.makeStub(join(sb.base, "plugins", "torch"));
  const found = findTorchCli({ env: { TORCH_CLI: join(sb.base, "missing.mjs") }, pluginRoot: sb.pluginRoot, configHome: sb.cfg });
  assert.equal(found.path, join(sb.pluginRoot, "..", "torch", "lib", "cli.mjs"));
});

test("with no sibling, the torch plugin is found through installed_plugins.json", (t) => {
  const sb = sandbox(t);
  const installed = join(sb.base, "cache", "torch", "1.0.0");
  const stub = sb.makeStub(installed);
  writeFileSync(join(sb.cfg, "plugins", "installed_plugins.json"), JSON.stringify({
    version: 2,
    plugins: {
      "engram@local": [{ scope: "user", installPath: join(sb.base, "cache", "engram") }],
      "torch@local": [{ scope: "user", installPath: join(sb.base, "cache", "torch", "0.0.0-gone") }, { scope: "user", installPath: installed }],
    },
  }));
  assert.equal(findTorchCli({ env: {}, pluginRoot: sb.pluginRoot, configHome: sb.cfg }).path, stub);
});

test("forwardToTorch finds the installed torch plugin and passes its stdout through", (t) => {
  const sb = sandbox(t);
  const installed = join(sb.base, "cache", "torch");
  sb.makeStub(installed);
  writeFileSync(join(sb.cfg, "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "torch@local": [{ installPath: installed }] } }));
  const r = spawnSync(process.execPath, ["-e", `
    import("${new URL("../lib/torch-forward.mjs", import.meta.url).href}").then((m) => {
      process.exitCode = m.forwardToTorch(["fit", "x"], { pluginRoot: ${JSON.stringify(sb.pluginRoot)}, configHome: ${JSON.stringify(sb.cfg)} });
    });
  `], { encoding: "utf8", env: { ...process.env, TORCH_CLI: "" } });
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout.trim()).argv, ["fit", "x"]);
});

test("with torch nowhere to be found, the error names all three places and the exit is non-zero", (t) => {
  const sb = sandbox(t);
  const error = mock.method(console, "error", () => {});
  const code = forwardToTorch(["fit", "x"], { env: {}, pluginRoot: sb.pluginRoot, configHome: sb.cfg });
  const message = error.mock.calls[0].arguments[0];
  error.mock.restore();
  assert.equal(code, 1);
  assert.match(message, /TORCH_CLI \(not set\)/);
  assert.ok(message.includes(join(sb.base, "plugins", "torch", "lib", "cli.mjs")));
  assert.ok(message.includes(join(sb.cfg, "plugins", "installed_plugins.json")));
});

test("torchJson parses the forwarded CLI's stdout and refuses a non-zero exit", (t) => {
  const sb = sandbox(t);
  const stub = sb.makeStub(join(sb.base, "stub"));
  assert.deepEqual(torchJson(["stash", "ls", "--json"], { env: { TORCH_CLI: stub }, cwd: sb.base }).argv, ["stash", "ls", "--json"]);
  process.env.STUB_EXIT = "2";
  try { assert.throws(() => torchJson(["stash", "ls"], { env: { TORCH_CLI: stub }, cwd: sb.base }), /exited 2/); }
  finally { delete process.env.STUB_EXIT; }
});

test("a relative TORCH_CLI is resolved against the cwd, so it can never be taken for engram's own lib/cli.mjs", (t) => {
  const sb = sandbox(t);
  const stub = sb.makeStub(join(sb.base, "stub"));
  const relative = join("..", "stub", "lib", "cli.mjs");
  const lookup = { env: { TORCH_CLI: relative }, pluginRoot: sb.pluginRoot, configHome: sb.cfg };
  assert.match(findTorchCli(lookup).error, /does not exist/);
  const here = process.cwd();
  process.chdir(join(sb.base, "plugins"));
  try { assert.equal(realpathSync(findTorchCli(lookup).path), realpathSync(stub)); }
  finally { process.chdir(here); }
});

test("installed_plugins entries without an absolute installPath are skipped", (t) => {
  const sb = sandbox(t);
  const installed = join(sb.base, "cache", "torch");
  const stub = sb.makeStub(installed);
  writeFileSync(join(sb.cfg, "plugins", "installed_plugins.json"), JSON.stringify({
    plugins: { "torch@local": [{ scope: "user" }, { installPath: "relative/torch" }, { installPath: installed }] },
  }));
  assert.equal(findTorchCli({ env: {}, pluginRoot: sb.pluginRoot, configHome: sb.cfg }).path, stub);
});

test("engram loads with no torch anywhere: forwarded commands print the not-found error, the rest work", (t) => {
  const sb = sandbox(t);
  const lonely = join(sb.base, "lonely");
  mkdirSync(lonely);
  cpSync(join(import.meta.dirname, "..", "lib"), join(lonely, "engram", "lib"), { recursive: true });
  cpSync(join(import.meta.dirname, "..", "package.json"), join(lonely, "engram", "package.json"));
  const proj = join(sb.base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  const run = (...args) => spawnSync(process.execPath, [join(lonely, "engram", "lib", "handoff-cli.mjs"), ...args], {
    cwd: proj, encoding: "utf8", env: { ...process.env, HOME: sb.base, CLAUDE_CONFIG_DIR: sb.cfg, TORCH_CLI: "", CHAIN_CLI: "" },
  });
  const fit = run("fit", "x");
  assert.notEqual(fit.status, 0);
  assert.match(fit.stderr, /the torch CLI was not found/);
  const help = run("help");
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^engram — /);
});

test("bare `engram torch` prints the torch usage; a stray positional is ignored beside --draft", (t) => {
  const sb = sandbox(t);
  const proj = join(sb.base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  const run = (...args) => spawnSync(BIN, args, { cwd: proj, encoding: "utf8", env: { ...process.env, HOME: sb.base, CLAUDE_CONFIG_DIR: sb.cfg } });
  const bare = run("torch");
  assert.equal(bare.status, 0);
  assert.match(bare.stdout, /^ {2}engram torch --draft/);
  assert.doesNotMatch(bare.stdout, /engram stash/);
  const stray = run("torch", "x", "--draft");
  assert.doesNotMatch(stray.stderr, /unknown command/);
});

