// Work board stepper: every row with a generation shows the connected-dot stepper under both roles; recent rows get the compact label-free form and finished runs never glow. Drives headless Chrome over CDP; skips when no Chrome is installed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { serve } from "../lib/server.mjs";
import { skip, bootChrome, openPage } from "./chrome-helpers.mjs";
import { fixture } from "./public-helpers.mjs";
import { RAW_BOARD, place } from "./board-helpers.mjs";

const TARGET = { team: { key: "app/20261104-160000", run: "20261104-160000" }, admin: { key: "PROJ-2", run: "20261104-180000" } };
let f, server, teamPort, adminPort, adminToken, chrome, profile, savedEnv;

before(async () => {
  if (skip) return;
  f = fixture();
  const since = new Date(Date.now() - 600000).toISOString();
  const places = { "PROJ-1": place("qa", "verdict", { needs: true, reason: "QA needs a human review" }, since), "PROJ-2": place("release", "ready", {}, since) };
  const out = { ...f.out, board: RAW_BOARD, items: f.out.items.map((i) => (places[i.key] ? { ...i, place: places[i.key] } : i)) };
  writeFileSync(join(f.base, "provider.mjs"), `console.log(${JSON.stringify(JSON.stringify(out))});\n`);
  const bin = join(f.base, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "caffeinate"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  savedEnv = { cfg: process.env.CLAUDE_CONFIG_DIR, dump: process.env.ENGRAM_MONITOR_DUMP_BIN, path: process.env.PATH };
  process.env.PATH = `${bin}:${savedEnv.path}`;
  process.env.CLAUDE_CONFIG_DIR = f.cfg;
  process.env.ENGRAM_MONITOR_DUMP_BIN = join(f.base, "nope");
  const info = await new Promise((ok) => { server = serve({ cwd: f.proj, port: 0, team: { bind: "127.0.0.1", port: 0, hosts: [] }, onListen: ok }); });
  teamPort = info.team.port;
  adminPort = info.port;
  adminToken = info.token;
  profile = mkdtempSync(join(tmpdir(), "engram-chrome-"));
  chrome = await bootChrome(profile);
});

after(() => {
  if (skip) return;
  chrome?.close();
  server?.closeAllConnections();
  server?.team?.closeAllConnections?.();
  server?.close();
  for (const [k, v] of [["CLAUDE_CONFIG_DIR", savedEnv.cfg], ["ENGRAM_MONITOR_DUMP_BIN", savedEnv.dump], ["PATH", savedEnv.path]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  f?.cleanup();
});

const PATCH = (fn) => `
  (() => {
    const realFetch = window.fetch, patch = ${fn};
    window.fetch = async function (url) {
      const res = await realFetch.apply(this, arguments);
      if (!/\\/api\\/chain\\/runs/.test(String(url))) return res;
      const body = await res.json();
      const iso = new Date(Date.now() - 600000).toISOString();
      for (const r of body.runs) Object.assign(r, { started: iso, active: iso, startedAt: iso, lastActiveAt: iso });
      patch(body.runs);
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    };
  })();
`;

async function open(role, patch = "() => {}") {
  const page = await openPage(chrome, "about:blank");
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: PATCH(patch) });
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `try { localStorage.setItem("engram-team-name", "Pat Example"); } catch (e) {}` });
  const url = role === "team" ? `http://127.0.0.1:${teamPort}/` : `http://127.0.0.1:${adminPort}/#t=${adminToken}&tab=work&view=stack`;
  await page.cdp("Page.navigate", { url });
  await page.until(`document.querySelectorAll(".stk-row[data-item]").length >= 2`, "the Work board");
  return page;
}

const ROWS = `(() => [...document.querySelectorAll(".stk-row[data-item]")].map((r) => {
  const ol = r.querySelector(".stk-steps");
  return { item: r.dataset.item, sec: r.closest(".stk-sec").className.split(" ").find((c) => /^stk-(now|needs|recent)$/.test(c)), prog: r.querySelectorAll(".stk-prog, .stk-bar").length,
    ol: !!ol, label: ol && ol.getAttribute("aria-label"), compact: !!ol && ol.classList.contains("stk-compact"), labels: ol ? ol.querySelectorAll(".stk-sl").length : 0,
    steps: ol ? [...ol.querySelectorAll(".stk-step")].map((s) => ({ cls: s.className, title: s.title, current: s.getAttribute("aria-current"), glow: getComputedStyle(s.querySelector(".stk-dot")).boxShadow })) : [] };
}))()`;
const row = (rows, key) => rows.find((r) => r.item.endsWith(":" + key));
const patchRuns = (body) => `(runs) => { for (const r of runs) { ${body} } }`;
const only = (run, set) => `if (r.run === "${run}") { ${set} }`;

for (const role of ["team", "admin"]) {
  const { key: KEY, run: RUN } = TARGET[role];
  test(`${role}: one-generation rows show a single dot, labelled in needs and compact in recent`, { skip }, async () => {
    const page = await open(role);
    try {
      const rows = await page.js(ROWS);
      const needs = row(rows, "PROJ-1"), recent = row(rows, KEY);
      assert.equal(needs.sec, "stk-needs");
      assert.equal(needs.label, "Phases");
      assert.equal(needs.steps.length, 1);
      assert.ok(needs.labels === 1 && !needs.compact);
      assert.match(needs.steps[0].cls, /\bdone\b/);
      assert.doesNotMatch(needs.steps[0].cls, /\bnow\b/);
      assert.equal(needs.steps[0].current, null);
      assert.equal(recent.sec, "stk-recent");
      assert.equal(recent.steps.length, 1);
      assert.ok(recent.compact && recent.labels === 0);
      assert.match(recent.steps[0].title, /^Generation 1/);
      assert.ok(rows.every((r) => r.prog === 0));
    } finally { await page.close(); }
  });

  test(`${role}: a row with no generations renders no stepper and no progress bar`, { skip }, async () => {
    const page = await open(role, patchRuns(only(RUN, `r.generations = 0; r.gens = [];`)));
    try {
      const rows = await page.js(ROWS);
      const r = row(rows, KEY);
      assert.equal(r.ol, false);
      assert.equal(r.prog, 0);
    } finally { await page.close(); }
  });

  test(`${role}: a finished or dead run ends on done or fail with no glow`, { skip }, async () => {
    const dead = await open(role, patchRuns(only(RUN, `r.state = "dead"; r.generations = 3; r.gens = ["handed-off", "handed-off", "running"];`)));
    try {
      const r = row(await dead.js(ROWS), KEY);
      assert.equal(r.steps.length, 3);
      assert.match(r.steps[2].cls, /\bfail\b/);
      assert.ok(r.steps.every((s) => !/\bnow\b/.test(s.cls) && s.current === null && s.glow === "none"), JSON.stringify(r.steps));
    } finally { await dead.close(); }

    const done = await open(role, patchRuns(only(RUN, `r.state = "done"; r.generations = 2; r.gens = ["handed-off", "done"];`)));
    try {
      const r = row(await done.js(ROWS), KEY);
      assert.equal(r.steps.length, 2);
      assert.ok(r.steps.every((s) => /\bdone\b/.test(s.cls) && !/\b(now|fail)\b/.test(s.cls) && s.glow === "none"), JSON.stringify(r.steps));
    } finally { await done.close(); }
  });

  test(`${role}: a live run keeps the labelled stepper in Now with one current step`, { skip }, async () => {
    const page = await open(role, patchRuns(only(RUN, `r.state = "live"; r.generations = 3; r.gens = ["handed-off", "handed-off", "running"];`)));
    try {
      await page.until(`!!document.querySelector(".stk-now .stk-row .stk-steps")`, "a Now stepper");
      const r = row(await page.js(ROWS), KEY);
      assert.equal(r.sec, "stk-now");
      assert.ok(!r.compact && r.labels === r.steps.length);
      assert.equal(r.steps.filter((s) => s.current === "step").length, 1);
      assert.notEqual(r.steps.find((s) => s.current === "step").glow, "none");
    } finally { await page.close(); }
  });
}
