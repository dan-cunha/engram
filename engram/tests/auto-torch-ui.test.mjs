// Work tab: an auto-torch run shows its parked steps as "Waiting on you" and offers Stop while armed. Drives the real dashboard in headless Chrome; skips when no Chrome is installed.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { skip, bootDashboard, bootChrome, openPage } from "./chrome-helpers.mjs";
import { projectKey } from "../../chain/lib/project-key.mjs";

const LIVE = "20261120-100000", WAITING = "20261119-100000", CAPPED = "20261118-100000", CAPPED_WAITING = "20261117-100000";

const FIXTURES = realpathSync(mkdtempSync(join(tmpdir(), "engram-atui-")));
const baseOf = (capped) => join(FIXTURES, capped ? "capped" : "plain");
const slugOf = (capped) => projectKey(join(baseOf(capped), "proj"));

function fixture({ capped = false } = {}) {
  const base = baseOf(capped);
  const cfg = join(base, "cfg"), proj = join(base, "proj");
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(proj, ".engram", "stash"), { recursive: true });
  const key = "WAVETERM_BLOCKID=blk-ui";
  const make = (run, started, extra) => {
    const dir = join(cfg, "chain", slugOf(capped), run);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "run.json"), JSON.stringify({ kind: "autotorch", paneKey: key, goal: "Run the migration tests.", cwd: proj, started, max_chain: 10 }));
    writeFileSync(join(dir, "gen-1.torch.md"), "# migrate\n\n## Next\nRun the migration tests.\n");
    writeFileSync(join(dir, "gen-1.session.json"), JSON.stringify({ n: 1, session: "s1", cwd: proj, ts: Date.parse(started) }));
    writeFileSync(join(dir, "gen-2.session.json"), JSON.stringify({ n: 2, session: "s2", cwd: proj, ts: Date.now() }));
    extra(dir);
    return dir;
  };
  const liveDir = make(LIVE, "2026-11-20T10:00:00Z", () => {});
  make(WAITING, "2026-11-19T10:00:00Z", (dir) => {
    writeFileSync(join(dir, "parked.jsonl"), JSON.stringify({ gen: 2, text: "Next: push main to GitLab.", ts: Date.now() }) + "\n");
    writeFileSync(join(dir, "ENDED"), JSON.stringify({ reason: "parked", gens: 2, ts: Date.now() }));
  });
  if (capped) make(CAPPED, "2026-11-18T10:00:00Z", (dir) => {
    writeFileSync(join(dir, "parked.jsonl"), JSON.stringify({ gen: 2, text: "Next 🔦 (migrate): run the tests.", ts: Date.now(), cutByCap: true }) + "\n");
    writeFileSync(join(dir, "ENDED"), JSON.stringify({ reason: "cap", gens: 2, ts: Date.now() }));
  });
  if (capped) make(CAPPED_WAITING, "2026-11-17T10:00:00Z", (dir) => {
    writeFileSync(join(dir, "parked.jsonl"), [
      { gen: 1, text: "Next: merge the MR.", ts: Date.now() },
      { gen: 2, text: "Next 🔦 (migrate): run the tests.", ts: Date.now(), cutByCap: true },
    ].map((e) => JSON.stringify(e)).join("\n") + "\n");
    writeFileSync(join(dir, "ENDED"), JSON.stringify({ reason: "cap", gens: 2, ts: Date.now() }));
  });
  mkdirSync(join(cfg, "engram-autofire"), { recursive: true });
  writeFileSync(join(cfg, "engram-autofire", `${createHash("sha256").update(key).digest("hex").slice(0, 16)}.json`), JSON.stringify({ version: 2, armed: true, run: liveDir, gen: 2, session: "s2", parked: [{ text: "Next: open an MR.", ts: Date.now() }] }));
  return { base, cfg, proj };
}

let shared = null, sharedCapped = null;
async function withPage(hash, fn, { capped = false } = {}) {
  if (!shared) {
    const profile = mkdtempSync(join(tmpdir(), "engram-chrome-"));
    shared = { profile, chrome: null, booting: null };
    shared.booting = bootChrome(profile).then((chrome) => { shared.chrome = chrome; });
  }
  await shared.booting;
  if (capped && !sharedCapped) sharedCapped = await bootDashboard(fixture({ capped: true }));
  if (!capped && !shared.dash) shared.dash = await bootDashboard(fixture());
  const page = await openPage(shared.chrome, (capped ? sharedCapped : shared.dash).url + hash);
  try { await fn(page); } finally { await page.close(); }
}

after(async () => {
  try { await shared?.chrome?.close(); } finally {
    try { await Promise.all([shared?.dash?.stop(), sharedCapped?.stop()]); } finally {
      if (shared) rmSync(shared.profile, { recursive: true, force: true });
      rmSync(FIXTURES, { recursive: true, force: true });
    }
  }
});

const runHash = (run, capped = false) => `&tab=work&run=${encodeURIComponent(`${slugOf(capped)}/${run}`)}`;

test("a live armed run shows its open parked step, the generation, and Stop but no message box", { skip }, async () => {
  await withPage(runHash(LIVE), async (page) => {
    await page.until(`document.querySelector('#wf [data-ch="stop"]')`, "the Stop button");
    const text = await page.js(`document.querySelector("#wf").innerText`);
    assert.match(text, /Waiting on you/);
    assert.match(text, /open an MR\./);
    assert.match(text, /generation 2\/10/);
    assert.equal(await page.js(`!!document.querySelector("#wf #ch-message")`), false);
  });
});

test("a run that ended on a parked step lists it under Waiting on you, with Clear and no Resume", { skip }, async () => {
  await withPage(runHash(WAITING), async (page) => {
    await page.until(`document.querySelector('#wf [data-ch="clear"]')`, "the Clear button");
    const text = await page.js(`document.querySelector("#wf").innerText`);
    assert.match(text, /Waiting on you/);
    assert.match(text, /push main to GitLab\./);
    assert.equal(await page.js(`!!document.querySelector('#wf [data-ch="resume"]')`), false);
    assert.equal(await page.js(`!!document.querySelector('#wf [data-ch="stop"]')`), false);
  });
});

test("a run whose held torch the cap cut tags it \"cut by max_chain\" and does not call it Waiting on you", { skip }, async () => {
  await withPage(runHash(CAPPED, true), async (page) => {
    await page.until(`document.querySelector('#wf [data-ch="clear"]')`, "the Clear button");
    const text = await page.js(`document.querySelector("#wf").innerText`);
    assert.match(text, /run the tests\./);
    assert.match(text, /cut by max_chain/);
    assert.doesNotMatch(text, /Waiting on you/);
  }, { capped: true });
});

test("the Work board puts a run that ended on a parked step in Needs you", { skip }, async () => {
  await withPage("&tab=work", async (page) => {
    await page.until(`document.body.innerText.includes("Run the migration tests")`, "the runs on the board");
    assert.match(await page.js(`document.body.innerText`), /\b1 needs you\b|1\s*needs you/i);
  });
});

test("on the Work board a cap-ended run needs you only when an ordinary parked step is waiting, not for a cap-cut one", { skip }, async () => {
  await withPage("&tab=work", async (page) => {
    await page.until(`document.querySelectorAll(".stk-needs .stk-row").length > 0`, "the Needs you rows");
    const needing = await page.js(`[...document.querySelectorAll(".stk-needs .stk-row")].map((r) => r.dataset.item).sort()`);
    assert.deepEqual(needing, [`card:Local chains:${slugOf(true)}/${CAPPED_WAITING}`, `card:Local chains:${slugOf(true)}/${WAITING}`]);
  }, { capped: true });
});
