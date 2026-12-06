// The app learns store folders from `dashboard state --json`: the global store at start-up and in the background (never on a poll), the project store once per refine. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { globalStoreDir as pluginGlobalStoreDir } from "../lib/paths-config.mjs";
import { globalStoreDir, warmGlobalStoreDir, requireGlobalStoreDir, seedGlobalStoreDir, StoreUnknownError } from "../lib/app-store-dirs.mjs";
import { runEngram, runEngramSync } from "../lib/engram-cli.mjs";
import { readDismissed, setDismissed } from "../lib/work.mjs";
import { logTeamAction, readTeamActions } from "../lib/team-actions.mjs";
import { serve } from "../lib/server.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FAILED_CHILD = () => ({ error: new Error("spawn failed"), status: null, stdout: "", stderr: "" });

function withConfigDir(fn) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "engram-app-stores-")));
  const proj = join(base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
  const cleanup = () => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
    rmSync(base, { recursive: true, force: true });
  };
  let result;
  try { result = fn(proj, base); } catch (e) { cleanup(); throw e; }
  if (result instanceof Promise) return result.finally(cleanup);
  cleanup();
  return result;
}

function countingSpawns(fn, replacement) {
  const real = childProcess.spawnSync;
  const calls = [];
  childProcess.spawnSync = (...args) => { calls.push(args[1].slice(1)); return (replacement ?? real)(...args); };
  syncBuiltinESMExports();
  try { return { result: fn(), calls }; } finally {
    childProcess.spawnSync = real;
    syncBuiltinESMExports();
  }
}

// Every spawn of `dashboard state`, sync or async, in the order made. `failFirst` async lookups fail without a child.
async function countingStateSpawns(fn, { failFirst = 0 } = {}) {
  const realSync = childProcess.spawnSync;
  const realExec = childProcess.execFile;
  const states = [];
  let failures = failFirst;
  childProcess.spawnSync = (...args) => { if (args[1]?.includes("state")) states.push("sync"); return realSync(...args); };
  childProcess.execFile = (...args) => {
    if (!args[1]?.includes("state")) return realExec(...args);
    states.push("async");
    if (failures-- <= 0) return realExec(...args);
    const cb = args.at(-1);
    queueMicrotask(() => cb(Object.assign(new Error("no child"), { code: "EFAIL" }), "", ""));
    return { stdin: { on() {}, end() {} }, exitCode: 1, signalCode: null };
  };
  syncBuiltinESMExports();
  try { return { result: await fn(), states }; } finally {
    childProcess.spawnSync = realSync;
    childProcess.execFile = realExec;
    syncBuiltinESMExports();
  }
}

const stateAsks = (calls) => calls.filter((c) => c[0] === "state");

const untilKnown = async () => {
  for (let i = 0; i < 300 && !globalStoreDir(); i++) await new Promise((ok) => setTimeout(ok, 10));
  return globalStoreDir();
};

function withClock(start, fn) {
  const real = Date.now;
  let now = start;
  Date.now = () => now;
  const done = () => { Date.now = real; };
  const advance = (ms) => { now += ms; };
  let result;
  try { result = fn(advance); } catch (e) { done(); throw e; }
  if (result instanceof Promise) return result.finally(done);
  done();
  return result;
}

const withUnknownGlobalStore = (fn) => countingSpawns(() => { warmGlobalStoreDir(); return fn(); }, FAILED_CHILD);

test("the CLI's global store is the folder the plugin keeps its records in", () => withConfigDir(() => {
  assert.equal(warmGlobalStoreDir(), pluginGlobalStoreDir());
  assert.equal(globalStoreDir(), pluginGlobalStoreDir());
}));

test("the lookup writes nothing under the config dir", () => withConfigDir((proj, base) => {
  warmGlobalStoreDir();
  assert.equal(existsSync(join(base, "cfg")), false);
}));

test("the global store is asked for once per config location, however many lookups follow", () => withConfigDir(async () => {
  const { result, states } = await countingStateSpawns(async () => {
    warmGlobalStoreDir();
    for (let i = 0; i < 5; i++) { warmGlobalStoreDir(); globalStoreDir(); requireGlobalStoreDir(); readDismissed(); readTeamActions(); }
    return globalStoreDir();
  });
  assert.equal(result, pluginGlobalStoreDir());
  assert.deepEqual(states, ["sync"]);
}));

test("switching config dirs asks again and answers with the new location's store", async () => {
  const stores = [];
  for (let i = 0; i < 2; i++) {
    await withConfigDir(async () => {
      const { result, states } = await countingStateSpawns(async () => { warmGlobalStoreDir(); return globalStoreDir(); });
      assert.deepEqual(states, ["sync"]);
      stores.push(result);
    });
  }
  assert.notEqual(stores[0], stores[1]);
  assert.ok(stores.every((s) => s.endsWith("/cfg/engram")));
});

test("a lookup that misses never spawns synchronously: it answers unknown and one background lookup fills the cache", () => withConfigDir(async () => {
  const { result, states } = await countingStateSpawns(async () => {
    const first = [];
    for (let i = 0; i < 5; i++) first.push(globalStoreDir());
    const found = await untilKnown();
    return { first, found, again: globalStoreDir() };
  });
  assert.deepEqual(result.first, [null, null, null, null, null]);
  assert.equal(result.found, pluginGlobalStoreDir());
  assert.equal(result.again, pluginGlobalStoreDir());
  assert.deepEqual(states, ["async"]);
}));

test("the poll reads answer {} and [] without a sync spawn while the store is unknown, and recover once it is found", () => withConfigDir(async () => {
  const { calls } = countingSpawns(() => {
    assert.deepEqual(readDismissed(), {});
    assert.deepEqual(readTeamActions(), []);
  });
  assert.deepEqual(calls, []);
  assert.equal(await untilKnown(), pluginGlobalStoreDir());
}));

test("a failed background lookup is not kept: none inside the retry window, one after it, and a success is kept for good", () => withConfigDir(() => withClock(1_000_000, async (advance) => {
  const failed = await countingStateSpawns(async () => { globalStoreDir(); await new Promise((ok) => setImmediate(ok)); return globalStoreDir(); }, { failFirst: 1 });
  assert.equal(failed.result, null);
  assert.deepEqual(failed.states, ["async"]);
  advance(10_000);
  const inside = await countingStateSpawns(async () => [globalStoreDir(), globalStoreDir()]);
  assert.deepEqual(inside.result, [null, null]);
  assert.deepEqual(inside.states, []);
  assert.throws(() => requireGlobalStoreDir(), (e) => e instanceof StoreUnknownError && /global store folder is unknown \(dashboard state printed no JSON/.test(e.message));
  advance(25_000);
  const after = await countingStateSpawns(async () => { globalStoreDir(); return untilKnown(); });
  assert.equal(after.result, pluginGlobalStoreDir());
  assert.deepEqual(after.states, ["async"]);
  advance(1_000_000);
  assert.deepEqual((await countingStateSpawns(async () => globalStoreDir())).states, []);
})));

test("a retry that fails again waits out another window", () => withConfigDir(() => withClock(2_000_000, async (advance) => {
  const lookups = [];
  for (const wait of [0, 31_000, 10_000]) {
    advance(wait);
    lookups.push((await countingStateSpawns(async () => { globalStoreDir(); await new Promise((ok) => setImmediate(ok)); }, { failFirst: 9 })).states.length);
  }
  assert.deepEqual(lookups, [1, 1, 0]);
})));

test("an answer that is not an absolute folder, or no answer for it, counts as a failed lookup", () => {
  for (const stdout of [JSON.stringify({ globalStore: "relative/engram" }), JSON.stringify({ store: "/somewhere/.engram" }), "not json"]) {
    withConfigDir(() => {
      const { result } = countingSpawns(() => warmGlobalStoreDir(), () => ({ status: 0, stdout, stderr: "" }));
      assert.equal(result, null, stdout);
      assert.throws(() => requireGlobalStoreDir(), /global store folder is unknown/);
    });
  }
});

test("a missing failure entry still gives the intended message", () => withConfigDir(async () => {
  assert.throws(() => requireGlobalStoreDir(), (e) => e instanceof StoreUnknownError && /^the global store folder is unknown \(the lookup has not answered yet\)$/.test(e.message));
  await untilKnown();
}));

test("a seeded folder answers without a spawn", () => withConfigDir(async () => {
  seedGlobalStoreDir(pluginGlobalStoreDir());
  const { result, states } = await countingStateSpawns(async () => [globalStoreDir(), requireGlobalStoreDir(), readDismissed(), readTeamActions(), warmGlobalStoreDir()]);
  assert.equal(result[0], pluginGlobalStoreDir());
  assert.equal(result[4], pluginGlobalStoreDir());
  assert.deepEqual(states, []);
}));

test("a seed that is not an absolute folder is ignored, so the lookup still goes to the CLI", () => withConfigDir(async () => {
  for (const bad of ["relative/engram", "", undefined, null, 42]) seedGlobalStoreDir(bad);
  const { result, states } = await countingStateSpawns(async () => { assert.equal(globalStoreDir(), null); return untilKnown(); });
  assert.equal(result, pluginGlobalStoreDir());
  assert.deepEqual(states, ["async"]);
}));

test("the dashboard process is seeded by the CLI: reading and writing the work files spawns no state lookup", async () => withConfigDir(async (proj, base) => {
  const log = join(base, "spawns.log");
  const child = childProcess.spawn(process.execPath, ["--import", join(ROOT, "tests", "spawn-log-preload.mjs"), join(ROOT, "lib", "cli.mjs"), "dashboard", "--no-open", "--port", "0"], {
    cwd: proj, env: { ...process.env, ENGRAM_SERVER_CWD: proj, SPAWN_LOG: log, ENGRAM_DASHBOARD_ON: "", ENGRAM_DASHBOARD_TIMEOUT_MS: "20000" },
  });
  try {
    let out = "";
    const { port, token } = await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(new Error(`no URL from dashboard: ${out}`)), 15000);
      child.stdout.on("data", (d) => { out += d; const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)\/#t=([a-f0-9]+)/); if (m) { clearTimeout(timer); ok({ port: m[1], token: m[2] }); } });
      child.stderr.on("data", (d) => { out += d; });
      child.on("exit", (c) => { clearTimeout(timer); fail(new Error(`dashboard exited ${c}: ${out}`)); });
    });
    const call = async (path, opts = {}) => (await fetch(`http://127.0.0.1:${port}${path}`, { method: opts.method || "GET", headers: { "content-type": "application/json", "x-engram-token": token }, body: opts.body ? JSON.stringify(opts.body) : undefined })).json();
    await call("/api/work");
    const saved = await call("/api/work/dismissed", { method: "POST", body: { items: { "card:x": Date.now() } } });
    assert.deepEqual(Object.keys(saved.dismissed), ["card:x"]);
    assert.ok(existsSync(join(base, "cfg", "engram", "dismissed.json")));
  } finally { child.kill(); }
  const spawned = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  assert.deepEqual(spawned.filter((args) => args.includes("state")), []);
}));

test("dismissed.json: written under the CLI's global store and read back", () => withConfigDir((proj, base) => {
  warmGlobalStoreDir();
  const now = Date.now();
  assert.deepEqual(setDismissed({ "card:a": now }, now), { "card:a": now });
  assert.deepEqual(JSON.parse(readFileSync(join(base, "cfg", "engram", "dismissed.json"), "utf8")), { "card:a": now });
  assert.deepEqual(readDismissed(), { "card:a": now });
}));

test("dismissed.json with no global store: reads as no file, a write throws a clear error and writes nothing", () => withConfigDir((proj, base) => {
  mkdirSync(join(base, "cfg", "engram"), { recursive: true });
  writeFileSync(join(base, "cfg", "engram", "dismissed.json"), JSON.stringify({ "card:a": Date.now() }));
  const before = readFileSync(join(base, "cfg", "engram", "dismissed.json"), "utf8");
  withUnknownGlobalStore(() => {
    assert.deepEqual(readDismissed(), {});
    assert.throws(() => setDismissed({ "card:b": Date.now() }), (e) => e instanceof StoreUnknownError && /global store folder is unknown \(spawn failed\)/.test(e.message));
  });
  assert.equal(readFileSync(join(base, "cfg", "engram", "dismissed.json"), "utf8"), before);
}));

test("dismissed.json with no global store and no config dir: nothing is created anywhere", () => withConfigDir((proj, base) => {
  withUnknownGlobalStore(() => assert.throws(() => setDismissed({ "card:b": Date.now() }), /global store folder is unknown/));
  assert.equal(existsSync(join(base, "cfg")), false);
}));

test("team-actions.log: a line lands in the CLI's global store", () => withConfigDir((proj, base) => {
  warmGlobalStoreDir();
  logTeamAction({ who: "Pat", from: "::1", action: "answer", run: "r", text: "t" });
  const [row] = readTeamActions();
  assert.equal(row.who, "Pat");
  assert.equal(readFileSync(join(base, "cfg", "engram", "team-actions.log"), "utf8").trim().split("\n").length, 1);
}));

test("team-actions.log with no global store: the write is reported on stderr and lands nowhere, the read is an empty tail", () => withConfigDir((proj, base) => {
  const seen = [];
  const err = console.error;
  console.error = (m) => seen.push(m);
  try {
    withUnknownGlobalStore(() => {
      assert.doesNotThrow(() => logTeamAction({ who: "a", action: "answer", run: "r", text: "t" }));
      assert.deepEqual(readTeamActions(), []);
    });
  } finally { console.error = err; }
  assert.equal(seen.length, 1);
  assert.match(seen[0], /could not record team action: the global store folder is unknown \(spawn failed\)/);
  assert.equal(existsSync(join(base, "cfg")), false);
}));

test("a timed-out engram child says how long it was actually given", async () => withConfigDir(async (proj) => {
  assert.throws(() => runEngramSync(proj, ["state", "--json"], "", 1), /dashboard state timed out after 0\.001s/);
  await assert.rejects(runEngram(proj, ["state", "--json"], "", 1), /dashboard state timed out after 0\.001s/);
}));

const RECORD = (body) => `---\nname: keep-one\ntype: ref\nscope: project\nlast_verified: 2026-08-01\nttl: 90d\ntokens: 12\n---\n${body}\n`;

async function withServer(fn) {
  return withConfigDir(async (proj, base) => {
    mkdirSync(join(base, "cfg", "engram"), { recursive: true });
    mkdirSync(join(proj, ".engram"), { recursive: true });
    writeFileSync(join(proj, ".engram", "keep-one.md"), RECORD("keep one summary"));
    writeFileSync(join(base, "cfg", "engram", "sam.md"), "---\nname: sam\ntype: identity\nscope: global\nlast_verified: 2026-08-01\nttl: live\ntokens: 6\n---\nSam.\n");
    const { port, token, server } = await new Promise((ok) => { const server = serve({ cwd: proj, port: 0, onListen: ({ port, token }) => ok({ port, token, server }) }); });
    const call = async (path, opts = {}) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: opts.method || "GET", headers: { "content-type": "application/json", "x-engram-token": token }, body: opts.body ? JSON.stringify(opts.body) : undefined });
      return { status: r.status, json: await r.json().catch(() => null) };
    };
    const switchConfigDir = (dir) => { process.env.CLAUDE_CONFIG_DIR = dir; };
    try { return await fn({ call, proj, base, switchConfigDir }); } finally { server.closeAllConnections(); server.close(); }
  });
}

test("serve() asks for the global store before it listens, so no request pays for the lookup", () => withConfigDir((proj) => {
  let server;
  const { calls } = countingSpawns(() => { server = serve({ cwd: proj, port: 0 }); });
  try {
    assert.equal(stateAsks(calls).length, 1);
    assert.equal(server.listening, false);
    assert.equal(globalStoreDir(), pluginGlobalStoreDir());
  } finally { server.close(); }
}));

test("a Work poll spawns no state lookup", () => withServer(async ({ call }) => {
  const polled = await countingStateSpawns(async () => { for (let i = 0; i < 3; i++) await call("/api/work"); });
  assert.deepEqual(polled.states, []);
}));

test("dismissing with an unknown global store answers 503 and writes nothing; the Work poll still answers with no sync spawn", () => withServer(async ({ call, base, switchConfigDir }) => {
  const elsewhere = join(base, "elsewhere");
  switchConfigDir(elsewhere);
  const { result, states } = await countingStateSpawns(async () => {
    const poll = await call("/api/work");
    const dismiss = await call("/api/work/dismissed", { method: "POST", body: { items: { "card:x": Date.now() } } });
    return { poll, dismiss };
  }, { failFirst: 1 });
  assert.equal(result.poll.status, 200);
  assert.deepEqual(result.poll.json.dismissed, {});
  assert.deepEqual(result.poll.json.teamActions, []);
  assert.equal(result.dismiss.status, 503);
  assert.match(result.dismiss.json.error, /^the global store folder is unknown \(/);
  assert.ok(!states.includes("sync"));
  assert.equal(existsSync(elsewhere), false);
}));
