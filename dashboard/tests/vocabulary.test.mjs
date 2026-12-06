// Board vocabulary: the defaults equal the words the Work tab always used, and a provider's declaration replaces them key by key. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import "../lib/shared/vocabulary.js";
import "../lib/shared/runs.js";
import "../lib/shared/board.js";
import { publicBoard } from "../lib/project.mjs";

const { resolveVocabulary, overlayDeclared, tidyDeclared, defaults, DEFAULT } = globalThis.EngramVocabulary;
const Runs = globalThis.EngramRuns;
const Board = globalThis.EngramBoard;

const rows = (fn, inputs) => inputs.map((i) => [i, fn(i)]);

test("default vocabulary: settled card statuses match the whole status in any case", () => {
  const settled = ["Ready For Release", "released", "DONE", "Closed", "resolved", "Vulnerability Resolved", "Won't Do", "wont fix", "Won't Fix", "Cancelled", "canceled", "Abandoned"];
  const open = ["undone", "In Review", "closed (dup)", " done", "done ", "won't", "cancelld", "unreleased", "qa-review", "", null, undefined];
  assert.deepEqual(rows(defaults.isSettled, settled).filter(([, r]) => !r), []);
  assert.deepEqual(rows(defaults.isSettled, open).filter(([, r]) => r), []);
});

test("default vocabulary: a verdict is owed when the card status holds qa as a word", () => {
  assert.deepEqual(rows(defaults.verdictOwedByCard, ["QA", "In QA", "Ready for QA", "qa-review", "QA Review", "Quality", "QAx", "xqa", "", null]),
    [["QA", true], ["In QA", true], ["Ready for QA", true], ["qa-review", true], ["QA Review", true], ["Quality", false], ["QAx", false], ["xqa", false], ["", false], [null, false]]);
});

test("default vocabulary: run statuses are matched exactly", () => {
  assert.deepEqual([defaults.isVerdictRun("qa-review"), defaults.isVerdictRun("QA-review"), defaults.isQueuedRun("queued"), defaults.isQueuedRun("Queued"), defaults.isNoReviewRun("no-mr"), defaults.isNoReviewRun("no-mr ")], [true, false, true, false, true, false]);
  assert.deepEqual(["blocked", "dead", "failed", "stopped", "closed", "done", "running", "constructor"].map(defaults.isStoppedRun), [true, true, true, true, true, false, false, false]);
  assert.deepEqual(["done", "pass", "fail", "qa-review", "superseded", "merged", "blocked", "constructor"].map(defaults.isFinishedRun), [true, true, true, true, true, true, false, false]);
  assert.deepEqual(["check-failed", "timed-out", "gave-up", "launch-error", "past", "Check-Failed"].map(defaults.isFailedGeneration), [true, true, true, true, false, false]);
});

test("default vocabulary: the run kind is the first word of the name, a review run starts with a review word", () => {
  assert.deepEqual(["review x", "Re-Review", "rereview y", "QA-chain y", "qa:", "rework x", "Respond", "Work PROJ-1", "working", "", "constructor x"].map(defaults.runKind),
    ["Review", "Review", "Review", "QA", "", "Rework", "Respond", "Work", "", "", ""]);
  assert.deepEqual(["review x", "Review: x", "re-review x", "rereview", "reviewer x", "preview", "  review", "work"].map(defaults.isReviewRun), [true, true, true, true, false, false, false, false]);
  assert.deepEqual(["qa", "rework", "respond", "review", "QA", "", undefined, "constructor"].map(defaults.queuedKind), ["QA", "Rework", "Respond", "Review", "Review", "Review", "Review", "Review"]);
});

test("default vocabulary: link words, review keys, closed reviews and the review stage", () => {
  assert.deepEqual([defaults.data.issueNoun, defaults.data.reviewNoun, defaults.data.reviewsHeading, defaults.data.cardHeading, defaults.data.searchPlaceholder], ["Tracker", "MR", "Merge requests", "Card", "Find cards, MRs, runs"]);
  assert.deepEqual(["merged", "Merged", "closed", "unmerged", "opened", "", null].map(defaults.isReviewClosed), [true, true, true, true, false, false, false]);
  assert.deepEqual(["grp/sub/app!7", "app!12", "app!", "!12", "app12", "a!1!2"].map(defaults.reviewNumber), ["!7", "!12", null, "!12", null, "!2"]);
  assert.deepEqual(["grp/sub/app!7", "app12", "!12"].map(defaults.reviewRepo), ["app", null, null]);
  assert.equal(defaults.shortReviewKey("grp/sub/app!7"), "app!7");
  assert.deepEqual(["review", "Review", "qa", ""].map(defaults.isReviewStage), [true, false, false, false]);
});

test("default vocabulary: grammars for review URLs, issue keys and review handoffs", () => {
  assert.equal(Runs.plainTitle("Done when: see https://gitlab.example.com/grp/app/-/merge_requests/12/diffs and https://h/g/b/-/merge_requests/3?x=1 ok"), "see app!12 and b!3 ok");
  assert.equal(Runs.plainTitle("https://h/g/a/-/issues/5"), "https://h/g/a/-/issues/5");
  assert.deepEqual(["PROJ-1", "A1-22", "proj-1", "1A-3", "PROJ-", "PROJ-1a", "ABC-1\n", ""].map(defaults.isIssueKey), [true, true, false, false, false, false, false, false]);
  assert.deepEqual(["chain blocked: MR !12 in app", "Chain Blocked: mr !1 in x", "chain done: review the thing", "a preview", "chain x: MR 12 in", "chain blocked: the login page works"].map(defaults.isHandoffReview), [true, true, true, false, false, false]);
});

test("a declared vocabulary replaces its keys and leaves the others at their defaults", () => {
  const v = resolveVocabulary({ settledStatuses: ["Shipped"], issueNoun: "Issue", reviewNoun: "PR", reviewsHeading: "Pull requests", reviewKeySeparator: "#", runKinds: { fix: "Fix" } });
  assert.deepEqual([v.isSettled("Shipped"), v.isSettled("shipped"), v.isSettled("Done")], [true, true, false]);
  assert.deepEqual([v.data.issueNoun, v.data.reviewNoun, v.data.reviewsHeading, v.data.cardHeading], ["Issue", "PR", "Pull requests", "Card"]);
  assert.deepEqual([v.runKind("fix it"), v.runKind("review it")], ["Fix", ""]);
  assert.equal(v.reviewNumber("grp/app#4"), "#4");
  assert.equal(v.reviewNumber("grp/app!4"), null);
  assert.equal(v.shortReviewKey("grp/sub/app#4"), "app#4");
  assert.equal(v.shortenReviewUrls("https://x/g/a/-/merge_requests/9"), "a#9");
  assert.equal(v.verdictOwedByCard("In QA"), true);
  assert.equal(defaults.isSettled("Shipped"), false);
});

test("a declared word list that is empty matches nothing", () => {
  const v = resolveVocabulary({ settledStatuses: [], verdictCardWords: [], reviewClosedWords: [], reviewRunWords: [] });
  assert.deepEqual([v.isSettled("done"), v.verdictOwedByCard("qa"), v.isReviewClosed("merged"), v.isReviewRun("review")], [false, false, false, false]);
});

test("a malformed declaration falls back per key and never throws", () => {
  const bad = {
    settledStatuses: "done", verdictCardWords: ["qa", 3], verdictRunStatus: "", queuedRunStatus: 7, stoppedRunStatuses: { a: 1 }, runKinds: { review: 5 }, queuedKinds: ["qa"],
    issueNoun: null, reviewNoun: "  ", reviewKeySeparator: "", reviewUrlPattern: "(", issueKeyPattern: "[", handoffReviewPattern: "x)(", reviewStage: false, reviewAgentName: "", reviewAgentOwner: 4, reviewAgentPhases: {}, handoffOwner: null, handoffStage: [], handoffTitle: " ", vulnNoun: "", dueLabel: 4, pollerName: " ", pollerWords: { live: "" }, heldBy: [], resourceWaitPattern: "^waits (.+)$", teamTitle: [], teamRunKinds: ["qa"], findingsHeading: " ", reviewHost: 3, findingsExplainer: "", findingsColumns: "MRs", bogus: "ignored",
  };
  assert.deepEqual(tidyDeclared(bad), {});
  const v = resolveVocabulary(bad);
  assert.deepEqual(v.data, DEFAULT);
  assert.equal(v.isSettled("done"), true);
  assert.equal(v.isIssueKey("PROJ-1"), true);
  assert.equal(v.shortenReviewUrls("https://h/g/a/-/merge_requests/1"), "a!1");
  for (const junk of [null, undefined, 5, "x", [], [1]]) assert.deepEqual(resolveVocabulary(junk).data, DEFAULT);
});

test("a review URL pattern needs its two capture groups", () => {
  assert.deepEqual(tidyDeclared({ reviewUrlPattern: "https://x/(\\d+)" }), {});
  assert.deepEqual(tidyDeclared({ reviewUrlPattern: "https://x/([a-z]+)/(\\d+)" }), { reviewUrlPattern: "https://x/([a-z]+)/(\\d+)" });
  assert.equal(resolveVocabulary({ reviewUrlPattern: "https://x/([a-z]+)/(\\d+)" }).shortenReviewUrls("see https://x/app/12 now"), "see app!12 now");
});

test("providers overlay in order: a later usable key wins, an unusable one does not erase an earlier one", () => {
  const merged = overlayDeclared([{ issueNoun: "Issue", reviewNoun: "PR" }, null, { reviewNoun: "Change", issueNoun: 5 }, "nope"]);
  assert.deepEqual(merged, { issueNoun: "Issue", reviewNoun: "Change" });
  assert.deepEqual(overlayDeclared(undefined), {});
});

test("the shared board logic follows the vocabulary it is handed", () => {
  const v = resolveVocabulary({ stoppedRunStatuses: ["halted"], finishedRunStatuses: ["shipped"], failedGenerationStates: ["boom"], reviewKeySeparator: "#", reviewClosedWords: ["abandoned"] });
  const board = Board.parseBoard({ stages: [{ key: "review", label: "Review", states: [{ key: "queued", label: "Queued" }, { key: "running", label: "Running" }], requeue: { action: "requeue", arg: "{key}=review" } }] });
  const drop = (status, vocab) => Board.dropPlan(board, { key: "X-1", place: { stage: "review", state: "running", needs: false, since: 1, reason: null }, rows: [{ kind: "review", status, at: 1 }] }, { col: "review/queued" }, vocab);
  assert.equal(drop("halted").ok, false);
  assert.equal(drop("halted", v).ok, true);
  assert.equal(drop("blocked", v).ok, false);
  assert.equal(Board.pipClass("boom", "live", false, v), "fail");
  assert.equal(Board.pipClass("boom", "live", false), "past");
  const card = { children: [{ key: "grp/app#3", status: "abandoned" }, { key: "grp/app#4", status: "merged" }, { key: "grp/app!5" }] };
  assert.deepEqual([Board.repoOf(card, v), Board.mrIid(card, v)], ["app", "#4"]);
  assert.deepEqual([Board.repoOf(card), Board.mrIid(card)], ["app", "!5"]);
  assert.equal(Runs.plainTitle("go https://x/g/a/-/merge_requests/9", v), "go a#9");
});

test("the team projection carries a vocabulary only when it is handed one", () => {
  const work = { providers: [{ name: "JW", items: [] }] };
  assert.equal("vocabulary" in publicBoard(work), false);
  assert.equal("vocabulary" in publicBoard(work, new Map(), {}), false);
  assert.deepEqual(publicBoard(work, new Map(), { issueNoun: "Issue" }).vocabulary, { issueNoun: "Issue" });
});

test("a declared pattern that only compiles with an alternation appended falls back to its default and never throws", () => {
  for (const bad of ["|\\", "a?|b\\", "(", "[a-", "*"]) {
    for (const key of ["issueKeyPattern", "handoffReviewPattern", "reviewUrlPattern"]) {
      assert.deepEqual(tidyDeclared({ [key]: bad }), {}, `${key} ${bad}`);
      const v = resolveVocabulary({ [key]: bad });
      assert.equal(v.data[key], DEFAULT[key]);
    }
  }
  const v = resolveVocabulary({ issueKeyPattern: "|\\", handoffReviewPattern: "a?|b\\", reviewUrlPattern: "|\\", issueNoun: "Issue" });
  assert.equal(v.isIssueKey("PROJ-1"), true);
  assert.equal(v.isHandoffReview("a review"), true);
  assert.equal(v.data.issueNoun, "Issue");
});

test("a numeric card key does not throw against a digit-only declared issue key pattern", () => {
  const v = resolveVocabulary({ issueKeyPattern: "^\\d+$" });
  assert.equal(v.isIssueKey(123), true);
  assert.equal(String(123).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "123");
  assert.equal(v.isIssueKey(0), false);
});

test("a declared word that starts or ends with a non-word character matches; plain words keep their word boundaries", () => {
  const v = resolveVocabulary({ verdictCardWords: ["QA!", "(blocked)", "C++"] });
  assert.deepEqual(rows(v.verdictOwedByCard, ["Ready QA!", "QA!!", "x (blocked) y", "(blocked)", "uses C++ here", "C++", "In QA", "xQA!"]),
    [["Ready QA!", true], ["QA!!", true], ["x (blocked) y", true], ["(blocked)", true], ["uses C++ here", true], ["C++", true], ["In QA", false], ["xQA!", false]]);
  assert.deepEqual(rows(v.verdictOwedByCard, ["QA!x", "x(blocked)", "xC++", "C++x"]).filter(([, r]) => r), []);
  const review = resolveVocabulary({ reviewRunWords: ["(re)review", "review"] });
  assert.deepEqual(rows(review.isReviewRun, ["(re)review of x", "review x", "reviewer", "x review"]), [["(re)review of x", true], ["review x", true], ["reviewer", false], ["x review", false]]);
});

test("a declared pattern longer than the bound is ignored and keeps its default", () => {
  const { patternLength } = globalThis.EngramVocabulary.LIMITS;
  const fits = "^" + "a".repeat(patternLength - 1);
  assert.equal(fits.length, patternLength);
  assert.deepEqual(tidyDeclared({ issueKeyPattern: fits }), { issueKeyPattern: fits });
  for (const key of ["issueKeyPattern", "handoffReviewPattern", "reviewUrlPattern"]) {
    assert.deepEqual(tidyDeclared({ [key]: fits + "(a)(b)a" }), {}, key);
    assert.equal(resolveVocabulary({ [key]: fits + "(a)(b)a" }).data[key], DEFAULT[key]);
  }
});

test("patterns are not run against input longer than the bound", () => {
  const { inputLength } = globalThis.EngramVocabulary.LIMITS;
  const v = resolveVocabulary({ issueKeyPattern: "^[A-Z]+-\\d+$", handoffReviewPattern: "review", reviewUrlPattern: DEFAULT.reviewUrlPattern });
  const longKey = "A".repeat(inputLength) + "-1";
  assert.equal(v.isIssueKey("PROJ-1"), true);
  assert.equal(v.isIssueKey(longKey), false);
  assert.equal(v.isHandoffReview("a review"), true);
  assert.equal(v.isHandoffReview("a review " + "x".repeat(inputLength)), false);
  const url = "https://h/g/app/-/merge_requests/1";
  assert.equal(v.shortenReviewUrls(url), "app!1");
  const long = url + " " + "x".repeat(inputLength);
  assert.equal(v.shortenReviewUrls(long), long);
});

test("the built-in patterns run against text of any length; only a declared pattern is bounded", () => {
  const { inputLength } = globalThis.EngramVocabulary.LIMITS;
  const url = "https://h/g/app/-/merge_requests/1";
  const long = "x".repeat(inputLength) + " " + url;
  assert.equal(defaults.shortenReviewUrls(long), "x".repeat(inputLength) + " app!1");
  assert.equal(defaults.isIssueKey("A".repeat(inputLength) + "-1"), true);
  assert.equal(defaults.isHandoffReview("x".repeat(inputLength) + " review"), true);
  const declaredOther = resolveVocabulary({ issueKeyPattern: "^[A-Z]+-\\d+$" });
  assert.equal(declaredOther.shortenReviewUrls(long), "x".repeat(inputLength) + " app!1");
  assert.equal(declaredOther.isHandoffReview("x".repeat(inputLength) + " review"), true);
  assert.equal(declaredOther.isIssueKey("A".repeat(inputLength) + "-1"), false);
});

test("whitespace at the edge of a declared word keeps the word-boundary match", () => {
  const leading = resolveVocabulary({ verdictCardWords: [" qa"] });
  assert.deepEqual(rows(leading.verdictOwedByCard, ["in qa now", "qa", "inqa"]), [["in qa now", true], ["qa", false], ["inqa", false]]);
  const trailing = resolveVocabulary({ verdictCardWords: ["qa "] });
  assert.deepEqual(rows(trailing.verdictOwedByCard, ["x qa review", "x qa", "xqa review"]), [["x qa review", true], ["x qa", false], ["xqa review", false]]);
});

test("a browser without regex lookbehind falls back to the built-in words for the set that cannot compile", () => {
  const Real = globalThis.RegExp;
  globalThis.RegExp = new Proxy(Real, {
    construct(target, args, newTarget) {
      if (typeof args[0] === "string" && args[0].includes("(?<!")) throw new SyntaxError("Invalid regular expression: lookbehind is not supported");
      return Reflect.construct(target, args, newTarget);
    },
  });
  let v;
  try {
    v = resolveVocabulary({ verdictCardWords: ["(blocked)"], reviewRunWords: ["audit"], issueNoun: "Issue" });
  } finally {
    globalThis.RegExp = Real;
  }
  assert.deepEqual(v.data.verdictCardWords, DEFAULT.verdictCardWords);
  assert.equal(v.verdictOwedByCard("In QA"), true);
  assert.equal(v.verdictOwedByCard("x (blocked) y"), false);
  assert.deepEqual(v.data.reviewRunWords, ["audit"]);
  assert.equal(v.isReviewRun("audit of x"), true);
  assert.equal(v.data.issueNoun, "Issue");
});

test("default vocabulary: the review agent words are neutral", () => {
  assert.deepEqual([defaults.data.reviewAgentName, defaults.data.reviewAgentOwner, defaults.data.reviewAgentPhases, defaults.data.handoffOwner, defaults.data.handoffStage, defaults.data.handoffTitle],
    ["Reviewer", "reviewer", { review: "Review", qa: "QA" }, "local", "qa", "Reviewer deferred QA to a local run"]);
});

test("a declared review agent replaces the words per key, and a wrong shape keeps the default", () => {
  const declared = { reviewAgentName: "Gatekeeper", reviewAgentOwner: "gate", reviewAgentPhases: { lint: "Lint", e2e: "E2E" }, handoffOwner: "human", handoffStage: "verify", handoffTitle: "Gatekeeper passed it to a human" };
  assert.deepEqual(tidyDeclared(declared), declared);
  assert.deepEqual(resolveVocabulary({ ...declared, reviewAgentPhases: ["qa"], handoffStage: 3 }).data.reviewAgentPhases, DEFAULT.reviewAgentPhases);
  assert.equal(resolveVocabulary({ ...declared, reviewAgentPhases: { qa: 5 } }).data.reviewAgentPhases, DEFAULT.reviewAgentPhases);
  assert.equal(resolveVocabulary({ ...declared, handoffStage: 3 }).data.handoffStage, "qa");
});

test("declaring only the review agent name renames the handoff tooltip, and a declared title wins", () => {
  assert.equal(resolveVocabulary({ reviewAgentName: "Gatekeeper" }).data.handoffTitle, "Gatekeeper deferred QA to a local run");
  assert.equal(resolveVocabulary({ reviewAgentName: "Gatekeeper", handoffTitle: "Passed on" }).data.handoffTitle, "Passed on");
  assert.equal(resolveVocabulary({ reviewAgentName: "Gatekeeper", handoffTitle: 5 }).data.handoffTitle, "Gatekeeper deferred QA to a local run");
  assert.equal(defaults.data.handoffTitle, "Reviewer deferred QA to a local run");
});

test("review agent phases reject integer-like keys", () => {
  assert.deepEqual(tidyDeclared({ reviewAgentPhases: { "1": "One", lint: "Lint" } }), {});
  assert.deepEqual(tidyDeclared({ reviewAgentPhases: { lint: "Lint" } }), { reviewAgentPhases: { lint: "Lint" } });
});

test("the shared board logic reads the review agent from the vocabulary it is handed", () => {
  const v = resolveVocabulary({ reviewAgentName: "Gatekeeper", reviewAgentOwner: "gate", reviewAgentPhases: { lint: "Lint", e2e: "E2E" }, handoffOwner: "human", handoffStage: "verify", handoffTitle: "Gatekeeper passed it on" });
  const card = { reviewAgent: { lint: { phase: "ok", label: "Lint ok", tone: "good" }, qa: { phase: "x", label: "Ignored" }, steps: [{ key: "a", track: "e2e", label: "A" }, { key: "b", track: "qa", label: "B" }] } };
  const gate = (stage) => Board.placeOf({ stage, state: "s", since: 1, owner: "gate", reviewAgent: ["lint", "qa", "e2e"] }, v);
  assert.deepEqual(gate("lint").reviewAgent, ["lint", "e2e"]);
  assert.deepEqual(Object.keys(Board.reviewAgentOf(card, v).phases), ["lint"]);
  assert.deepEqual(Board.reviewAgentOf(card, v).steps.map((s) => s.track), ["e2e", "lint"]);
  assert.equal(Board.chipOf(card, gate("lint"), v).label, "Lint ok");
  assert.equal(Board.chipOf(card, gate("lint")), null, "the default agent owner does not match");
  assert.equal(Board.reviewAgentPhase(card, gate("qa"), v), null);
  const handed = Board.placeOf({ stage: "verify", state: "s", since: 1, owner: "human", handoff: { at: 1 } }, v);
  assert.deepEqual([Board.handoffOf(handed, () => "9:00", v).label, Board.handoffOf(handed, () => "9:00", v).title], ["From Gatekeeper \u00b7 9:00", "Gatekeeper passed it on"]);
  assert.equal(Board.handoffOf(handed, () => "9:00"), null, "the default handoff owner and stage do not match");
});

test("default vocabulary: the vulnerability words are the ones the page always used", () => {
  assert.deepEqual([defaults.data.vulnNoun, defaults.data.dueLabel], ["Vuln", "due"]);
});

test("a declared vulnerability noun and due label replace the words, and a wrong shape keeps the default", () => {
  const declared = { vulnNoun: "Weakness", dueLabel: "fix by" };
  assert.deepEqual(tidyDeclared(declared), declared);
  assert.deepEqual(resolveVocabulary(declared).data.vulnNoun, "Weakness");
  const bad = resolveVocabulary({ vulnNoun: ["Weakness"], dueLabel: " " }).data;
  assert.deepEqual([bad.vulnNoun, bad.dueLabel], ["Vuln", "due"]);
});

test("default vocabulary: the poller and hold words are the ones the page always used", () => {
  assert.deepEqual(defaults.data.pollerWords, { slots: "Slots", live: "live", paused: "paused", resumed: "resumed", pause: "Pause", resume: "Resume", polled: "polled", next: "next" });
  assert.deepEqual([defaults.data.pollerName, defaults.data.heldBy], ["Poller", "held by"]);
  assert.deepEqual(defaults.resourceWait("waits for port:23307 (held by PROJ-9)"), { res: "port:23307", by: "PROJ-9" });
  assert.deepEqual([defaults.resourceWait("waits for port:23307"), defaults.resourceWait(""), defaults.resourceWait(null)], [null, null, null]);
});

test("a declared poller name, words, hold word and wait pattern replace the defaults; a wrong shape keeps them", () => {
  const declared = { pollerName: "Scheduler", pollerWords: { paused: "halted", resume: "Restart" }, heldBy: "owned by", resourceWaitPattern: "^blocked on (.+) by (.+)$" };
  assert.deepEqual(tidyDeclared(declared), declared);
  const v = resolveVocabulary(declared);
  assert.deepEqual([v.data.pollerName, v.data.heldBy], ["Scheduler", "owned by"]);
  assert.deepEqual(v.data.pollerWords, { ...defaults.data.pollerWords, paused: "halted", resume: "Restart" });
  assert.deepEqual(v.resourceWait("blocked on port:1 by PROJ-2"), { res: "port:1", by: "PROJ-2" });
  assert.equal(v.resourceWait("waits for port:1 (held by PROJ-2)"), null);
  for (const pollerWords of ["live", [], {}, { live: "" }, { live: "up", paused: 3 }]) assert.equal(resolveVocabulary({ pollerWords }).data.pollerWords.live, "live");
  assert.deepEqual(resolveVocabulary({ pollerWords: { live: "up", bogus: 1 } }).data.pollerWords, { ...defaults.data.pollerWords, live: "up" });
  const bad = resolveVocabulary({ pollerName: "", heldBy: " ", resourceWaitPattern: "^waits for (.+)$" }).data;
  assert.deepEqual([bad.pollerName, bad.heldBy, bad.resourceWaitPattern], ["Poller", "held by", DEFAULT.resourceWaitPattern]);
});

test("the shared board logic reads the poller state words from the vocabulary it is handed", () => {
  const live = { paused: false }, paused = { paused: true };
  const v = resolveVocabulary({ pollerWords: { live: "up", paused: "halted" } });
  assert.deepEqual([Board.pollerState(live, v).label, Board.pollerState(paused, v).label], ["up", "halted"]);
  assert.deepEqual([Board.pollerState(live).label, Board.pollerState(paused).label], ["live", "paused"]);
});

test("a wait pattern match with an empty or missing group is not a wait", () => {
  const optional = resolveVocabulary({ resourceWaitPattern: "^waits for (.+?)(?: \\(held by (.+)\\))?$" });
  assert.equal(optional.data.resourceWaitPattern, "^waits for (.+?)(?: \\(held by (.+)\\))?$");
  assert.deepEqual(optional.resourceWait("waits for port:1 (held by PROJ-2)"), { res: "port:1", by: "PROJ-2" });
  assert.equal(optional.resourceWait("waits for port:1"), null);
  const empty = resolveVocabulary({ resourceWaitPattern: "^waits for (.*) by (.*)$" });
  assert.equal(empty.resourceWait("waits for  by PROJ-2"), null);
  assert.equal(empty.resourceWait("waits for port:1 by "), null);
  assert.deepEqual(empty.resourceWait("waits for port:1 by PROJ-2"), { res: "port:1", by: "PROJ-2" });
});

const COLUMN = { label: "Bugs", tip: "Bugs found", group: "Counts", from: "row", keys: ["bugs"] };

test("default vocabulary: the findings words and columns are the ones the tab always used", () => {
  const d = defaults.data;
  assert.deepEqual([d.findingsHeading, d.reviewHost], ["Review findings", "the review host"]);
  assert.equal(d.findingsExplainer, "Findings and outcomes count by the day the finding was posted; MRs and reviews by the day of each review run. Open a day to see its Tracker cards, and a card to see its MRs and findings. Outcome is each thread's last disposition.");
  assert.deepEqual(d.findingsColumns.map((c) => [c.label, c.group, c.from, c.keys.join("+")]), [
    ["MRs", "Volume", "row", "reviewed"], ["Reviews", "Volume", "row", "reviews"], ["Rounds", "Volume", "row", "meanRounds"], ["Findings", "Volume", "row", "findings"], ["/MR", "Volume", "row", "perMr"],
    ["\u274c Blocking", "Severity", "severity", "\u274c"], ["\u26a0\ufe0f Warning", "Severity", "severity", "\u26a0\ufe0f"], ["\ud83d\udca1 Suggestion", "Severity", "severity", "\ud83d\udca1"],
    ["Fixed", "Outcome", "outcome", "fixed-verified"], ["Tracked", "Outcome", "outcome", "tracked"], ["Declined", "Outcome", "outcome", "declined"], ["Withdrawn", "Outcome", "outcome", "withdrawn"],
    ["Down", "Outcome", "outcome", "downgraded"], ["Rejected", "Outcome", "outcome", "rejected+reason needed"], ["Bare", "Outcome", "outcome", "resolved-no-disposition"],
    ["Open", "Outcome", "outcome", "open"], ["Human", "Outcome", "row", "humanReplies"], ["Slash", "Outcome", "row", "slashCommands"],
  ]);
  const tips = Object.fromEntries(d.findingsColumns.map((c) => [c.label, c.tip]));
  assert.equal(tips["MRs"], "MRs with a review run");
  assert.equal(tips["Rounds"], "Mean review runs per MR");
  assert.equal(tips["/MR"], "Findings posted \u00f7 MRs reviewed");
  assert.equal(tips["\u26a0\ufe0f Warning"], "Findings posted as \u26a0\ufe0f: correct but degraded, a test gap, or a gap this MR cannot close");
  assert.equal(tips["Human"], "Replies without the \u2749\u273d\u2749 marker");
});

test("the default findings words follow the declared review and issue nouns; a declared column set is replaced as a whole", () => {
  const nouns = resolveVocabulary({ reviewNoun: "PR", issueNoun: "Issue" }).data;
  assert.deepEqual(nouns.findingsColumns.slice(0, 5).map((c) => [c.label, c.tip]), [
    ["PRs", "PRs with a review run"], ["Reviews", "Review runs"], ["Rounds", "Mean review runs per PR"], ["Findings", "Finding threads posted"], ["/PR", "Findings posted \u00f7 PRs reviewed"],
  ]);
  assert.match(nouns.findingsExplainer, /; PRs and reviews by the day.* its Issue cards, and a card to see its PRs and findings\. Outcome/);
  const declared = { findingsHeading: "Defects", reviewHost: "Gitea", findingsExplainer: "Counted per day.", findingsColumns: [COLUMN, { ...COLUMN, label: "Sum", keys: ["a", "b"], from: "outcome" }] };
  assert.deepEqual(tidyDeclared(declared), declared);
  const v = resolveVocabulary({ ...declared, reviewNoun: "PR" }).data;
  assert.deepEqual([v.findingsHeading, v.reviewHost, v.findingsExplainer, v.findingsColumns], ["Defects", "Gitea", "Counted per day.", declared.findingsColumns]);
});

test("a findings declaration of the wrong shape keeps the defaults", () => {
  const bad = [
    "MRs", [], {}, [COLUMN, null], [{ ...COLUMN, label: "" }], [{ ...COLUMN, tip: 3 }], [{ ...COLUMN, group: " " }], [{ ...COLUMN, from: "weeks" }], [{ ...COLUMN, from: undefined }],
    [{ ...COLUMN, keys: [] }], [{ ...COLUMN, keys: "bugs" }], [{ ...COLUMN, keys: ["bugs", 1] }], [COLUMN, { ...COLUMN, keys: [""] }],
  ];
  for (const findingsColumns of bad) assert.deepEqual(resolveVocabulary({ findingsColumns }).data.findingsColumns, defaults.data.findingsColumns, JSON.stringify(findingsColumns));
  const v = resolveVocabulary({ findingsHeading: [], reviewHost: "", findingsExplainer: 5, reviewNoun: "PR" }).data;
  assert.deepEqual([v.findingsHeading, v.reviewHost], ["Review findings", "the review host"]);
  assert.match(v.findingsExplainer, /its PRs and findings/);
});

test("a findings provider's declaration overlays the work providers' in provider order", () => {
  const merged = overlayDeclared([{ reviewNoun: "PR", reviewHost: "Gitea" }, { reviewHost: "Forge", findingsHeading: "Defects" }]);
  const v = resolveVocabulary(merged).data;
  assert.deepEqual([v.reviewNoun, v.reviewHost, v.findingsHeading], ["PR", "Forge", "Defects"]);
});

test("default vocabulary: the team name is neutral", () => {
  assert.equal(defaults.data.teamTitle, "Team");
});

test("a declared team name replaces the default, and a wrong shape keeps it", () => {
  assert.deepEqual(tidyDeclared({ teamTitle: "Support Desk" }), { teamTitle: "Support Desk" });
  assert.equal(resolveVocabulary({ teamTitle: "Support Desk" }).data.teamTitle, "Support Desk");
  for (const bad of ["", "  ", 7, ["Support Desk"], null]) assert.equal(resolveVocabulary({ teamTitle: bad }).data.teamTitle, "Team");
});

test("default vocabulary: the team page's card runs are the qa runs, kept as qa", () => {
  assert.deepEqual(defaults.data.teamRunKinds, { qa: "qa" });
});

test("a declared team run mapping replaces the default whole, and a wrong shape keeps it", () => {
  assert.deepEqual(tidyDeclared({ teamRunKinds: { qa: "verify", rework: "fix" } }), { teamRunKinds: { qa: "verify", rework: "fix" } });
  assert.deepEqual(resolveVocabulary({ teamRunKinds: { rework: "fix" } }).data.teamRunKinds, { rework: "fix" });
  for (const bad of [{}, { qa: "" }, { qa: 7 }, ["qa"], "qa", null]) assert.deepEqual(resolveVocabulary({ teamRunKinds: bad }).data.teamRunKinds, { qa: "qa" });
});
