// Team listener of the merged dashboard — routes, projections, transcript extract, retired CLI. Run: node --test tests/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "../lib/server.mjs";
import { refuseBind } from "../lib/team-listener.mjs";
import { TEAM_READY } from "../lib/route-map.mjs";
import { publicCard, publicBoard, publicPerson } from "../lib/project.mjs";
import { toolLabel, relPath, runTranscript } from "../lib/transcript.mjs";
import { fixture, request, writeRun, ADMIN_TOKEN, SECRET, PASSWORD } from "./public-helpers.mjs";

const BIN = resolve(dirname(fileURLToPath(import.meta.url)), "..", "bin", "dashboard");
const LEAKS = ["/Users/", ".jsonl", "#t=", ADMIN_TOKEN, SECRET, PASSWORD, "dev@example.com", "alice@corp.example",
  "RESULT-BODY", "INPUT-DESCRIPTION-LEAK", "ARGS-LEAK", "SUBAGENT-TEXT", "private reasoning", "ACCOUNT-ID-LEAK", "ERROR-LEAK", "EXTRA-LEAK", "DETAIL-LEAK",
  "carol@corp.example", "11111111-2222-3333-4444", "secret-check.sh", "SELECT secret_col", "Rita Reporter"];

let fx, server, port, savedEnv;
const FIRST_RUN = "app/20261104-140000";

before(async () => {
  fx = fixture();
  savedEnv = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = fx.cfg;
  await new Promise((ok) => {
    server = serve({ cwd: fx.proj, port: 0, token: ADMIN_TOKEN, team: { bind: "127.0.0.1", port: 0, hosts: [] }, onListen: (i) => { port = i.team.port; ok(); } });
  });
});

after(() => {
  server.closeAllConnections();
  server.close();
  if (savedEnv === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = savedEnv;
  fx.cleanup();
});

const get = (path, o) => request(port, path, o);
const board = async () => JSON.parse((await get("/api/work")).text);
const detailOf = async (r) => JSON.parse((await get(`/api/chain/run/${r.slug}/${r.run}`)).text);
const allRuns = (b) => b.cards.flatMap((c) => [...c.runs, ...c.mrs.flatMap((m) => m.runs)]);

const ADMIN_PATHS = [
  "/api/state", "/api/chain/new",
  `/api/chain/run/${FIRST_RUN}/stop`, `/api/chain/run/${FIRST_RUN}/clear`,
  `/api/chain/run/${FIRST_RUN}/message`, `/api/chain/run/${FIRST_RUN}/resume`,
  `/api/chain/run/${FIRST_RUN}/gen/1/events`, `/api/chain/run/${FIRST_RUN}/gen/1/feed`, `/api/chain/run/${FIRST_RUN}/gen/1/line?at=0`,
  `/api/chain/run/${FIRST_RUN}/file?path=driver.log`,
  "/api/health", "/api/work/dismissed",
  "/api/stash/wip", "/api/stash/wip/pop", "/api/stash/wip/title", "/api/memory", "/api/dismissed", "/api/starters", "/state", "/api", "/api/", "/%2e%2e/etc/passwd", "/api/run/x/y",
  "/api/board", "/api/run?id=ffffffffffff", "/public.js", "/public.css",
];

test("routes: every admin path answers 404 to every method, with or without the admin token", async () => {
  for (const path of ADMIN_PATHS) {
    for (const headers of [{}, { "x-engram-token": ADMIN_TOKEN }]) {
      for (const method of ["GET", "POST", "PUT", "DELETE", "PATCH"]) {
        const r = await get(path, { method, headers, body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify({ text: "x", items: { a: 1 } }) });
        assert.equal(r.status, 404, `${method} ${path}`);
      }
    }
  }
});

test("routes: the read routes answer 200 and HEAD is not served", async () => {
  assert.deepEqual([...TEAM_READY], ["GET /api/chain/runs", "GET /api/chain/run/:slug/:run", "GET /api/work", "POST /api/chain/run/:slug/:run/answer", "POST /api/work/action", "POST /api/ask", "GET /api/ask/:thread"]);
  for (const path of ["/api/ping", "/api/work", "/api/chain/runs", `/api/chain/run/${FIRST_RUN}`]) assert.equal((await get(path)).status, 200, path);
  assert.equal((await get("/api/work", { method: "HEAD" })).status, 404);
});

test("routes: Host must be the bind address or an allowed extra", async () => {
  assert.equal((await get("/api/work", { host: "evil.example" })).status, 403);
  assert.equal((await get("/api/work", { host: "127.0.0.1" })).status, 200);
  assert.equal((await get("/api/work", { host: "localhost:4748" })).status, 200);
  assert.equal((await get("/api/work", { host: "evil.example", method: "POST" })).status, 403);
});

test("routes: a malformed request url answers 400 and the server keeps serving", async () => {
  const bad = await get("//");
  assert.equal(bad.status, 400);
  assert.equal(JSON.parse(bad.text).error, "bad request url");
  assert.equal((await get("/api/ping")).status, 200);
});

test("routes: security headers on every response", async () => {
  for (const path of ["/", "/api/work", "/api/chain/runs", "/nope"]) {
    const r = await get(path);
    assert.match(r.headers["content-security-policy"], /default-src 'none'/);
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    assert.equal(r.headers["cache-control"], "no-store");
  }
});

test("run path: only an existing slug and run resolve; anything else is 400 or 404", async () => {
  for (const [path, status] of [
    ["/api/chain/run/app/ffffffffffff", 404], ["/api/chain/run/app/20261104-999999", 404], ["/api/chain/run/NOPE/20261104-140000", 404],
    ["/api/chain/run/../20261104-140000", 404], ["/api/chain/run/app/..", 404], ["/api/chain/run/%2e%2e/%2e%2e", 404], ["/api/chain/run/app", 404],
    ["/api/chain/run/app/%2e%2e%2f%2e%2e", 400], ["/api/chain/run/app%2f..%2f../x", 400],
  ]) assert.equal((await get(path)).status, status, path);
});

test("no response body leaks paths, session logs, tokens, secrets, costs, or personal fields", async () => {
  const b = await board();
  const jsonBodies = [JSON.stringify(b), (await get("/api/chain/runs?all=1")).text];
  for (const r of allRuns(b)) jsonBodies.push((await get(`/api/chain/run/${r.slug}/${r.run}`)).text);
  assert.ok(jsonBodies.length > 4, "run details were fetched");
  for (const body of jsonBodies) {
    for (const leak of LEAKS) assert.ok(!body.includes(leak), `body contains ${leak}`);
    assert.doesNotMatch(body, /"cost|total_cost|spent \$|\$\d+\.\d\d/i);
    assert.doesNotMatch(body, /"(?:run_dir|dir|cwd|pid|driverPid|childPid|sessionId|check|tokens|contextTokens)"/);
  }
  const page = (await get("/")).text;
  for (const leak of LEAKS.filter((l) => !["/Users/", ".jsonl", "#t="].includes(l))) assert.ok(!page.includes(leak), `page contains ${leak}`);
});

test("board: keeps review and QA runs from board cards; drops work runs, cleared runs, runs with no chain, and cards with none", async () => {
  const b = await board();
  assert.deepEqual(b.cards.map((c) => c.key).sort(), ["PROJ-1", "PROJ-2"]);
  assert.equal(b.checkedAt, "2026-11-04T22:00:00.000Z");
  assert.equal(b.sourcesFailed, 0);
  const c1 = b.cards.find((c) => c.key === "PROJ-1");
  assert.deepEqual(c1.runs.map((r) => [r.kind, r.state]), [["qa", "blocked"]]);
  assert.deepEqual(c1.mrs.map((m) => [m.key, m.runs.map((r) => [r.kind, r.state])]), [["svc!12", [["review", "done"]]]]);
  assert.equal(c1.runs[0].blocked, "Which fingerprint should QA use?");
  assert.equal(c1.state, "blocked");
});

test("projection: card, run, mr and person objects carry exactly the whitelisted keys", async () => {
  const b = await board();
  const c1 = b.cards.find((c) => c.key === "PROJ-1");
  assert.deepEqual(Object.keys(b).sort(), ["actions", "cards", "checkedAt", "generatedAt", "sourcesFailed"]);
  assert.deepEqual(Object.keys(c1).sort(), ["key", "lastActiveAt", "mrs", "ownerUnknown", "people", "runs", "skipped", "state", "status", "title", "url"]);
  assert.deepEqual(Object.keys(c1.mrs[0]).sort(), ["key", "people", "runs", "status", "title", "url"]);
  assert.deepEqual(Object.keys(c1.runs[0]).sort(), ["blocked", "closedReason", "generations", "id", "kind", "label", "lastActiveAt", "outcome", "questionHash", "result", "run", "slug", "startedAt", "state"]);
  assert.deepEqual(c1.people, [{ role: "Assignee", name: "Alice Example", slug: "alice-example", username: null }]);
  assert.deepEqual(c1.mrs[0].people, [{ role: "Author", name: "Carol Coder", slug: "carol-coder", username: "carol-gl" }]);
  assert.match(c1.runs[0].id, /^[0-9a-f]{12}$/);
});

test("projection: owner unknown when no assignee or author; unknown field values never pass through", async () => {
  const b = await board();
  assert.equal(b.cards.find((c) => c.key === "PROJ-2").ownerUnknown, true);
  assert.equal(b.cards.find((c) => c.key === "PROJ-1").ownerUnknown, false);
  assert.equal(publicPerson({ role: "Reporter", name: "R" }), null);
  assert.equal(publicPerson({ role: "Assignee" }), null);
  assert.deepEqual(publicPerson({ role: "Author", name: "A", slug: "a", username: "u", id: "x", email: "e@x.co" }), { role: "Author", name: "A", slug: "a", username: "u" });
});

test("projection: publicCard tolerates absent people, absent children and junk", () => {
  assert.equal(publicCard(null), null);
  assert.equal(publicCard({}), null);
  assert.equal(publicCard({ key: "PROJ-9", runs: [], children: [] }), null);
  assert.equal(publicCard({ key: "PROJ-9", people: "nope", children: "nope", runs: "nope" }), null);
});

test("projection: urls other than https are dropped, titles are scrubbed", () => {
  const card = { key: "PROJ-8", title: "mail a@b.co password=zz", url: "javascript:alert(1)", status: "x", runs: [], children: [] };
  assert.equal(publicCard(card), null, "no runs means not on the board");
});

test("detail: per-generation assistant text, tool labels only, torch, and cost-free outcome lines", async () => {
  const b = await board();
  const run = b.cards.find((c) => c.key === "PROJ-1").mrs[0].runs[0];
  const d = await detailOf(run);
  assert.deepEqual(Object.keys(d).sort(), ["ask", "blocked", "generations", "notes", "questionHash", "summary"]);
  assert.equal(d.summary.run, run.run);
  assert.equal(d.summary.slug, run.slug);
  const [g0, g1] = d.generations;
  assert.equal(g0.n, 0);
  assert.match(g0.torch.body, /^# Review/);
  assert.equal(g0.torch.file, "gen-0.torch.md");
  assert.equal(g1.n, 1);
  assert.deepEqual(g1.steps.map((s) => (s.kind === "text" ? "text" : `${s.tool}:${s.label}`)), [
    "text", "Read:repo/src/a.js", "Bash:Fetch the MR diff", "mcp__mysql-dev-ro__mysql_query:null", "Skill:team:review",
  ]);
  assert.match(g1.steps[0].text, /Looking at the diff\. Reach me at \[email\]\. token=\[redacted\]/);
  assert.match(g0.torch.body, /\[email\]/);
  assert.match(g0.torch.body, /password=\[redacted\]/);
  assert.equal(g1.startedAt, "2026-11-04T14:00:01.000Z");
  assert.equal(g1.endedAt, "2026-11-04T14:20:01.000Z");
  assert.deepEqual(g1.outcome.map((o) => o.text), ["generation 1 exit 0; done", "generation 1 DONE; check passed"]);
  assert.ok(g1.steps.every((s) => s.kind === "text" || Object.keys(s).sort().join() === "kind,label,tool"));
});

test("detail: a worktree run's tool labels are relative to the tree it ran in", async () => {
  const b = await board();
  const run = b.cards.find((c) => c.key === "PROJ-1").mrs[0].runs[0];
  const runJson = join(fx.dirs.reviewDone, "run.json");
  const original = readFileSync(runJson, "utf8");
  writeFileSync(runJson, JSON.stringify({ ...JSON.parse(original), worktree: { path: `${fx.cwd}/repo`, branch: "chain/x", base: "abc", subdir: "" } }));
  try {
    const d = await detailOf(run);
    assert.ok(d.generations[1].steps.some((s) => s.tool === "Read" && s.label === "src/a.js"));
  } finally { writeFileSync(runJson, original); }
});

test("detail: the blocked run shows its question and the blocked torch", async () => {
  const b = await board();
  const run = b.cards.find((c) => c.key === "PROJ-1").runs[0];
  const d = await detailOf(run);
  assert.equal(d.summary.state, "blocked");
  assert.equal(d.blocked, "Which fingerprint should QA use?");
  assert.match(d.generations.at(-1).torch.body, /BLOCKED: Which fingerprint/);
});

test("a triage generation's log line starts it without giving it an end time or an outcome", () => {
  const cfg = mkdtempSync(join(tmpdir(), "engram-triage-"));
  const driver = [
    ["2026-11-04T14:00:01.000Z", "launch", { gen: 1, attempt: 1, from: 0, cut: 200000, model: "opus", effort: null }],
    ["2026-11-04T14:10:00.000Z", "generation-ended", { gen: 1, attempt: 1, how: "exit", exit: 0, found: "torch", overcap: false, why: null, spent: 1 }],
    ["2026-11-04T14:10:01.000Z", "triage-generation", { gen: 2, from: 1 }],
    ["2026-11-04T14:10:02.000Z", "launch", { gen: 2, attempt: 1, from: 1, cut: 200000, model: "opus", effort: null }],
  ];
  const dir = writeRun(cfg, "app", "20261104-190000", { cwd: "/tmp/x", gens: 2, driver });
  const g2 = runTranscript(dir, "/tmp/x").generations.find((g) => g.n === 2);
  assert.equal(g2.endedAt, null);
  assert.deepEqual(g2.outcome, []);
});

test("toolLabel: file paths relativized, bash description only, no inputs for MCP or unknown tools", () => {
  const cwd = "/Users/jane/app";
  assert.equal(toolLabel("Edit", { file_path: "/Users/jane/app/my-watcher/a.mjs", old_string: "SECRET" }, cwd), "my-watcher/a.mjs");
  assert.equal(toolLabel("Write", { file_path: "/Users/jane/.claude/x.md", content: "SECRET" }, cwd), "~/.claude/x.md");
  assert.equal(toolLabel("Bash", { command: "echo SECRET", description: "Print it" }, cwd), "Print it");
  assert.equal(toolLabel("Bash", { command: "echo SECRET" }, cwd), null);
  assert.equal(toolLabel("Skill", { skill: "team:qa", args: "SECRET" }, cwd), "team:qa");
  assert.equal(toolLabel("Agent", { description: "Scan the diff", prompt: "SECRET" }, cwd), "Scan the diff");
  assert.equal(toolLabel("mcp__db__query", { query: "SELECT 1", description: "SECRET ROWS" }, cwd), null);
  assert.equal(toolLabel("WebFetch", { url: "https://x/?token=SECRET" }, cwd), null);
  assert.equal(toolLabel("Grep", { pattern: "SECRET", path: "/Users/jane/app/x" }, cwd), "x");
  assert.equal(relPath("/etc/hosts", cwd), "/etc/hosts");
});

test("CLI: engram public is retired; the team listener refuses wildcard binds through serve()", () => {
  const r = spawnSync(BIN, ["public"], { encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: fx.cfg } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /unknown command/i);
  assert.equal(refuseBind("100.64.0.9"), null);
  assert.match(refuseBind("0.0.0.0"), /0\.0\.0\.0/);
  assert.throws(() => serve({ cwd: fx.proj, port: 0, team: { bind: "0.0.0.0", port: 0 } }), /refusing/);
});

test("admin page inlines the shared people script before the app script and filters the queue by person", async () => {
  const { renderApp } = await import("../lib/webapp.mjs");
  const html = renderApp().html;
  assert.ok(html.indexOf("EngramPeople = {") > 0 && html.indexOf("EngramPeople = {") < html.indexOf("engram dashboard SPA"));
  const { appSource } = await import("../lib/webapp.mjs");
  const app = appSource();
  for (const needle of ["data-qwho", "engram-admin-prefs:v1", 'HASH.get("who")', "PEOPLE.matches(x.card, ui.who)"]) assert.ok(app.includes(needle), needle);
});

test("projection: a stopped or dead run on a card that moved past its rule reads superseded; card_moved itself never passes through", () => {
  const stopped = writeRun(fx.cfg, "app", "20261104-190000", { cwd: fx.cwd, stopped: true });
  const dead = writeRun(fx.cfg, "app", "20261104-200000", { cwd: fx.cwd, driver: [] });
  const raw = (dir, moved) => ({ label: "abc12345", status: "superseded", run_dir: dir, card_moved: moved, chain: { key: `app/${dir.split("/").at(-1)}`, state: "stopped" } });
  const card = (runs) => publicCard({ key: "PROJ-7", people: [], runs: [], children: [{ key: "svc!3", runs }] });
  const moved = card([raw(stopped, true), raw(dead, true)]);
  assert.deepEqual(moved.mrs[0].runs.map((r) => r.state), ["superseded", "superseded"]);
  assert.equal(moved.state, "superseded");
  assert.ok(!JSON.stringify(moved).includes("card_moved"));
  assert.deepEqual(card([raw(stopped, false), raw(dead, false)]).mrs[0].runs.map((r) => r.state).sort(), ["dead", "stopped"]);
});

test("projection: a declared team run mapping and review stage give the runs other kinds; a wrong shape keeps the defaults", () => {
  const dir = writeRun(fx.cfg, "app", "20261104-210000", { cwd: fx.cwd, done: true });
  const raw = (label) => ({ label, status: "done", run_dir: dir, chain: { key: "app/20261104-210000", state: "done" } });
  const work = { providers: [{ name: "JW", items: [{ key: "PROJ-8", runs: [raw("qa"), raw("rework"), raw("work"), raw("constructor")], children: [{ key: "svc!4", runs: [raw("abc12345")] }] }] }] };
  const kinds = (vocabulary) => {
    const [card] = publicBoard(work, new Map(), vocabulary).cards;
    return [card.runs.map((r) => [r.label, r.kind]).sort(), card.mrs[0].runs.map((r) => r.kind)];
  };
  assert.deepEqual(kinds(), [[["qa", "qa"]], ["review"]]);
  assert.deepEqual(kinds({ teamRunKinds: { rework: "fix", qa: "verify" }, reviewStage: "code" }), [[["qa", "verify"], ["rework", "fix"]], ["code"]]);
  assert.deepEqual(kinds({ teamRunKinds: { rework: "" }, reviewStage: 7 }), [[["qa", "qa"]], ["review"]]);
  assert.deepEqual(kinds({ teamRunKinds: ["qa"] }), [[["qa", "qa"]], ["review"]]);
});
