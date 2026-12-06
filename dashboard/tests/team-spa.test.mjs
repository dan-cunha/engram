// The SPA on the team listener: Work only, no token, no fetch outside the three team reads and the two team writes. Drives headless Chrome over CDP; skips when no Chrome is installed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { serve } from "../lib/server.mjs";
import { skip, bootChrome, openPage } from "./chrome-helpers.mjs";
import { fixture, ADMIN_TOKEN, SECRET } from "./public-helpers.mjs";

const ALLOWED = /^GET \/api\/(work|chain\/runs\?all=1|chain\/run\/[^/?]+\/[^/?]+)$/;
const SPY = `
  window.__spy = { requests: [], violations: [], errors: [] };
  const realFetch = window.fetch;
  window.fetch = function (url, opts) {
    window.__spy.requests.push({ line: ((opts && opts.method) || "GET") + " " + url, headers: (opts && opts.headers) || {}, body: (opts && opts.body) || null });
    return realFetch.apply(this, arguments);
  };
  document.addEventListener("securitypolicyviolation", (e) => window.__spy.violations.push(e.violatedDirective + " " + e.blockedURI));
  window.addEventListener("error", (e) => window.__spy.errors.push(e.message));
  window.addEventListener("unhandledrejection", (e) => window.__spy.errors.push(String(e.reason)));
`;

let f, server, teamPort, adminPort, adminToken, chrome, profile, savedEnv, actionOut;

before(async () => {
  if (skip) return;
  f = fixture();
  Object.values(f.dirs).forEach((dir, i) => {
    const run = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    writeFileSync(join(dir, "run.json"), JSON.stringify({ ...run, started: `2026-11-04T14:0${i}:00.000Z` }));
  });
  const bin = join(f.base, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "caffeinate"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  actionOut = join(f.base, "action.out");
  writeFileSync(join(f.base, "action.mjs"), `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(actionOut)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`);
  const cfgPath = join(f.cfg, "engram", "config.json");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  const act = (name, extra) => ({ command: [process.execPath, join(f.base, "action.mjs"), name], arg: "^[a-z]+$", ...extra });
  cfg.dashboard.work[0].actions = { safe: act("safe", { label: "Safe go", team: true }), plain: act("plain") };
  writeFileSync(cfgPath, JSON.stringify(cfg));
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

after(async () => {
  if (skip) return;
  try { await chrome?.close(); } finally {
    server?.closeAllConnections();
    server?.close();
    for (const [k, v] of [["CLAUDE_CONFIG_DIR", savedEnv.cfg], ["ENGRAM_MONITOR_DUMP_BIN", savedEnv.dump], ["PATH", savedEnv.path]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(profile, { recursive: true, force: true });
    f?.cleanup();
  }
});

async function openTeam(hash = "", name = "Pat Example") {
  const page = await openPage(chrome, "about:blank");
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: SPY });
  if (!name) await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `try { if (!sessionStorage.getItem("fresh")) { sessionStorage.setItem("fresh", "1"); localStorage.removeItem("engram-team-name"); } } catch (e) {}` });
  if (name) await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `try { if (!localStorage.getItem("engram-team-name")) localStorage.setItem("engram-team-name", ${JSON.stringify(name)}); } catch (e) {}` });
  await page.cdp("Page.navigate", { url: `http://127.0.0.1:${teamPort}/${hash}` });
  return page;
}

test("team page: Work only, Answer the only control, no token, and only the three team reads", { skip }, async () => {
  const page = await openTeam();
  try {
    await page.until(`!!document.querySelector('.stk-row[data-item="card:team:PROJ-1"]')`, "the Work board");
    assert.deepEqual(await page.js(`[...document.querySelectorAll(".topbar .seg-btn[data-tab]")].map((b) => b.dataset.tab)`), ["work"]);
    assert.equal(await page.js(`document.title`), "engram · Team");
    for (const sel of ["#health .hb", "#health-pop", ".bd-new", "[data-dismiss]", "[data-qdismissall]", "[data-newchain]", ".bd-mine", "[data-pact]", '[data-bact]:not([data-bact="answer"])']) {
      assert.equal(await page.js(`document.querySelectorAll(${JSON.stringify(sel)}).length`), 0, sel);
    }
    assert.match(await page.js(`document.querySelector(".main").innerText`), /Fix the thing/);
    assert.ok(!(await page.js(`location.href`)).includes("t="));
    assert.equal(await page.js(`localStorage.getItem("engram-token")`), null);

    await page.click('.stk-row[data-item="card:team:PROJ-1"]');
    await page.until(`!!document.querySelector("#wf-chain:not([hidden]) .tm-body .fd-text")`, "the run drawer transcript");
    const drawer = await page.js(`document.querySelector("#wf").innerText`);
    assert.match(drawer, /Which fingerprint should QA use\?/);
    assert.match(drawer, /Looking at the diff/);
    assert.ok(!drawer.includes(SECRET) && !drawer.includes("dev@example.com"));
    assert.ok((await page.js(`document.querySelectorAll("#wf-chain .gn").length`)) >= 2);
    assert.equal(await page.js(`document.querySelectorAll("#wf-chain .tm-tool").length`), 0);
    assert.match(await page.js(`document.querySelector("#wf-chain .tm-tools-toggle").textContent`), /^Show tool steps \(\d+\)$/);
    await page.click("#wf-chain .tm-tools-toggle");
    await page.until(`document.querySelectorAll("#wf-chain .tm-tool").length >= 1`, "the tool rows");
    assert.equal(await page.js(`document.querySelector("#wf-chain .tm-tools-toggle").getAttribute("aria-expanded")`), "true");
    for (const sel of ["#ch-message", '[data-ch="stop"]', '[data-ch="clear"]', '[data-ch="resume"]', '[data-ch="view"]', '[data-ch="file"]', '[data-ch="asset"]', "[data-message-form]"]) {
      assert.equal(await page.js(`document.querySelectorAll(${JSON.stringify(sel)}).length`), 0, sel);
    }
    assert.equal(await page.js(`document.querySelectorAll("#wf-chain #ch-answer, #wf-chain [data-answer-form]").length`), 2);
    await page.click('#wf-chain .gn[aria-pressed="false"]');
    await page.until(`document.querySelectorAll('#wf-chain .gn[aria-pressed="true"]').length === 1`, "a generation to be picked");

    const spy = await page.js(`window.__spy`);
    assert.deepEqual(spy.violations, []);
    assert.deepEqual(spy.errors, []);
    assert.ok(spy.requests.length >= 3, JSON.stringify(spy.requests));
    for (const r of spy.requests) {
      assert.match(r.line, ALLOWED);
      assert.ok(!("x-engram-token" in r.headers), r.line);
    }
    assert.ok(spy.requests.some((r) => r.line === "GET /api/work"));
    assert.ok(spy.requests.some((r) => r.line === "GET /api/chain/runs?all=1"));
    assert.ok(spy.requests.some((r) => /^GET \/api\/chain\/run\/app\/\d{8}-\d{6}$/.test(r.line)));
  } finally { await page.close(); }
});

test("team page: a hash asking for another space or an admin token stays on Work and sends no token", { skip }, async () => {
  const page = await openTeam(`#tab=sessions&t=${ADMIN_TOKEN}`);
  try {
    await page.until(`!!document.querySelector('.stk-row[data-item="card:team:PROJ-1"]')`, "the Work board");
    assert.equal(await page.js(`document.querySelectorAll("#work").length`), 1);
    assert.equal(await page.js(`document.querySelectorAll(".hd-row").length`), 0);
    const spy = await page.js(`window.__spy`);
    for (const r of spy.requests) assert.ok(!("x-engram-token" in r.headers), r.line);
    assert.deepEqual(spy.violations, []);
    assert.deepEqual(spy.errors, []);
  } finally { await page.close(); }
});

test("team page: the display name is asked once, kept in localStorage and sent as who", { skip }, async () => {
  const page = await openTeam("", null);
  try {
    await page.until(`!!document.querySelector("dialog[open] input")`, "the name dialog");
    await page.js(`(() => { const i = document.querySelector("dialog input"); i.value = "  "; i.form.requestSubmit(); })()`);
    assert.equal(await page.js(`document.querySelectorAll("dialog[open]").length`), 1);
    await page.js(`(() => { const i = document.querySelector("dialog input"); i.value = "Pat Example"; i.form.requestSubmit(); })()`);
    await page.until(`document.querySelectorAll("dialog").length === 0`, "the dialog to close");
    assert.equal(await page.js(`localStorage.getItem("engram-team-name")`), "Pat Example");
    await page.cdp("Page.navigate", { url: `http://127.0.0.1:${teamPort}/` });
    await page.until(`!!document.querySelector('.stk-row[data-item="card:team:PROJ-1"]')`, "the Work board");
    assert.equal(await page.js(`document.querySelectorAll("dialog").length`), 0);
  } finally { await page.close(); }
});

test("team page: an answer to a question that moved on is refused, writes nothing and refreshes the run", { skip }, async () => {
  const page = await openTeam();
  const torch = join(f.dirs.qaBlocked, "gen-1.torch.md");
  const original = readFileSync(torch, "utf8");
  try {
    await page.until(`!!document.querySelector('.stk-row[data-item="card:team:PROJ-1"]')`, "the Work board");
    await page.click('.stk-row[data-item="card:team:PROJ-1"]');
    await page.until(`!!document.querySelector("#wf-chain #ch-answer")`, "the answer form");
    writeFileSync(torch, original.replace("Which fingerprint should QA use?", "Which tenant is this for?"));
    await page.js(`(() => { const t = document.querySelector("#ch-answer"); t.value = "use fp-2"; t.dispatchEvent(new Event("input", { bubbles: true })); t.form.requestSubmit(); })()`);
    await page.until(`/that question has moved on/.test(document.querySelector(".toast.bad")?.textContent || "")`, "the refusal toast");
    await page.until(`/Which tenant is this for\\?/.test(document.querySelector("#wf-chain .tm-q")?.innerText || "")`, "the refreshed question");
    const post = (await page.js(`window.__spy.requests`)).find((r) => r.line.startsWith("POST "));
    assert.match(post.line, /^POST \/api\/chain\/run\/app\/\d{8}-\d{6}\/answer$/);
    const body = JSON.parse(post.body);
    assert.deepEqual(Object.keys(body).sort(), ["questionHash", "text", "who"]);
    assert.equal(body.who, "Pat Example");
    assert.equal(body.text, "use fp-2");
    assert.match(body.questionHash, /^[0-9a-f]{12}$/);
    assert.ok(!existsSync(join(f.dirs.qaBlocked, "ANSWER")));
    assert.ok(!readFileSync(torch, "utf8").includes("Answer:"));
  } finally { writeFileSync(torch, original); await page.close(); }
});

test("team page: only team-safe work actions get a button, and its argument is checked against the pattern", { skip }, async () => {
  const page = await openTeam();
  try {
    await page.until(`!!document.querySelector('.stk-row[data-item="card:team:PROJ-1"]')`, "the Work board");
    await page.click('[data-menu]');
    await page.until(`!!document.querySelector("[data-tact]")`, "the actions section");
    assert.deepEqual(await page.js(`[...document.querySelectorAll("[data-tact]")].map((b) => b.textContent)`), ["Safe go…"]);
    await page.click('[data-tact="0"]');
    await page.until(`!!document.querySelector("dialog[open] input")`, "the argument dialog");
    await page.js(`(() => { const i = document.querySelector("dialog input"); i.value = "ABC"; i.form.requestSubmit(); })()`);
    assert.equal(await page.js(`document.querySelector("dialog .err").hidden`), false);
    assert.ok(!existsSync(actionOut));
    await page.js(`(() => { const i = document.querySelector("dialog input"); i.value = "abc"; i.form.requestSubmit(); })()`);
    await page.until(`/Safe go: done/.test(document.querySelector(".toast")?.textContent || "")`, "the done toast");
    const post = (await page.js(`window.__spy.requests`)).find((r) => r.line === "POST /api/work/action");
    assert.deepEqual(JSON.parse(post.body), { who: "Pat Example", source: "fixture", action: "safe", arg: "abc" });
    assert.deepEqual(readFileSync(actionOut, "utf8").trim().split("\n"), [JSON.stringify(["safe", "abc"])]);
  } finally { await page.close(); }
});

test("admin page: the Work tab shows the team activity strip, newest first, and the team page never does", { skip }, async () => {
  mkdirSync(join(f.cfg, "engram"), { recursive: true });
  const line = (at, who, action, run, text) => JSON.stringify({ at, who, from: "10.0.0.7", action, run, text }) + "\n";
  writeFileSync(join(f.cfg, "engram", "team-actions.log"), line("2026-11-06T10:00:00.000Z", "Old Timer", "answer", "app/20261104-150000", "first") + line("2026-11-06T11:00:00.000Z", "<b>Pat</b>", "work", "fixture/safe", "abc"));
  const admin = await openPage(chrome, `http://127.0.0.1:${adminPort}/#t=${adminToken}`);
  try {
    await admin.until(`!!document.querySelector("#bd-team .bd-team")`, "the activity strip");
    assert.equal(await admin.js(`document.querySelectorAll("#bd-team li").length`), 2);
    const rows = await admin.js(`[...document.querySelectorAll("#bd-team li")].map((li) => li.textContent)`);
    assert.match(rows[0], /<b>Pat<\/b> ran fixture\/safe abc/);
    assert.match(rows[1], /Old Timer answered app\/20261104-150000: first/);
    assert.equal(await admin.js(`document.querySelectorAll("#bd-team li b b").length`), 0);
  } finally { await admin.close(); }
  const team = await openTeam();
  try {
    await team.until(`!!document.querySelector('.stk-row[data-item="card:team:PROJ-1"]')`, "the Work board");
    assert.equal(await team.js(`document.querySelectorAll("#bd-team .bd-team").length`), 0);
    assert.ok(!(await team.js(`document.body.innerText`)).includes("Old Timer"));
  } finally { await team.close(); }
});

const ASK_MOCK = (init) => `
  (() => {
    const M = window.__mock = Object.assign({ on: true, thread: null, hint: true, posts: [], gets: [], postFail: null }, ${JSON.stringify(init)});
    let boot;
    Object.defineProperty(window, "__ENGRAM__", { configurable: true, get() { return boot; }, set(v) { boot = Object.assign(v, { ask: M.on }); } });
    const prev = window.fetch;
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    window.fetch = function (url, opts) {
      const method = (opts && opts.method) || "GET";
      if (method === "GET" && /^\\/api\\/chain\\/run\\/[^/?]+\\/[^/?]+$/.test(url)) {
        return prev.apply(this, arguments).then((r) => r.json()).then((d) => {
          const t = M.thread;
          d.ask = M.hint && t ? { thread: t.thread, turnsUsed: t.turnsUsed, maxTurns: t.maxTurns, live: t.live } : null;
          return json(200, d);
        });
      }
      if (method === "GET" && /^\\/api\\/ask\\/[^/?]+$/.test(url)) { M.gets.push(url); return Promise.resolve(json(200, M.thread)); }
      if (method === "POST" && url === "/api/ask") {
        const body = JSON.parse(opts.body);
        M.posts.push(body);
        if (M.postFail) return Promise.resolve(json(M.postFail[0], { error: M.postFail[1] }));
        const t = M.thread && body.thread ? M.thread : { thread: "t" + (M.posts.length), run: body.slug + "/" + body.run, name: "Pat", createdAt: new Date().toISOString(), turnsUsed: 0, maxTurns: 10, turns: [] };
        t.turns.push({ role: "teammate", text: body.text, at: new Date().toISOString() });
        t.turnsUsed++; t.live = true;
        M.thread = t;
        return Promise.resolve(json(200, { ok: true, thread: t.thread, turnsUsed: t.turnsUsed, maxTurns: t.maxTurns }));
      }
      return prev.apply(this, arguments);
    };
  })();
`;

const THREAD = (extra = {}) => ({
  thread: "t0", run: "app/20261104-140000", name: "Pat", createdAt: "2026-11-04T14:05:00.000Z", live: false, turnsUsed: 3, maxTurns: 10,
  turns: [
    { role: "teammate", text: "Why is it blocked?", at: "2026-11-04T14:06:00.000Z" },
    { role: "concierge", text: "It needs a fingerprint. Answer `fp-2` and it carries on. <img src=x onerror=\"window.__pwn=1\">", at: "2026-11-04T14:06:20.000Z" },
    { role: "concierge", text: "<b>quota</b> hit", at: "2026-11-04T14:07:00.000Z", error: true },
  ],
  ...extra,
});

async function openAsk(init, name = "Pat Example") {
  const page = await openPage(chrome, "about:blank");
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: SPY });
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: ASK_MOCK(init) });
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `try { localStorage.setItem("engram-team-name", ${JSON.stringify(name)}); } catch (e) {}` });
  await page.cdp("Page.navigate", { url: `http://127.0.0.1:${teamPort}/` });
  await page.until(`!!document.querySelector('.stk-row[data-item="card:team:PROJ-1"]')`, "the Work board");
  await page.click('.stk-row[data-item="card:team:PROJ-1"]');
  await page.until(`!!document.querySelector("#wf-chain #tm-body .fd-text")`, "the run drawer");
  return page;
}

test("concierge panel: renders the thread, escapes concierge text, frames it as read-only, Send enabled when idle", { skip }, async () => {
  const page = await openAsk({ thread: THREAD() });
  try {
    await page.until(`document.querySelectorAll("#ask-log .ask-turn").length === 3`, "the thread turns");
    assert.equal(await page.js(`document.querySelectorAll("#wf-chain .tm-composer").length`), 1);
    assert.equal(await page.js(`document.querySelectorAll("#wf-chain details.tm-composer, #wf-chain .tm-composer details, #wf-chain .tm-composer summary").length`), 0);
    assert.deepEqual(await page.js(`[...document.querySelectorAll("#ask-log .ask-turn")].map((t) => t.className)`), ["ask-turn me", "ask-turn bot", "ask-turn bot bad"]);
    assert.equal(await page.js(`document.querySelector(".ask-count").textContent`), "3 of 10");
    assert.match(await page.js(`document.querySelector(".tm-composer").innerText`), /Read-only.*Answer.*Work board/s);
    assert.match(await page.js(`document.querySelector("#ask-text").title`), /cannot change anything.*Answer.*Work board/s);
    assert.equal(await page.js(`document.querySelector("#ask-log .ask-turn.me .ask-text").textContent`), "Why is it blocked?");
    assert.equal(await page.js(`document.querySelectorAll("#ask-log img, #ask-log b").length`), 0);
    assert.equal(await page.js(`window.__pwn`), undefined);
    assert.match(await page.js(`document.querySelectorAll("#ask-log .ask-turn")[1].textContent`), /<img src=x onerror=/);
    assert.match(await page.js(`document.querySelectorAll("#ask-log .ask-turn")[1].querySelector("code").textContent`), /fp-2/);
    assert.equal(await page.js(`document.querySelector("#ask-log .ask-turn.bad .ask-text").textContent`), "<b>quota</b> hit");
    assert.equal(await page.js(`document.querySelector("#ask-send").disabled`), false);
    assert.equal(await page.js(`document.querySelector("#ask-text").disabled`), false);
    assert.equal(await page.js(`document.querySelectorAll("#ask-log .ask-wait").length`), 0);
    const spy = await page.js(`window.__spy`);
    assert.deepEqual(spy.violations, []);
    assert.deepEqual(spy.errors, []);
    assert.ok((await page.js(`window.__mock.gets`)).includes("/api/ask/t0"));
  } finally { await page.close(); }
});

test("concierge panel: Send is disabled while the thread is live, then the answer arrives by polling", { skip }, async () => {
  const page = await openAsk({ thread: THREAD({ live: true, turnsUsed: 1, turns: [{ role: "teammate", text: "Any luck?", at: "2026-11-04T14:06:00.000Z" }] }) });
  try {
    await page.until(`document.querySelectorAll("#ask-log .ask-wait").length === 1`, "the thinking state");
    assert.equal(await page.js(`document.querySelector("#ask-send").disabled`), true);
    assert.equal(await page.js(`document.querySelector("#ask-text").disabled`), true);
    assert.equal(await page.js(`document.querySelector("#ask-log").getAttribute("aria-busy")`), "true");
    await page.js(`(() => { const t = window.__mock.thread; t.live = false; t.turnsUsed = 2; t.turns.push({ role: "concierge", text: "Not yet.", at: "2026-11-04T14:06:30.000Z" }); })()`);
    await page.until(`document.querySelectorAll("#ask-log .ask-turn.bot:not(.ask-wait)").length === 1 && !document.querySelector("#ask-send").disabled`, "the answer");
    assert.equal(await page.js(`document.querySelectorAll("#ask-log .ask-wait").length`), 0);
    assert.equal(await page.js(`document.querySelector(".ask-count").textContent`), "2 of 10");
  } finally { await page.close(); }
});

test("concierge panel: asking posts slug, run and text, goes live, and a refusal shows in place and re-enables Send", { skip }, async () => {
  const page = await openAsk({ thread: null });
  try {
    await page.until(`!!document.querySelector(".tm-composer #ask-text")`, "the composer");
    assert.equal(await page.js(`document.querySelector("#ask-text").offsetParent !== null && !document.querySelector("#ask-text").disabled`), true);
    assert.equal(await page.js(`document.querySelectorAll("#ask-log").length`), 0);
    const type = (v) => page.js(`(() => { const t = document.querySelector("#ask-text"); t.value = ${JSON.stringify(v)}; t.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await type("Which branch?");
    await page.js(`window.__mock.postFail = [409, "that thread is still answering"]; document.querySelector("#ask-text").form.requestSubmit()`);
    await page.until(`/that thread is still answering/.test(document.querySelector(".ask-err")?.textContent || "")`, "the refusal");
    assert.equal(await page.js(`document.querySelector("#ask-send").disabled`), false);
    assert.equal(await page.js(`document.querySelector("#ask-text").value`), "Which branch?");
    await page.js(`window.__mock.postFail = null; document.querySelector("#ask-text").form.requestSubmit()`);
    await page.until(`document.querySelectorAll("#ask-log .ask-wait").length === 1`, "the thinking state");
    const posts = await page.js(`window.__mock.posts`);
    assert.equal(posts.length, 2);
    assert.match(posts[1].slug, /^app$/);
    assert.match(posts[1].run, /^\d{8}-\d{6}$/);
    assert.equal(posts[1].text, "Which branch?");
    assert.equal(posts[1].thread, undefined);
    assert.equal(posts[1].who, "Pat Example");
    assert.equal(await page.js(`document.querySelector("#ask-send").disabled`), true);
    assert.equal(await page.js(`document.querySelector("#ask-text").value`), "");
    assert.equal(await page.js(`document.querySelectorAll(".ask-err").length`), 0);
    assert.equal(await page.js(`document.querySelector("#ask-log .ask-turn.me .ask-text").textContent`), "Which branch?");
    assert.deepEqual((await page.js(`window.__spy`)).errors, []);
  } finally { await page.close(); }
});

test("concierge panel: a draft, its caret and the transcript scroll survive a repaint", { skip }, async () => {
  const many = Array.from({ length: 14 }, (_, i) => ({ role: i % 2 ? "concierge" : "teammate", text: "turn " + i + " " + "words ".repeat(30), at: "2026-11-04T14:06:00.000Z" }));
  const page = await openAsk({ thread: THREAD({ turns: many, turnsUsed: 4 }) });
  try {
    await page.until(`document.querySelectorAll("#ask-log .ask-turn").length === 14`, "the turns");
    assert.ok(await page.js(`(() => { const l = document.querySelector("#ask-log"); return l.scrollHeight > l.clientHeight && l.scrollHeight - l.scrollTop - l.clientHeight < 4; })()`), "starts pinned to the newest turn");
    await page.js(`document.querySelector("#ask-log").scrollTop = 40`);
    await page.js(`(() => { const t = document.querySelector("#ask-text"); t.focus(); t.value = "half a thou"; t.setSelectionRange(4, 4); t.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await page.js(`(() => { const t = window.__mock.thread; t.turnsUsed = 5; t.turns.push({ role: "concierge", text: "late arrival", at: "2026-11-04T14:08:00.000Z" }); })()`);
    await page.until(`document.querySelectorAll("#ask-log .ask-turn").length === 15`, "the repaint");
    assert.equal(await page.js(`document.querySelector("#ask-text").value`), "half a thou");
    assert.equal(await page.js(`document.activeElement.id`), "ask-text");
    assert.equal(await page.js(`document.querySelector("#ask-text").selectionStart`), 4);
    assert.equal(await page.js(`document.querySelector("#ask-log").scrollTop`), 40);
  } finally { await page.close(); }
});

test("concierge panel: at the turn cap Send is disabled and a new thread starts without the old thread id", { skip }, async () => {
  const page = await openAsk({ thread: THREAD({ turnsUsed: 10 }) });
  try {
    await page.until(`document.querySelectorAll("#ask-log .ask-turn").length === 3`, "the turns");
    assert.equal(await page.js(`document.querySelector("#ask-send").disabled`), true);
    assert.equal(await page.js(`document.querySelector(".ask-count").textContent`), "10 of 10");
    await page.click('[data-ch="askNew"]');
    await page.until(`!document.querySelector("#ask-send").disabled && document.querySelectorAll("#ask-log .ask-turn").length === 0`, "a fresh thread");
    await page.js(`(() => { const t = document.querySelector("#ask-text"); t.value = "again"; t.dispatchEvent(new Event("input", { bubbles: true })); t.form.requestSubmit(); })()`);
    await page.until(`window.__mock.posts.length === 1`, "the post");
    assert.equal((await page.js(`window.__mock.posts[0]`)).thread, undefined);
  } finally { await page.close(); }
});

test("concierge panel: absent, and no ask request made, when the concierge is switched off", { skip }, async () => {
  const page = await openAsk({ on: false, thread: THREAD() });
  try {
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(await page.js(`document.querySelectorAll(".tm-composer, #ask-text, #ask-send, #ask-log").length`), 0);
    assert.ok(!(await page.js(`document.querySelector("#wf-chain").innerText`)).includes("Concierge"));
    assert.equal(await page.js(`window.__mock.gets.length + window.__mock.posts.length`), 0);
    assert.equal(await page.js(`document.querySelectorAll("#wf-chain #ch-answer").length`), 1);
  } finally { await page.close(); }
});

const RUN_PATCH = (body) => `
  (() => {
    const prev = window.fetch;
    window.fetch = function (url, opts) {
      if (((opts && opts.method) || "GET") === "GET" && /^\\/api\\/chain\\/run\\/[^/?]+\\/[^/?]+$/.test(url)) {
        return prev.apply(this, arguments).then((r) => r.json()).then((d) => { (${body})(d); return new Response(JSON.stringify(d), { status: 200, headers: { "content-type": "application/json" } }); });
      }
      return prev.apply(this, arguments);
    };
  })();
`;

async function openPatched(patch, ready = "#wf-chain #tm-body .fd-text", init = { thread: null }) {
  const page = await openPage(chrome, "about:blank");
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: SPY });
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: ASK_MOCK(init) });
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: RUN_PATCH(patch) });
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `try { localStorage.setItem("engram-team-name", "Pat Example"); } catch (e) {}` });
  await page.cdp("Page.navigate", { url: `http://127.0.0.1:${teamPort}/` });
  await page.until(`!!document.querySelector('.stk-row[data-item="card:team:PROJ-1"]')`, "the Work board");
  await page.click('.stk-row[data-item="card:team:PROJ-1"]');
  await page.until(`!!document.querySelector(${JSON.stringify(ready)})`, "the run drawer");
  return page;
}

test("run pane: status header, blocked callout, activity and docked composer, in that order", { skip }, async () => {
  const page = await openAsk({ thread: THREAD() });
  try {
    await page.until(`document.querySelectorAll("#ask-log .ask-turn").length === 3`, "the thread turns");
    assert.deepEqual(await page.js(`[...document.querySelector("#wf-chain .chain").children].map((c) => c.className.split(" ")[0])`), ["rh", "tm-q", "tm-body", "tm-composer"]);
    assert.equal(await page.js(`document.querySelectorAll("#wf-chain .tm-ask, #wf-chain .tm-result").length`), 0);
    assert.equal(await page.js(`document.querySelector(".tm-composer .tm-cc-label").textContent`), "Concierge");
    assert.equal(await page.js(`document.querySelector("#ask-text").placeholder`), "Ask the concierge about this run");
    assert.equal(await page.js(`document.querySelector("#ask-text").tagName`), "TEXTAREA");
    assert.equal(await page.js(`document.querySelector("#ask-text").closest("[data-ask-form]") !== null && document.querySelector("#ask-text").closest("[data-answer-form]") === null`), true);
    assert.equal(await page.js(`document.querySelector("#ask-log").nextElementSibling.matches("form[data-ask-form]")`), true);
    assert.equal(await page.js(`document.querySelectorAll(".tm-composer #ch-answer, .tm-q #ask-text").length`), 0);
    assert.match(await page.js(`document.querySelector(".tm-q").innerText`), /This run is waiting on you/);
    assert.equal(await page.js(`document.querySelector(".tm-q .btn.primary").textContent`), "Answer");
    assert.equal(await page.js(`(() => { const c = document.querySelector(".tm-composer").getBoundingClientRect(); return Math.abs(c.bottom - document.querySelector("#wf-chain .chain").getBoundingClientRect().bottom) < 2; })()`), true);
    assert.equal(await page.js(`document.querySelector(".ask-frame").getClientRects().length`), 1);
    assert.equal(await page.js(`document.querySelector("#ask-log").getAttribute("role")`), "log");
    assert.equal(await page.js(`document.querySelector(".rh-now").getAttribute("aria-live")`), "polite");
  } finally { await page.close(); }
});

test("run pane: the Now line shows the blocked question, the live step, or the result", { skip }, async () => {
  const blocked = await openPatched("() => {}");
  try {
    assert.match(await blocked.js(`document.querySelector(".rh-now").textContent`), /Which fingerprint should QA use\?/);
    assert.equal(await blocked.js(`getComputedStyle(document.querySelector(".rh-now")).whiteSpace`), "nowrap");
  } finally { await blocked.close(); }

  const live = await openPatched(`(d) => { d.summary.state = "running"; d.blocked = null; d.generations.at(-1).steps = [{ kind: "text", text: "Checking the **fixture** first" }, { kind: "tool", tool: "Bash" }]; }`);
  try {
    assert.equal(await live.js(`document.querySelector(".rh-now").textContent`), "Checking the fixture first");
    assert.equal(await live.js(`document.querySelectorAll(".tm-q").length`), 0);
  } finally { await live.close(); }

  const tool = await openPatched(`(d) => { d.summary.state = "running"; d.blocked = null; d.generations.at(-1).steps = [{ kind: "tool", tool: "Bash" }]; }`, "#wf-chain .rh-now");
  try {
    await tool.until(`document.querySelector(".rh-now")?.textContent === "Running Bash…"`, "the tool name");
  } finally { await tool.close(); }

  const done = await openPatched(`(d) => { d.summary.state = "done"; d.summary.result = "Shipped **fp-2** to QA"; d.blocked = null; }`);
  try {
    assert.equal(await done.js(`document.querySelector(".rh-now").textContent`), "Shipped fp-2 to QA");
    assert.equal(await done.js(`document.querySelectorAll(".tm-result").length`), 0);
  } finally { await done.close(); }
});

test("run pane: tool steps are hidden per generation until toggled", { skip }, async () => {
  const page = await openPatched(`(d) => { d.generations.at(-1).steps = [{ kind: "text", text: "Reading" }, { kind: "tool", tool: "Read" }, { kind: "tool", tool: "Read" }, { kind: "tool", tool: "Bash", label: "ls" }, { kind: "text", text: "Done reading" }]; }`);
  try {
    assert.equal(await page.js(`document.querySelectorAll("#tm-body .tm-tools-toggle").length`), 1);
    assert.equal(await page.js(`document.querySelector("#tm-body .tm-tools-toggle").textContent`), "Show tool steps (3)");
    assert.equal(await page.js(`document.querySelector("#tm-body .tm-tools-toggle").getAttribute("aria-expanded")`), "false");
    assert.equal(await page.js(`document.querySelectorAll("#tm-body .tm-tool").length`), 0);
    assert.equal(await page.js(`document.querySelectorAll("#tm-body .fd-text").length`), 2);
    await page.click("#tm-body .tm-tools-toggle");
    await page.until(`document.querySelectorAll("#tm-body .tm-tool").length === 2`, "the tool rows");
    assert.equal(await page.js(`document.querySelector("#tm-body .tm-tools-toggle").textContent`), "Hide tool steps (3)");
    assert.match(await page.js(`document.querySelector("#tm-body").innerText`), /Read ×2/);
    await page.click("#tm-body .tm-tools-toggle");
    await page.until(`document.querySelectorAll("#tm-body .tm-tool").length === 0`, "the rows to hide");
  } finally { await page.close(); }
});

async function settled(page, sel) {
  let prev = "";
  for (let i = 0; i < 40; i++) {
    const r = await page.js(`JSON.stringify(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect())`);
    if (r === prev) return;
    prev = r;
    await new Promise((ok) => setTimeout(ok, 150));
  }
}

test("run pane: a Now line longer than its row gets a More control that expands it in place", { skip }, async () => {
  const long = "The review failed because the fixture seeds were stale and ".repeat(12) + "END-OF-RESULT";
  const page = await openPatched(`(d) => { d.summary.state = "done"; d.summary.result = ${JSON.stringify(long)}; d.blocked = null; }`);
  try {
    await page.until(`document.querySelector("#rh-now-btn") && !document.querySelector("#rh-now-btn").hidden`, "the More control");
    assert.equal(await page.js(`document.querySelector("#rh-now-btn").getAttribute("aria-expanded")`), "false");
    assert.equal(await page.js(`document.querySelector("#rh-now-btn").getAttribute("aria-controls")`), "rh-now");
    assert.equal(await page.js(`document.querySelector("#rh-now").clientHeight <= 17`), true);
    assert.equal(await page.js(`document.querySelector("#rh-now").textContent`), long);
    await settled(page, "#rh-now-btn");
    await page.click("#rh-now-btn");
    await page.until(`document.querySelector("#rh-now-btn").getAttribute("aria-expanded") === "true"`, "the expansion");
    assert.equal(await page.js(`document.querySelector("#rh-now").classList.contains("open") && document.querySelector("#rh-now").clientHeight > 40`), true);
    assert.equal(await page.js(`document.querySelector("#rh-now-btn").textContent`), "Less");
    assert.equal(await page.js(`(() => { const p = document.querySelector("#rh-now"); getSelection().selectAllChildren(p); return getSelection().toString().includes("END-OF-RESULT") && !p.hasAttribute("title") && getComputedStyle(p).userSelect !== "none"; })()`), true);
    assert.equal(await page.js(`document.querySelector("#rh-now").scrollWidth <= document.querySelector("#rh-now").clientWidth + 1`), true);
    await page.click("#rh-now-btn");
    await page.until(`document.querySelector("#rh-now-btn").getAttribute("aria-expanded") === "false" && document.querySelector("#rh-now").clientHeight <= 17`, "the collapse");
  } finally { await page.close(); }
});

test("run pane: a blocked question that overflows expands too, and a short Now line has no control", { skip }, async () => {
  const q = await openPatched(`(d) => { d.blocked = "Which fingerprint should QA use for this tenant? ".repeat(14); }`);
  try {
    await q.until(`document.querySelector("#rh-now-btn") && !document.querySelector("#rh-now-btn").hidden`, "the More control");
    await settled(q, "#rh-now-btn");
    await q.click("#rh-now-btn");
    await q.until(`document.querySelector("#rh-now").clientHeight > 40`, "the expansion");
  } finally { await q.close(); }
  const short = await openPatched(`(d) => { d.summary.state = "done"; d.summary.result = "ok"; d.blocked = null; }`);
  try {
    assert.equal(await short.js(`document.querySelector("#rh-now").textContent`), "ok");
    assert.equal(await short.js(`document.querySelector("#rh-now-btn").hidden`), true);
  } finally { await short.close(); }
});

test("run pane: a closed run's Now line shows its closedReason, preferring it over the result", { skip }, async () => {
  const reason = "Not the team's repo: the MR belongs to a vendored mirror";
  const page = await openPatched(`(d) => { d.summary.state = "closed"; d.summary.closedReason = ${JSON.stringify(reason)}; d.summary.result = "stale result"; d.blocked = null; }`);
  try {
    assert.equal(await page.js(`document.querySelector(".rh-now").textContent`), reason);
    assert.equal(await page.js(`document.querySelectorAll(".tm-q").length`), 0);
  } finally { await page.close(); }
  const bare = await openPatched(`(d) => { d.summary.state = "closed"; d.summary.closedReason = ${JSON.stringify(reason)}; d.summary.result = null; d.blocked = null; }`);
  try {
    assert.equal(await bare.js(`document.querySelector(".rh-now").textContent`), reason);
  } finally { await bare.close(); }
});

test("run pane: a run with no generation shows its run-level notes in place of the empty message, and the empty message when it has none", { skip }, async () => {
  const note = { ts: "2026-11-04T14:30:00.000Z", text: "restarted by hand <b>twice</b>" };
  const withNotes = await openPatched(`(d) => { d.generations = []; d.notes = [${JSON.stringify(note)}]; d.blocked = null; }`, "#wf-chain #tm-body .tm-out");
  try {
    assert.equal(await withNotes.js(`document.querySelector("#tm-body .tm-out").textContent.includes("restarted by hand <b>twice</b>")`), true);
    assert.equal(await withNotes.js(`document.querySelectorAll("#tm-body .tm-out b").length`), 0);
    assert.equal((await withNotes.js(`document.querySelector("#tm-body").innerText`)).includes("Nothing recorded for this run yet."), false);
  } finally { await withNotes.close(); }
  const bare = await openPatched(`(d) => { d.generations = []; d.notes = []; d.blocked = null; }`, "#wf-chain #tm-body");
  try {
    await bare.until(`document.querySelector("#tm-body").innerText === "Nothing recorded for this run yet."`, "the empty message");
    assert.equal(await bare.js(`document.querySelectorAll("#tm-body .tm-out").length`), 0);
  } finally { await bare.close(); }
});

test("run pane: a note stamped before the first generation shows ahead of the generations, a later run-level note after them, each in time order", { skip }, async () => {
  const notes = [
    { ts: "2026-11-04T13:00:00.000Z", text: "LEAD-ONE" }, { ts: "2026-11-04T13:30:00.000Z", text: "LEAD-TWO" }, { ts: "2026-11-04T14:30:00.000Z", text: "TRAIL-ONE" },
  ];
  const page = await openPatched(`(d) => { d.notes = ${JSON.stringify(notes)}; d.generations = d.generations.slice(-1); d.generations[0].startedAt = "2026-11-04T14:00:01.000Z"; }`, "#wf-chain #tm-body .tm-out");
  try {
    const texts = await page.js(`[...document.querySelectorAll("#tm-body > *")].map((el) => el.textContent.match(/LEAD-ONE|LEAD-TWO|TRAIL-ONE/)?.[0] ?? el.className.split(" ")[0])`);
    assert.deepEqual(texts.filter((t) => /LEAD|TRAIL|^fd$/.test(t)), ["LEAD-ONE", "LEAD-TWO", "fd", "TRAIL-ONE"]);
  } finally { await page.close(); }
});

test("admin page: a closed run reads Closed, shows its reason and who closed it, and offers Clear", { skip }, async () => {
  const patch = `(d) => { d.summary.state = "closed"; d.summary.closed = { reason: "Closed <b>by the chain</b>: wrong repo", ts: "2026-11-27T00:00:00.000Z", by: "generation" }; d.blocked = null; }`;
  const page = await openPage(chrome, "about:blank");
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: RUN_PATCH(patch) });
  await page.cdp("Page.navigate", { url: `http://127.0.0.1:${adminPort}/#t=${adminToken}&tab=work&run=${encodeURIComponent("app/20261104-140000")}` });
  try {
    await page.until(`!!document.querySelector('#wf .bar-q-closed')`, "the closed line");
    assert.equal(await page.js(`document.querySelector("#wf .bar-q-closed b").textContent`), "Closed by the chain");
    assert.equal(await page.js(`document.querySelector("#wf .bar-q-closed").textContent`), "Closed by the chainClosed <b>by the chain</b>: wrong repo");
    assert.equal(await page.js(`document.querySelectorAll("#wf .bar-q-closed b b").length`), 0);
    assert.equal(await page.js(`!!document.querySelector('#wf [data-ch="clear"]')`), true);
    assert.match(await page.js(`document.querySelector("#wf .rh-meta").textContent`), /^closed\b/);
  } finally { await page.close(); }
});

const API_PATCH = (re, body) => `
  (() => {
    const prev = window.fetch;
    window.fetch = function (url, opts) {
      if (((opts && opts.method) || "GET") === "GET" && ${re}.test(url)) {
        return prev.apply(this, arguments).then((r) => r.json()).then((d) => { (${body})(d); return new Response(JSON.stringify(d), { status: 200, headers: { "content-type": "application/json" } }); });
      }
      return prev.apply(this, arguments);
    };
  })();
`;

test("admin stack: a closed chain run and a closed card run read Closed with a muted reason; the tag title carries the reason", { skip }, async () => {
  const reason = "Wrong repo: <b>vendored</b> mirror";
  const cardReason = "Superseded by <i>another</i> card";
  const ago = "new Date(Date.now() - 41 * 60000).toISOString()";
  const runs = `(d) => {
    const rs = Array.isArray(d) ? d : d.runs;
    const t = ${ago};
    rs.push({ ...rs[0], run: "20261127-000000", name: "onboard fixture-api", state: "closed", started: t, active: t, closed: { reason: ${JSON.stringify(reason)}, by: "user" } });
    rs.filter((r) => r.run === "20261104-180000").forEach((r) => { r.state = "closed"; r.started = t; r.active = t; r.closed = undefined; r.closedReason = ${JSON.stringify(cardReason)}; });
  }`;
  const work = `(d) => {
    const t = ${ago};
    const p = d.providers[0];
    p.board = { stages: [{ key: "review", label: "Review", states: [{ key: "queued", label: "Queued" }, { key: "running", label: "Running" }, { key: "stopped", label: "Stopped" }, { key: "done", label: "Done", finished: true }] }] };
    p.items.forEach((it) => { it.place = { stage: "review", state: "done", since: t }; });
  }`;
  const page = await openPage(chrome, "about:blank");
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: API_PATCH("/^\\/api\\/chain\\/runs\\?all=1$/", runs) });
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: API_PATCH("/^\\/api\\/work$/", work) });
  await page.cdp("Page.navigate", { url: `http://127.0.0.1:${adminPort}/#t=${adminToken}&tab=work&view=stack` });
  try {
    await page.until(`!!document.querySelector('.stk-row .stk-closed-tag')`, "the closed tag");
    const row = (title) => `[...document.querySelectorAll(".stk-row")].find((r) => r.querySelector(".stk-title").textContent === ${JSON.stringify(title)})`;
    const chainRow = row("onboard fixture-api");
    assert.equal(await page.js(`${chainRow}.querySelector(".stk-closed-tag").textContent`), "Closed");
    assert.equal(await page.js(`${chainRow}.querySelector(".stk-closed-tag").title`), reason);
    assert.equal(await page.js(`${chainRow}.querySelector(".bd-tag")`), null);
    assert.equal(await page.js(`${chainRow}.querySelector(".stk-reason.stk-closed").textContent`), reason);
    assert.equal(await page.js(`${chainRow}.closest(".stk-recent") !== null`), true);
    assert.equal(await page.js(`${chainRow}.querySelectorAll(".stk-reason *, .stk-closed-tag *").length`), 0);
    const cardRow = `[...document.querySelectorAll(".stk-row")].find((r) => r.textContent.includes("PROJ-2"))`;
    assert.equal(await page.js(`${cardRow}.querySelector(".stk-reason.stk-closed").textContent`), cardReason);
    assert.equal(await page.js(`${cardRow}.closest(".stk-recent") !== null`), true);
    assert.equal(await page.js(`document.querySelectorAll(".stk-needs .stk-reason").length`), 0);
    assert.equal(await page.js(`document.querySelectorAll(".stk-row:not(:has(.stk-closed)) .stk-closed-tag").length`), 0);
    assert.equal(await page.js(`document.querySelectorAll(".stk-reason.stk-closed").length`), 2);
    assert.notEqual(await page.js(`getComputedStyle(${chainRow}.querySelector(".stk-reason")).color`), await page.js(`(() => { const e = document.createElement("i"); e.style.color = "var(--warn)"; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return c; })()`));
  } finally { await page.close(); }
});

test("team stack: a closed run keeps its status tag and shows the closed reason, a reasonless one shows no line", { skip }, async () => {
  const reason = "Not the team's repo: <b>vendored</b> mirror";
  const runs = `(d) => {
    const rs = Array.isArray(d) ? d : d.runs;
    const t = new Date(Date.now() - 48 * 60000).toISOString();
    const shut = (run, name, closedReason) => rs.push({ ...rs[0], run, name, state: "closed", startedAt: t, lastActiveAt: t, closedReason, result: null });
    shut("20261127-000000", "onboard fixture-api", ${JSON.stringify(reason)});
    shut("20261127-000100", "onboard bare-api", null);
  }`;
  const page = await openPage(chrome, "about:blank");
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: API_PATCH("/^\\/api\\/chain\\/runs\\?all=1$/", runs) });
  await page.cdp("Page.navigate", { url: `http://127.0.0.1:${teamPort}/` });
  try {
    const row = (title) => `[...document.querySelectorAll(".stk-row")].find((r) => r.querySelector(".stk-title").textContent === ${JSON.stringify(title)})`;
    await page.until(`!!${row("onboard fixture-api")}`, "the closed team row");
    assert.match(await page.js(`${row("onboard fixture-api")}.querySelector(".stk-tags").textContent`), /^closed/);
    assert.equal(await page.js(`${row("onboard fixture-api")}.querySelector(".stk-closed-tag")`), null);
    assert.equal(await page.js(`${row("onboard fixture-api")}.querySelector(".stk-reason.stk-closed").textContent`), reason);
    assert.equal(await page.js(`${row("onboard fixture-api")}.closest(".stk-recent") !== null`), true);
    assert.equal(await page.js(`${row("onboard fixture-api")}.querySelectorAll(".stk-reason *").length`), 0);
    assert.equal(await page.js(`!!${row("onboard bare-api")}`), true);
    assert.equal(await page.js(`${row("onboard bare-api")}.querySelector(".stk-reason")`), null);
  } finally { await page.close(); }
});
