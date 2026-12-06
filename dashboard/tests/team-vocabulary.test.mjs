// The team page's GET /api/work carries the tidied vocabulary overlay when a provider declares one, and the page title and run header read it. The page tests drive headless Chrome over CDP and skip when none is installed. Run: node --test tests/
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { serve } from "../lib/server.mjs";
import { skip, bootChrome, openPage } from "./chrome-helpers.mjs";
import { fixture, request, ADMIN_TOKEN } from "./public-helpers.mjs";

const savedEnv = process.env.CLAUDE_CONFIG_DIR;
const fixtures = [];
after(() => {
  if (savedEnv === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = savedEnv;
  for (const fx of fixtures) fx.cleanup();
});

async function teamWork(vocabulary) {
  const fx = fixture();
  fixtures.push(fx);
  if (vocabulary !== undefined) writeFileSync(join(fx.base, "provider.mjs"), `console.log(${JSON.stringify(JSON.stringify({ ...fx.out, vocabulary }))});\n`);
  process.env.CLAUDE_CONFIG_DIR = fx.cfg;
  let port;
  const server = await new Promise((ok) => {
    const s = serve({ cwd: fx.proj, port: 0, token: ADMIN_TOKEN, team: { bind: "127.0.0.1", port: 0, hosts: [] }, onListen: (i) => { port = i.team.port; ok(s); } });
  });
  try {
    const r = await request(port, "/api/work");
    assert.equal(r.status, 200);
    return JSON.parse(r.text);
  } finally { server.closeAllConnections(); server.close(); }
}

test("the team work response carries the declared vocabulary with unknown and malformed keys dropped", async () => {
  const board = await teamWork({ issueNoun: "Issue", settledStatuses: ["Shipped"], reviewNoun: 5, handoffReviewPattern: "|\\", reviewStage: "", runKinds: { qa: "" }, invented: "x" });
  assert.deepEqual(board.vocabulary, { issueNoun: "Issue", settledStatuses: ["Shipped"] });
});

test("the team work response carries no vocabulary when nothing usable is declared", async () => {
  assert.equal("vocabulary" in await teamWork(undefined), false);
  assert.equal("vocabulary" in await teamWork({ invented: "x", reviewNoun: 5 }), false);
});

async function openTeamRun(vocabulary) {
  const fx = fixture();
  fixtures.push(fx);
  if (vocabulary !== undefined) writeFileSync(join(fx.base, "provider.mjs"), `console.log(${JSON.stringify(JSON.stringify({ ...fx.out, vocabulary }))});\n`);
  process.env.CLAUDE_CONFIG_DIR = fx.cfg;
  let port;
  const server = await new Promise((ok) => {
    const s = serve({ cwd: fx.proj, port: 0, token: ADMIN_TOKEN, team: { bind: "127.0.0.1", port: 0, hosts: [] }, onListen: (i) => { port = i.team.port; ok(s); } });
  });
  const profile = mkdtempSync(join(tmpdir(), "engram-chrome-"));
  let chrome, page;
  const close = async () => {
    try { await page?.close(); await chrome?.close(); } finally { server.closeAllConnections(); server.close(); rmSync(profile, { recursive: true, force: true }); }
  };
  try {
    chrome = await bootChrome(profile);
    page = await openPage(chrome, "about:blank");
    await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `try { localStorage.setItem("engram-team-name", "Pat Example"); } catch (e) {}` });
    await page.cdp("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await page.until(`!!document.querySelector('.stk-row[data-item="card:team:PROJ-1"]')`, "the Work board");
    await page.click('.stk-row[data-item="card:team:PROJ-1"]');
    await page.until(`!!document.querySelector("#wf-chain .rh-key .ibtn")`, "the run header key");
  } catch (e) { await close(); throw e; }
  return { page, close };
}

const runHeader = `(() => ({ title: document.title, copies: [...document.querySelectorAll("#wf-chain .rh-key .ibtn")].map((b) => b.title) }))()`;

test("with no declared vocabulary the team page title and run header keep their words", { skip }, async () => {
  const { page, close } = await openTeamRun(undefined);
  try {
    assert.deepEqual(await page.js(runHeader), { title: "engram \u00b7 Team", copies: ["Copy Tracker ID", "Copy Tracker link"] });
  } finally { await close(); }
});

test("a declared team title and issue noun reach the team page title and run header", { skip }, async () => {
  const { page, close } = await openTeamRun({ teamTitle: "Support Desk", issueNoun: "Issue" });
  try {
    assert.deepEqual(await page.js(runHeader), { title: "engram \u00b7 Support Desk", copies: ["Copy Issue ID", "Copy Issue link"] });
  } finally { await close(); }
});

test("a wrong-shaped team title keeps the default title", { skip }, async () => {
  const { page, close } = await openTeamRun({ teamTitle: ["Support Desk"], issueNoun: "Issue" });
  try {
    await page.until(`document.querySelector("#wf-chain .rh-key .ibtn").title === "Copy Issue ID"`, "the declared issue noun");
    assert.equal((await page.js(runHeader)).title, "engram \u00b7 Team");
  } finally { await close(); }
});
