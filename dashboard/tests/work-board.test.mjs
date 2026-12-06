// Work board: the terminal finished column scrolls its own overflow and never sets a lane's height. Drives the real dashboard in headless Chrome over CDP; skips when no Chrome is installed.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { skip, bootDashboard, bootChrome, openPage } from "./chrome-helpers.mjs";
import { RAW_BOARD, place } from "./board-helpers.mjs";

const BOARD = { ...RAW_BOARD, owners: [{ key: "reviewer", label: "Reviewer" }, { key: "local", label: "Local" }] };

function items() {
  const out = [], since = new Date(Date.now() - 60000).toISOString();
  const card = (key, owner, stage, state) => out.push({ key, title: `Card ${key}`, status: "In Progress", place: place(stage, state, { owner }, since) });
  for (let i = 0; i < 3; i++) card(`PROJ-${100 + i}`, "reviewer", "review", "queued");
  for (let i = 0; i < 30; i++) card(`PROJ-${200 + i}`, "reviewer", "release", "ready");
  for (let i = 0; i < 20; i++) card(`PROJ-${300 + i}`, "local", "release", "ready");
  return out;
}

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "engram-board-"));
  const cfg = join(base, "cfg"), proj = join(base, "proj");
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(proj, ".engram", "stash"), { recursive: true });
  const provider = join(base, "provider.mjs");
  writeFileSync(provider, `process.stdout.write(${JSON.stringify(JSON.stringify({ title: "Cards", board: BOARD, items: items() }))});\n`);
  writeFileSync(join(cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "Cards", command: [process.execPath, provider] }] } }));
  return { base, cfg, proj };
}

let shared = null;
after(async () => {
  if (!shared) return;
  try { await shared.chrome?.close(); } finally {
    try { await shared.dash?.stop(); } finally {
      rmSync(shared.e.base, { recursive: true, force: true }); rmSync(shared.profile, { recursive: true, force: true });
    }
  }
});

const measure = `(() => {
  const lane = (k) => document.querySelector(".bd-own-" + k);
  const read = (k) => {
    const row = lane(k);
    const rel = row.querySelector(".bd-cell-released");
    const wrap = rel.querySelector(".bd-rel");
    const others = [...row.querySelectorAll(".bd-cell:not(.bd-cell-released)")];
    const content = Math.max(0, ...others.map((c) => { const cards = c.querySelectorAll(".bd-card"); if (!cards.length) return 0; return cards[cards.length - 1].getBoundingClientRect().bottom - c.getBoundingClientRect().top + 5; }));
    wrap.scrollTop = 120;
    return {
      rowH: row.getBoundingClientRect().height, content, marked: row.querySelectorAll(".bd-cell-released").length,
      relCol: rel.dataset.dropCol || null, lastCol: [...row.querySelectorAll(".bd-cell")].pop().dataset.dropCol || null,
      scrollH: wrap.scrollHeight, clientH: wrap.clientHeight, overflowY: getComputedStyle(wrap).overflowY, scrolled: wrap.scrollTop,
      relPos: getComputedStyle(rel).position, wrapPos: getComputedStyle(wrap).position, cards: wrap.querySelectorAll(".bd-card").length,
    };
  };
  return { reviewer: read("reviewer"), local: read("local") };
})()`;

test("the terminal finished column does not set the lane height and scrolls its own cards", { skip }, async () => {
  const e = fixture();
  const profile = mkdtempSync(join(tmpdir(), "engram-chrome-"));
  shared = { e, profile, dash: null, chrome: null };
  shared.dash = await bootDashboard(e);
  shared.chrome = await bootChrome(profile);
  const page = await openPage(shared.chrome, shared.dash.url + "&view=board");
  try {
    await page.until(`document.querySelectorAll(".bd-own-reviewer.bd-own-agent .bd-cell-released .bd-card").length === 30`, "the board");
    const m = await page.js(measure);
    const s = m.reviewer, l = m.local;
    assert.equal(s.marked, 1);
    assert.equal(s.relCol, s.lastCol);
    assert.equal(s.relCol, "release/ready");
    assert.equal(s.cards, 30);
    assert.equal(s.relPos, "relative");
    assert.equal(s.wrapPos, "absolute");
    assert.equal(s.overflowY, "auto");
    assert.ok(s.content > 150, "fixture: the tallest other column outgrows the floor, got " + s.content);
    assert.ok(Math.abs(s.rowH - s.content) < 16, `lane height ${s.rowH} tracks the tallest other column ${s.content}`);
    assert.ok(s.scrollH > s.clientH * 3, `Released overflows its cell: ${s.scrollH} in ${s.clientH}`);
    assert.ok(s.scrolled > 0, "Released scrolls");
    assert.equal(l.cards, 20);
    assert.ok(l.rowH >= 150, `a lane holding only Released cards keeps a floor, got ${l.rowH}`);
    assert.ok(l.scrollH > l.clientH, "Released still scrolls when it is the lane's only content");
  } finally {
    await page.close();
  }
});
