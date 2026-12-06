// Findings tab: the words and columns a findings provider declares (and the Work nouns it reuses) reach the table, its drill-down and the text around them. Drives the real dashboard in headless Chrome over CDP; skips when no Chrome is installed.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { skip, bootDashboard, bootChrome, openPage } from "./chrome-helpers.mjs";

const ROW = {
  reviewed: 1, reviews: 2, meanRounds: 2, findings: 3, perMr: 3,
  severity: { "❌": 2, "⚠️": 1, "💡": 0 },
  outcome: { "fixed-verified": 1, tracked: 1, declined: 0, withdrawn: 0, downgraded: 0, rejected: 0, "reason needed": 0, "resolved-no-disposition": 0, open: 1 },
  humanReplies: 0, slashCommands: 0,
};
const FINDINGS = {
  total: { ...ROW, rounds: { 2: 1 }, preExisting: 0 },
  weeks: [{ week: "2026-11-09", ...ROW }],
  days: [{
    day: "2026-11-10", ...ROW,
    cards: [{
      card: "PROJ-1", cardUrl: "https://tracker.example/PROJ-1", ...ROW,
      mrs: [{ mr: "svc!12", url: "https://review.example/svc/12" }],
      threads: [{ severity: "❌", title: "Null deref", url: "https://review.example/t/1", mr: "svc!12", mrUrl: "https://review.example/svc/12", at: "2026-11-10T10:00:00Z", outcome: "fixed-verified" }],
    }],
  }],
};
const WORK_VOCABULARY = { issueNoun: "Issue", reviewNoun: "PR" };
const FINDINGS_VOCABULARY = {
  reviewNoun: "Patch", reviewHost: "Gitea", findingsHeading: "Defects", findingsExplainer: "Counted per day, then per ticket.",
  findingsColumns: [
    { label: "Bugs", tip: "Bugs found", group: "Counts", from: "row", keys: ["findings"] },
    { label: "Closed", tip: "Fixed or tracked", group: "After", from: "outcome", keys: ["fixed-verified", "tracked"] },
  ],
};

function fixture(workVocabulary, findingsVocabulary) {
  const base = mkdtempSync(join(tmpdir(), "engram-fvocab-"));
  const cfg = join(base, "cfg"), proj = join(base, "proj");
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(proj, ".engram", "stash"), { recursive: true });
  const work = join(base, "work.mjs");
  writeFileSync(work, `process.stdout.write(${JSON.stringify(JSON.stringify({ title: "Cards", ...(workVocabulary ? { vocabulary: workVocabulary } : {}), items: [{ key: "PROJ-1", title: "Card", status: "Open", children: [{ key: "app!1", status: "opened", runs: [{ label: "qa", status: "failed", tone: "bad", updated: new Date().toISOString() }] }] }] }))});\n`);
  const findings = join(base, "findings.mjs");
  writeFileSync(findings, `process.stdout.write(${JSON.stringify(JSON.stringify({ ...FINDINGS, ...(findingsVocabulary ? { vocabulary: findingsVocabulary } : {}) }))});\n`);
  writeFileSync(join(cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "Cards", command: [process.execPath, work] }], findings: [{ name: "jw", command: [process.execPath, findings] }] } }));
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

async function openFindings(workVocabulary, findingsVocabulary, { direct = false } = {}) {
  const e = fixture(workVocabulary, findingsVocabulary);
  const profile = mkdtempSync(join(tmpdir(), "engram-chrome-"));
  const s = { e, profile, dash: null, chrome: null };
  started.push(s);
  s.dash = await bootDashboard(e);
  s.chrome = await bootChrome(profile);
  const page = await openPage(s.chrome, s.dash.url + (direct ? "&tab=findings" : ""));
  if (!direct) {
    await page.until(`!!document.querySelector('[data-item="card:Cards:PROJ-1"]')`, "the cards");
    await page.click('[data-tab="findings"]');
  }
  await page.until(`!!document.querySelector(".fd-tbl")`, "the findings table");
  await page.click("[data-fday]");
  await page.until(`!!document.querySelector("[data-fcard]")`, "the day's cards");
  await page.click("[data-fcard]");
  await page.until(`!!document.querySelector(".fd-drill")`, "the card's findings");
  return page;
}

const words = `(() => {
  const text = (sel) => document.querySelector(sel).textContent;
  const link = document.querySelector(".fd-cardrow a[target]");
  return {
    heading: text(".fd-h h2"),
    explainer: text(".fd-h ~ p.muted"),
    groups: [...document.querySelectorAll(".fd-grp")].map((e) => e.textContent),
    headers: [...document.querySelectorAll(".fd-tbl > thead tr:last-child th")].map((e) => e.textContent),
    tips: [...document.querySelectorAll(".fd-tbl > thead tr:last-child th")].map((e) => e.title),
    total: [...document.querySelectorAll(".fd-total td")].map((e) => e.textContent),
    cardLink: [link.textContent, link.title],
    cardToggle: document.querySelector("[data-fcard]").title,
    drillLabel: text(".fd-drill .fd-lab"),
    threadLink: document.querySelector(".fd-ftitle a").title,
    subHeaders: [...document.querySelectorAll(".fd-sub th")].map((e) => e.textContent),
    rounds: [...document.querySelectorAll(".fd-card ~ p.muted")].map((e) => e.textContent),
  };
})()`;

test("with nothing declared the Findings tab uses the words it always used", { skip }, async () => {
  const page = await openFindings(null, null);
  try {
    const seen = await page.js(words);
    assert.equal(seen.heading, "Review findings");
    assert.equal(seen.explainer, "Findings and outcomes count by the day the finding was posted; MRs and reviews by the day of each review run. Open a day to see its Tracker cards, and a card to see its MRs and findings. Outcome is each thread's last disposition.");
    assert.deepEqual(seen.groups, ["Volume", "Severity", "Outcome"]);
    assert.deepEqual(seen.headers, ["MRs", "Reviews", "Rounds", "Findings", "/MR", "❌ Blocking", "⚠️ Warning", "Fixed", "Tracked", "Open"]);
    assert.equal(seen.tips[0], "MRs with a review run");
    assert.equal(seen.tips[4], "Findings posted ÷ MRs reviewed");
    assert.deepEqual(seen.total, ["Total", "1", "2", "2", "3", "3", "2", "1", "1", "1", "1"]);
    assert.deepEqual(seen.cardLink, ["Tracker", "Open in Tracker"]);
    assert.equal(seen.cardToggle, "Show this card's MRs and findings for the day");
    assert.equal(seen.drillLabel, "MRs reviewed (1)");
    assert.equal(seen.threadLink, "Open the thread in the review host");
    assert.deepEqual(seen.subHeaders, ["Sev", "Finding", "MR", "Posted", "Outcome"]);
    assert.match(seen.rounds[0], /^Rounds per MR \(rounds×MRs\): 2×1 /);
  } finally {
    await page.close();
  }
});

test("a findings provider's declared words and columns, over the Work nouns, reach the Findings tab", { skip }, async () => {
  const page = await openFindings(WORK_VOCABULARY, FINDINGS_VOCABULARY);
  try {
    const seen = await page.js(words);
    assert.equal(seen.heading, "Defects");
    assert.equal(seen.explainer, "Counted per day, then per ticket.");
    assert.deepEqual(seen.groups, ["Counts", "After"]);
    assert.deepEqual(seen.headers, ["Bugs", "Closed"]);
    assert.deepEqual(seen.tips, ["Bugs found", "Fixed or tracked"]);
    assert.deepEqual(seen.total, ["Total", "3", "2"]);
    assert.deepEqual(seen.cardLink, ["Issue", "Open in Issue"]);
    assert.equal(seen.cardToggle, "Show this card's Patchs and findings for the day");
    assert.equal(seen.drillLabel, "Patchs reviewed (1)");
    assert.equal(seen.threadLink, "Open the thread in Gitea");
    assert.deepEqual(seen.subHeaders, ["Sev", "Finding", "Patch", "Posted", "Outcome"]);
    assert.match(seen.rounds[0], /^Rounds per Patch \(rounds×Patchs\): /);
  } finally {
    await page.close();
  }
});

test("a tab opened directly on Findings picks up the Work nouns when the work data arrives", { skip }, async () => {
  const page = await openFindings(WORK_VOCABULARY, null, { direct: true });
  try {
    await page.until(`document.querySelector(".fd-cardrow a[target]").textContent === "Issue"`, "the Work noun on the card link");
    assert.equal(await page.js(`document.querySelector(".fd-drill .fd-lab").textContent`), "PRs reviewed (1)");
  } finally {
    await page.close();
  }
});

test("a column whose field is missing, an object or a string reads zero and is hidden when zero everywhere", { skip }, async () => {
  const columns = [
    { label: "Gone", tip: "t", group: "G", from: "row", keys: ["nope"] },
    { label: "Obj", tip: "t", group: "G", from: "row", keys: ["severity"] },
    { label: "Str", tip: "t", group: "G", from: "row", keys: ["day"] },
    { label: "Nested", tip: "t", group: "G", from: "tracked", keys: ["x"] },
    { label: "Bugs", tip: "t", group: "G", from: "row", keys: ["findings", "nope"] },
  ];
  const page = await openFindings(null, { findingsColumns: columns.map((c) => (c.from === "tracked" ? { ...c, from: "outcome", keys: ["missing"] } : c)) });
  try {
    assert.deepEqual(await page.js(`[...document.querySelectorAll(".fd-tbl > thead tr:last-child th")].map((e) => e.textContent)`), ["Bugs"]);
    assert.deepEqual(await page.js(`document.querySelector(".fd-hid").textContent`), "Hidden (all zero): Gone, Obj, Str, Nested");
    assert.deepEqual(await page.js(`[...document.querySelectorAll(".fd-total td")].map((e) => e.textContent)`), ["Total", "3"]);
  } finally {
    await page.close();
  }
});
