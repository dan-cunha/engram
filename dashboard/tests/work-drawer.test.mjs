// Work tab: a card click opens its focus panel in place, with the chain run mounted there when the card has one. Drives the real dashboard in headless Chrome over CDP; skips when no Chrome is installed.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { skip, sleep, bootDashboard, bootChrome, openPage } from "./chrome-helpers.mjs";
import { projectKey } from "../../chain/lib/project-key.mjs";

const OLD = "20261012-100000", NEW = "20261013-100000";

const BASE = realpathSync(mkdtempSync(join(tmpdir(), "engram-drawer-")));
const SLUG = projectKey(join(BASE, "proj"));

function fixture() {
  const base = BASE;
  const cfg = join(base, "cfg"), proj = join(base, "proj");
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(proj, ".engram", "stash"), { recursive: true });
  const dirs = {};
  for (const [run, started] of [[OLD, "2026-10-12T10:00:00Z"], [NEW, "2026-10-13T10:00:00Z"]]) {
    const dir = join(cfg, "chain", SLUG, run);
    mkdirSync(join(dir, "tools"), { recursive: true });
    writeFileSync(join(dir, "run.json"), JSON.stringify({ goal: `Done when: ${run} holds`, check: null, cwd: proj, started, budgets: { gen_wall_clock_hours: 3 } }));
    writeFileSync(join(dir, "gen-0.torch.md"), "# opener\n\n## Next   step one\n");
    writeFileSync(join(dir, "gen-1.jsonl"), JSON.stringify({ type: "system", subtype: "init", session_id: "cccccccc-3333-4333-8333-cccccccccccc", model: "claude-test" }) + "\n");
    writeFileSync(join(dir, "driver.log"), `${started} generation 1 attempt 1: launching from gen-0.torch.md, cut 1000\n`);
    dirs[run] = dir;
  }
  const provider = join(base, "provider.mjs");
  writeFileSync(provider, `process.stdout.write(${JSON.stringify(JSON.stringify({
    title: "Cards",
    items: [
      { key: "PROJ-1", title: "Has runs", status: "In Progress", children: [{ key: "app!1", runs: [{ label: "a", status: "done", run_dir: dirs[OLD] }, { label: "b", status: "done", run_dir: dirs[NEW] }] }] },
      { key: "PROJ-2", title: "Has none", status: "In Progress" },
    ],
  }))});\n`);
  writeFileSync(join(cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "Cards", command: [process.execPath, provider] }] } }));
  return { base, cfg, proj };
}

const drawerOpen = `document.querySelector("#work.open") && !document.querySelector("#wf").inert`;
const onWork = `!!document.querySelector("#work") && !document.querySelector("#chains") && !document.querySelector('[data-tab="chains"]')`;
const chainIn = (run) => `!!document.querySelector("#wf #wf-chain:not([hidden]) #chain") && new URLSearchParams(location.hash.slice(1)).get("run") === ${JSON.stringify(run)}`;
const CARD1 = "card:Cards:PROJ-1", CARD2 = "card:Cards:PROJ-2";

let shared = null;
async function withDashboard(fn) {
  if (!shared) {
    const e = fixture();
    const profile = mkdtempSync(join(tmpdir(), "engram-chrome-"));
    shared = { e, profile, dash: null, chrome: null };
    shared.dash = await bootDashboard(e);
    shared.chrome = await bootChrome(profile);
  }
  const pages = [];
  try {
    await fn({ open: async (hash = "") => { const p = await openPage(shared.chrome, shared.dash.url + hash); pages.push(p); return p; } });
  } finally {
    for (const p of pages) await p.close();
  }
}

after(async () => {
  if (!shared) return;
  try { await shared.chrome?.close(); } finally {
    try { await shared.dash?.stop(); } finally {
      rmSync(shared.e.base, { recursive: true, force: true }); rmSync(shared.profile, { recursive: true, force: true });
    }
  }
});

const cardSel = (key) => `[data-item="${key}"]`;
const boardReady = (key) => `!!document.querySelector('${cardSel(key)}')`;

test("clicking a card that has runs opens its drawer on the Work tab", { skip }, async () => {
  await withDashboard(async (d) => {
    const page = await d.open();
    await page.until(boardReady(CARD1), "the board");
    await page.click(cardSel(CARD1));
    await page.until(drawerOpen, "the drawer");
    assert.equal(await page.js(onWork), true);
    assert.match(await page.js("location.hash"), /tab=work/);
    assert.match(decodeURIComponent(await page.js("location.hash")), new RegExp(`item=${CARD1}`));
    assert.match(await page.js(`document.querySelector("#wf").innerText`), /Has runs/);
    await page.js(`document.querySelector('[data-dr="close"]').click()`);
    await page.until(`!document.querySelector("#work.open")`, "the drawer to close");
    assert.equal(await page.js(onWork), true);
  });
});

test("a card without runs still opens its drawer and shows no run button", { skip }, async () => {
  await withDashboard(async (d) => {
    const page = await d.open("&view=board");
    await page.until(boardReady(CARD2), "the board");
    await page.click(cardSel(CARD2));
    await page.until(drawerOpen, "the drawer");
    assert.equal(await page.js(`document.querySelectorAll('#wf [data-ch="run"]').length`), 0);
    assert.match(await page.js(`document.querySelector("#wf").innerText`), /No chain run is working on this card/);
  });
});

test("Work opens as a stack; the menu's Board toggle shows the matrix and the choice is saved", { skip }, async () => {
  await withDashboard(async (d) => {
    const page = await d.open();
    await page.until(`document.querySelectorAll(".stk-sec").length === 3 && !document.querySelector("#wb.loading")`, "the stack");
    assert.equal(await page.js(`document.getElementById("bd-grid").innerHTML`), "");
    assert.match(await page.js("location.hash"), /view=stack/);
    await page.click(".tb-more");
    await page.click('[data-sview="board"]');
    await page.until(`document.querySelectorAll(".stk-sec").length === 0 && !!document.querySelector("#bd-other .bd-lh")`, "the matrix lanes");
    assert.match(await page.js("location.hash"), /view=board/);
    assert.equal(await page.js(`JSON.parse(localStorage.getItem("engram-admin-prefs:v1")).view`), "board");
    await page.click('[data-sview="stack"]');
    await page.until(`document.querySelectorAll(".stk-sec").length === 3`, "the stack again");
  });
});

test("an #item= link to a card with runs opens the drawer and stays on Work", { skip }, async () => {
  await withDashboard(async (d) => {
    const page = await d.open(`&tab=work&item=${encodeURIComponent(CARD1)}`);
    await page.until(drawerOpen, "the drawer");
    await page.until(`document.querySelector("#wf").innerText.includes("Has runs")`, "the card in the drawer");
    await sleep(500);
    assert.equal(await page.js(onWork), true);
    assert.equal(await page.js(drawerOpen), true);
  });
});

test("a card with runs mounts its picked run in the focus panel, docked, and the details switch runs in place", { skip }, async () => {
  await withDashboard(async (d) => {
    const page = await d.open();
    await page.until(boardReady(CARD1), "the board");
    await page.click(cardSel(CARD1));
    await page.until(drawerOpen, "the drawer");
    await page.until(chainIn(`${SLUG}/${NEW}`), "the newest run in the panel");
    assert.equal(await page.js(`document.querySelector("#work").classList.contains("wide")`), false);
    assert.equal(await page.js(`document.querySelectorAll("#wf [data-ch=run]").length`), 0);
    await page.click(`#wf [data-ch="details"]`);
    await page.until(`document.querySelectorAll('#wf .rd [data-ch="run"]').length === 2`, "a Runs row per run");
    await page.click(`#wf .rd [data-ch="run"][data-v="${SLUG}/${OLD}"]`);
    await page.until(chainIn(`${SLUG}/${OLD}`), "the older run in the panel");
    assert.equal(await page.js(onWork), true);
    assert.match(await page.js("location.hash"), /tab=work/);
    await page.js(`document.querySelector('[data-dr="close"]').click()`);
    await page.until(`!document.querySelector("#work.open")`, "the panel to close");
    assert.equal(await page.js(`new URLSearchParams(location.hash.slice(1)).has("run") || new URLSearchParams(location.hash.slice(1)).has("gen")`), false);
  });
});

test("the drawer docks at a side-panel width beside the list; maximizing is saved and reused", { skip }, async () => {
  await withDashboard(async (d) => {
    const page = await d.open("&view=board");
    await page.until(boardReady(CARD2), "the board");
    await page.click(cardSel(CARD2));
    await page.until(drawerOpen, "the drawer");
    assert.equal(await page.js(`document.querySelector("#work").classList.contains("docked")`), true);
    const w = await page.js(`document.querySelector("#wf").getBoundingClientRect().width`);
    assert.ok(w >= 420 && w <= 520, "side-panel width, got " + w);
    await page.click('[data-dr="wide"]');
    await page.until(`document.querySelector("#work").classList.contains("wide")`, "the maximized panel");
    assert.equal(await page.js(`JSON.parse(localStorage.getItem("engram-admin-prefs:v1")).wide`), true);
    const again = await d.open("&view=board&item=" + encodeURIComponent(CARD2));
    await again.until(`document.querySelector("#work.open.wide")`, "the saved maximized state");
    await again.click('[data-dr="wide"]');
    await again.until(`!document.querySelector("#work.wide")`, "back to docked");
    assert.equal(await again.js(`JSON.parse(localStorage.getItem("engram-admin-prefs:v1")).wide`), false);
  });
});

test("a card without runs keeps the plain panel at the narrow width", { skip }, async () => {
  await withDashboard(async (d) => {
    const page = await d.open("&view=board");
    await page.until(boardReady(CARD2), "the board");
    await page.click(cardSel(CARD2));
    await page.until(drawerOpen, "the drawer");
    assert.equal(await page.js(`document.querySelector("#work").classList.contains("wide")`), false);
    assert.equal(await page.js(`document.querySelector("#wf-chain").hidden`), true);
  });
});

for (const tab of ["work", "chains", "chain"]) {
  test(`a #tab=${tab}&run= link opens that run in the Work focus panel`, { skip }, async () => {
    await withDashboard(async (d) => {
      const page = await d.open(`&tab=${tab}&run=${encodeURIComponent(`${SLUG}/${NEW}`)}`);
      await page.until(drawerOpen, "the panel");
      await page.until(chainIn(`${SLUG}/${NEW}`), "the run");
      assert.equal(await page.js(onWork), true);
      assert.match(await page.js("location.hash"), /tab=work/);
    });
  });
}

test("the run panel survives a tab round-trip, Escape closes it, and run polling stops once it is closed", { skip }, async () => {
  await withDashboard(async (d) => {
    const page = await d.open();
    await page.until(boardReady(CARD1), "the board");
    await page.click(cardSel(CARD1));
    await page.until(chainIn(`${SLUG}/${NEW}`), "the run in the panel");
    await page.js(`document.querySelector('[data-tab="sessions"]').click()`);
    await page.until(`!document.querySelector("#work")`, "the Sessions tab");
    assert.equal(await page.js(`new URLSearchParams(location.hash.slice(1)).has("run")`), false);
    await page.js(`document.querySelector('[data-tab="work"]').click()`);
    await page.until(chainIn(`${SLUG}/${NEW}`), "the run back in the panel");
    assert.equal(await page.js(`!!document.querySelector("#wf #chain .rh-name")`), true);
    const detailCalls = `performance.getEntriesByType("resource").filter((e) => new RegExp("/api/chain/run/" + ${JSON.stringify(SLUG)} + "/[^/]+$").test(e.name)).length`;
    assert.equal(await page.js("document.hidden"), false, "a hidden page never polls");
    const open = await page.js(detailCalls);
    for (let i = 0; i < 100 && (await page.js(detailCalls)) <= open; i++) await sleep(100);
    assert.ok(await page.js(detailCalls) > open, "an open run keeps polling");
    await page.js(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await page.until(`!document.querySelector("#work.open")`, "Escape to close the panel");
    assert.equal(await page.js(`new URLSearchParams(location.hash.slice(1)).has("run")`), false);
    const closed = await page.js(detailCalls);
    await sleep(8000);
    assert.equal(await page.js(detailCalls), closed);
  });
});
