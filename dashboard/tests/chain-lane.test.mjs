// Chain lane: card-less chain runs join the provider's board as a lane; joined runs stay on their card. Run: node --test tests/
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { skip, bootDashboard, bootChrome, openPage } from "./chrome-helpers.mjs";
import { Board, RAW_BOARD, place } from "./board-helpers.mjs";
import { newRun } from "../../chain/lib/chain-supervisor.mjs";

test("chainPlacement: live runs, blocked and dead runs need you, stopped, done and ended rest", () => {
  const cases = [
    [{ state: "live" }, { state: "running" }],
    [{ state: "blocked" }, { state: "running", needs: true, reason: "Blocked" }],
    [{ state: "blocked", question: "which branch?" }, { state: "running", needs: true, reason: "Blocked: which branch?" }],
    [{ state: "dead" }, { state: "stopped", needs: true, reason: "Driver died" }],
    [{ state: "stopped" }, { state: "stopped" }],
    [{ state: "closed" }, { state: "stopped" }],
    [{ state: "done" }, { state: "done" }],
    [{ state: "ended", ended: { reason: "cap" } }, { state: "done" }],
    [{ state: "ended", ended: { reason: "cap" }, waiting: false }, { state: "done" }],
    [{ state: "ended" }, { state: "stopped", needs: true, reason: "Driver died" }],
    [{ state: "ended", ended: null, waiting: true }, { state: "stopped", needs: true, reason: "Driver died" }],
    [{ state: "ended", ended: { reason: "cap" }, waiting: true }, { state: "done", needs: true, reason: "Waiting on you" }],
    [{ state: "stopped", waiting: true }, { state: "stopped", needs: true, reason: "Waiting on you" }],
    [{ state: "something-new" }, { state: "stopped", needs: true, reason: "Driver died" }],
    [{ state: "done", waiting: true }, { state: "done", needs: true, reason: "Waiting on you" }],
    [{ state: "blocked", waiting: true }, { state: "running", needs: true, reason: "Blocked" }],
  ];
  for (const [run, want] of cases) assert.deepEqual(Board.chainPlacement(run), want, JSON.stringify(run));
});

test("chainBoard is one stage of three columns and cannot be dropped on", () => {
  const b = Board.chainBoard();
  assert.deepEqual(b.stages.map((s) => [s.key, s.states.map((x) => [x.key, !!x.finished])]), [["chains", [["running", false], ["stopped", true], ["done", true]]]]);
  assert.equal(Board.runCards(b), true);
  assert.equal(Board.canDrop(b), false);
});

test("chainNeedsCell picks the stage the hint names, else the first, and its running column, else its first", () => {
  const b = Board.parseBoard(RAW_BOARD);
  assert.deepEqual(Board.chainNeedsCell(b, "qa"), { stage: "qa", state: "running" });
  assert.deepEqual(Board.chainNeedsCell(b, "review"), { stage: "review", state: "running" });
  assert.deepEqual(Board.chainNeedsCell(b, ""), { stage: "review", state: "running" });
  assert.deepEqual(Board.chainNeedsCell(b, "work"), { stage: "review", state: "running" });
  const flat = Board.parseBoard({ stages: [{ key: "work", states: [{ key: "work" }, { key: "rework" }] }, { key: "release", states: [{ key: "ready" }] }] });
  assert.deepEqual(Board.chainNeedsCell(flat, "work"), { stage: "work", state: "work" });
  assert.deepEqual(Board.chainNeedsCell(flat, "nope"), { stage: "work", state: "work" });
  assert.deepEqual(Board.chainNeedsCell(flat, "release"), { stage: "release", state: "ready" });
});

function makeRun(e, name, { state, torch, goal = "Done when: it works" }) {
  const dir = newRun({ goal, name, torchBody: torch || "# opener\n\n## Next   go\n## Where  /proj", cwd: e.proj });
  if (state === "live") writeFileSync(join(dir, "driver.pid"), String(process.pid));
  else if (state === "blocked") writeFileSync(join(dir, "gen-1.torch.md"), "# t\n\n## Next   BLOCKED: which branch?\n## Where  /proj\n");
  else if (state === "dead") writeFileSync(join(dir, "driver.pid"), "2147483646");
  else if (state === "stopped") writeFileSync(join(dir, "STOP"), "");
  else if (state === "done") writeFileSync(join(dir, "DONE"), "");
  return dir;
}

function ageRun(dir, days) {
  const t = new Date(Date.now() - days * 86400000);
  for (const f of readdirSync(dir)) utimesSync(join(dir, f), t, t);
}

function fixture({ provider = true } = {}) {
  const base = mkdtempSync(join(tmpdir(), "engram-chainlane-"));
  const cfg = join(base, "cfg"), proj = join(base, "proj");
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(proj, ".engram", "stash"), { recursive: true });
  const e = { base, cfg, proj };
  process.env.CLAUDE_CONFIG_DIR = cfg;
  const runs = {
    joinedLive: makeRun(e, "Joined live run", { state: "live" }),
    joinedBlocked: makeRun(e, "Joined blocked run", { state: "blocked" }),
    live: makeRun(e, "Loose live run", { state: "live" }),
    blocked: makeRun(e, "QA loose blocked run", { state: "blocked" }),
    dead: makeRun(e, "Loose dead run", { state: "dead" }),
    stopped: makeRun(e, "Loose stopped run", { state: "stopped" }),
    done: makeRun(e, "Loose done run", { state: "done" }),
    old: makeRun(e, "Loose old run", { state: "done" }),
  };
  ageRun(runs.old, 3);
  const since = new Date(Date.now() - 60000).toISOString();
  const card = (key, run, status) => ({ key, title: `Card ${key}`, status, place: place("review", "queued", {}, since), runs: [{ kind: "review", label: "review", status, run_dir: run }] });
  const items = [card("CARD-1", runs.joinedLive, "running"), card("CARD-2", runs.joinedBlocked, "blocked")];
  if (provider) {
    const script = join(base, "provider.mjs");
    writeFileSync(script, `process.stdout.write(${JSON.stringify(JSON.stringify({ title: "Cards", board: RAW_BOARD, items }))});\n`);
    writeFileSync(join(cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "Cards", command: [process.execPath, script] }] } }));
  }
  return { ...e, runs };
}

const shared = [];
after(async () => {
  const results = await Promise.allSettled(shared.map(async (s) => {
    try { await s.chrome?.close(); } finally {
      try { await s.dash?.stop(); } finally { rmSync(s.e.base, { recursive: true, force: true }); rmSync(s.profile, { recursive: true, force: true }); }
    }
  }));
  for (const r of results) if (r.status === "rejected") throw r.reason;
});

async function open(e) {
  const profile = mkdtempSync(join(tmpdir(), "engram-chrome-"));
  const s = { e, profile, dash: null, chrome: null };
  shared.push(s);
  s.dash = await bootDashboard(e);
  s.chrome = await bootChrome(profile);
  return openPage(s.chrome, s.dash.url + "&view=board");
}

const titles = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].filter((c) => !c.classList.contains("sk")).map((c) => c.querySelector(".bd-title").textContent)`;
const cellOf = (title) => `(() => { const c = [...document.querySelectorAll(".bd-card")].find((c) => c.querySelector(".bd-title").textContent === ${JSON.stringify(title)}); return c ? c.dataset.cell : null; })()`;

test("with a provider board, card-less runs get a chains lane and needing ones the needs lane; joined runs stay on their card", { skip }, async () => {
  const e = fixture();
  const page = await open(e);
  try {
    await page.until(`document.querySelectorAll(".bd-chain-lane .bd-card").length === 3`, "the chains lane");
    assert.deepEqual((await page.js(titles(".bd-chain-lane .bd-card"))).sort(), ["Loose done run", "Loose live run", "Loose stopped run"]);
    const laneCols = await page.js(`[...document.querySelectorAll(".bd-chain-lane .bd-cell")].map((c) => [...c.querySelectorAll(".bd-card .bd-title")].map((t) => t.textContent))`);
    assert.deepEqual(laneCols, [["Loose live run"], ["Loose stopped run"], ["Loose done run"]]);
    assert.deepEqual(await page.js(`[...document.querySelectorAll(".bd-chains .bd-vstates .bd-col span:first-child")].map((s) => s.textContent)`), ["Running", "Stopped", "Done today"]);

    assert.deepEqual((await page.js(titles(".bd-needs-lane .bd-card"))).sort(), ["Loose dead run", "QA loose blocked run"]);
    const needsCols = await page.js(`[...document.querySelectorAll(".bd-needs-lane .bd-cell")].map((c) => [c.dataset.dropCol, [...c.querySelectorAll(".bd-card .bd-title")].map((t) => t.textContent)])`);
    assert.deepEqual(needsCols.filter((c) => c[1].length), [["review/running", ["Loose dead run"]], ["qa/running", ["QA loose blocked run"]]]);

    assert.deepEqual((await page.js(titles(".bd-card"))).filter((t) => /^Card /.test(t)).sort(), ["Card CARD-1", "Card CARD-2"]);
    const all = await page.js(titles(".bd-card"));
    assert.equal(all.length, new Set(all).size, "no run or card appears twice on the board");
    assert.equal(all.filter((t) => /^Joined /.test(t)).length, 0, "a joined run is not a card of its own");
    const other = await page.js(`(document.querySelector(".bd-other") || { textContent: "" }).textContent`);
    for (const t of ["Joined live run", "Joined blocked run", "Loose live run", "Loose blocked run", "Loose dead run", "Loose stopped run", "Loose done run"]) assert.ok(!other.includes(t), `${t} is not in Other`);

    assert.equal(await page.js(`document.querySelector(".bd-chain-lane .bd-card").draggable`), false, "chain cards cannot be dragged");
    assert.equal(await page.js(`document.querySelectorAll(".bd-needs-lane .bd-card[draggable=true]").length`), 0, "needing chain cards cannot be dragged");
    assert.equal(await page.js(`document.querySelectorAll(".bd-flow-lane:not(.bd-chain-lane) .bd-card[draggable=true]").length`), 2, "the joined cards still drag");
  } finally {
    await page.close();
  }
});

test("the needs-you count and the chains filter include the lane", { skip }, async () => {
  const e = fixture();
  const page = await open(e);
  try {
    await page.until(`document.querySelectorAll(".bd-chain-lane .bd-card").length === 3`, "the chains lane");
    assert.match(await page.js(`document.querySelector('[data-vital="needs"]').textContent`), /^2 needs you/);
    assert.match(await page.js(`document.querySelector('[data-vital="running"]').textContent`), /^1 running/);
    await page.click(".tb-more");
    await page.click('[data-bf="kind"][data-v="chains"]');
    await page.until(`document.querySelectorAll(".bd-card:not(.sk)").length === 5`, "only chain cards");
    assert.equal(await page.js(`document.querySelectorAll(".bd-card:not(.sk)").length`), 5);
    await page.click('[data-bf="kind"][data-v="review"]');
    await page.until(`!document.querySelector(".bd-chain-lane")`, "the lane hidden by another kind");
  } finally {
    await page.close();
  }
});

test("dismissing a stopped chain from its card takes it off the board", { skip }, async () => {
  const e = fixture();
  const page = await open(e);
  try {
    await page.until(`document.querySelectorAll(".bd-chain-lane .bd-card").length === 3`, "the chains lane");
    await page.js(`(() => { const c = [...document.querySelectorAll(".bd-chain-lane .bd-card")].find((c) => c.querySelector(".bd-title").textContent === "Loose stopped run"); c.querySelector("[data-dismiss]").click(); })()`);
    await page.until(`document.querySelectorAll(".bd-chain-lane .bd-card").length === 2`, "the card gone");
    assert.equal(await page.js(`document.querySelectorAll(".bd-chain-lane [data-dismiss]").length`), 1, "only the done run is dismissable now; the live one is not");
  } finally {
    await page.close();
  }
});

test("with no work provider the built-in Local chains board is the chain board and there is no second lane", { skip }, async () => {
  const e = fixture({ provider: false });
  const page = await open(e);
  try {
    await page.until(`document.querySelectorAll(".bd-card:not(.sk)").length >= 7`, "the local board");
    assert.equal(await page.js(`document.querySelectorAll(".bd-chain-lane, .bd-chains").length`), 0);
    const all = await page.js(titles(".bd-card"));
    assert.equal(all.length, new Set(all).size);
    assert.ok(all.includes("Loose live run") && all.includes("Joined blocked run"));
  } finally {
    await page.close();
  }
});
