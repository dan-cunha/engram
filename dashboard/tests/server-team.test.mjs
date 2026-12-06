// engram dashboard team role — two listeners, one route map. Run: node --test tests/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { projectKey } from "../../chain/lib/project-key.mjs";
import { questionHash } from "../../chain/lib/chain-torch.mjs";
import { serve, refuseBind, SECURITY } from "../lib/server.mjs";
import { DASHBOARD_DEFAULTS } from "../lib/work-read.mjs";
import { refuseBind as listenerRefuseBind } from "../lib/team-listener.mjs";
import { ROUTE_MAP, TEAM_READY, routeKey, teamReachable } from "../lib/route-map.mjs";
import { request, writeRun, SECRET } from "./public-helpers.mjs";
import { BIN, env } from "./cli-helpers.mjs";

const LIB = resolve(dirname(fileURLToPath(import.meta.url)), "..", "lib");
const FILL = { ":slug": "app", ":run": "20261104-140000", ":n": "1", ":name": "some-record", ":i": "0", ":id": "abc-123" };

const concrete = (key) => {
  const [method, path] = key.split(" ");
  return { method, path: path.split("/").map((s) => FILL[s] ?? s).join("/") };
};

const REPO_NAME = `dev@example.com-${SECRET}`;
const SEED_CWD = "/Users/alice/app";
const SEED_SLUG = "SEED";
const SEED_DONE = "20261105-100000";
const SEED_BLOCKED = "20261105-110000";

let base, savedEnv, admin, team, adminPort, teamPort, token;

before(async () => {
  base = mkdtempSync(join(tmpdir(), "engram-team-"));
  const proj = join(base, REPO_NAME);
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(base, "cfg", "engram"), { recursive: true });
  const seedDone = writeRun(join(base, "cfg"), SEED_SLUG, SEED_DONE, { cwd: SEED_CWD, done: true });
  const seedBlocked = writeRun(join(base, "cfg"), SEED_SLUG, SEED_BLOCKED, { cwd: SEED_CWD, blocked: "Which fingerprint should QA use?" });
  const raw = (label, run_dir) => ({ label, status: "done", tone: "good", detail: "DETAIL-LEAK", updated: "2026-11-05T12:00:00.000Z", run_dir, cost: 9.99 });
  const items = [{
    key: "PROJ-1", url: "https://jira.example/browse/PROJ-1", title: "Fix the thing", status: "Ready For QA",
    people: [{ role: "Assignee", name: "Alice Example", slug: "alice-example" }],
    runs: [raw("qa", seedBlocked)],
    children: [{ key: "svc!12", url: "https://gitlab.example/svc/-/merge_requests/12", title: "Fix the thing", status: "opened", people: [], runs: [raw("0d20239a", seedDone)] }],
  }];
  writeFileSync(join(base, "provider.mjs"), `console.log(${JSON.stringify(JSON.stringify({ title: "Code reviews", checked: "2026-11-05T12:00:00.000Z", items }))});\n`);
  writeFileSync(join(base, "action.mjs"), `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(join(base, "action.out"))}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`);
  const act = (name, extra) => ({ command: [process.execPath, join(base, "action.mjs"), name], arg: "^[a-z]+$", ...extra });
  writeFileSync(join(base, "cfg", "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "fixture", command: [process.execPath, join(base, "provider.mjs")], actions: { safe: act("safe", { label: "Safe go", team: true }), plain: act("plain"), loose: act("loose", { team: "yes" }) } }] } }));
  savedEnv = { cfg: process.env.CLAUDE_CONFIG_DIR, dump: process.env.ENGRAM_MONITOR_DUMP_BIN };
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
  process.env.ENGRAM_MONITOR_DUMP_BIN = join(base, "nope");
  const info = await new Promise((ok) => {
    admin = serve({ cwd: proj, port: 0, team: { bind: "127.0.0.1", port: 0, hosts: [] }, onListen: ok });
  });
  team = admin.team;
  adminPort = info.port;
  teamPort = info.team.port;
  token = info.token;
});

after(() => {
  admin.closeAllConnections();
  admin.close();
  for (const [k, v] of [["CLAUDE_CONFIG_DIR", savedEnv.cfg], ["ENGRAM_MONITOR_DUMP_BIN", savedEnv.dump]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  rmSync(base, { recursive: true, force: true });
});

const onTeam = (path, o) => request(teamPort, path, o);
const onAdmin = (path, o = {}) => request(adminPort, path, { ...o, headers: { "x-engram-token": token, "content-type": "application/json", ...(o.headers || {}) } });

test("team listener: every table row but GET /api/ping and the TEAM_READY rows answers 404 {error:'not found'}", async () => {
  for (const key of Object.keys(ROUTE_MAP)) {
    const { method, path } = concrete(key);
    const r = await onTeam(path, { method });
    if (key === "GET /api/ping") {
      assert.equal(r.status, 200, key);
      assert.deepEqual(JSON.parse(r.text), { ok: true });
    } else if (TEAM_READY.includes(key)) {
      assert.notDeepEqual(JSON.parse(r.text), { error: "not found" }, key);
    } else {
      assert.equal(r.status, 404, key);
      assert.deepEqual(JSON.parse(r.text), { error: "not found" }, key);
    }
  }
  assert.equal((await onTeam(concrete("GET /api/chain/run/:slug/:run").path)).status, 404);
  assert.deepEqual(JSON.parse((await onTeam(concrete("GET /api/chain/run/:slug/:run").path)).text), { error: "no chain run app/20261104-140000" });
});

test("team listener: unlisted paths and methods are 404, never 403 or 405", async () => {
  for (const [method, path] of [
    ["GET", "/public.js"], ["GET", "/app.js"], ["GET", "/app.css"], ["GET", "/index.html/x"], ["GET", "/favicon.ico"], ["GET", "/api"], ["GET", "/api/"], ["GET", "/api/ping/x"],
    ["POST", "/api/ping"], ["PUT", "/api/ping"], ["DELETE", "/api/ping"], ["HEAD", "/api/ping"], ["POST", "/api/state"],
    ["GET", "/api/stash/wip"], ["GET", "/api/board"], ["GET", "/api/chain/run/app/20261104-140000/nope"],
  ]) {
    const r = await onTeam(path, { method });
    assert.equal(r.status, 404, `${method} ${path}`);
  }
});

test("team listener: teamReachable is true exactly for team rows plus TEAM_READY", () => {
  assert.deepEqual([...TEAM_READY], ["GET /api/chain/runs", "GET /api/chain/run/:slug/:run", "GET /api/work", "POST /api/chain/run/:slug/:run/answer", "POST /api/work/action", "POST /api/ask", "GET /api/ask/:thread"]);
  for (const [key, v] of Object.entries(ROUTE_MAP)) {
    const { method, path } = concrete(key);
    assert.equal(teamReachable(method, path), v.team === true || TEAM_READY.includes(key), key);
  }
});

const SEED_DETAIL = `/api/chain/run/${SEED_SLUG}/${SEED_DONE}`;
const keysAtAnyDepth = (v, out = new Set()) => {
  if (Array.isArray(v)) v.forEach((x) => keysAtAnyDepth(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.add(k); keysAtAnyDepth(x, out); }
  return out;
};

test("team reads: the three routes answer 200 against seeded chain runs", async () => {
  const runs = await onTeam("/api/chain/runs?all=1");
  assert.equal(runs.status, 200);
  const list = JSON.parse(runs.text).runs;
  assert.deepEqual(list.map((r) => r.run).sort(), [SEED_DONE, SEED_BLOCKED]);
  assert.deepEqual(Object.keys(list[0]).sort(), ["closedReason", "generations", "heading", "lastActiveAt", "name", "result", "run", "slug", "startedAt", "state"]);
  assert.equal((await onTeam(SEED_DETAIL)).status, 200);
  const work = await onTeam("/api/work");
  assert.equal(work.status, 200);
  assert.ok(Array.isArray(JSON.parse(work.text).cards));
});

const BOARD_RUN_KEYS = ["blocked", "closedReason", "generations", "id", "kind", "label", "lastActiveAt", "outcome", "questionHash", "result", "run", "slug", "startedAt", "state"];

test("team work: board runs carry the slug and run that /api/chain/runs entries are keyed by", async () => {
  const board = JSON.parse((await onTeam("/api/work")).text);
  assert.deepEqual(board.cards.map((c) => c.key), ["PROJ-1"]);
  const [card] = board.cards;
  assert.deepEqual(Object.keys(card.runs[0]).sort(), BOARD_RUN_KEYS);
  assert.deepEqual(Object.keys(card.mrs[0].runs[0]).sort(), BOARD_RUN_KEYS);
  assert.deepEqual([card.runs[0].slug, card.runs[0].run], [SEED_SLUG, SEED_BLOCKED]);
  assert.deepEqual([card.mrs[0].runs[0].slug, card.mrs[0].runs[0].run], [SEED_SLUG, SEED_DONE]);
  const listed = JSON.parse((await onTeam("/api/chain/runs?all=1")).text).runs.map((r) => `${r.slug}/${r.run}`);
  for (const r of [card.runs[0], card.mrs[0].runs[0]]) assert.ok(listed.includes(`${r.slug}/${r.run}`), `${r.slug}/${r.run}`);
});

test("team reads: run detail carries the blocked question, no live snapshot, no files, no pids", async () => {
  const detail = JSON.parse((await onTeam(`/api/chain/run/${SEED_SLUG}/${SEED_BLOCKED}`)).text);
  assert.equal(detail.summary.state, "blocked");
  assert.match(detail.blocked, /Which fingerprint should QA use\?/);
  assert.ok(Array.isArray(detail.generations) && Array.isArray(detail.notes));
  for (const k of ["live", "files"]) assert.ok(!(k in detail), k);
  const done = JSON.parse((await onTeam(SEED_DETAIL)).text);
  assert.equal(done.blocked, null);
  assert.equal(done.summary.state, "done");
});

test("team reads: no work dismissed, no run-list today, no cwd/dir/pid keys at any depth", async () => {
  assert.ok(!("dismissed" in JSON.parse((await onTeam("/api/work")).text)));
  assert.ok("dismissed" in JSON.parse((await onAdmin("/api/work")).text));
  const runs = JSON.parse((await onTeam("/api/chain/runs?all=1")).text);
  assert.ok(!("today" in runs));
  const detail = JSON.parse((await onTeam(SEED_DETAIL)).text);
  for (const body of [runs, detail, JSON.parse((await onTeam("/api/work")).text)]) {
    const keys = keysAtAnyDepth(body);
    for (const k of ["cwd", "dir", "driverPid", "childPid", "pid", "gens", "costOnDay", "cost", "goal", "check"]) assert.ok(!keys.has(k), k);
  }
});

test("team reads: bodies are scrubbed, the same admin bodies are not", async () => {
  const team = await onTeam("/api/chain/runs?all=1");
  const admin = await onAdmin("/api/chain/runs?all=1");
  assert.equal(JSON.parse(team.text).repo, "[email]-[redacted]");
  assert.equal(JSON.parse(admin.text).repo, projectKey(join(base, REPO_NAME)));
  const teamDetail = (await onTeam(SEED_DETAIL)).text;
  const teamWork = (await onTeam("/api/work")).text;
  const adminDetail = (await onAdmin(SEED_DETAIL)).text;
  for (const leak of [SECRET, "dev@example.com", "/Users/alice", "DETAIL-LEAK", "run_dir", base, tmpdir()]) {
    assert.ok(!team.text.includes(leak) && !teamDetail.includes(leak) && !teamWork.includes(leak), `team leaks ${leak}`);
  }
  assert.ok(adminDetail.includes(SECRET) && adminDetail.includes("dev@example.com") && adminDetail.includes("/Users/alice"));
});

test("admin listener: no table row is a 'no route' 404", async () => {
  for (const key of Object.keys(ROUTE_MAP)) {
    const { method, path } = concrete(key);
    const r = await onAdmin(path, { method, body: ["POST", "PUT"].includes(method) ? "{}" : undefined });
    const err = JSON.parse(r.text || "{}").error || "";
    assert.ok(!/^no route for/.test(err), `${key} -> ${r.status} ${err}`);
    assert.notEqual(r.status, 403, key);
  }
});

test("admin listener keeps the token gate; team needs no token", async () => {
  assert.equal((await request(adminPort, "/api/ping")).status, 403);
  assert.equal((await request(adminPort, "/api/ping", { headers: { "x-engram-token": "wrong" } })).status, 403);
  assert.equal((await onAdmin("/api/ping")).status, 200);
  assert.equal((await onTeam("/api/ping")).status, 200);
});

test("role comes from the listener only: headers, query and Host cannot change it", async () => {
  for (const o of [{ headers: { "x-engram-role": "admin" } }, { headers: { "x-engram-token": token } }]) {
    assert.equal((await onTeam("/api/state", o)).status, 404);
  }
  assert.equal((await onTeam("/api/state?role=admin")).status, 404);
  assert.equal((await onTeam("/api/state", { host: `localhost:${adminPort}` })).status, 404);
  assert.equal((await request(adminPort, "/api/state", { host: `localhost:${teamPort}` })).status, 403);
});

test("team listener enforces its host allowlist, port and brackets stripped, and the Origin check", async () => {
  assert.equal((await onTeam("/api/ping", { host: "evil.example" })).status, 403);
  assert.equal((await onTeam("/api/ping", { host: "localhost" })).status, 200);
  assert.equal((await onTeam("/api/ping", { host: `127.0.0.1:${teamPort}` })).status, 200);
  assert.equal((await onTeam("/api/ping", { headers: { origin: "http://evil.example" } })).status, 403);
  assert.equal((await onTeam("/api/ping", { headers: { origin: `http://127.0.0.1:${teamPort}` } })).status, 200);
  assert.equal((await onAdmin("/api/ping", { headers: { origin: "http://evil.example" } })).status, 403);
});

test("team responses carry the five security headers verbatim; admin responses carry no CSP", async () => {
  assert.deepEqual(SECURITY, {
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "same-origin",
    "cache-control": "no-store",
  });
  for (const path of ["/api/ping", "/api/state", "/nope"]) {
    const r = await onTeam(path);
    for (const [k, v] of Object.entries(SECURITY)) assert.equal(r.headers[k], v, `${path} ${k}`);
  }
  const forbidden = await onTeam("/api/ping", { host: "evil.example" });
  assert.equal(forbidden.headers["content-security-policy"], SECURITY["content-security-policy"]);
  for (const path of ["/api/ping", "/api/state", "/"]) {
    const r = await onAdmin(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers["content-security-policy"], undefined, path);
    assert.equal(r.headers["cache-control"], "no-store");
  }
});

const inlineBodies = (html, tag) => [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]);
const hashOf = (body) => `'sha256-${createHash("sha256").update(body).digest("base64")}'`;
const bootOf = (html) => JSON.parse(/window\.__ENGRAM__ = (\{.*\});<\/script>/.exec(html)[1]);
const directive = (csp, name) => csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

test("team listener serves the SPA on / and /index.html with the security headers and a hash-based CSP", async () => {
  for (const path of ["/", "/index.html"]) {
    const r = await onTeam(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers["content-type"], "text/html; charset=utf-8", path);
    for (const [k, v] of Object.entries(SECURITY)) if (k !== "content-security-policy") assert.equal(r.headers[k], v, `${path} ${k}`);
    const csp = r.headers["content-security-policy"];
    assert.match(directive(csp, "script-src"), /^script-src( 'sha256-[A-Za-z0-9+/]+=*')+$/, path);
    assert.match(directive(csp, "style-src"), /^style-src( 'sha256-[A-Za-z0-9+/]+=*')+$/, path);
    assert.ok(!csp.includes("unsafe-inline") && !csp.includes("unsafe-eval"), path);
    assert.equal(csp.replace(/script-src [^;]+; style-src [^;]+/, "script-src 'self'; style-src 'self'"), SECURITY["content-security-policy"], path);
  }
  assert.equal((await onTeam("/")).text, (await onTeam("/index.html")).text);
  assert.equal((await onTeam("/?x=1")).status, 200);
});

test("team page: every inline script and style body is covered by a hash in that page's CSP", async () => {
  const r = await onTeam("/");
  const csp = r.headers["content-security-policy"];
  const scripts = inlineBodies(r.text, "script"), styles = inlineBodies(r.text, "style");
  assert.ok(scripts.length >= 6 && styles.length === 1, `${scripts.length} scripts, ${styles.length} styles`);
  assert.ok(!/<script[^>]*\ssrc=|<link[^>]*rel="stylesheet"/i.test(r.text));
  for (const body of scripts) assert.ok(directive(csp, "script-src").includes(hashOf(body)), `script ${body.slice(0, 40)}`);
  for (const body of styles) assert.ok(directive(csp, "style-src").includes(hashOf(body)), "style");
  assert.equal(directive(csp, "script-src").split(" ").length - 1, new Set(scripts.map(hashOf)).size);
});

test("team page boots as role team with no Findings; the admin page boots as role admin", async () => {
  const t = await onTeam("/");
  assert.match(t.text, /<title>engram · Team<\/title>/);
  assert.equal(bootOf(t.text).role, "team");
  assert.equal(bootOf(t.text).findings, false);
  const a = await request(adminPort, "/", { headers: { "x-engram-token": token } });
  assert.equal(a.status, 200);
  assert.equal(bootOf(a.text).role, "admin");
  assert.doesNotMatch(a.text, /<title>engram · Team<\/title>/);
  assert.equal(a.headers["content-security-policy"], undefined);
  assert.equal(a.headers["cache-control"], "no-store");
  assert.equal(a.headers["content-type"], "text/html; charset=utf-8");
});

test("team page carries no token", async () => {
  const r = await onTeam("/");
  assert.ok(!r.text.includes(token));
  assert.ok(!JSON.stringify(r.headers).includes(token));
});

test("route map: every key is dispatched by route() for admin", async () => {
  for (const key of Object.keys(ROUTE_MAP)) {
    const { method, path } = concrete(key);
    assert.equal(routeKey(method, path), key);
    const r = await onAdmin(path, { method, body: ["POST", "PUT"].includes(method) ? "{}" : undefined });
    assert.ok(!/^no route for/.test(JSON.parse(r.text || "{}").error || ""), key);
  }
});

test("route map: every segment literal route() tests against appears in a map key at that position", () => {
  const src = readFileSync(join(LIB, "server.mjs"), "utf8");
  const dispatch = ["async function chainRoute", "async function herdRoute", "async function route"].map((head) => {
    const from = src.indexOf(head);
    return src.slice(from, src.indexOf("\n}\n", from));
  }).join("\n");
  const literals = new Map();
  const add = (i, w) => { if (!literals.has(`${i}:${w}`)) literals.set(`${i}:${w}`, [i, w]); };
  for (const m of dispatch.matchAll(/seg\[(\d)\]\s*[=!]==\s*"([a-z]+)"/g)) add(Number(m[1]), m[2]);
  for (const m of dispatch.matchAll(/\[((?:"[a-z]+",?\s*)+)\]\.includes\(seg\[(\d)\]\)/g)) for (const w of m[1].match(/[a-z]+/g)) add(Number(m[2]), w);
  assert.ok(literals.size >= 20, `expected to find the dispatch literals, found ${literals.size}`);
  const inMap = new Set();
  for (const key of Object.keys(ROUTE_MAP)) key.split(" ")[1].split("/").filter(Boolean).forEach((s, i) => inMap.add(`${i}:${s}`));
  for (const [id, [i, w]] of literals) assert.ok(inMap.has(id), `route() dispatches seg[${i}] "${w}" but no ROUTE_MAP row has it`);
});

test("refuseBind lives in server.mjs and refuses wildcard and empty binds", () => {
  for (const b of ["0.0.0.0", "::", "0:0:0:0:0:0:0:0", "*"]) assert.match(refuseBind(b), new RegExp(`refusing to bind ${b.replace(/[.*]/g, "\\$&")}`), b);
  for (const b of ["", "  ", null, undefined]) assert.equal(refuseBind(b), "no bind address");
  assert.equal(refuseBind("127.0.0.1"), null);
  assert.equal(refuseBind("10.1.2.3"), null);
  assert.equal(listenerRefuseBind, refuseBind);
});

test("serve() refuses a wildcard team bind", () => {
  for (const b of ["0.0.0.0", "::", "*", ""]) {
    assert.throws(() => serve({ cwd: base, port: 0, team: { bind: b, port: 0, hosts: [] } }), /refusing to bind|no bind address/, b);
  }
});

test("a team listener forces alwaysOn and its requests never touch the idle clock", async () => {
  const before = admin.lastSeen();
  await new Promise((r) => setTimeout(r, 25));
  await onTeam("/api/ping");
  await onTeam("/api/state");
  assert.equal(admin.lastSeen(), before);
  await onAdmin("/api/ping");
  assert.ok(admin.lastSeen() > before);
  const info = await new Promise((ok) => {
    const s = serve({ cwd: base, port: 0, alwaysOn: false, team: { bind: "127.0.0.1", port: 0 }, onListen: (i) => ok({ ...i, s }) });
  });
  try { assert.equal(info.idleMs, null); } finally { info.s.closeAllConnections(); info.s.close(); }
});

test("serve() without team opens exactly one listener and keeps today's payload and idle timer", async () => {
  const info = await new Promise((ok) => {
    const s = serve({ cwd: base, port: 0, onListen: (i) => ok({ ...i, s }) });
  });
  try {
    assert.equal(info.s.team, undefined);
    assert.deepEqual(Object.keys(info).filter((k) => k !== "s").sort(), ["idleMs", "port", "token"]);
    assert.equal(typeof info.idleMs, "number");
    const bare = await request(info.port, "/api/ping");
    assert.equal(bare.status, 403);
    assert.equal(bare.headers["content-security-policy"], undefined);
    const ok = await request(info.port, "/api/ping", { headers: { "x-engram-token": info.token } });
    assert.equal(ok.status, 200);
  } finally { info.s.closeAllConnections(); info.s.close(); }
});

test("onListen reports the team listener without changing the admin payload keys", async () => {
  const info = await new Promise((ok) => {
    const s = serve({ cwd: base, port: 0, team: { bind: "127.0.0.1", port: 0 }, onListen: (i) => ok({ ...i, s }) });
  });
  try {
    assert.deepEqual(Object.keys(info).filter((k) => k !== "s").sort(), ["idleMs", "port", "team", "token"]);
    assert.deepEqual(Object.keys(info.team).sort(), ["bind", "port"]);
    assert.equal(info.team.bind, "127.0.0.1");
    assert.equal((await request(info.team.port, "/api/ping")).status, 200);
  } finally { info.s.closeAllConnections(); info.s.close(); }
});

const cliEnv = (e) => ({ ...process.env, HOME: e.base, CLAUDE_CONFIG_DIR: e.cfg, ENGRAM_DASHBOARD_ON: "" });
const writeTeamConfig = (e, team) => {
  mkdirSync(join(e.proj, ".engram"), { recursive: true });
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ dashboard: { team } }));
};

test("the dashboard defaults ship the team block disabled", () => {
  assert.deepEqual(DASHBOARD_DEFAULTS.team, {
    enabled: false, bind: null, port: 4748, hosts: [],
  });
});

test("engram dashboard exits with the error when the configured team bind is refused", () => {
  for (const bind of ["0.0.0.0", "::", "*", null]) {
    const e = env();
    writeTeamConfig(e, { enabled: true, bind, port: 0 });
    const r = spawnSync(BIN, ["dashboard", "--no-open", "--port", "0"], { cwd: e.proj, env: cliEnv(e), encoding: "utf8", timeout: 15000 });
    assert.equal(r.status, 1, String(bind));
    assert.match(r.stderr, /team listener: (refusing to bind|no bind address)/, String(bind));
    rmSync(e.base, { recursive: true, force: true });
  }
});

test("engram dashboard opens the team listener only when dashboard.team.enabled is true", async () => {
  for (const enabled of [false, true]) {
    const e = env();
    writeTeamConfig(e, { enabled, bind: "127.0.0.1", port: 0 });
    const child = spawn(BIN, ["dashboard", "--no-open", "--port", "0"], { cwd: e.proj, env: cliEnv(e) });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(`no URL: ${out}`)), 15000);
      const poll = setInterval(() => { if (/(always on|exits \d+s)/.test(out)) { clearTimeout(t); clearInterval(poll); res(); } }, 50);
    });
    try {
      assert.equal(/team listener/.test(out), enabled, out);
      if (enabled) assert.match(out, /always on/);
    } finally { child.kill("SIGKILL"); rmSync(e.base, { recursive: true, force: true }); }
  }
});

const QUESTION = "Which fingerprint should QA use?";
const teamLog = () => join(base, "cfg", "engram", "team-actions.log");
const logLines = () => (existsSync(teamLog()) ? readFileSync(teamLog(), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const post = (call, path, body) => call(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const blockedRun = (run) => { writeRun(join(base, "cfg"), SEED_SLUG, run, { cwd: base, blocked: QUESTION }); return { path: `/api/chain/run/${SEED_SLUG}/${run}`, dir: join(base, "cfg", "chain", SEED_SLUG, run) }; };

async function withNoDriver(fn) {
  const bin = join(base, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "caffeinate"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try { return await fn(); } finally { process.env.PATH = path; }
}

test("question hash: team and admin run details carry the hash of the raw question, null when not blocked", async () => {
  const expected = createHash("sha256").update(QUESTION).digest("hex").slice(0, 12);
  assert.equal(questionHash(QUESTION), expected);
  for (const call of [onTeam, onAdmin]) {
    assert.equal(JSON.parse((await call(`/api/chain/run/${SEED_SLUG}/${SEED_BLOCKED}`)).text).questionHash, expected);
    assert.equal(JSON.parse((await call(SEED_DETAIL)).text).questionHash, null);
  }
  const card = JSON.parse((await onTeam("/api/work")).text).cards[0];
  assert.equal(card.runs[0].questionHash, expected);
});

test("answer: a stale or missing hash and a bad text length are refused on both roles and write nothing", async () => {
  for (const [role, call] of [["team", onTeam], ["admin", onAdmin]]) {
    const { path, dir } = blockedRun(`20261106-10000${role === "team" ? 1 : 2}`);
    const torch = readFileSync(join(dir, "gen-1.torch.md"), "utf8");
    const stale = await post(call, `${path}/answer`, { text: "use fp-2", questionHash: questionHash("some other question"), who: "Pat" });
    assert.equal(stale.status, 409, role);
    assert.deepEqual(JSON.parse(stale.text), { error: "that question has moved on" });
    assert.equal((await post(call, `${path}/answer`, { text: "use fp-2" })).status, 400, role);
    assert.equal((await post(call, `${path}/answer`, { text: "", questionHash: questionHash(QUESTION) })).status, 400, role);
    assert.equal((await post(call, `${path}/answer`, { text: "x".repeat(2001), questionHash: questionHash(QUESTION) })).status, 400, role);
    assert.equal(readFileSync(join(dir, "gen-1.torch.md"), "utf8"), torch, role);
    assert.ok(!existsSync(join(dir, "ANSWER")), role);
  }
  assert.equal(logLines().length, 0);
});

test("answer: the right hash answers, team writes one log line, and a second answer on the same question is 409", async () => {
  await withNoDriver(async () => {
    const { path, dir } = blockedRun("20261106-100003");
    const r = await post(onTeam, `${path}/answer`, { text: "  use fp-2  ", questionHash: questionHash(QUESTION), who: "Pat Example" });
    assert.equal(r.status, 200, r.text);
    assert.match(readFileSync(join(dir, "gen-1.torch.md"), "utf8"), /^Answer: use fp-2$/m);
    const [line] = logLines();
    assert.deepEqual(Object.keys(line), ["at", "who", "from", "action", "run", "text"]);
    assert.equal(line.who, "Pat Example");
    assert.equal(line.action, "answer");
    assert.equal(line.run, `${SEED_SLUG}/20261106-100003`);
    assert.equal(line.text, "use fp-2");
    assert.match(line.from, /127\.0\.0\.1/);
    assert.ok(Number.isFinite(Date.parse(line.at)));
    const again = await post(onTeam, `${path}/answer`, { text: "use fp-3", questionHash: questionHash(QUESTION) });
    assert.equal(again.status, 409);
    assert.equal(logLines().length, 1);
    const admin = await blockedRun("20261106-100004");
    const a = await post(onAdmin, `${admin.path}/answer`, { text: "admin answer", questionHash: questionHash(QUESTION) });
    assert.equal(a.status, 200, a.text);
    assert.equal(logLines().length, 1);
  });
});

test("team activity: admin /api/work carries the log tail newest first, the team body never does", async () => {
  const lines = logLines();
  assert.ok(lines.length >= 1);
  const adminWork = JSON.parse((await onAdmin("/api/work")).text);
  assert.deepEqual(adminWork.teamActions.map((l) => l.at), lines.map((l) => l.at).reverse());
  const teamText = (await onTeam("/api/work")).text;
  assert.ok(!("teamActions" in JSON.parse(teamText)));
  assert.ok(!teamText.includes("Pat Example") && !teamText.includes("team-actions"));
  assert.ok(!(routeKey("GET", "/api/team-actions")));
  assert.equal((await onTeam("/api/team-actions")).status, 404);
});

test("work action: team runs only actions declared team: true, everything else is 404, admin runs any", async () => {
  const out = join(base, "action.out");
  const before = logLines().length;
  const safe = await post(onTeam, "/api/work/action", { source: "fixture", action: "safe", arg: "abc", who: "Sam" });
  assert.equal(safe.status, 200, safe.text);
  assert.deepEqual(readFileSync(out, "utf8").trim().split("\n"), [JSON.stringify(["safe", "abc"])]);
  const line = logLines().at(-1);
  assert.deepEqual([line.who, line.action, line.run, line.text], ["Sam", "work", "fixture/safe", "abc"]);
  assert.equal(logLines().length, before + 1);
  for (const action of ["plain", "loose", "nope", "constructor"]) {
    const r = await post(onTeam, "/api/work/action", { source: "fixture", action, arg: "abc" });
    assert.equal(r.status, 404, action);
    assert.deepEqual(JSON.parse(r.text), { ok: false, error: "not found" });
  }
  assert.equal((await post(onTeam, "/api/work/action", { source: "ghost", action: "safe", arg: "abc" })).status, 404);
  assert.equal((await post(onTeam, "/api/work/action", { source: "fixture", action: "safe", arg: "ABC" })).status, 400);
  assert.equal(readFileSync(out, "utf8").trim().split("\n").length, 1);
  assert.equal(logLines().length, before + 1);
  const admin = await post(onAdmin, "/api/work/action", { source: "fixture", action: "plain", arg: "abc" });
  assert.equal(admin.status, 200, admin.text);
  assert.equal(logLines().length, before + 1);
});

test("work board: team sees only team-safe actions with name, label and arg pattern; admin providers list them too", async () => {
  const board = JSON.parse((await onTeam("/api/work")).text);
  assert.deepEqual(board.actions, [{ source: "fixture", action: "safe", label: "Safe go", arg: "^[a-z]+$" }]);
  const admin = JSON.parse((await onAdmin("/api/work")).text).providers.find((p) => p.name === "fixture");
  assert.deepEqual(admin.actions, ["safe", "plain", "loose"]);
  assert.deepEqual(admin.teamActions, [{ action: "safe", label: "Safe go", arg: "^[a-z]+$" }]);
});
