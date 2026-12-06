// The dashboard side of auto-torch runs: chain links, ask threads and the routes find runs under the auto-torch root. Run: node --test tests/autotorch-dashboard.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, realpathSync, rmSync } from "node:fs";
import { join, basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { writeRunJson, runKeyOf, writeTorch, recordGenSession } from "../../chain/lib/run-layout.mjs";
import { statePathForKey, writeState, FRESH_STATE } from "../../chain/lib/autotorch-state.mjs";
import { transcriptPath } from "../../chain/lib/chain-log.mjs";
import { createAutotorchRunDir } from "../../chain/lib/autotorch-layout.mjs";
import { chainLink } from "../lib/work-read.mjs";
import { threadDir, liveCount } from "../lib/ask.mjs";
import { projectKey } from "../../chain/lib/project-key.mjs";

function withSandbox(fn) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "engram-at-dash-")));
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

test("a chain link names an auto-torch run by its run key", () => withSandbox((proj) => {
  const dir = createAutotorchRunDir(proj);
  writeRunJson(dir, autotorchJson(proj));
  assert.equal(chainLink(dir).key, `${projectKey(proj)}/${basename(dir)}`);
}));

test("ask finds a thread and counts a live one under the auto-torch root", () => withSandbox((proj) => {
  const runDir = createAutotorchRunDir(proj);
  writeRunJson(runDir, autotorchJson(proj));
  const id = "a1b2c3d4e5f6";
  const thread = join(runDir, "ask", id);
  mkdirSync(thread, { recursive: true });
  writeFileSync(join(thread, "meta.json"), JSON.stringify({ run: runKeyOf(runDir), name: "n", createdAt: new Date().toISOString(), sessionId: "s" }));
  assert.equal(threadDir(id), thread);
  assert.equal(liveCount(), 0);
  writeFileSync(join(thread, "RUNNING"), `${process.pid}\n`);
  assert.equal(liveCount(), 1);
}));

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "bin", "dashboard");

const PANE_KEY = "TMUX_PANE=%1";

function armedTwoGenerationRun(proj) {
  const runDir = createAutotorchRunDir(proj);
  writeRunJson(runDir, { ...autotorchJson(proj), paneKey: PANE_KEY });
  writeTorch(runDir, 1, "# goal\n## Next   Run the tests.");
  recordGenSession(runDir, 1, { session: "s1", cwd: proj, ts: Date.now() - 1000 });
  recordGenSession(runDir, 2, { session: "s2", cwd: proj, ts: Date.now() });
  writeState(statePathForKey(PANE_KEY), { ...FRESH_STATE, armed: true, run: runDir, gen: 2, session: "s2" });
  const transcript = transcriptPath(proj, "s2");
  mkdirSync(dirname(transcript), { recursive: true });
  writeFileSync(transcript, `${JSON.stringify({ type: "assistant", timestamp: "2026-11-23T10:00:00Z", message: { role: "assistant", content: [{ type: "text", text: "working on it" }] } })}\n`);
  return runDir;
}

async function bootDashboard(proj, cfg) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: cfg, ENGRAM_DASHBOARD_ON: "", ENGRAM_DASHBOARD_TIMEOUT_MS: "20000" };
  for (const v of ["ENGRAM_PANE_SESSION", "CLAUDE_ENV_FILE", "CLAUDE_PID", "ENGRAM_CHAIN_RUN"]) delete env[v];
  const child = spawn(BIN, ["dashboard", "--no-open", "--port", "0"], { cwd: proj, env });
  let out = "";
  const { port, token } = await new Promise((res, rej) => {
    const timer = setTimeout(() => { child.kill(); rej(new Error(`no URL from dashboard: ${out}`)); }, 15000);
    child.stderr.on("data", (d) => { out += d; });
    child.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)\/#t=([a-f0-9]+)/);
      if (m) { clearTimeout(timer); res({ port: m[1], token: m[2] }); }
    });
    child.on("exit", (c) => { clearTimeout(timer); rej(new Error(`dashboard exited ${c}: ${out}`)); });
  });
  const call = async (path, method = "GET") => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json", "x-engram-token": token } });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return { call, stop: () => child.kill("SIGKILL") };
}

test("the dashboard routes serve, stop and clear a run under the auto-torch root", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "engram-at-route-")));
  const proj = join(base, "proj");
  const cfg = join(base, "cfg");
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(cfg, "engram"), { recursive: true });
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  let runDir;
  try {
    runDir = createAutotorchRunDir(proj);
    writeRunJson(runDir, autotorchJson(proj));
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
  }
  const srv = await bootDashboard(proj, cfg);
  try {
    const route = `/api/chain/run/${projectKey(proj)}/${basename(runDir)}`;
    const listed = await srv.call("/api/chain/runs");
    assert.deepEqual(listed.json.runs.map((r) => r.dir), [runDir]);
    const detail = await srv.call(route);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.summary.kind, "autotorch");
    assert.equal((await srv.call(`${route}/stop`, "POST")).status, 200);
    assert.equal(existsSync(join(runDir, "STOP")), true);
    assert.equal((await srv.call(route)).json.summary.state, "stopped");
    assert.equal((await srv.call(`${route}/clear`, "POST")).status, 200);
    assert.equal(existsSync(join(runDir, "CLEARED")), true);
    assert.equal((await srv.call("/api/chain/runs")).json.runs.length, 0);
  } finally {
    srv.stop();
    rmSync(base, { recursive: true, force: true });
  }
});

test("the dashboard lists an armed auto-torch run, serves its generations and feed, refuses driver actions and stops it", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "engram-at-armed-")));
  const proj = join(base, "proj");
  const cfg = join(base, "cfg");
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(cfg, "engram"), { recursive: true });
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  let runDir;
  try {
    runDir = armedTwoGenerationRun(proj);
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
  }
  const srv = await bootDashboard(proj, cfg);
  try {
    const route = `/api/chain/run/${projectKey(proj)}/${basename(runDir)}`;
    const list = (await srv.call("/api/chain/runs")).json;
    assert.deepEqual(list.runs.map((r) => [r.kind, r.state, r.gens]), [["autotorch", "live", ["handed-off", "running"]]]);
    const detail = (await srv.call(route)).json;
    assert.equal(detail.summary.kind, "autotorch");
    assert.equal(detail.live, null);
    assert.deepEqual(detail.generations.map((g) => g.n), [1, 2]);
    const feed = (await srv.call(`${route}/gen/2/feed`)).json;
    assert.ok(feed.items.some((i) => JSON.stringify(i).includes("working on it")));
    for (const action of ["answer", "resume", "message"]) {
      assert.equal((await srv.call(`${route}/${action}`, "POST")).status, 409, action);
    }
    assert.equal((await srv.call(`${route}/stop`, "POST")).status, 200);
    assert.equal((await srv.call(route)).json.summary.state, "stopped");
  } finally {
    srv.stop();
    rmSync(base, { recursive: true, force: true });
  }
});
