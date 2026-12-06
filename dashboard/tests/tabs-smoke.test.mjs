// Every dashboard tab, driven through its real controls in headless Chrome: no uncaught errors, no stray window globals, and every /api call the page makes is a known route. Skips when no Chrome is installed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { serve } from "../lib/server.mjs";
import { ROUTE_MAP, routeKey } from "../lib/route-map.mjs";
import { skip, bootChrome, openPage } from "./chrome-helpers.mjs";
import { projectKey } from "../../chain/lib/project-key.mjs";

const RUN = "20261012-100000";
const HEALTH_GROUP = "Smoke group";
const ADMIN_CARD = "card:Cards:PROJ-1";
const TEAM_CARD = "card:team:PROJ-1";
const GLOBAL_PREFIXES = ["Engram", "__ENGRAM__"];

export const KNOWN_UNMAPPED = Object.freeze({});

const SPY = `(() => {
  const log = { requests: [], errors: [] };
  Object.defineProperty(window, "__tabsSmoke", { value: log });
  const realFetch = window.fetch;
  window.fetch = function (input, init) {
    const isRequest = input instanceof Request;
    const url = new URL(isRequest ? input.url : String(input), location.href);
    const entry = { method: String((init && init.method) || (isRequest ? input.method : "GET")).toUpperCase(), path: url.pathname, status: null };
    log.requests.push(entry);
    const answer = realFetch.apply(this, arguments);
    answer.then((r) => { entry.status = r.status; }, () => { entry.status = 0; });
    return answer;
  };
  window.addEventListener("error", (e) => log.errors.push(e.message + " @" + e.filename + ":" + e.lineno));
  window.addEventListener("unhandledrejection", (e) => log.errors.push("unhandled rejection: " + String(e.reason)));
})();`;

const ROW = {
  reviewed: 1, reviews: 1, meanRounds: 1, findings: 2, perMr: 2,
  severity: { "❌": 1, "⚠️": 1, "💡": 0 },
  outcome: { "fixed-verified": 1, tracked: 0, declined: 0, withdrawn: 0, downgraded: 0, rejected: 0, "reason needed": 0, "resolved-no-disposition": 0, open: 1 },
  humanReplies: 0, slashCommands: 0,
};
const DRILL = {
  mrs: [{ mr: "svc!12", url: "https://gitlab.example/svc/-/merge_requests/12" }],
  threads: [{ severity: "❌", title: "Null deref", url: "https://gitlab.example/t/1", mr: "svc!12", mrUrl: "https://gitlab.example/svc/-/merge_requests/12", at: "2026-11-10T10:00:00Z", outcome: "fixed-verified" }],
};
const FINDINGS = {
  total: { ...ROW, rounds: { 1: 1 }, preExisting: 0 },
  weeks: [{ week: "2026-11-09", ...ROW }],
  days: [{ day: "2026-11-10", ...ROW, cards: [{ card: "PROJ-1", cardUrl: "https://jira.example/browse/PROJ-1", ...ROW, ...DRILL }] }],
};

const HERD_SESSIONS = {
  light: "green", count: 3,
  sessions: [
    { group: "running", kind: "claude", label: "engram", cwd: "/work/engram", repoRoot: "/work/engram", branch: "main", lastActivityMs: null, startedAtMs: null, sessionId: "s-live", waveBlockId: null, chainRun: null, pid: 4242, ghost: false, canReceiveMessages: true },
    { group: "idle", kind: "claude", label: "scratch", cwd: "/work/scratch", repoRoot: null, branch: null, lastActivityMs: null, startedAtMs: null, sessionId: "s-ghost", waveBlockId: null, chainRun: null, pid: 4343, ghost: true, canReceiveMessages: true },
    { group: "complete", kind: "claude", label: "done", cwd: "/work/done", repoRoot: null, branch: null, lastActivityMs: null, startedAtMs: null, sessionId: "s-done", waveBlockId: null, chainRun: null, pid: 4444, ghost: false, canReceiveMessages: false },
  ],
};
const HERD_PENDING = { requests: [{ requestId: "3F2504E0-4F89-41D3-9A0C-0305E82C3301", sessionId: "s-live", toolName: "Bash", toolInputJSON: "{\"command\":\"ls\"}", createdAt: 1763500000.5 }] };

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "engram-smoke-"));
  const cfg = join(base, "cfg"), proj = join(base, "proj");
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(proj, ".engram"), { recursive: true });
  writeFileSync(join(cfg, "engram", "sam.md"), "---\nname: sam\ntype: identity\nscope: global\nlast_verified: 2026-08-01\nttl: live\ntokens: 6\n---\nSam.\n");
  writeFileSync(join(proj, ".engram", "keep-one.md"), "---\nname: keep-one\ntype: ref\nscope: project\nlast_verified: 2026-08-01\nttl: 90d\ntokens: 12\n---\nkeep one summary\n\ndetail\n");
  const slug = projectKey(proj);
  mkdirSync(join(cfg, "torch", "saved", slug), { recursive: true });
  writeFileSync(join(cfg, "torch", "saved", slug, "wip.md"), `---\ntitle: work in progress\nname: wip\nscope: project\nlast_verified: 2026-08-01\nttl: 30d\nproject: ${proj}\n---\ntorch body\n`);
  writeFileSync(join(proj, ".engram", "PENDING"), JSON.stringify({
    proposed_at: "2026-08-10T00:00:00Z", name: "proposed-thing", type: "pref", scope: "project",
    last_verified: "2026-08-10", ttl: "live", tokens: 5, priority: 0, hard: false, overridable: true, body: "a proposed preference",
  }) + "\n");

  const runDir = join(cfg, "chain", slug, RUN);
  mkdirSync(join(runDir, "tools"), { recursive: true });
  writeFileSync(join(runDir, "run.json"), JSON.stringify({ goal: `Done when: ${RUN} holds`, check: null, cwd: proj, started: "2026-10-12T10:00:00Z", budgets: { gen_wall_clock_hours: 3 } }));
  writeFileSync(join(runDir, "gen-0.torch.md"), "# opener\n\n## Next   step one\n");
  writeFileSync(join(runDir, "gen-1.jsonl"), JSON.stringify({ type: "system", subtype: "init", session_id: "cccccccc-3333-4333-8333-cccccccccccc", model: "claude-test" }) + "\n");
  writeFileSync(join(runDir, "driver.log"), "2026-10-12T10:00:00Z generation 1 attempt 1: launching from gen-0.torch.md, cut 1000\n");

  const workProvider = join(base, "work.mjs");
  writeFileSync(workProvider, `process.stdout.write(${JSON.stringify(JSON.stringify({
    title: "Cards",
    items: [
      { key: "PROJ-1", title: "Has runs", status: "In Progress", children: [{ key: "app!1", runs: [{ label: "a", status: "done", run_dir: runDir }] }] },
      { key: "PROJ-2", title: "Has none", status: "In Progress" },
    ],
  }))});\n`);
  const findingsProvider = join(base, "findings.mjs");
  writeFileSync(findingsProvider, `process.stdout.write(${JSON.stringify(JSON.stringify(FINDINGS))});\n`);
  const healthProvider = join(base, "health.mjs");
  writeFileSync(healthProvider, `process.stdout.write(${JSON.stringify(JSON.stringify({ checks: [{ group: HEALTH_GROUP, label: "Fixture check", value: "fine", level: "ok" }] }))});\n`);
  writeFileSync(join(cfg, "engram", "config.json"), JSON.stringify({ dashboard: {
    work: [{ name: "Cards", command: [process.execPath, workProvider] }],
    findings: [{ name: "jw", command: [process.execPath, findingsProvider] }],
    health: [{ name: "Smoke", command: [process.execPath, healthProvider] }],
  } }));

  const herdBin = join(base, "monitor-dump");
  writeFileSync(join(base, "sessions.json"), JSON.stringify(HERD_SESSIONS));
  writeFileSync(join(base, "pending.json"), JSON.stringify(HERD_PENDING));
  writeFileSync(herdBin, `#!/bin/sh\nif [ "$1" = pending ]; then cat "${join(base, "pending.json")}"; else cat "${join(base, "sessions.json")}"; fi\n`, { mode: 0o755 });
  return { base, cfg, proj, herdBin };
}

let e, server, chrome, profile, savedEnv, ports, token;
export const recordedCalls = { admin: new Set(), team: new Set() };

before(async () => {
  if (skip) return;
  e = fixture();
  savedEnv = { cfg: process.env.CLAUDE_CONFIG_DIR, dump: process.env.ENGRAM_MONITOR_DUMP_BIN };
  process.env.CLAUDE_CONFIG_DIR = e.cfg;
  process.env.ENGRAM_MONITOR_DUMP_BIN = e.herdBin;
  const info = await new Promise((ok) => { server = serve({ cwd: e.proj, port: 0, team: { bind: "127.0.0.1", port: 0, hosts: [] }, onListen: ok }); });
  ports = { admin: info.port, team: info.team.port };
  token = info.token;
  profile = mkdtempSync(join(tmpdir(), "engram-chrome-"));
  chrome = await bootChrome(profile);
});

after(async () => {
  if (skip) return;
  try { await chrome?.close(); } finally {
    server?.closeAllConnections();
    server?.close();
    if (savedEnv) {
      for (const [k, v] of [["CLAUDE_CONFIG_DIR", savedEnv.cfg], ["ENGRAM_MONITOR_DUMP_BIN", savedEnv.dump]]) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
    if (profile) rmSync(profile, { recursive: true, force: true });
    if (e) rmSync(e.base, { recursive: true, force: true });
  }
});

async function openSpied(url) {
  const page = await openPage(chrome, "about:blank");
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: SPY });
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `try { localStorage.setItem("engram-team-name", "Smoke Test"); } catch (e) {}` });
  await page.cdp("Page.navigate", { url });
  return page;
}

const windowGlobals = (page) => page.js(`Object.getOwnPropertyNames(window)`);

async function baselineGlobals() {
  const page = await openSpied(`http://127.0.0.1:${ports.team}/api/ping`);
  try {
    await page.until(`document.readyState === "complete"`, "the blank page");
    return new Set(await windowGlobals(page));
  } finally { await page.close(); }
}

async function finish(page, role, baseline) {
  await page.until(`window.__tabsSmoke.requests.every((r) => r.status !== null)`, "every request to settle");
  const log = await page.js(`window.__tabsSmoke`);
  assert.deepEqual(log.errors, [], `${role}: uncaught errors`);
  const added = (await windowGlobals(page)).filter((name) => !baseline.has(name) && !GLOBAL_PREFIXES.some((p) => name.startsWith(p)));
  assert.deepEqual(added, [], `${role}: new window globals`);
  assert.deepEqual(log.requests.filter((r) => r.status === 0 || r.status >= 500), [], `${role}: failed requests`);
  const apiCalls = log.requests.filter((r) => r.path.startsWith("/api/")).map((r) => `${r.method} ${r.path}`);
  apiCalls.forEach((call) => recordedCalls[role].add(call));
  const unmapped = [...new Set(apiCalls)].filter((call) => routeKey(...call.split(" ")) === null);
  assert.deepEqual(unmapped.filter((call) => !(call in KNOWN_UNMAPPED)), [], `${role}: calls with no ROUTE_MAP key`);
  return log;
}

const switchTab = async (page, tab) => {
  await page.click(`[data-tab="${tab}"]`);
  await page.until(`new URLSearchParams(location.hash.slice(1)).get("tab") === ${JSON.stringify(tab)}`, `the ${tab} tab`);
};

test("admin: every tab opens and its controls work without errors or new globals", { skip }, async () => {
  const baseline = await baselineGlobals();
  const page = await openSpied(`http://127.0.0.1:${ports.admin}/#t=${token}`);
  try {
    await page.until(`!!document.querySelector('[data-item="${ADMIN_CARD}"]')`, "the Work board");
    assert.deepEqual(await page.js(`[...document.querySelectorAll("[data-tab]")].map((b) => b.dataset.tab)`), ["work", "sessions", "findings"]);

    await page.click(`[data-item="${ADMIN_CARD}"]`);
    await page.until(`!!document.querySelector("#work.open") && !document.querySelector("#wf").inert`, "the work drawer");
    await page.js(`document.querySelector('[data-dr="close"]').click()`);
    await page.until(`!document.querySelector("#work.open")`, "the drawer to close");

    await switchTab(page, "sessions");
    await page.until(`document.querySelectorAll(".hd-row").length >= 2 && !!document.querySelector("[data-hdreq]")`, "the session rows and the permission request");
    await page.click("[data-hdghost]");
    await page.until(`document.querySelector("[data-hdghost]").getAttribute("aria-expanded") === "true"`, "the ghost row to open");
    await page.click("[data-hdghost]");
    await page.until(`document.querySelector("[data-hdghost]").getAttribute("aria-expanded") === "false"`, "the ghost row to close");
    await page.click("[data-hdcomplete]");
    await page.until(`document.querySelector("[data-hdcomplete]").getAttribute("aria-expanded") === "true"`, "the complete group to open");

    await page.click("[data-health]");
    await page.until(`!document.querySelector("#health-pop").hidden && !!document.querySelector("#health-pop .hp-verdict")`, "the host-health popover");
    const healthGroup = `[data-hgroup=${JSON.stringify(HEALTH_GROUP)}]`;
    await page.until(`!!document.querySelector('${healthGroup}')`, "the fixture health group");
    await page.click(healthGroup);
    await page.until(`document.querySelector('${healthGroup}').getAttribute("aria-expanded") === "true"`, "the health group to open");
    await page.click("[data-health]");
    await page.until(`document.querySelector("#health-pop").hidden`, "the popover to close");

    await switchTab(page, "findings");
    await page.until(`!!document.querySelector(".fd-tbl")`, "the findings table");
    await page.click("[data-fday]");
    await page.until(`!!document.querySelector("[data-fcard]")`, "the day's cards");
    await page.click("[data-fcard]");
    await page.until(`!!document.querySelector(".fd-drill")`, "the card's findings");
    await page.click("[data-fcard]");
    await page.until(`!document.querySelector(".fd-drill")`, "the card to close");
    await page.click("[data-fday]");
    await page.until(`!document.querySelector("[data-fcard]")`, "the day to close");

    await switchTab(page, "work");
    await page.until(`!!document.querySelector('[data-item="${ADMIN_CARD}"]')`, "the Work board again");

    const log = await finish(page, "admin", baseline);
    const seen = new Set(log.requests.map((r) => `${r.method} ${r.path}`));
    for (const need of ["GET /api/state", "GET /api/work", "GET /api/health", "GET /api/findings", "GET /api/herd/sessions", "GET /api/herd/pending"]) assert.ok(seen.has(need), `admin never called ${need}`);
  } finally { await page.close(); }
});

test("team: the Work tab opens a card drawer without errors or new globals", { skip }, async () => {
  const baseline = await baselineGlobals();
  const page = await openSpied(`http://127.0.0.1:${ports.team}/`);
  try {
    await page.until(`!!document.querySelector('[data-item="${TEAM_CARD}"]')`, "the team Work board");
    assert.deepEqual(await page.js(`[...document.querySelectorAll("[data-tab]")].map((b) => b.dataset.tab)`), ["work"]);
    await page.click(`[data-item="${TEAM_CARD}"]`);
    await page.until(`!!document.querySelector("#work.open") && !document.querySelector("#wf").inert`, "the work drawer");
    await page.js(`document.querySelector('[data-dr="close"]').click()`);
    await page.until(`!document.querySelector("#work.open")`, "the drawer to close");
    const log = await finish(page, "team", baseline);
    assert.ok(log.requests.some((r) => r.method === "GET" && r.path === "/api/work"), "team never called GET /api/work");
  } finally { await page.close(); }
});

test("KNOWN_UNMAPPED lists only calls ROUTE_MAP really lacks", () => {
  for (const key of Object.keys(KNOWN_UNMAPPED)) assert.ok(!(key in ROUTE_MAP), `${key} is mapped now; drop it from KNOWN_UNMAPPED`);
});
