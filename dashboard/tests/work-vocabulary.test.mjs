// Work tab: a provider's declared vocabulary changes the words and the settled statuses the page uses. Drives the real dashboard in headless Chrome over CDP; skips when no Chrome is installed.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { skip, bootDashboard, bootChrome, openPage } from "./chrome-helpers.mjs";

const VOCABULARY = { settledStatuses: ["Shipped"], issueNoun: "Issue", reviewNoun: "PR", reviewsHeading: "Pull requests", cardHeading: "Ticket", searchPlaceholder: "Find tickets, PRs, runs", reviewAgentName: "Gatekeeper", reviewAgentPhases: { review: "Code", qa: "Verify" }, vulnNoun: "Weakness", dueLabel: "fix by", pollerName: "Scheduler", pollerWords: { slots: "Lanes", paused: "halted", resumed: "restarted", resume: "Restart", polled: "checked", next: "again" }, heldBy: "owned by" };
const AGENT_PHASES = { review: { phase: "reviewed", label: "Reviewed" }, qa: { phase: "waiting", label: "Waiting" }, steps: [{ key: "approved", track: "qa", label: "Approved", state: "done" }] };

const VULNS = {
  title: "Weaknesses",
  groups: [{ key: "app", name: "app", repo: "group/app", severity: "high", due: "2026-12-01", place: { stage: "claim", state: "claim", since: new Date().toISOString() }, children: [{ key: "VULN-1", title: "Bad lib", status: "Open", due: "2026-12-01" }] }],
};

function fixture(vocabulary, extra = {}) {
  const base = mkdtempSync(join(tmpdir(), "engram-vocab-"));
  const cfg = join(base, "cfg"), proj = join(base, "proj");
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(proj, ".engram", "stash"), { recursive: true });
  const card = (key, status) => ({ key, title: `Card ${key}`, url: `https://tracker.example/${key}`, status, children: [{ key: `app!${key.slice(-1)}`, url: `https://review.example/${key}`, status: "opened", runs: [{ label: "qa", status: "failed", tone: "bad", updated: new Date().toISOString() }] }] });
  const provider = join(base, "provider.mjs");
  writeFileSync(provider, `process.stdout.write(${JSON.stringify(JSON.stringify({ title: "Cards", ...(vocabulary ? { vocabulary } : {}), ...extra, items: [card("PROJ-1", "Shipped"), card("PROJ-2", "Done"), { ...card("PROJ-3", "Open"), reviewAgent: AGENT_PHASES }] }))});\n`);
  writeFileSync(join(cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "Cards", command: [process.execPath, provider] }] } }));
  return { base, cfg, proj };
}

const started = [];
after(async () => {
  const results = await Promise.allSettled(started.map(async (s) => {
    try { await s.chrome?.close(); } finally {
      try { await s.dash?.stop(); } finally { rmSync(s.e.base, { recursive: true, force: true }); rmSync(s.profile, { recursive: true, force: true }); }
    }
  }));
  for (const r of results) if (r.status === "rejected") throw r.reason;
});

async function openWork(vocabulary, extra, query = "") {
  const e = fixture(vocabulary, extra);
  const profile = mkdtempSync(join(tmpdir(), "engram-chrome-"));
  const s = { e, profile, dash: null, chrome: null };
  started.push(s);
  s.dash = await bootDashboard(e);
  s.chrome = await bootChrome(profile);
  const page = await openPage(s.chrome, s.dash.url + query);
  await page.until(`!!document.querySelector('[data-item="card:Cards:PROJ-1"], .bd-vc')`, "the cards");
  return page;
}

const sectionOf = (key) => `(document.querySelector('[data-item="card:Cards:${key}"]').closest(".stk-sec") || {}).className`;
const agent = `(() => ({ heading: document.querySelector(".rel-ra .rel-h").textContent, phases: [...document.querySelectorAll(".ra-phase > .muted")].map((e) => e.textContent), timeline: document.querySelector(".ra-strip").getAttribute("aria-label") }))()`;
const words = `(() => ({ find: document.querySelector("#find").placeholder, headings: [...document.querySelectorAll(".rel-h")].map((e) => e.textContent), copies: [...document.querySelectorAll("[data-copy]")].map((e) => e.title) }))()`;

test("with no declared vocabulary the page uses the built-in words and settled statuses", { skip }, async () => {
  const page = await openWork(null);
  try {
    assert.match(await page.js(sectionOf("PROJ-1")), /stk-needs/);
    assert.match(await page.js(sectionOf("PROJ-2")), /stk-recent/);
    await page.click('[data-item="card:Cards:PROJ-1"]');
    await page.until(`document.querySelectorAll(".rel-h").length === 2`, "the card's drawer");
    const w = await page.js(words);
    assert.equal(w.find, "Find cards, MRs, runs");
    assert.deepEqual(w.headings, ["Card", "Merge requests"]);
    assert.deepEqual(w.copies, ["Copy Tracker ID", "Copy Tracker link", "Copy MR ID", "Copy MR link"]);
  } finally {
    await page.close();
  }
});

test("a provider's declared vocabulary renames the links and changes which statuses are settled", { skip }, async () => {
  const page = await openWork(VOCABULARY);
  try {
    assert.match(await page.js(sectionOf("PROJ-1")), /stk-recent/);
    assert.match(await page.js(sectionOf("PROJ-2")), /stk-needs/);
    await page.click('[data-item="card:Cards:PROJ-1"]');
    await page.until(`document.querySelectorAll(".rel-h").length === 2`, "the card's drawer");
    const w = await page.js(words);
    assert.equal(w.find, "Find tickets, PRs, runs");
    assert.deepEqual(w.headings, ["Ticket", "Pull requests"]);
    assert.deepEqual(w.copies, ["Copy Issue ID", "Copy Issue link", "Copy PR ID", "Copy PR link"]);
  } finally {
    await page.close();
  }
});

test("the review agent's name and phase labels default to Reviewer, Review and QA", { skip }, async () => {
  const page = await openWork(null);
  try {
    await page.click('[data-item="card:Cards:PROJ-3"]');
    await page.until(`!!document.querySelector(".rel-ra")`, "the card's review agent section");
    assert.deepEqual(await page.js(agent), { heading: "Reviewer", phases: ["Review", "QA"], timeline: "Reviewer timeline" });
  } finally {
    await page.close();
  }
});

test("a provider's declared review agent name and phase labels reach the card drawer", { skip }, async () => {
  const page = await openWork(VOCABULARY);
  try {
    await page.click('[data-item="card:Cards:PROJ-3"]');
    await page.until(`!!document.querySelector(".rel-ra")`, "the card's review agent section");
    assert.deepEqual(await page.js(agent), { heading: "Gatekeeper", phases: ["Code", "Verify"], timeline: "Gatekeeper timeline" });
  } finally {
    await page.close();
  }
});

const VULN_BOARD = { stages: [{ key: "review", label: "Review", states: [{ key: "queued", label: "Queued" }] }], vulnStages: [{ key: "claim", label: "To claim" }] };
const vulnWords = `(() => ({ lane: document.querySelector(".bd-vulns .q-fold").textContent.replace("▾", "").trim(), label: document.querySelector(".bd-vuln-lane .bd-lab").textContent.trim(), tag: document.querySelector(".bd-vc .bd-tag-vuln").textContent, due: document.querySelectorAll(".bd-vc .bd-kr")[1].querySelector(".bd-meta").textContent, cardDue: document.querySelector(".bd-vc .v-due").textContent }))()`;
const kindLabels = `(() => { document.querySelector(".tb-more").click(); return [...document.querySelectorAll('#tb-menu [data-bf="kind"]')].map((e) => e.textContent); })()`;

test("the vulnerability lane, kind filter, tag and due copy default to the provider's vulns title, Vuln and due", { skip }, async () => {
  const page = await openWork(null, { board: VULN_BOARD, vulns: { ...VULNS, title: undefined } }, "&view=board");
  try {
    await page.until(`!!document.querySelector(".bd-vc")`, "the vulnerability lane");
    assert.deepEqual(await page.js(vulnWords), { lane: "Vulns 1", label: "Vulns 1", tag: "Vuln", due: "due 2026-12-01", cardDue: "due 2026-12-01" });
    assert.ok((await page.js(kindLabels)).includes("Vulns"));
  } finally {
    await page.close();
  }
});

test("a provider's declared vulns title and vulnerability words reach the lane, the kind filter, the tag and the due copy", { skip }, async () => {
  const page = await openWork(VOCABULARY, { board: VULN_BOARD, vulns: VULNS }, "&view=board");
  try {
    await page.until(`!!document.querySelector(".bd-vc")`, "the vulnerability lane");
    assert.deepEqual(await page.js(vulnWords), { lane: "Weaknesses 1", label: "Weaknesses 1", tag: "Weakness", due: "fix by 2026-12-01", cardDue: "fix by 2026-12-01" });
    assert.ok((await page.js(kindLabels)).includes("Weaknesses"));
  } finally {
    await page.close();
  }
});

const POLLER_BOARD = {
  stages: [{ key: "review", label: "Review", states: [{ key: "queued", label: "Queued" }] }],
  capacity: { running: 1, max: 3, paused: true, holds: [{ resource: "emulator:1", card: "PROJ-9" }], lastPoll: new Date(Date.now() - 120000).toISOString(), nextPoll: new Date(Date.now() + 120000).toISOString() },
  poller: { pause: { action: "pause", arg: "poller" }, resume: { action: "resume", arg: "poller" } },
};
const pollerWords = `(() => { document.querySelector(".tb-more").click(); return { banner: document.querySelector("#bd-banner").textContent, heading: [...document.querySelectorAll("#tb-menu .tbm-h")].pop().textContent, slots: document.querySelector("#tb-menu .bd-slots").textContent, state: document.querySelector("#tb-menu .bd-poll").textContent, times: document.querySelector("#tb-menu .bd-poll + .muted").textContent.replace(/\\d.*?(?=,|$)/g, "#"), button: document.querySelector("#tb-menu [data-pact]").textContent, hold: document.querySelector(".bd-hold").title, vital: document.querySelector('[data-vital="running"]').title }; })()`;

test("the poller and hold copy default to the words the page always used", { skip }, async () => {
  const page = await openWork(null, { board: POLLER_BOARD });
  try {
    await page.until(`!!document.querySelector(".bd-hold")`, "the held resource");
    assert.deepEqual(await page.js(pollerWords), { banner: "Poller paused \u2014 no new runs start until resumedResume", heading: "Poller", slots: "Slots 1 / 3", state: "Poller paused", times: "polled #, next #", button: "Resume", hold: "emulator:1 held by PROJ-9", vital: "emulator:1 held by PROJ-9" });
  } finally {
    await page.close();
  }
});

test("a provider's declared poller name, words and hold word reach the banner, the strip, the hold tooltips", { skip }, async () => {
  const page = await openWork(VOCABULARY, { board: POLLER_BOARD });
  try {
    await page.until(`!!document.querySelector(".bd-hold")`, "the held resource");
    assert.deepEqual(await page.js(pollerWords), { banner: "Scheduler halted \u2014 no new runs start until restartedRestart", heading: "Scheduler", slots: "Lanes 1 / 3", state: "Scheduler halted", times: "checked #, again #", button: "Restart", hold: "emulator:1 owned by PROJ-9", vital: "emulator:1 owned by PROJ-9" });
  } finally {
    await page.close();
  }
});
