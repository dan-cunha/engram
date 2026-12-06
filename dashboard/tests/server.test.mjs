// engram dashboard server integration tests. Spawns bin/dashboard dashboard against
// a temp store and drives the JSON API. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, appendFileSync, rmSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import { join, dirname, resolve, basename } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer as createNetServer } from "node:net";
import { request as httpRequest } from "node:http";
import { serve } from "../lib/server.mjs";
import { generationName } from "../../chain/lib/chain-core.mjs";
import { writeStash } from "../../torch/lib/stash.mjs";
import { fillStarter, chainStarters } from "../lib/work.mjs";
import { dashboardState } from "../lib/state.mjs";
import { projectKey } from "../../chain/lib/project-key.mjs";

const BIN = resolve(dirname(fileURLToPath(import.meta.url)), "..", "bin", "dashboard");
const savedDirOf = (e, folder = e.slug) => join(e.cfg, "torch", "saved", folder);

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "engram-srv-"));
  const cfg = join(base, "cfg");
  const proj = join(base, "proj");
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(proj, ".engram"), { recursive: true });
  const slug = projectKey(proj);
  mkdirSync(join(cfg, "torch", "saved", slug), { recursive: true });
  writeFileSync(join(cfg, "engram", "sam.md"),
    "---\nname: sam\ntype: identity\nscope: global\nlast_verified: 2026-08-01\nttl: live\ntokens: 6\n---\nSam.\n");
  writeFileSync(join(proj, ".engram", "keep-one.md"),
    "---\nname: keep-one\ntype: ref\nscope: project\nlast_verified: 2026-08-01\nttl: 90d\ntokens: 12\n---\nkeep one summary\n\ndetail\n");
  writeFileSync(join(cfg, "torch", "saved", slug, "wip.md"),
    `---\ntitle: work in progress\nname: wip\nscope: project\nlast_verified: 2026-08-01\nttl: 30d\nproject: ${realpathSync(proj)}\n---\ntorch body\n`);
  return { base, cfg, proj, slug };
}

const envFor = (e) => ({ ...process.env, CLAUDE_CONFIG_DIR: e.cfg, ENGRAM_DASHBOARD_ON: "", ENGRAM_DASHBOARD_TIMEOUT_MS: "20000" });

// Boots a dashboard and returns a caller bound to its token.
async function boot(e, extra = [], env = {}) {
  const child = spawn(BIN, ["dashboard", "--no-open", "--port", "0", ...extra], { cwd: e.proj, env: { ...envFor(e), ...env } });
  let out = "";
  const { port, token } = await new Promise((res, rej) => {
    const t = setTimeout(() => { child.kill(); rej(new Error("no URL from dashboard: " + out)); }, 15000);
    t.unref?.();
    child.stderr.on("data", (d) => { out += d; });
    child.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)\/#t=([a-f0-9]+)/);
      if (m) { clearTimeout(t); res({ port: m[1], token: m[2] }); }
    });
    child.on("exit", (c) => { clearTimeout(t); rej(new Error(`dashboard exited ${c}: ${out}`)); });
  });
  const call = async (path, opts = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: opts.method || "GET",
      headers: {
        "content-type": "application/json",
        ...(opts.noToken ? {} : { "x-engram-token": token }),
        ...(opts.headers || {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return { child, port, token, out: () => out, call, stop: () => child.kill("SIGKILL") };
}

test("GET /api/state carries only the stash state and starters the dashboard reads", async () => {
  const e = fixture();
  const s = await boot(e);
  const { status, json } = await s.call("/api/state");
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(json).sort(), ["globalStore", "root", "starters", "stashIndex", "stashes", "store"]);
  assert.deepEqual(json.stashes.map((x) => [x.name, x.title, x.body]), [["wip", "work in progress", "torch body"]]);
  assert.equal(json.store, join(realpathSync(e.proj), ".engram"));
  assert.equal(json.globalStore, join(e.cfg, "engram"));
  s.stop();
  rmSync(e.base, { recursive: true, force: true });
});

test("GET /api/state through a symlinked cwd reports the same paths as an in-process read", async () => {
  const e = fixture();
  const link = join(e.base, "link");
  symlinkSync(e.proj, link);
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = e.cfg;
  const { port, token, server } = await new Promise((res) => {
    const server = serve({ cwd: link, port: 0, onListen: ({ port, token }) => res({ port, token, server }) });
  });
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { "x-engram-token": token } });
    const { starters, ...state } = await r.json();
    assert.ok(Array.isArray(starters));
    assert.deepEqual(state, JSON.parse(JSON.stringify(dashboardState(link))));
    assert.ok(state.store.startsWith(join(link, ".engram")), `store ${state.store} keeps the symlink path`);
  } finally {
    server.closeAllConnections();
    server.close();
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
    rmSync(e.base, { recursive: true, force: true });
  }
});

test("GET /api/state names a missing project directory in a one-line 500", async () => {
  const e = fixture();
  const gone = join(e.base, "gone");
  const { port, token, server } = await new Promise((res) => {
    const server = serve({ cwd: gone, port: 0, onListen: ({ port, token }) => res({ port, token, server }) });
  });
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { "x-engram-token": token } });
    assert.equal(r.status, 500);
    assert.deepEqual(await r.json(), { error: "project directory missing" });
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(e.base, { recursive: true, force: true });
  }
});

test("api requires the session token and refuses a cross-origin caller", async () => {
  const e = fixture();
  const s = await boot(e);
  assert.equal((await s.call("/api/state", { noToken: true })).status, 403, "no token");
  assert.equal((await s.call("/api/state", { headers: { "x-engram-token": "0".repeat(32) } })).status, 403, "wrong token");
  assert.equal((await s.call("/api/state", { headers: { origin: "http://evil.example" } })).status, 403, "foreign origin");
  s.stop();
  rmSync(e.base, { recursive: true, force: true });
});

test("stash: read without popping, rename in place, pop deletes exactly once", async () => {
  const e = fixture();
  const s = await boot(e);
  const path = join(savedDirOf(e), "wip.md");

  const read = await s.call("/api/stash/wip");
  assert.equal(read.status, 200);
  assert.match(read.json.body, /torch body/);
  assert.ok(existsSync(path), "reading does not pop");

  assert.equal((await s.call("/api/stash/wip/title", { method: "POST", body: { title: "renamed" } })).status, 200);
  assert.match(readFileSync(path, "utf8"), /title: renamed/);
  assert.match(readFileSync(path, "utf8"), /last_verified: 2026-08-01/, "rename is not a re-verification");

  const pop = await s.call("/api/stash/wip/pop", { method: "POST" });
  assert.equal(pop.status, 200);
  assert.match(pop.json.body, /torch body/, "body returned before the file goes");
  assert.ok(!existsSync(path), "file deleted");
  assert.equal((await s.call("/api/stash/wip/pop", { method: "POST" })).status, 404, "second pop finds nothing");
  s.stop();
  rmSync(e.base, { recursive: true, force: true });
});

test("stash routes reach another repo's store through ?store= from the stash index", async () => {
  const e = fixture();
  const other = join(e.base, "other");
  mkdirSync(join(other, ".git"), { recursive: true });
  execFileSync(BIN, ["stash", "--yes", "--name", "far", "--title", "far away", "far body"], { cwd: other, env: envFor(e), encoding: "utf8" });
  const store = savedDirOf(e, projectKey(other));
  const s = await boot(e);
  const q = `?store=${encodeURIComponent(store)}`;
  assert.equal((await s.call("/api/stash/far")).status, 404, "not in this repo's store");
  assert.match((await s.call(`/api/stash/far${q}`)).json.body, /far body/);
  assert.equal((await s.call(`/api/stash/far/title${q}`, { method: "POST", body: { title: "renamed far" } })).status, 200);
  assert.match(readFileSync(join(store, "far.md"), "utf8"), /title: renamed far/);
  assert.equal((await s.call(`/api/stash/far?store=${encodeURIComponent(join(e.base, "nowhere"))}`)).status, 404, "a store not in the index is refused");
  assert.equal((await s.call(`/api/stash/far/pop${q}`, { method: "POST" })).status, 200);
  assert.ok(!existsSync(join(store, "far.md")), "popped from the other repo");
  s.stop();
  rmSync(e.base, { recursive: true, force: true });
});

test("GET /api/stash/:name returns the whole parsed stash; an unknown name or store is 404", async () => {
  const e = fixture();
  const s = await boot(e);
  const r = await s.call("/api/stash/wip");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, {
    abs: join(savedDirOf(e), "wip.md"), name: "wip", title: "work in progress", scope: "project",
    last_verified: "2026-08-01", project: realpathSync(e.proj), run: null, kind: null, body: "torch body",
  });
  assert.deepEqual((await s.call("/api/stash/nope")).json, { error: "no stashed torch nope" });
  assert.deepEqual((await s.call("/api/stash/wip?store=%2Fnowhere")).json, { error: "no stash store /nowhere" });
  s.stop();
  rmSync(e.base, { recursive: true, force: true });
});

test("POST /api/stash/:name/title answers {ok, name, title}, keeps a title that looks like a flag, and 404s an unknown name", async () => {
  const e = fixture();
  const s = await boot(e);
  const r = await s.call("/api/stash/wip/title", { method: "POST", body: { title: "  --json=x  retitled  " } });
  assert.deepEqual(r.json, { ok: true, name: "wip", title: "--json=x  retitled" });
  assert.match(readFileSync(join(savedDirOf(e), "wip.md"), "utf8"), /title: --json=x {2}retitled\n/);
  assert.equal((await s.call("/api/stash/wip/title", { method: "POST", body: { title: "   " } })).status, 400);
  assert.deepEqual((await s.call("/api/stash/nope/title", { method: "POST", body: { title: "x" } })).json, { error: "no stashed torch nope" });
  s.stop();
  rmSync(e.base, { recursive: true, force: true });
});

test("POST /api/stash/:name/pop answers {name, title, body} and the file is gone", async () => {
  const e = fixture();
  const s = await boot(e);
  const r = await s.call("/api/stash/wip/pop", { method: "POST" });
  assert.deepEqual(r.json, { name: "wip", title: "work in progress", body: "torch body" });
  assert.equal(existsSync(join(savedDirOf(e), "wip.md")), false);
  assert.deepEqual((await s.call("/api/stash/wip/pop", { method: "POST" })).json, { error: "no stashed torch wip" });
  s.stop();
  rmSync(e.base, { recursive: true, force: true });
});

test("chain clear drops the stashes that name the run, in any store, and leaves the others", async () => {
  const e = chainFixture();
  const runPath = runPathOf(e);
  const s = await bootChain(e);
  const dir = savedDirOf(e);
  writeStash(e.proj, { dir, name: "chain-done-x", title: "chain done: x", body: "# done\n", run: `${e.slug}/${CHAIN_RUN}`, kind: "chain-done" });
  writeStash(e.proj, { dir, name: "unrelated", title: "unrelated", body: "# other\n" });
  writeStash(e.proj, { dir, name: "chain-done-x-followup", title: "chain done: x followup", body: "# followup\n", run: `${e.slug}/20261013-100000`, kind: "chain-done" });
  assert.deepEqual((await s.call(`${runPath}/clear`, { method: "POST" })).json, { ok: true });
  assert.deepEqual(readdirSync(savedDirOf(e)).sort(), ["chain-done-x-followup.md", "unrelated.md", "wip.md"]);
  s.stop();
  rmSync(e.base, { recursive: true, force: true });
});

test("chain clear drops an earlier-key torch only from the run's own folder, and never another project's alias-only match", async () => {
  const e = chainFixture();
  const runPath = runPathOf(e);
  const s = await boot(e);
  const own = savedDirOf(e);
  const elsewhere = savedDirOf(e, "other-5e6f7a8b");
  mkdirSync(elsewhere, { recursive: true });
  const name = basename(e.proj);
  writeStash(e.proj, { dir: own, name: "earlier-key", title: "earlier key", body: "# a\n", run: `${name}-aaaa1111/${CHAIN_RUN}` });
  writeStash(e.proj, { dir: elsewhere, name: "bare-elsewhere", title: "bare elsewhere", body: "# b\n", run: `${name}/${CHAIN_RUN}` });
  writeStash(e.proj, { dir: elsewhere, name: "keyed-elsewhere", title: "keyed elsewhere", body: "# c\n", run: `${name}-aaaa1111/${CHAIN_RUN}` });
  writeStash(e.proj, { dir: elsewhere, name: "exact-elsewhere", title: "exact elsewhere", body: "# d\n", run: `${e.slug}/${CHAIN_RUN}` });
  assert.deepEqual((await s.call(`${runPath}/clear`, { method: "POST" })).json, { ok: true });
  assert.deepEqual(readdirSync(own).sort(), ["wip.md"]);
  assert.deepEqual(readdirSync(elsewhere).sort(), ["bare-elsewhere.md", "keyed-elsewhere.md"]);
  s.stop();
  rmSync(e.base, { recursive: true, force: true });
});

test("the served document is self-contained — no external assets", async () => {
  const e = fixture();
  const s = await boot(e);
  const html = await fetch(`http://127.0.0.1:${s.port}/`).then((r) => r.text());
  assert.match(html, /<title>engram · [^<]+<\/title>/);
  assert.match(html, /__ENGRAM__/, "boot palette inlined");
  assert.ok(!/<(script|link)[^>]+(src|href)="(?!data:)/.test(html), "no external script/style references");
  assert.ok(!/https?:\/\/(?!127\.0\.0\.1|www\.w3\.org\/)/.test(html), "no external URLs");
  s.stop();
  rmSync(e.base, { recursive: true, force: true });
});

test("the served document tells the dashboard whether a findings provider is configured", async () => {
  const e = fixture();
  const s = await boot(e);
  const page = () => fetch(`http://127.0.0.1:${s.port}/`).then((r) => r.text());
  assert.match(await page(), /"findings":false/);
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { findings: [{ name: "jw", command: [process.execPath, "x.mjs"] }] } }));
  assert.match(await page(), /"findings":true/);
  s.stop();
  rmSync(e.base, { recursive: true, force: true });
});

// ---- chain routes (in-process, with the config dir pointed at the fixture) ---

const CHAIN_SESSION = "cccccccc-3333-4333-8333-cccccccccccc";
const CHAIN_RUN = "20261012-100000";

function chainFixture() {
  const e = fixture();
  const runDir = join(e.cfg, "chain", e.slug, CHAIN_RUN);
  mkdirSync(join(runDir, "tools"), { recursive: true });
  writeFileSync(join(runDir, "run.json"), JSON.stringify({
    goal: "Done when: it works", check: null, cwd: e.proj, started: "2026-10-12T10:00:00Z", budgets: { gen_wall_clock_hours: 3 },
  }));
  writeFileSync(join(runDir, "gen-0.torch.md"), "# opener\n\n## Next   step one\n");
  const lines = [
    { type: "system", subtype: "init", session_id: CHAIN_SESSION, model: "claude-test" },
    { type: "assistant", timestamp: "2026-10-12T10:00:01Z", parent_tool_use_id: null, message: { id: "m1", model: "claude-test", usage: { input_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 10, output_tokens: 3 }, content: [{ type: "text", text: "hello from the generation" }] } },
    { type: "result", subtype: "success", timestamp: "2026-10-12T10:00:09Z", total_cost_usd: 1.25 },
  ].map((l) => JSON.stringify(l));
  writeFileSync(join(runDir, "gen-1.jsonl"), lines.join("\n") + "\n");
  writeFileSync(join(runDir, "driver.log"), "2026-10-12T10:00:00.000Z generation 1 attempt 1: launching from gen-0.torch.md, cut 1000\n");
  return { ...e, runDir, lines };
}

async function bootChain(e) {
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = e.cfg;
  const { port, token, server } = await new Promise((res) => {
    const server = serve({ cwd: e.proj, port: 0, onListen: ({ port, token }) => res({ port, token, server }) });
  });
  const call = async (path, opts = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: opts.method || "GET",
      headers: { "content-type": "application/json", "x-engram-token": token },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const stop = () => {
    server.closeAllConnections();
    server.close();
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
    rmSync(e.base, { recursive: true, force: true });
  };
  return { call, stop };
}

const runPathOf = (e) => `/api/chain/run/${e.slug}/${CHAIN_RUN}`;

test("chain GET routes: runs list, run detail, and the incremental event tail", async () => {
  const e = chainFixture();
  const runPath = runPathOf(e);
  const s = await bootChain(e);
  const runs = await s.call("/api/chain/runs");
  assert.equal(runs.status, 200);
  assert.deepEqual(runs.json.runs.map((r) => r.run), [CHAIN_RUN]);
  assert.equal(runs.json.runs[0].goal, "Done when: it works");
  assert.equal(runs.json.runs[0].state, "dead");
  assert.equal(typeof runs.json.runs[0].model, "string");
  assert.equal(runs.json.repo, e.slug);

  const other = join(e.cfg, "chain", "elsewhere", "20261013-100000");
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, "run.json"), JSON.stringify({ goal: "g", cwd: e.proj, started: "2026-10-13T10:00:00Z" }));
  assert.equal((await s.call("/api/chain/runs")).json.runs.length, 1);
  assert.deepEqual((await s.call("/api/chain/runs?all=1")).json.runs.map((r) => r.run), ["20261013-100000", CHAIN_RUN]);

  const detail = await s.call(runPath);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.summary.run, CHAIN_RUN);
  assert.equal(detail.json.summary.cost, 1.25);
  assert.equal(detail.json.live.n, 1);
  assert.equal(detail.json.live.sessionId, CHAIN_SESSION);
  assert.deepEqual(detail.json.live.lastSaid, ["hello from the generation"]);
  assert.deepEqual(detail.json.generations.map((g) => [g.n, g.state]), [[0, "opener"], [1, "ended"]]);
  assert.deepEqual(runs.json.runs[0].gens, ["ended"]);

  const all = await s.call(`${runPath}/gen/1/events`);
  assert.equal(all.status, 200);
  assert.equal(all.json.events.length, 3);
  const firstLineBytes = Buffer.byteLength(e.lines[0]) + 1;
  const rest = await s.call(`${runPath}/gen/1/events?from=${firstLineBytes}`);
  assert.deepEqual(rest.json.events.map((x) => x.type), ["assistant", "result"]);
  assert.equal(rest.json.next, all.json.next);
  assert.deepEqual((await s.call(`${runPath}/gen/9/events`)).json, { events: [], next: 0 });
  s.stop();
});

test("chain runs list carries today's cost: results stamped today, cleared runs included, other days excluded", async () => {
  const e = chainFixture();
  const s = await bootChain(e);
  const now = new Date().toISOString();
  const cleared = join(e.cfg, "chain", "elsewhere", "20261013-100000");
  mkdirSync(cleared, { recursive: true });
  writeFileSync(join(cleared, "run.json"), JSON.stringify({ goal: "g", cwd: e.proj, started: now }));
  writeFileSync(join(cleared, "CLEARED"), "");
  writeFileSync(join(cleared, "gen-1.jsonl"), [
    { type: "system", subtype: "init", session_id: "a1", model: "m" },
    { type: "user", timestamp: now, message: { content: [] } },
    { type: "result", total_cost_usd: 2 },
    { type: "system", subtype: "init", session_id: "a2", model: "m" },
    { type: "result", total_cost_usd: 0.5 },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  const today = (await s.call("/api/chain/runs?all=1")).json.today;
  assert.equal(today.cost, 2.5);
  assert.equal(today.runs, 1);
  s.stop();
});

test("chain routes: a bad slug or run is 400 and an unknown run is 404", async () => {
  const e = chainFixture();
  const s = await bootChain(e);
  assert.equal((await s.call(`/api/chain/run/pr%20oj/${CHAIN_RUN}`)).status, 400);
  assert.equal((await s.call(`/api/chain/run/${e.slug}/a%2Fb`)).status, 400);
  assert.equal((await s.call(`/api/chain/run/${e.slug}/19990101-000000`)).status, 404);
  assert.equal((await s.call(`/api/chain/run/nowhere/${CHAIN_RUN}/gen/1/events`)).status, 404);
  s.stop();
});

test("chain asset routes list what the run touched and serve only those paths", async () => {
  const e = chainFixture();
  const touched = join(e.base, "touched.md");
  const untouched = join(e.base, "untouched.md");
  writeFileSync(touched, "# touched\n");
  writeFileSync(untouched, "# nope\n");
  const denied = join(e.base, "denied.md");
  writeFileSync(denied, "# denied\n");
  const use = (id, name, input, ts, parent) => JSON.stringify({ type: "assistant", timestamp: ts, parent_tool_use_id: parent, message: { content: [{ type: "tool_use", id, name, input }] } });
  const result = (id, isError) => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "out", ...(isError && { is_error: true }) }] } });
  appendFileSync(join(e.runDir, "gen-1.jsonl"), [
    use("t1", "Read", { file_path: touched }, "2026-10-12T10:00:02Z", null),
    result("t1"),
    use("t2", "Edit", { file_path: touched }, "2026-10-12T10:00:03Z", "toolu_sub"),
    result("t2"),
    use("t3", "Read", { file_path: denied }, "2026-10-12T10:00:04Z", null),
    result("t3", true),
  ].join("\n") + "\n");
  const s = await bootChain(e);
  const runPath = runPathOf(e);
  const index = await s.call(`${runPath}/assets`);
  assert.equal(index.status, 200);
  assert.deepEqual(index.json, { assets: [{
    path: touched, kind: "doc", actions: { read: 1, write: 0, edit: 1 }, gens: [1], firstTs: "2026-10-12T10:00:02Z", lastTs: "2026-10-12T10:00:03Z", exists: true, size: 10,
  }] });
  const asset = await s.call(`${runPath}/asset?path=${encodeURIComponent(touched)}`);
  assert.equal(asset.status, 200);
  assert.deepEqual(asset.json, { path: touched, kind: "doc", exists: true, size: 10, mediaType: "text/plain", truncated: false, text: "# touched\n" });
  rmSync(touched);
  const gone = await s.call(`${runPath}/asset?path=${encodeURIComponent(touched)}`);
  assert.equal(gone.status, 200);
  assert.deepEqual([gone.json.exists, gone.json.size, "text" in gone.json, "base64" in gone.json], [false, null, false, false]);
  for (const bad of [untouched, denied, "/etc/passwd", ""]) {
    assert.equal((await s.call(`${runPath}/asset?path=${encodeURIComponent(bad)}`)).status, 404, bad);
  }
  assert.equal((await s.call(`${runPath}/asset`)).status, 404);
  assert.equal((await s.call(`/api/chain/run/${e.slug}/19990101-000000/assets`)).status, 404);
  assert.equal((await s.call(`${runPath}/assets`, { method: "POST", body: {} })).status, 404);
  s.stop();
});

test("chain feed, line and file routes are read-only GETs; the removed open route is a 404", async () => {
  const e = chainFixture();
  const runPath = runPathOf(e);
  mkdirSync(join(e.runDir, "notes"));
  writeFileSync(join(e.runDir, "notes", "gen-1.md"), "# note\n");
  writeFileSync(join(e.runDir, "contract.md"), "contract text\n");
  const s = await bootChain(e);

  const feed = await s.call(`${runPath}/gen/1/feed`);
  assert.equal(feed.status, 200);
  assert.deepEqual(feed.json.items.map((i) => i.kind), ["attempt", "text", "end"]);
  assert.equal(feed.json.items[0].attempt, 1);
  assert.equal(feed.json.items[0].sessionId, CHAIN_SESSION);
  assert.equal(feed.json.items[1].text, "hello from the generation");
  assert.equal(feed.json.next, feed.json.size);
  const firstLineBytes = Buffer.byteLength(e.lines[0]) + 1;
  const rest = await s.call(`${runPath}/gen/1/feed?from=${firstLineBytes}`);
  assert.deepEqual(rest.json.items.map((i) => i.kind), ["text", "end"]);
  assert.deepEqual((await s.call(`${runPath}/gen/1/feed?from=${feed.json.next}`)).json, { items: [], next: feed.json.next, size: feed.json.size });
  assert.deepEqual((await s.call(`${runPath}/gen/9/feed`)).json, { items: [], next: 0, size: 0 });

  const line = await s.call(`${runPath}/gen/1/line?at=${feed.json.items[1].at}`);
  assert.equal(line.status, 200);
  assert.equal(line.json.event.message.content[0].text, "hello from the generation");
  assert.equal((await s.call(`${runPath}/gen/1/line?at=${feed.json.items[1].at + 3}`)).status, 400);
  assert.equal((await s.call(`${runPath}/gen/1/line`)).status, 400);
  assert.equal((await s.call(`${runPath}/gen/1/line?at=-4`)).status, 400);
  assert.equal((await s.call(`${runPath}/gen/1/line?at=999999`)).status, 400);

  const detail = await s.call(runPath);
  assert.deepEqual(detail.json.files, ["contract.md", "driver.log", "notes/gen-1.md"]);
  assert.deepEqual((await s.call(`${runPath}/file?path=notes/gen-1.md`)).json, { path: "notes/gen-1.md", text: "# note\n", truncated: false });
  assert.equal((await s.call(`${runPath}/file?path=contract.md`)).json.text, "contract text\n");
  assert.match((await s.call(`${runPath}/file?path=driver.log`)).json.text, /launching from gen-0/);
  for (const bad of ["run.json", "../run.json", "notes/../run.json", "%2e%2e%2frun.json", "notes%2f..%2frun.json", "gen-1.jsonl", ""]) {
    assert.equal((await s.call(`${runPath}/file?path=${bad}`)).status, 400, bad);
  }
  assert.equal((await s.call(`${runPath}/file`)).status, 400);

  assert.equal((await s.call(`${runPath}/open`, { method: "POST", body: { target: "terminal", session: CHAIN_SESSION } })).status, 404);
  assert.equal((await s.call(`${runPath}/open`, { method: "POST", body: {} })).status, 404);
  s.stop();
});

test("chain stop writes STOP; resume is 409 while pre-flight refuses; answer is 400 without a hash and 409 without an open BLOCKED torch", async () => {
  const e = chainFixture();
  const runPath = runPathOf(e);
  const s = await bootChain(e);
  const stopped = await s.call(`${runPath}/stop`, { method: "POST" });
  assert.deepEqual(stopped.json, { pid: null, signalled: false });
  assert.ok(existsSync(join(e.runDir, "STOP")));
  const resume = await s.call(`${runPath}/resume`, { method: "POST" });
  assert.equal(resume.status, 409);
  assert.match(resume.json.error, /STOP exists/);
  const bare = await s.call(`${runPath}/answer`, { method: "POST", body: { text: "yes" } });
  assert.equal(bare.status, 400);
  assert.match(bare.json.error, /questionHash/);
  const answer = await s.call(`${runPath}/answer`, { method: "POST", body: { text: "yes", questionHash: "abcdef012345" } });
  assert.equal(answer.status, 409);
  assert.equal(answer.json.error, "that question has moved on");
  s.stop();
});

test("chain new is 400 without a goal or a Next, and 404 for an unknown handoff", async () => {
  const e = chainFixture();
  const s = await bootChain(e);
  assert.match((await s.call("/api/chain/new", { method: "POST", body: { next: "x" } })).json.error, /Done-when/);
  assert.match((await s.call("/api/chain/new", { method: "POST", body: { goal: "it works" } })).json.error, /Next/);
  const gone = await s.call("/api/chain/new", { method: "POST", body: { goal: "it works", handoff: join(e.proj, "nope.md") } });
  assert.equal(gone.status, 404);
  assert.deepEqual(readdirSync(join(e.cfg, "chain", e.slug)), [CHAIN_RUN]);
  s.stop();
});

test("chain new refused by pre-flight is 409 and leaves no run dir, from a typed Next and from a handoff", async () => {
  const e = chainFixture();
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ chain: { free_disk_floor_gb: 1e9 } }));
  const s = await bootChain(e);
  const h = writeStash(e.proj, { name: "handed", title: "handed off", body: "# handed\n\n## Next   do it\n" });
  for (const body of [{ goal: "it works", next: "step one" }, { goal: "Done when: it works", handoff: h }]) {
    const r = await s.call("/api/chain/new", { method: "POST", body });
    assert.equal(r.status, 409, JSON.stringify(body));
    assert.match(r.json.error, /free disk/);
  }
  assert.deepEqual(readdirSync(join(e.cfg, "chain", e.slug)), [CHAIN_RUN]);
  s.stop();
});

test("chain new from a handoff whose file names no project runs in the dashboard's project", async () => {
  const e = chainFixture();
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ chain: { free_disk_floor_gb: 1e9 } }));
  const s = await bootChain(e);
  const abs = join(savedDirOf(e), "no-project.md");
  writeFileSync(abs, "---\ntitle: no project\nname: no-project\nscope: project\nlast_verified: 2026-08-01\nttl: 30d\n---\n# handed\n\n## Next   do it\n");
  const r = await s.call("/api/chain/new", { method: "POST", body: { goal: "it works", handoff: abs } });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /free disk/);
  assert.deepEqual(readdirSync(join(e.cfg, "chain", e.slug)), [CHAIN_RUN]);
  s.stop();
});

const STARTER = {
  name: "Start Work Thread", input: "Jira link", match: "\\b([A-Z][A-Z0-9]+-\\d+)\\b", title: "work {{input}}",
  goal: "card {{input}} is in review", check: "work-check {{input}}", torch: ["# Work {{input}}", "", "## Next   /work {{input}}"],
};

test("fillStarter puts only the matched text into goal, check, torch, and name", () => {
  const f = fillStarter(STARTER, "https://x.atlassian.net/browse/PROJ-123?x=1; rm -rf /");
  assert.deepEqual(f, { value: "PROJ-123", goal: "card PROJ-123 is in review", check: "work-check PROJ-123", torch: "# Work PROJ-123\n\n## Next   /work PROJ-123", name: "work PROJ-123", maxGens: null });
  assert.equal(fillStarter({ ...STARTER, max_gens: 10 }, "PROJ-1").maxGens, 10);
  assert.equal(fillStarter({ ...STARTER, max_gens: "10" }, "PROJ-1").maxGens, null);
  assert.match(fillStarter(STARTER, "no key here").error, /no Jira link/);
});

test("a configured starter keeps its max_gens through chainStarters into the filled start", () => {
  const e = fixture();
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ dashboard: { starters: [{ ...STARTER, max_gens: 10 }] } }));
  const [starter] = chainStarters(e.proj);
  assert.equal(fillStarter(starter, "PROJ-1").maxGens, 10);
});

test("a starter whose max_gens is present but not a positive integer is dropped like any other malformed field", () => {
  const e = fixture();
  const starters = [{ ...STARTER, name: "ok", max_gens: 3 }, { ...STARTER, name: "string", max_gens: "10" }, { ...STARTER, name: "zero", max_gens: 0 }, { ...STARTER, name: "fraction", max_gens: 1.5 }, { ...STARTER, name: "none" }];
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ dashboard: { starters } }));
  assert.deepEqual(chainStarters(e.proj).map((s) => s.name), ["ok", "none"]);
});

test("starters list in state, and a starter chain new is 404 unknown, 400 unmatched, 409 on pre-flight", async () => {
  const e = chainFixture();
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ chain: { free_disk_floor_gb: 1e9 }, dashboard: { starters: [STARTER, { name: "broken" }] } }));
  const s = await bootChain(e);
  assert.deepEqual((await s.call("/api/state")).json.starters, [{ name: "Start Work Thread", input: "Jira link", placeholder: "", fields: [] }]);
  assert.equal((await s.call("/api/chain/new", { method: "POST", body: { starter: "nope", input: "PROJ-1" } })).status, 404);
  const bad = await s.call("/api/chain/new", { method: "POST", body: { starter: STARTER.name, input: "hello" } });
  assert.equal(bad.status, 400);
  const pre = await s.call("/api/chain/new", { method: "POST", body: { starter: STARTER.name, input: "PROJ-9" } });
  assert.equal(pre.status, 409);
  assert.match(pre.json.error, /free disk/);
  assert.deepEqual(readdirSync(join(e.cfg, "chain", e.slug)), [CHAIN_RUN]);
  s.stop();
});

test("a command starter runs its command with the matched input and reports its output, 409 on a non-zero exit", async () => {
  const e = chainFixture();
  const cmd = (code) => ({ name: `run ${code}`, input: "Jira link", match: "\\b([A-Z]+-\\d+)\\b",
    command: [process.execPath, "-e", `console.log("2026-01-01T00:00:00.000Z " + process.argv[1] + ": 1 new row(s)"); console.error("nope"); process.exit(${code})`, "{{input}}"] });
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ dashboard: { starters: [cmd(0), cmd(3)] } }));
  const s = await bootChain(e);
  const ok = await s.call("/api/chain/new", { method: "POST", body: { starter: "run 0", input: "see PROJ-7; rm -rf /" } });
  assert.deepEqual(ok.json, { ok: true, command: true, value: "PROJ-7", output: ["PROJ-7: 1 new row(s)"] });
  const bad = await s.call("/api/chain/new", { method: "POST", body: { starter: "run 3", input: "PROJ-7" } });
  assert.equal(bad.status, 409);
  assert.equal(bad.json.error, "nope");
  assert.deepEqual(readdirSync(join(e.cfg, "chain", e.slug)), [CHAIN_RUN]);
  s.stop();
});

const NODE_DUMP = "file:///x/dash.mjs:42\n  rows.length\n       ^\n\nTypeError: rows is undefined\n    at render (file:///x/dash.mjs:42:8)\n\nNode.js v22.22.0\n";

test("a starter, a provider and an action that die on a Node fatal dump report the error line and keep the full stderr", async () => {
  const e = chainFixture();
  const dump = join(e.base, "dump.mjs");
  writeFileSync(dump, `process.stderr.write(${JSON.stringify(NODE_DUMP)}); process.exit(1);\n`);
  const argv = [process.execPath, dump];
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ dashboard: { starters: [{ name: "boom", input: "Jira link", match: "\\b([A-Z]+-\\d+)\\b", command: argv }] } }));
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "JW", command: argv, actions: { go: { label: "Go", command: argv } } }] } }));
  const s = await bootChain(e);
  const starter = await s.call("/api/chain/new", { method: "POST", body: { starter: "boom", input: "PROJ-7" } });
  assert.equal(starter.status, 409);
  assert.equal(starter.json.error, "TypeError: rows is undefined");
  const action = await s.call("/api/work/action", { method: "POST", body: { source: "JW", action: "go", arg: "a" } });
  assert.deepEqual(action.json, { ok: false, error: "TypeError: rows is undefined" });
  let provider;
  for (let i = 0; i < 50; i++) {
    provider = (await s.call("/api/work")).json.providers?.[0];
    if (provider?.error) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(provider.error, "TypeError: rows is undefined");
  assert.equal(provider.detail, NODE_DUMP.trim());
  s.stop();
});

const PREP = {
  fields: [{ name: "sprint", type: "checkbox", label: "Bring into the active sprint" }, { name: "estimate", label: "Estimate", placeholder: "4h", match: "^\\d+[wdhm]$" }, { name: "Bad Name", label: "x" }],
  prepare: ["prep", "{{input}}"],
};

test("fillStarter turns filled fields into prepare flags and skips prepare when none are filled", () => {
  const s = { ...STARTER, ...PREP, fields: PREP.fields.slice(0, 2).map((f) => ({ type: "text", placeholder: "", match: null, ...f })) };
  assert.deepEqual(fillStarter(s, "PROJ-4", { sprint: true, estimate: " 4h " }).prepare, ["prep", "PROJ-4", "--sprint", "--estimate", "4h"]);
  assert.equal(fillStarter(s, "PROJ-4", { sprint: false, estimate: "" }).prepare, undefined);
  assert.equal(fillStarter(s, "PROJ-4", { sprint: "yes; rm -rf /" }).prepare, undefined);
  assert.match(fillStarter(s, "PROJ-4", { estimate: "4h; rm -rf /" }).error, /Estimate must look like 4h/);
});

test("a starter runs its prepare command before its own command, and a failed prepare stops the start", async () => {
  const e = chainFixture();
  const log = join(e.proj, "calls.log");
  const node = (code) => [process.execPath, "-e", `require("fs").appendFileSync(${JSON.stringify(log)}, process.argv.slice(1).join(" ") + "\\n"); console.log(process.argv[1] + " ready"); console.error("prep broke"); process.exit(${code})`];
  const starter = (name, prepCode) => ({ name, input: "Jira link", match: "\\b([A-Z]+-\\d+)\\b", ...PREP, prepare: [...node(prepCode), "{{input}}"], command: [...node(0), "run", "{{input}}"] });
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ dashboard: { starters: [starter("ok", 0), starter("bad", 1)] } }));
  const s = await bootChain(e);
  assert.deepEqual((await s.call("/api/state")).json.starters[0].fields, [
    { name: "sprint", type: "checkbox", label: "Bring into the active sprint", placeholder: "" },
    { name: "estimate", type: "text", label: "Estimate", placeholder: "4h" },
  ]);
  const ok = await s.call("/api/chain/new", { method: "POST", body: { starter: "ok", input: "PROJ-7", fields: { sprint: true, estimate: "2d" } } });
  assert.deepEqual(ok.json.output, ["PROJ-7 ready", "run ready"]);
  const bad = await s.call("/api/chain/new", { method: "POST", body: { starter: "bad", input: "PROJ-8", fields: { sprint: true } } });
  assert.equal(bad.status, 409);
  assert.equal(bad.json.error, "prep broke");
  const plain = await s.call("/api/chain/new", { method: "POST", body: { starter: "bad", input: "PROJ-9" } });
  assert.deepEqual(plain.json.output, ["run ready"]);
  assert.equal(readFileSync(log, "utf8"), "PROJ-7 --sprint --estimate 2d\nrun PROJ-7\nPROJ-8 --sprint\nrun PROJ-9\n");
  s.stop();
});

test("chain clear hides a dead run from the list; a live run is refused with 400", async () => {
  const e = chainFixture();
  const runPath = runPathOf(e);
  const s = await bootChain(e);
  writeFileSync(join(e.runDir, "driver.pid"), `${process.pid}\n`);
  const refused = await s.call(`${runPath}/clear`, { method: "POST" });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /cannot clear a live run/);
  assert.equal(existsSync(join(e.runDir, "CLEARED")), false);
  rmSync(join(e.runDir, "driver.pid"));
  const cleared = await s.call(`${runPath}/clear`, { method: "POST" });
  assert.deepEqual(cleared.json, { ok: true });
  assert.ok(existsSync(join(e.runDir, "CLEARED")));
  assert.deepEqual((await s.call("/api/chain/runs?all=1")).json.runs, []);
  s.stop();
});

test("chain resume and answer are 409 while a driver is alive, and answer leaves the torch unanswered", async () => {
  const e = chainFixture();
  const runPath = runPathOf(e);
  const blockedTorch = "# g\n\n## Next   BLOCKED: which port?\n";
  writeFileSync(join(e.runDir, "gen-1.torch.md"), blockedTorch);
  writeFileSync(join(e.runDir, "driver.pid"), `${process.pid}\n`);
  const s = await bootChain(e);
  for (const [action, body] of [["resume", undefined], ["answer", { text: "8080" }]]) {
    const r = await s.call(`${runPath}/${action}`, { method: "POST", body });
    assert.equal(r.status, 409, action);
    assert.deepEqual(r.json, { error: `driver already alive, pid ${process.pid}` }, action);
  }
  assert.equal(readFileSync(join(e.runDir, "gen-1.torch.md"), "utf8"), blockedTorch);
  assert.equal(existsSync(join(e.runDir, "ANSWER")), false);
  s.stop();
});

test("chain answer is 409 on a closed run and leaves the torch unanswered", async () => {
  const e = chainFixture();
  const runPath = runPathOf(e);
  const blockedTorch = "# g\n\n## Next   BLOCKED: which port?\n";
  writeFileSync(join(e.runDir, "gen-1.torch.md"), blockedTorch);
  const s = await bootChain(e);
  const hash = (await s.call(runPath)).json.questionHash;
  assert.ok(hash);
  writeFileSync(join(e.runDir, "CLOSED"), JSON.stringify({ reason: "void", ts: "2026-11-27T00:00:00.000Z", by: "user" }));
  assert.equal((await s.call(runPath)).json.questionHash, null);
  const r = await s.call(`${runPath}/answer`, { method: "POST", body: { text: "8080", questionHash: hash } });
  assert.equal(r.status, 409);
  assert.equal(readFileSync(join(e.runDir, "gen-1.torch.md"), "utf8"), blockedTorch);
  assert.equal(existsSync(join(e.runDir, "ANSWER")), false);
  s.stop();
});

test("chain message is 400 on empty text and 409 without a live generation", async () => {
  const e = chainFixture();
  const runPath = runPathOf(e);
  const s = await bootChain(e);
  const empty = await s.call(`${runPath}/message`, { method: "POST", body: { text: "   " } });
  assert.equal(empty.status, 400);
  const idle = await s.call(`${runPath}/message`, { method: "POST", body: { text: "hello" } });
  assert.equal(idle.status, 409);
  assert.match(idle.json.error, /no live generation/);
  s.stop();
});

test("chain message reaches the live generation's session and reports which generation", async () => {
  const e = chainFixture();
  const runPath = runPathOf(e);
  writeFileSync(join(e.runDir, "child.pid"), `${process.pid}\n`);
  const sessions = join(e.cfg, "sessions");
  mkdirSync(sessions, { recursive: true });
  const socketPath = join(mkdtempSync(join(tmpdir(), "srv-peer-")), "peer.sock");
  const received = [];
  const conns = new Set();
  const sock = createNetServer((conn) => {
    conns.add(conn);
    let buf = "";
    conn.on("data", (d) => { buf += d; });
    conn.on("end", () => received.push(...buf.split("\n").filter(Boolean).map((l) => JSON.parse(l))));
  });
  await new Promise((ok) => sock.listen(socketPath, ok));
  const hash = createHash("sha256").update(socketPath).digest("hex");
  writeFileSync(join(sessions, `${process.pid}.json`), JSON.stringify({
    pid: process.pid, name: generationName(e.runDir, 1), sessionId: CHAIN_SESSION, messagingSocketPath: socketPath, peerProtocol: 1,
  }));
  writeFileSync(join(sessions, `${process.pid}.${hash}.key`), JSON.stringify({ peerToken: "0123456789abcdef0123456789abcdef" }));
  const s = await bootChain(e);
  const sent = await s.call(`${runPath}/message`, { method: "POST", body: { text: "  switch to port 8080  " } });
  assert.deepEqual(sent, { status: 200, json: { ok: true, generation: 1 } });
  await new Promise((ok) => setTimeout(ok, 300));
  assert.equal(received[0].type, "auth");
  assert.match(received[1].message.content, /\nswitch to port 8080\n/);
  assert.equal(received[1].session_id, CHAIN_SESSION);

  rmSync(join(sessions, `${process.pid}.json`));
  const gone = await s.call(`${runPath}/message`, { method: "POST", body: { text: "again" } });
  assert.equal(gone.status, 409);
  assert.match(gone.json.error, /no session/);
  conns.forEach((c) => c.destroy());
  sock.close();
  s.stop();
});

// ---- work route ----------------------------------------------------------------

function workProvider(e, payload, name = "provider.mjs") {
  const script = join(e.base, name);
  writeFileSync(script, `process.stdout.write(${JSON.stringify(typeof payload === "string" ? payload : JSON.stringify(payload))});\n`);
  return script;
}

test("work: dismissing a row saves its activity time, an undo removes it, and bad input is refused", async () => {
  const e = chainFixture();
  const s = await bootChain(e);
  const now = Date.now();
  const set = await s.call("/api/work/dismissed", { method: "POST", body: { items: { "card:my-watcher:PROJ-1": now, "run:proj/x": now - 31 * 864e5 } } });
  assert.deepEqual(set.json.dismissed, { "card:my-watcher:PROJ-1": now });
  assert.deepEqual((await s.call("/api/work")).json.dismissed, { "card:my-watcher:PROJ-1": now });
  const undo = await s.call("/api/work/dismissed", { method: "POST", body: { items: { "card:my-watcher:PROJ-1": null } } });
  assert.deepEqual(undo.json.dismissed, {});
  assert.equal((await s.call("/api/work/dismissed", { method: "POST", body: { items: [1] } })).status, 400);
  s.stop();
});

test("findings: warms on start with progress, serves the cache after, refreshes in the background on refresh=1, and reports bad output", async () => {
  const e = chainFixture();
  const count = join(e.base, "findings-count");
  const gate = join(e.base, "findings-gate");
  const script = join(e.base, "findings.mjs");
  writeFileSync(script, `import { appendFileSync, existsSync, readFileSync } from "node:fs";
appendFileSync(${JSON.stringify(count)}, "x");
const n = readFileSync(${JSON.stringify(count)}, "utf8").length;
if (process.env.ENGRAM_PROGRESS) process.stderr.write("progress 1/3 g/p!" + n + "\\n");
while (!existsSync(${JSON.stringify(gate)})) await new Promise((r) => setTimeout(r, 20));
process.stdout.write(JSON.stringify({ total: { findings: n }, weeks: [{ week: "2026-11-09", findings: n }], days: [{ day: "2026-11-10", findings: n, cards: [{ card: "PROJ-1", findings: n }] }] }));
`);
  const bad = workProvider(e, "nope", "bad-findings.mjs");
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { findings: [{ name: "jw", command: [process.execPath, script] }, { name: "broken", command: [process.execPath, bad] }] } }));
  const s = await bootChain(e);
  const until = async (ok) => {
    for (let i = 0; i < 250; i++) { const j = (await s.call("/api/findings")).json; if (ok(j)) return j; await new Promise((r) => setTimeout(r, 20)); }
    assert.fail("findings never reached the expected state");
  };
  const warming = await until((j) => j.refreshing?.progress?.jw);
  assert.equal(warming.providers, null);
  assert.deepEqual(warming.refreshing.progress.jw, { done: 1, total: 3, label: "g/p!1" });
  assert.equal(typeof warming.refreshing.elapsedMs, "number");
  writeFileSync(gate, "");
  const first = await until((j) => j.providers && !j.refreshing);
  assert.equal(first.providers[0].total.findings, 1);
  assert.deepEqual(first.providers[0].weeks, [{ week: "2026-11-09", findings: 1 }]);
  assert.deepEqual(first.providers[0].days, [{ day: "2026-11-10", findings: 1, cards: [{ card: "PROJ-1", findings: 1 }] }]);
  assert.match(first.providers[1].error, /not JSON/);
  const again = (await s.call("/api/findings")).json;
  assert.equal(again.providers[0].total.findings, 1);
  assert.equal(again.refreshing, null);
  const forced = (await s.call("/api/findings?refresh=1")).json;
  assert.equal(forced.providers[0].total.findings, 1);
  assert.ok(forced.refreshing);
  assert.equal((await until((j) => !j.refreshing)).providers[0].total.findings, 2);
  s.stop();
});

test("findings: a declared vocabulary object passes through; one that is not an object is dropped", async () => {
  const e = chainFixture();
  const base = { total: { findings: 1 }, weeks: [] };
  const payloads = [{ ...base, vocabulary: { reviewHost: "Gitea" } }, { ...base, vocabulary: ["Gitea"] }, { ...base, vocabulary: "Gitea" }, base];
  const scripts = payloads.map((payload, i) => workProvider(e, payload, `vocab-findings-${i}.mjs`));
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { findings: scripts.map((script, i) => ({ name: `F${i}`, command: [process.execPath, script] })) } }));
  const s = await bootChain(e);
  let json;
  for (let i = 0; i < 250 && !(json = (await s.call("/api/findings")).json).providers; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(json.providers.map((p) => p.vocabulary), [{ reviewHost: "Gitea" }, undefined, undefined, undefined]);
  s.stop();
});

test("chain runs: a finished run carries the first line of its final result", async () => {
  const e = chainFixture();
  appendFileSync(join(e.runDir, "gen-1.jsonl"), JSON.stringify({ type: "result", subtype: "success", result: "PROJ-1 passed QA.\n\n- AC1 PASS" }) + "\n");
  const s = await bootChain(e);
  const r = await s.call("/api/chain/runs?all=1");
  assert.equal(r.json.runs[0].result, "PROJ-1 passed QA.");
  s.stop();
});

test("work: a global provider's items come back with each run joined to its chain run", async () => {
  const e = chainFixture();
  const script = workProvider(e, {
    title: "Code reviews", note: "paused",
    items: [{ key: "PROJ-1", title: "One", children: [{ key: "app!1", runs: [
      { label: "aaaaaaaa", status: "running", run_dir: e.runDir },
      { label: "bbbbbbbb", status: "done", run_dir: join(e.base, "not-a-chain-run") },
      { label: "cccccccc", status: "queued" },
    ] }] }],
  });
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "Reviews", command: [process.execPath, script] }] } }));
  const s = await bootChain(e);
  const r = await s.call("/api/work");
  assert.equal(r.status, 200);
  const [p] = r.json.providers;
  assert.deepEqual([p.name, p.title, p.note, p.error], ["Reviews", "Code reviews", "paused", undefined]);
  const runs = p.items[0].children[0].runs;
  assert.deepEqual(runs[0].chain, { key: `${e.slug}/${CHAIN_RUN}`, state: "dead", latestGen: 1, cost: 1.25, cleared: false });
  assert.equal(runs[1].chain, null);
  assert.equal(runs[2].chain, null);
  assert.deepEqual(p.items[0].runs, []);
  s.stop();
});

test("work: a provider's board and the actions it declares pass through; a bad board is dropped", async () => {
  const e = chainFixture();
  const board = { stages: [{ key: "review", label: "Review", states: [{ key: "queued", label: "Queued" }] }], capacity: { running: 1, max: 3, paused: false } };
  const good = workProvider(e, { items: [{ key: "PROJ-1", place: { stage: "review", state: "queued", needs: false, since: "2026-11-12T10:00:00Z", reason: null }, runs: [] }], board });
  const bad = workProvider(e, { items: [], board: "nope" }, "bad-board.mjs");
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [
    { name: "JW", command: [process.execPath, good], actions: { pause: { command: [process.execPath, "-e", "0"], arg: "^poller$" } } },
    { name: "Bad", command: [process.execPath, bad] },
  ] } }));
  const s = await bootChain(e);
  const [p, b] = (await s.call("/api/work")).json.providers;
  assert.deepEqual(p.board, board);
  assert.equal(p.items[0].place.stage, "review");
  assert.deepEqual(p.actions, ["pause"]);
  assert.equal(b.board, undefined);
  s.stop();
});

test("work: a provider's vocabulary passes through only when it is an object", async () => {
  const e = chainFixture();
  const vocabulary = { settledStatuses: ["Shipped"], issueNoun: "Issue" };
  const providers = [["Obj", { items: [], vocabulary }], ["Str", { items: [], vocabulary: "nope" }], ["Arr", { items: [], vocabulary: ["x"] }], ["Null", { items: [], vocabulary: null }], ["None", { items: [] }]];
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: providers.map(([name, payload]) => ({ name, command: [process.execPath, workProvider(e, payload, `${name}.mjs`)] })) } }));
  const s = await bootChain(e);
  const got = (await s.call("/api/work")).json.providers;
  assert.deepEqual(got[0].vocabulary, vocabulary);
  for (const p of got.slice(1)) assert.equal("vocabulary" in p, false, p.name);
  s.stop();
});

test("work: with no provider configured the built-in Local chains board lists runs and loose handoffs", async () => {
  const e = chainFixture();
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = e.cfg;
  writeStash(e.proj, { name: "loose", title: "loose handoff", body: "torch" });
  if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
  const s = await bootChain(e);
  const cleared = join(e.cfg, "chain", "other", "20261011-090000");
  mkdirSync(cleared, { recursive: true });
  writeFileSync(join(cleared, "run.json"), JSON.stringify({ goal: "Done when: gone", cwd: e.proj, started: "2026-10-11T09:00:00Z" }));
  writeFileSync(join(cleared, "CLEARED"), "now\n");
  const r = await s.call("/api/work");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.dismissed, {});
  assert.equal(r.json.providers.length, 1);
  const [p] = r.json.providers;
  assert.deepEqual([p.name, p.title, p.actions], ["Local chains", "Local chains", []]);
  assert.deepEqual(p.board.stages.map((st) => [st.key, st.states.map((x) => x.key)]), [["chains", ["up-next", "running", "stopped", "done"]]]);
  const card = p.items.find((i) => i.key === `${e.slug}/${CHAIN_RUN}`);
  assert.deepEqual([card.title, card.project, card.place.stage, card.place.state, card.place.needs, card.place.reason], ["opener", "proj", "chains", "stopped", true, "Driver died"]);
  assert.equal(card.runs[0].chain.key, `${e.slug}/${CHAIN_RUN}`);
  assert.equal(card.runs[0].chain.state, "dead");
  const loose = p.items.find((i) => i.key.startsWith("handoff:"));
  assert.deepEqual([loose.title, loose.project, loose.place.state, loose.runs], ["loose handoff", "proj", "up-next", []]);
  assert.equal(p.items.some((i) => i.key.startsWith("other/")), false);
  s.stop();
});

test("work: a configured provider replaces the built-in Local chains board", async () => {
  const e = chainFixture();
  const script = workProvider(e, { title: "Cards", items: [] });
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "JW", command: [process.execPath, script] }] } }));
  const s = await bootChain(e);
  const { providers } = (await s.call("/api/work")).json;
  assert.deepEqual(providers.map((p) => p.name), ["JW"]);
  assert.equal(providers[0].board, undefined);
  s.stop();
});

test("work: a cleared run's chain link says it is cleared", async () => {
  const e = chainFixture();
  const script = workProvider(e, { items: [{ key: "PROJ-1", runs: [{ label: "aaaaaaaa", status: "fail", run_dir: e.runDir }] }] });
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "QA", command: [process.execPath, script] }] } }));
  writeFileSync(join(e.runDir, "CLEARED"), "now\n");
  const s = await bootChain(e);
  const r = await s.call("/api/work");
  assert.equal(r.json.providers[0].items[0].runs[0].chain.cleared, true);
  s.stop();
});

test("work: a vulns title that is missing, empty or only whitespace reads Vulns, and a declared title is kept", async () => {
  const e = chainFixture();
  const titles = [undefined, "", "   ", "Weaknesses"];
  const scripts = titles.map((title, i) => workProvider(e, { items: [], vulns: { ...(title === undefined ? {} : { title }), groups: [] } }, `title-${i}.mjs`));
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: scripts.map((script, i) => ({ name: `P${i}`, command: [process.execPath, script] })) } }));
  const s = await bootChain(e);
  assert.deepEqual((await s.call("/api/work")).json.providers.map((p) => p.vulns.title), ["Vulns", "Vulns", "Vulns", "Weaknesses"]);
  s.stop();
});

test("work: vulns pass through with every group, card and run joined to its chain run; bad vulns are dropped", async () => {
  const e = chainFixture();
  const run = { label: "aaaaaaaa", status: "running", run_dir: e.runDir };
  const script = workProvider(e, {
    title: "Cards", items: [],
    vulns: { title: "Vulns", error: null, groups: [{
      key: "vuln:/r/app", repo: "/r/app", name: "app", count: 2, severity: "High", urgent: true, recommended: "vuln-claim",
      actions: [{ action: "vuln-claim", label: "Work locally", arg: "/r/app" }],
      runs: [run, { label: "bbbbbbbb", status: "done", run_dir: join(e.base, "nope") }],
      children: [{ key: "PROJ-1", status: "Local chain", tone: "live", runs: [run] }, { key: "PROJ-2", status: "Ready" }],
    }, "junk"] },
  }, "vulns.mjs");
  const bad = workProvider(e, { items: [], vulns: "nope" }, "bad-vulns.mjs");
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [
    { name: "JW", command: [process.execPath, script] }, { name: "Bad", command: [process.execPath, bad] },
  ] } }));
  const s = await bootChain(e);
  const [p, b] = (await s.call("/api/work")).json.providers;
  const link = { key: `${e.slug}/${CHAIN_RUN}`, state: "dead", latestGen: 1, cost: 1.25, cleared: false };
  assert.equal(p.vulns.title, "Vulns");
  assert.equal(p.vulns.error, null);
  assert.equal(p.vulns.groups.length, 1);
  const g = p.vulns.groups[0];
  assert.deepEqual([g.key, g.count, g.recommended, g.actions[0].arg], ["vuln:/r/app", 2, "vuln-claim", "/r/app"]);
  assert.deepEqual(g.runs.map((r) => r.chain), [link, null]);
  assert.deepEqual(g.children[0].runs[0].chain, link);
  assert.deepEqual(g.children[1].runs, []);
  assert.equal(b.error, undefined);
  assert.equal(b.vulns, undefined);
  s.stop();
});

function actionStub(e) {
  const script = join(e.base, "act.mjs");
  writeFileSync(script, `process.stdout.write("one\\n" + JSON.stringify(process.argv.slice(2)) + "\\n");\nif (process.argv.includes("fail")) { process.stderr.write("it broke\\n"); process.exit(3); }\n`);
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{
    name: "JW", command: [process.execPath, workProvider(e, { items: [] })],
    actions: {
      claim: { label: "Claim", command: [process.execPath, script, "claim"], arg: "^[a-z/ ]+$" },
      plain: { label: "Plain", command: [process.execPath, script, "plain"] },
      broken: { label: "Broken", command: [process.execPath, script, "x"], arg: "(" },
    },
  }, { name: "Other", command: [process.execPath, workProvider(e, { items: [] }, "o.mjs")] }] } }));
}

test("work action: a declared action runs with the arg as one argv element and the work list refreshes", async () => {
  const e = chainFixture();
  const mark = join(e.base, "polls");
  const poll = join(e.base, "poll.mjs");
  writeFileSync(poll, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(mark)}, "x");\nprocess.stdout.write(JSON.stringify({ items: [] }));\n`);
  actionStub(e);
  const cfg = JSON.parse(readFileSync(join(e.cfg, "engram", "config.json"), "utf8"));
  cfg.dashboard.work[0].command = [process.execPath, poll];
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify(cfg));
  const s = await bootChain(e);
  for (let i = 0; i < 50 && !existsSync(mark); i++) await new Promise((r) => setTimeout(r, 50));
  const before = readFileSync(mark, "utf8").length;
  const r = await s.call("/api/work/action", { method: "POST", body: { source: "JW", action: "claim", arg: "a b/c" } });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.deepEqual(r.json.output, ["one", JSON.stringify(["claim", "a b/c"])]);
  assert.equal(readFileSync(mark, "utf8").length, before + 1);
  const plain = await s.call("/api/work/action", { method: "POST", body: { source: "JW", action: "plain", arg: "../x_y.z-1" } });
  assert.equal(plain.json.output[1], JSON.stringify(["plain", "../x_y.z-1"]));
  s.stop();
});

test("work action: undeclared source or action, bad arg and a failing command are refused", async () => {
  const e = chainFixture();
  actionStub(e);
  const s = await bootChain(e);
  const post = (body) => s.call("/api/work/action", { method: "POST", body });
  const refused = async (body, status) => {
    const r = await post(body);
    assert.equal(r.status, status, JSON.stringify(body));
    assert.equal(r.json.ok, false);
  };
  await refused({ source: "Nope", action: "claim", arg: "a" }, 404);
  await refused({ source: "Other", action: "claim", arg: "a" }, 404);
  await refused({ source: "JW", action: "missing", arg: "a" }, 404);
  await refused({ source: "JW", action: "broken", arg: "a" }, 404);
  await refused({ source: "JW", action: "constructor", arg: "a" }, 404);
  await refused({ source: "JW", action: "claim", arg: "A" }, 400);
  await refused({ source: "JW", action: "claim", arg: "a; rm" }, 400);
  await refused({ source: "JW", action: "claim", arg: ["a"] }, 400);
  await refused({ source: "JW", action: "claim" }, 400);
  await refused({ source: "JW", action: "plain", arg: "--flag" }, 400);
  await refused({ source: "JW", action: "plain", arg: "a b" }, 400);
  await refused({ source: "JW", action: "plain", arg: "" }, 400);
  const failed = await post({ source: "JW", action: "plain", arg: "fail" });
  assert.equal(failed.status, 409);
  assert.deepEqual(failed.json, { ok: false, error: "it broke" });
  s.stop();
});

test("work: a project provider list replaces the global one; a failing or non-JSON provider reports an error", async () => {
  const e = chainFixture();
  const good = workProvider(e, { items: [] }, "good.mjs");
  const junk = workProvider(e, "not json", "junk.mjs");
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "Global", command: [process.execPath, good] }] } }));
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ dashboard: { work: [
    { name: "Junk", command: [process.execPath, junk] },
    { name: "Missing", command: [join(e.base, "no-such-binary")] },
    { name: "Bad", command: "not an array" },
  ] } }));
  const s = await bootChain(e);
  const r = await s.call("/api/work");
  assert.deepEqual(r.json.providers.map((p) => p.name), ["Junk", "Missing"]);
  assert.match(r.json.providers[0].error, /not JSON/);
  assert.ok(r.json.providers[1].error);
  s.stop();
});

test("work: the server runs the providers at start, so the first call is served from that run", async () => {
  const e = chainFixture();
  const mark = join(e.base, "ran");
  const script = join(e.base, "counting.mjs");
  writeFileSync(script, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(mark)}, "x");\nprocess.stdout.write(JSON.stringify({ items: [] }));\n`);
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "Count", command: [process.execPath, script] }] } }));
  const s = await bootChain(e);
  for (let i = 0; i < 50 && !existsSync(mark); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(existsSync(mark), "provider ran before any /api/work call");
  const r = await s.call("/api/work");
  assert.equal(r.json.providers[0].name, "Count");
  assert.equal(readFileSync(mark, "utf8"), "x");
  s.stop();
});

const statusAs = (port, host, token) => new Promise((res, rej) => {
  httpRequest({ host: "127.0.0.1", port, path: "/api/ping", method: "POST", headers: { host: `${host}:${port}`, "x-engram-token": token } },
    (r) => { r.resume(); res(r.statusCode); }).on("error", rej).end();
});

const rawGet = (port, path) => new Promise((res, rej) => {
  httpRequest({ host: "127.0.0.1", port, path, method: "GET" },
    (r) => { let t = ""; r.on("data", (c) => (t += c)); r.on("end", () => res({ status: r.statusCode, text: t })); }).on("error", rej).end();
});

test("a malformed request url ('//') answers 400, and the same server keeps serving", async () => {
  const e = fixture();
  const s = await boot(e);
  try {
    const bad = await rawGet(s.port, "//");
    assert.equal(bad.status, 400);
    assert.equal(JSON.parse(bad.text).error, "bad request url");
    assert.equal(s.child.exitCode, null, "process survived the bad request");
    const ok = await s.call("/api/ping");
    assert.equal(ok.status, 200);
    assert.equal(ok.json.ok, true);
    assert.equal((await rawGet(s.port, "/")).status, 200);
  } finally { s.stop(); }
});

test("--always-on keeps one token across restarts, skips the idle exit, and accepts --allow-host names", async () => {
  const e = fixture();
  const flags = ["--always-on", "--allow-host", "box.example, box.tail.example"];
  const live = [];
  try {
    const s = await boot(e, flags, { ENGRAM_DASHBOARD_TIMEOUT_MS: "200" });
    live.push(s);
    assert.equal(readFileSync(join(e.cfg, "engram-dashboard.token"), "utf8").trim(), s.token);
    await new Promise((r) => setTimeout(r, 1500));
    assert.match(s.out(), /http:\/\/box\.tail\.example:\d+\/#t=[\s\S]*always on/);
    assert.equal(s.child.exitCode, null, "still running past the idle timeout");
    assert.equal(await statusAs(s.port, "box.example", s.token), 200);
    assert.equal(await statusAs(s.port, "box.tail.example", s.token), 200);
    assert.equal(await statusAs(s.port, "evil.example", s.token), 403);
    s.stop();
    const again = await boot(e, flags);
    live.push(again);
    assert.equal(again.token, s.token, "same token after a restart");
    const plain = await boot(e);
    live.push(plain);
    assert.notEqual(plain.token, s.token, "a default dashboard still mints its own token");
    assert.equal(await statusAs(plain.port, "box.example", plain.token), 403);
  } finally {
    for (const d of live) d.stop();
    rmSync(e.base, { recursive: true, force: true });
  }
});

test("GET /api/health returns a graded check list", async () => {
  const e = fixture();
  const s = await boot(e);
  const { status, json } = await s.call("/api/health");
  assert.equal(status, 200);
  assert.ok(["ok", "unknown", "warn", "bad"].includes(json.level));
  assert.ok(json.checks.some((c) => c.label === "Disk"));
  assert.ok(json.checks.every((c) => c.label && c.value && c.level && c.group));
  s.stop();
  rmSync(e.base, { recursive: true, force: true });
});
