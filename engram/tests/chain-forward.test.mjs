import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync, realpathSync, symlinkSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { BIN } from "./cli-helpers.mjs";
import { findChainCli, importChainApi, ABSENT_CHAIN_API_NAMES } from "../lib/chain-forward.mjs";

const ENGRAM_ROOT = join(import.meta.dirname, "..");
const CHAIN_ROOT = join(ENGRAM_ROOT, "..", "chain");

const STUB_CLI = `import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
const stdin = process.stdin.isTTY ? "" : readFileSync(0, "utf8");
const mode = process.env.STUB_MODE;
if (mode === "detach") {
  const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "ignore" });
  sleeper.unref();
  console.log("detached pid " + sleeper.pid);
  process.exit(0);
}
if (mode === "die") {
  console.log("ready");
  setInterval(() => {}, 1000);
} else if (mode === "wait") {
  process.on("SIGTERM", () => { console.log("got SIGTERM"); process.exit(7); });
  console.log("ready");
  setInterval(() => {}, 1000);
} else {
  process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), stdin, cwd: process.cwd(), serverCwd: process.env.ENGRAM_SERVER_CWD, prog: process.env.CHAIN_PROG ?? null }) + "\\n");
  process.stderr.write("stub-stderr\\n");
  process.exit(Number(process.env.STUB_EXIT || 0));
}
`;

function sandbox(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "chain-forward-")));
  const pluginRoot = join(base, "plugins", "engram");
  mkdirSync(pluginRoot, { recursive: true });
  const cfg = join(base, "cfg");
  mkdirSync(join(cfg, "plugins"), { recursive: true });
  const proj = join(base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  const makeStub = (dir, source = STUB_CLI) => {
    mkdirSync(join(dir, "lib"), { recursive: true });
    const cli = join(dir, "lib", "cli.mjs");
    writeFileSync(cli, source);
    writeFileSync(join(dir, "lib", "dashboard-api.mjs"), "export const chainCommands = [];\n");
    return cli;
  };
  const install = (installPath) => writeFileSync(join(cfg, "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "chain@local": [{ installPath }] } }));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return { base, pluginRoot, cfg, proj, makeStub, install };
}

const engramEnv = (sb, env = {}) => ({ ...process.env, HOME: sb.base, CLAUDE_CONFIG_DIR: sb.cfg, CHAIN_CLI: "", ...env });

function runEngram(sb, args, { input = "", env = {} } = {}) {
  const r = spawnSync(BIN, args, { cwd: sb.proj, input, encoding: "utf8", env: engramEnv(sb, env) });
  const line = r.stdout.trim().split("\n").filter((l) => l.startsWith("{")).pop();
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, stub: line ? JSON.parse(line) : null };
}

test("CHAIN_CLI wins over the sibling plugin, and the sibling wins over the installed copy", (t) => {
  const sb = sandbox(t);
  const sibling = sb.makeStub(join(sb.base, "plugins", "chain"));
  const override = sb.makeStub(join(sb.base, "override"));
  const installed = join(sb.base, "cache", "chain", "1.0.0");
  sb.makeStub(installed);
  sb.install(installed);
  const lookup = { pluginRoot: sb.pluginRoot, configHome: sb.cfg };
  assert.equal(findChainCli({ ...lookup, env: { CHAIN_CLI: override } }).path, override);
  assert.equal(findChainCli({ ...lookup, env: {} }).path, sibling);
});

test("a CHAIN_CLI that does not exist falls through to the sibling", (t) => {
  const sb = sandbox(t);
  const sibling = sb.makeStub(join(sb.base, "plugins", "chain"));
  assert.equal(findChainCli({ env: { CHAIN_CLI: join(sb.base, "missing.mjs") }, pluginRoot: sb.pluginRoot, configHome: sb.cfg }).path, sibling);
});

test("with no sibling, the chain plugin is found through installed_plugins.json, skipping stale and relative entries", (t) => {
  const sb = sandbox(t);
  const installed = join(sb.base, "cache", "chain", "1.0.0");
  const stub = sb.makeStub(installed);
  writeFileSync(join(sb.cfg, "plugins", "installed_plugins.json"), JSON.stringify({
    plugins: {
      "engram@local": [{ installPath: join(sb.base, "cache", "engram") }],
      "chain@local": [{ scope: "user" }, { installPath: "relative/chain" }, { installPath: join(sb.base, "cache", "chain", "0.0.0-gone") }, { installPath: installed }],
    },
  }));
  assert.equal(findChainCli({ env: {}, pluginRoot: sb.pluginRoot, configHome: sb.cfg }).path, stub);
});

test("a relative CHAIN_CLI is resolved against the cwd", (t) => {
  const sb = sandbox(t);
  const stub = sb.makeStub(join(sb.base, "stub"));
  const lookup = { env: { CHAIN_CLI: join("..", "stub", "lib", "cli.mjs") }, pluginRoot: sb.pluginRoot, configHome: sb.cfg };
  assert.match(findChainCli(lookup).error, /does not exist/);
  const here = process.cwd();
  process.chdir(join(sb.base, "plugins"));
  try { assert.equal(realpathSync(findChainCli(lookup).path), realpathSync(stub)); } finally { process.chdir(here); }
});

test("with chain nowhere to be found, the error says it is not installed and names all three places", (t) => {
  const sb = sandbox(t);
  const { error } = findChainCli({ env: {}, pluginRoot: sb.pluginRoot, configHome: sb.cfg });
  assert.match(error, /the chain plugin is not installed/);
  assert.match(error, /CHAIN_CLI \(not set\)/);
  assert.ok(error.includes(join(sb.base, "plugins", "chain", "lib", "cli.mjs")));
  assert.ok(error.includes(join(sb.cfg, "plugins", "installed_plugins.json")));
});

test("engram chain passes argv, stdin, stderr and the exit code through, speaking as engram chain", (t) => {
  const sb = sandbox(t);
  const stub = sb.makeStub(join(sb.base, "stub"));
  const r = runEngram(sb, ["chain", "new", "--goal", "Done when: x"], { input: "piped", env: { CHAIN_CLI: stub, STUB_EXIT: "3" } });
  assert.equal(r.code, 3);
  assert.deepEqual(r.stub.argv, ["new", "--goal", "Done when: x"]);
  assert.equal(r.stub.stdin, "piped");
  assert.equal(r.stub.prog, "engram chain");
  assert.match(r.stderr, /stub-stderr/);
});

test("the chain CLI runs in the directory engram acts on", (t) => {
  const sb = sandbox(t);
  const stub = sb.makeStub(join(sb.base, "stub"));
  const elsewhere = join(sb.base, "elsewhere");
  mkdirSync(elsewhere);
  const r = runEngram(sb, ["chain", "status"], { env: { CHAIN_CLI: stub, ENGRAM_SERVER_CWD: elsewhere } });
  assert.equal(r.stub.cwd, elsewhere);
  assert.equal(r.stub.serverCwd, elsewhere);
});

test("autotorch-state, autotorch-root and config autofire are forwarded as chain commands, without the engram chain voice", (t) => {
  const sb = sandbox(t);
  const env = { CHAIN_CLI: sb.makeStub(join(sb.base, "stub")) };
  const state = runEngram(sb, ["autotorch-state", "--json", "p1", "p2"], { env });
  assert.deepEqual(state.stub.argv, ["autotorch-state", "--json", "p1", "p2"]);
  assert.equal(state.stub.prog, null);
  assert.deepEqual(runEngram(sb, ["autotorch-root", "--json"], { env }).stub.argv, ["autotorch-root", "--json"]);
  assert.deepEqual(runEngram(sb, ["config", "autofire", "--json"], { env }).stub.argv, ["config", "autofire", "--json"]);
});

test("a call without --json gets engram's usage and exit 1, with no chain CLI run", (t) => {
  const sb = sandbox(t);
  const env = { CHAIN_CLI: sb.makeStub(join(sb.base, "stub")) };
  for (const args of [["autotorch-state"], ["autotorch-root"], ["config", "autofire"], ["config", "bogus", "--json"]]) {
    const r = runEngram(sb, args, { env });
    assert.equal(r.code, 1, args.join(" "));
    assert.equal(r.stub, null, args.join(" "));
    assert.match(r.stderr, /^ {2}engram (config|autotorch-state|autotorch-root)/, args.join(" "));
  }
});

test("engram chain start --detach returns while the detached driver it left behind is still alive", (t) => {
  const sb = sandbox(t);
  const env = { CHAIN_CLI: sb.makeStub(join(sb.base, "stub")), STUB_MODE: "detach" };
  const began = Date.now();
  const r = runEngram(sb, ["chain", "start", "run1", "--detach"], { env });
  const elapsed = Date.now() - began;
  const pid = Number(r.stdout.match(/detached pid (\d+)/)[1]);
  t.after(() => { try { process.kill(pid); } catch {} });
  assert.equal(r.code, 0);
  assert.ok(elapsed < 5000, `took ${elapsed}ms`);
  assert.doesNotThrow(() => process.kill(pid, 0));
});

test("a SIGTERM to engram reaches the chain CLI it is running", async (t) => {
  const sb = sandbox(t);
  const child = spawn(BIN, ["chain", "start", "run1"], { cwd: sb.proj, env: engramEnv(sb, { CHAIN_CLI: sb.makeStub(join(sb.base, "stub")), STUB_MODE: "wait" }) });
  t.after(() => child.kill("SIGKILL"));
  child.stdin.end();
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  await new Promise((resolve) => { const poll = setInterval(() => { if (out.includes("ready")) { clearInterval(poll); resolve(); } }, 20); });
  child.kill("SIGTERM");
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, 7);
  assert.match(out, /got SIGTERM/);
});

function lonelyEngram(sb) {
  const lonely = join(sb.base, "lonely");
  cpSync(join(ENGRAM_ROOT, "lib"), join(lonely, "engram", "lib"), { recursive: true });
  cpSync(join(ENGRAM_ROOT, "package.json"), join(lonely, "engram", "package.json"));
  return join(lonely, "engram", "lib", "cli.mjs");
}

for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130]]) {
  test(`a chain CLI killed by ${signal} makes engram exit ${code}`, async (t) => {
    const sb = sandbox(t);
    const child = spawn(BIN, ["chain", "start", "run1"], { cwd: sb.proj, env: engramEnv(sb, { CHAIN_CLI: sb.makeStub(join(sb.base, "stub")), STUB_MODE: "die" }) });
    t.after(() => child.kill("SIGKILL"));
    child.stdin.end();
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    await new Promise((resolve) => { const poll = setInterval(() => { if (out.includes("ready")) { clearInterval(poll); resolve(); } }, 20); });
    child.kill(signal);
    assert.equal(await new Promise((resolve) => child.on("exit", resolve)), code);
  });
}

test("a nested engram forward does not inherit the engram chain voice", (t) => {
  const sb = sandbox(t);
  const env = { CHAIN_CLI: sb.makeStub(join(sb.base, "stub")), CHAIN_PROG: "engram chain" };
  assert.equal(runEngram(sb, ["autotorch-root", "--json"], { env }).stub.prog, null);
  assert.equal(runEngram(sb, ["chain", "status"], { env }).stub.prog, "engram chain");
});

test("a deleted working directory is reported as the missing directory, not as a chain CLI failure", (t) => {
  const sb = sandbox(t);
  const gone = join(sb.base, "gone");
  const r = runEngram(sb, ["chain", "status"], { env: { CHAIN_CLI: sb.makeStub(join(sb.base, "stub")), ENGRAM_SERVER_CWD: gone } });
  assert.equal(r.code, 1);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr.trim(), `engram: the directory ${gone} does not exist`);
});

test("a symlinked launcher is followed to the real plugin before lib/ is derived", (t) => {
  const sb = sandbox(t);
  const real = join(sb.base, "real-chain");
  mkdirSync(join(real, "bin"), { recursive: true });
  sb.makeStub(real);
  writeFileSync(join(real, "bin", "chain"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(real, "bin", "chain"), 0o755);
  mkdirSync(join(sb.base, "links"));
  symlinkSync(join(real, "bin", "chain"), join(sb.base, "links", "chain"));
  const found = findChainCli({ env: { CHAIN_CLI: join(sb.base, "links", "chain") }, pluginRoot: sb.pluginRoot, configHome: sb.cfg });
  assert.equal(found.path, join(sb.base, "links", "chain"));
  assert.equal(found.libDir, join(real, "lib"));
});

test("a CHAIN_CLI hit with no dashboard API falls through to the next lookup", (t) => {
  const sb = sandbox(t);
  const sibling = sb.makeStub(join(sb.base, "plugins", "chain"));
  const bare = join(sb.base, "bare", "lib", "cli.mjs");
  mkdirSync(join(sb.base, "bare", "lib"), { recursive: true });
  writeFileSync(bare, "");
  assert.equal(findChainCli({ env: { CHAIN_CLI: bare }, pluginRoot: sb.pluginRoot, configHome: sb.cfg }).path, sibling);
});

test("a chain plugin with a CLI but no dashboard API is refused as too old, by the forwarder, the hooks and the API import", async (t) => {
  const sb = sandbox(t);
  const oldChain = join(sb.base, "plugins", "chain", "lib", "cli.mjs");
  mkdirSync(join(sb.base, "plugins", "chain", "lib"), { recursive: true });
  writeFileSync(oldChain, STUB_CLI);
  const lookup = { env: {}, pluginRoot: sb.pluginRoot, configHome: sb.cfg };
  const { error, tooOld } = findChainCli(lookup);
  assert.equal(tooOld, true);
  assert.match(error, /the chain plugin is too old: .*cli\.mjs has no dashboard-api\.mjs beside it/);
  const cli = join(sb.base, "lonely", "engram", "lib", "cli.mjs");
  cpSync(join(ENGRAM_ROOT, "lib"), join(sb.base, "lonely", "engram", "lib"), { recursive: true });
  cpSync(join(ENGRAM_ROOT, "package.json"), join(sb.base, "lonely", "engram", "package.json"));
  cpSync(join(sb.base, "plugins", "chain"), join(sb.base, "lonely", "chain"), { recursive: true });
  const r = spawnSync(process.execPath, [cli, "chain", "status"], { cwd: sb.proj, encoding: "utf8", env: engramEnv(sb) });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /the chain plugin is too old/);
  const api = spawnSync(process.execPath, ["-e", `
    import("${new URL("../lib/chain-forward.mjs", import.meta.url).href}").then(async (m) => {
      const api = await m.importChainApi({ env: {}, pluginRoot: ${JSON.stringify(sb.pluginRoot)}, configHome: ${JSON.stringify(sb.cfg)} });
      console.log(JSON.stringify(await api.listRunsAsync()));
    });
  `], { encoding: "utf8" });
  assert.equal(api.stdout.trim(), "[]");
  assert.match(api.stderr, /the chain plugin is too old/);
});

test("a malformed installed_plugins.json entry is skipped, not a crash", (t) => {
  const sb = sandbox(t);
  const installed = join(sb.base, "cache", "chain");
  const stub = sb.makeStub(installed);
  for (const plugins of [{ "chain@local": [null, 7, { installPath: installed }] }, { "chain@local": "oops" }, { "chain@local": null }, []]) {
    writeFileSync(join(sb.cfg, "plugins", "installed_plugins.json"), JSON.stringify({ plugins }));
    const found = findChainCli({ env: {}, pluginRoot: sb.pluginRoot, configHome: sb.cfg });
    if (Array.isArray(plugins) || !Array.isArray(plugins["chain@local"]) || plugins["chain@local"].length === 0) assert.match(found.error, /not installed/);
    else assert.equal(found.path, stub);
  }
});

test("engram with no chain anywhere: chain commands say it is not installed and exit 1, the rest work", (t) => {
  const sb = sandbox(t);
  const cli = lonelyEngram(sb);
  const runEngram = (args, env = {}) => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: sb.proj, encoding: "utf8", env: engramEnv(sb, env) });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  for (const args of [["chain", "status"], ["chain", "new", "--goal", "Done when: x"], ["autotorch-root", "--json"], ["autotorch-state", "--json", "p"], ["config", "autofire", "--json"]]) {
    const r = runEngram(args);
    assert.equal(r.code, 1, args.join(" "));
    assert.equal(r.stdout, "", args.join(" "));
    assert.match(r.stderr, /the chain plugin is not installed/, args.join(" "));
  }
  const help = runEngram(["chain", "--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /engram chain/);
  assert.equal(runEngram(["help"]).code, 0);
  assert.equal(runEngram(["state", "--json"], { TORCH_CLI: sb.makeStub(join(sb.base, "torch"), "console.log('[]');") }).code, 0);
});

test("the barrel exports exactly the names the no-chain stand-in answers for", async () => {
  const barrel = await import(new URL("../../chain/lib/dashboard-api.mjs", import.meta.url).href);
  assert.deepEqual(Object.keys(barrel).sort(), ABSENT_CHAIN_API_NAMES);
});

test("the dashboard API found in an installed chain plugin is the one imported", async (t) => {
  const sb = sandbox(t);
  const installed = join(sb.base, "cache", "chain", "1.0.0");
  sb.makeStub(installed);
  writeFileSync(join(installed, "lib", "dashboard-api.mjs"), 'export const marker = "installed-barrel";\n');
  sb.install(installed);
  const api = await importChainApi({ env: {}, pluginRoot: sb.pluginRoot, configHome: sb.cfg });
  assert.equal(api.marker, "installed-barrel");
});

test("with no chain, the dashboard API reads as empty and its writes refuse with a ChainError", async (t) => {
  const sb = sandbox(t);
  const api = await importChainApi({ env: {}, pluginRoot: sb.pluginRoot, configHome: sb.cfg });
  assert.deepEqual(await api.listRunsAsync({ cwd: sb.proj }), []);
  assert.deepEqual(api.allRunDirs(), []);
  assert.equal(api.isRunDir(sb.proj), false);
  assert.equal(api.findRunDir("proj", "run1"), null);
  assert.throws(() => api.newRun({ goal: "Done when: x" }), (e) => e instanceof api.ChainError && /not installed/.test(e.message));
});

test("a chain plugin whose dashboard API fails to load degrades to the no-chain answer with one stderr line", async (t) => {
  const sb = sandbox(t);
  const broken = join(sb.base, "plugins", "chain");
  sb.makeStub(broken);
  writeFileSync(join(broken, "lib", "dashboard-api.mjs"), 'export { nothing } from "./not-there.mjs";\n');
  const r = spawnSync(process.execPath, ["-e", `
    import("${new URL("../lib/chain-forward.mjs", import.meta.url).href}").then(async (m) => {
      const api = await m.importChainApi({ env: {}, pluginRoot: ${JSON.stringify(sb.pluginRoot)}, configHome: ${JSON.stringify(sb.cfg)} });
      console.log(JSON.stringify(await api.listRunsAsync()));
    });
  `], { encoding: "utf8" });
  assert.equal(r.stdout.trim(), "[]");
  assert.match(r.stderr, /^engram: could not load the chain plugin at /);
  assert.equal(r.stderr.trim().split("\n").length, 1);
});

function cacheLayout(sb, chainHooks) {
  const engram = join(sb.base, "cache", "local", "engram", "0.1.0");
  const chain = join(sb.base, "cache", "local", "chain", "0.1.0");
  for (const dir of ["lib", "hooks"]) cpSync(join(ENGRAM_ROOT, dir), join(engram, dir), { recursive: true });
  cpSync(join(ENGRAM_ROOT, "package.json"), join(engram, "package.json"));
  mkdirSync(join(chain, "lib"), { recursive: true });
  mkdirSync(join(chain, "hooks"), { recursive: true });
  writeFileSync(join(chain, "lib", "cli.mjs"), "");
  writeFileSync(join(chain, "lib", "dashboard-api.mjs"), "");
  for (const [name, source] of Object.entries(chainHooks)) writeFileSync(join(chain, "hooks", `${name}.mjs`), source);
  sb.install(chain);
  return engram;
}

test("the chain-stop and chain-cut stubs run chain's hooks from the plugin cache layout", (t) => {
  const sb = sandbox(t);
  const hook = (name) => `export function main() { console.log(JSON.stringify({ hook: "${name}", argv: process.argv.slice(2) })); }\n`;
  const engram = cacheLayout(sb, { "chain-stop": hook("chain-stop"), "chain-cut": hook("chain-cut") });
  for (const name of ["chain-stop", "chain-cut"]) {
    const r = spawnSync(process.execPath, [join(engram, "hooks", `${name}.mjs`), "/r/run1", "2", "110000"], { cwd: sb.base, encoding: "utf8", env: engramEnv(sb) });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { hook: name, argv: ["/r/run1", "2", "110000"] });
  }
});

test("the chain-stop and chain-cut stubs allow the stop and say why when chain is not installed", (t) => {
  const sb = sandbox(t);
  const engram = cacheLayout(sb, {});
  writeFileSync(join(sb.cfg, "plugins", "installed_plugins.json"), "{}");
  for (const name of ["chain-stop", "chain-cut"]) {
    const r = spawnSync(process.execPath, [join(engram, "hooks", `${name}.mjs`), "/r/run1", "2", "110000"], { cwd: sb.base, encoding: "utf8", env: engramEnv(sb) });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, new RegExp(`engram ${name}: the chain plugin is not installed`));
  }
});

test("engram chain status --json from the plugin cache layout finds chain through installed_plugins.json", (t) => {
  const sb = sandbox(t);
  const engram = join(sb.base, "cache", "local", "engram", "0.1.0");
  const chain = join(sb.base, "cache", "local", "chain", "0.1.0");
  cpSync(join(ENGRAM_ROOT, "lib"), join(engram, "lib"), { recursive: true });
  cpSync(join(ENGRAM_ROOT, "package.json"), join(engram, "package.json"));
  cpSync(CHAIN_ROOT, chain, { recursive: true, filter: (src) => !src.includes("node_modules") });
  sb.install(chain);
  const r = spawnSync(process.execPath, [join(engram, "lib", "cli.mjs"), "chain", "status", "--json"], { cwd: sb.proj, encoding: "utf8", env: engramEnv(sb) });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { runs: [] });
});

test("the dashboard with no chain lists no runs and refuses a run lookup instead of failing", async (t) => {
  const sb = sandbox(t);
  const child = spawn(process.execPath, [lonelyEngram(sb), "dashboard", "--no-open", "--port", "0"], { cwd: sb.proj, env: engramEnv(sb, { TORCH_CLI: "", ENGRAM_DASHBOARD_ON: "" }) });
  t.after(() => child.kill("SIGKILL"));
  let out = "";
  const { port, token } = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no URL from dashboard: ${out}`)), 15000);
    child.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)\/#t=([a-f0-9]+)/);
      if (m) { clearTimeout(timer); resolve({ port: m[1], token: m[2] }); }
    });
    child.on("exit", (c) => { clearTimeout(timer); reject(new Error(`dashboard exited ${c}: ${out}`)); });
  });
  const get = async (path) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { "x-engram-token": token } });
    return { status: r.status, json: await r.json() };
  };
  assert.deepEqual(await get("/api/chain/runs"), { status: 200, json: { repo: "proj", runs: [], today: 0 } });
  const run = await get("/api/chain/run/proj/run1");
  assert.ok(run.status >= 400 && run.status < 500, `status ${run.status}`);
});
