// Dashboard reads never block the server on an engram child. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join, basename, dirname } from "node:path";
import { tmpdir } from "node:os";
import { createRunDir, writeRunJson } from "../../chain/lib/run-layout.mjs";
import { transcriptPath } from "../../chain/lib/chain-log.mjs";
import { serve } from "../lib/server.mjs";

const READ_COMMANDS = new Set(["config"]);

function withDashboard(fn, { nullCut = false } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "engram-async-reads-")));
  const proj = join(base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
  if (nullCut) {
    mkdirSync(join(proj, ".engram"), { recursive: true });
    writeFileSync(join(proj, ".engram", "config.json"), JSON.stringify({ chain: { cut: null } }));
  }
  const started = new Date().toISOString();
  const autotorch = createRunDir(proj);
  writeRunJson(autotorch, { kind: "autotorch", paneKey: "TMUX_PANE=%1", goal: "g", cwd: proj, started, max_chain: 10 });
  const plain = createRunDir(proj);
  writeRunJson(plain, { goal: "g", cwd: proj, started, check: "true" });
  writeFileSync(join(plain, "contract.md"), "x");
  return new Promise((ready) => {
    const server = serve({ cwd: proj, port: 0, onListen: ({ port, token }) => ready({ port, token, server }) });
  }).then(async ({ port, token, server }) => {
    const call = (path, { method = "GET", body } = {}) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "x-engram-token": token, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, json: await r.json() }));
    const switchConfigDir = (dir) => { process.env.CLAUDE_CONFIG_DIR = dir; };
    await call("/api/work");
    try { return await fn({ call, autotorch, plain, proj, base, switchConfigDir }); } finally {
      server.closeAllConnections();
      server.close();
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
      rmSync(base, { recursive: true, force: true });
    }
  });
}

// Records every blocking spawn of a read command.
function blockingSpawns() {
  const realSync = childProcess.spawnSync;
  const blocking = [];
  childProcess.spawnSync = (...args) => {
    if (READ_COMMANDS.has(args[1]?.[1])) blocking.push(args[1].slice(1));
    return realSync(...args);
  };
  syncBuiltinESMExports();
  return {
    blocking,
    restore() {
      childProcess.spawnSync = realSync;
      syncBuiltinESMExports();
    },
  };
}

test("a legacy sender name is read without blocking, and the message still unwraps", () => withDashboard(async ({ call, autotorch }) => {
  const projDir = JSON.parse(readFileSync(join(autotorch, "run.json"), "utf8")).cwd;
  writeFileSync(join(autotorch, "gen-1.session.json"), JSON.stringify({ n: 1, session: "s1", cwd: projDir, ts: Date.now() }));
  const file = transcriptPath(projDir, "s1");
  mkdirSync(dirname(file), { recursive: true });
  const content = '<cross-session-message from-name="the user (engram dashboard)">\nhello\n</cross-session-message>';
  writeFileSync(file, `${JSON.stringify({ type: "queue-operation", operation: "enqueue", content, timestamp: "2026-11-30T00:00:00Z" })}\n`);
  const children = blockingSpawns();
  try {
    const detail = await call(`/api/chain/run/${basename(dirname(autotorch))}/${basename(autotorch)}`);
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.json.generations[0].messages.map((m) => m.text), ["hello"]);
    assert.deepEqual(children.blocking, []);
  } finally { children.restore(); }
}));

test("stash writes sent at once run their engram children one at a time, each answering as it would alone", () => withDashboard(async ({ call }) => {
  const realExec = childProcess.execFile;
  const started = [];
  let running = 0, mostRunning = 0;
  childProcess.execFile = (...args) => {
    const command = args[1]?.[1];
    if (command !== "resume" && command !== "stash") return realExec(...args);
    started.push(command);
    mostRunning = Math.max(mostRunning, ++running);
    setTimeout(() => { running--; args.at(-1)(null, JSON.stringify({ ok: true, name: "wip", title: "t", body: "b" }), ""); }, 40);
    return { stdin: { on() {}, end() {} } };
  };
  syncBuiltinESMExports();
  try {
    const [pop, rename] = await Promise.all([
      call("/api/stash/wip/pop", { method: "POST" }),
      call("/api/stash/wip/title", { method: "POST", body: { title: "renamed" } }),
    ]);
    assert.deepEqual([pop.status, rename.status], [200, 200]);
    assert.equal(started.length, 2);
    assert.equal(mostRunning, 1);
  } finally {
    childProcess.execFile = realExec;
    syncBuiltinESMExports();
  }
}));

test("a configured null cut is read without a blocking spawn", () => withDashboard(async ({ call, plain }) => {
  const children = blockingSpawns();
  try {
    const detail = await call(`/api/chain/run/${basename(dirname(plain))}/${basename(plain)}`);
    assert.equal(detail.status, 200);
    assert.ok(Number.isFinite(detail.json.summary.cut));
    assert.deepEqual(children.blocking, []);
  } finally { children.restore(); }
}, { nullCut: true }));

