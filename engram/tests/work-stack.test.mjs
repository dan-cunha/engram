// Work stack: Recent is a plain history list, Needs you carries one action, and Now hides its controls until hover or focus without shifting layout. Drives the real dashboard in headless Chrome over CDP; skips when no Chrome is installed.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { skip, bootDashboard, bootChrome, openPage } from "./chrome-helpers.mjs";
import { RAW_BOARD, place } from "./board-helpers.mjs";

function items() {
  const since = new Date(Date.now() - 60000).toISOString();
  const url = (k) => "https://jira.example/browse/" + k;
  const card = (key, pl, extra = {}) => ({ key, title: `Card ${key}`, status: "In Progress", url: url(key), cost: 4.5, place: pl, ...extra });
  return [
    card("PROJ-1", place("review", "running", {}, since)),
    card("PROJ-2", place("qa", "running", {}, since)),
    card("PROJ-3", place("qa", "verdict", { needs: true, reason: "QA needs a human review" }, since)),
    card("PROJ-4", place("release", "ready", {}, since)),
    card("PROJ-5", place("release", "ready", {}, since)),
  ];
}

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "engram-stack-"));
  const cfg = join(base, "cfg"), proj = join(base, "proj");
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(proj, ".engram", "stash"), { recursive: true });
  const provider = join(base, "provider.mjs");
  writeFileSync(provider, `process.stdout.write(${JSON.stringify(JSON.stringify({ title: "Cards", board: RAW_BOARD, items: items() }))});\n`);
  writeFileSync(join(cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "Cards", command: [process.execPath, provider] }] } }));
  return { base, cfg, proj };
}

let shared = null;
after(async () => {
  if (!shared) return;
  try { await shared.chrome?.close(); } finally {
    try { await shared.dash?.stop(); } finally {
      for (const d of [shared.e.base, shared.profile]) rmSync(d, { recursive: true, force: true });
    }
  }
});

const NOW_ROW = `.stk-now .stk-row`;
const opacity = (sel) => `getComputedStyle(document.querySelector(${JSON.stringify(sel)})).opacity`;
const rect = (sel) => `JSON.stringify(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect().toJSON())`;

test("stack sections carry different weights and Now reveals its controls on hover and focus without layout shift", { skip }, async () => {
  const e = fixture();
  const profile = mkdtempSync(join(tmpdir(), "engram-chrome-"));
  shared = { e, profile, dash: null, chrome: null };
  shared.dash = await bootDashboard(e);
  shared.chrome = await bootChrome(profile);
  const page = await openPage(shared.chrome, shared.dash.url + "&tab=work&view=stack");
  try {
    await page.until(`document.querySelectorAll(".stk-now .stk-row").length === 2 && document.querySelectorAll(".stk-recent .stk-row").length === 2`, "the stack");

    const recent = await page.js(`(() => { const rows = [...document.querySelectorAll(".stk-recent .stk-row")]; return { buttons: rows.reduce((n, r) => n + r.querySelectorAll("button,a").length, 0), text: rows.map((r) => r.innerText).join(" "), borders: rows.map((r) => getComputedStyle(r).borderTopWidth + "|" + getComputedStyle(r).backgroundColor), chips: rows.map((r) => r.querySelectorAll(".stk-tags > *").length) }; })()`);
    assert.equal(recent.buttons, 0);
    assert.doesNotMatch(recent.text, /\$/);
    assert.deepEqual(recent.chips, [1, 1]);
    assert.ok(recent.borders.every((b) => b.endsWith("rgba(0, 0, 0, 0)")), "Recent rows have no fill: " + recent.borders);

    const needs = await page.js(`document.querySelectorAll(".stk-needs .stk-row .stk-qa > *").length`);
    assert.ok(needs <= 1, "Needs you carries at most one action, got " + needs);

    assert.ok(await page.js(`document.querySelector(".stk-now .stk-steps").getBoundingClientRect().width <= 720`), "the stepper is capped");

    const qa = `${NOW_ROW} .stk-qa`;
    assert.ok(await page.js(`document.querySelectorAll("${NOW_ROW} .stk-qa a").length > 0`), "fixture: Now rows carry a control");
    assert.equal(await page.js(opacity(qa)), "0");
    const rest = await page.js(rect(NOW_ROW));
    const restQa = await page.js(rect(qa));

    await page.hover(NOW_ROW);
    await page.until(`${opacity(qa)} === "1"`, "hover to reveal the controls");
    assert.equal(await page.js(rect(NOW_ROW)), rest);
    assert.equal(await page.js(rect(qa)), restQa);

    await page.hover(".stk-recent .stk-row");
    await page.until(`${opacity(qa)} === "0"`, "the controls to hide again");

    await page.js(`document.querySelector("${qa} a").focus()`);
    await page.until(`${opacity(qa)} === "1"`, "focus to reveal the controls");
    assert.equal(await page.js(`getComputedStyle(document.querySelector("${qa} a")).visibility`), "visible");
    assert.equal(await page.js(rect(NOW_ROW)), rest);
  } finally {
    await page.close();
  }
});
