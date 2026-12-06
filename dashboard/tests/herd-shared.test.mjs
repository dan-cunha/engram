// Herd session layout, row text and permission-form logic shared with the dashboard page. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import "../lib/shared/herd.js";

const H = globalThis.EngramHerd;

const live = (pid, group, extra = {}) => ({ group, label: `session ${pid}`, kind: "terminal", pid, sessionId: `s${pid}`, waveBlockId: null, ...extra });
const run = (id, endedAtSeconds, extra = {}) => ({ group: "complete", label: `run ${id}`, kind: "terminal", cwd: `/a/${id}`, sessionId: id, endedAt: new Date(endedAtSeconds * 1000).toISOString(), waveBlockId: null, ...extra });
const request = (requestId, sessionId, createdAt = 0) => ({ requestId, sessionId, toolName: "Bash", toolInputJSON: "{}", createdAt });

const layoutOf = (rows, requests = [], expanded = false, firstSeen) => H.buildPanelLayout(rows, requests, expanded, firstSeen);
const keys = (rows, expanded = false) => H.panelItems(layoutOf(rows, [], expanded)).map(H.panelItemKey);
const footerKeys = (rows, expanded) => H.completeFooterItems(layoutOf(rows, [], expanded)).map(H.panelItemKey);

test("layout: sections run sessions, complete, with needs-you rows folded into sessions", () => {
  const layout = layoutOf([live(1, "running"), live(2, "idle"), live(3, "needs-you", { waitingFor: "permission prompt" }), run("done", 10)]);
  assert.deepEqual(layout.sections.map((s) => s.group), ["sessions", "complete"]);
  assert.deepEqual(layout.sections.map((s) => s.count), [3, 1]);
  assert.deepEqual(layout.sections[0].sessions.map((s) => s.pid), [3, 1, 2]);
});

test("layout: both sections stay when empty", () => {
  const layout = layoutOf([live(1, "running")]);
  assert.deepEqual(layout.sections.map((s) => s.group), ["sessions", "complete"]);
  assert.deepEqual(layout.sections.map((s) => s.count), [1, 0]);
  assert.deepEqual(layoutOf([]).sections.map((s) => s.count), [0, 0]);
});

test("layout: needs-you follows first-seen order, not activity", () => {
  const rows = [live(5, "needs-you", { ageSeconds: 10 }), live(6, "needs-you", { ageSeconds: 30 }), live(2, "needs-you", { ageSeconds: 5 })];
  const layout = layoutOf(rows, [], false, H.trackFirstSeen(H.emptyFirstSeen(), rows));
  assert.deepEqual(layout.sections[0].sessions.map((s) => s.pid), [2, 5, 6]);
});

test("layout: complete runs sort most recently ended first and drop runs whose session is live", () => {
  assert.deepEqual(layoutOf([run("old", 100), run("new", 300), run("mid", 200)]).sections.pop().runs.map((r) => r.sessionId), ["new", "mid", "old"]);
  assert.deepEqual(layoutOf([live(1, "idle", { sessionId: "live" }), run("live", 10), run("gone", 5)]).sections.pop().runs.map((r) => r.sessionId), ["gone"]);
});

test("layout: the first state is explicit, the caller's tracker is never mutated", () => {
  const before = H.emptyFirstSeen();
  const after = H.trackFirstSeen(before, [live(3, "idle")]);
  assert.deepEqual(before, { order: {}, next: 0, missing: {} });
  assert.notEqual(after, before);
  assert.deepEqual(H.emptyFirstSeen(), H.emptyFirstSeen());
});

test("requests: attach to their live session oldest first, orphans are surfaced separately", () => {
  const target = live(1, "needs-you", { sessionId: "abc" }), other = live(2, "running", { sessionId: "other" });
  const layout = layoutOf([target, other], [request("late", "abc", 20), request("early", "abc", 10), request("orphan", "gone", 5)]);
  assert.deepEqual(H.requestsForSession(layout, target).map((r) => r.requestId), ["early", "late"]);
  assert.deepEqual(layout.unmatchedRequests.map((r) => r.requestId), ["orphan"]);
  assert.deepEqual(H.requestsForSession(layout, other), []);
  assert.deepEqual(H.requestsForSession(layout, { group: "running", label: "x", kind: "chain" }), []);
});

test("requests: created together they order by request id, and a session that only appears as a complete run is unmatched", () => {
  assert.deepEqual(layoutOf([], [request("b", "x", 1), request("a", "x", 1)]).unmatchedRequests.map((r) => r.requestId), ["a", "b"]);
  assert.deepEqual(layoutOf([run("finished", 1)], [request("r", "finished")]).unmatchedRequests.map((r) => r.requestId), ["r"]);
});

test("items: one sessions header over its rows, never the complete section", () => {
  assert.deepEqual(keys([live(1, "running", { ageSeconds: 20 }), live(3, "running", { ageSeconds: 5 }), run("done", 10)], true), ["header:sessions", "session:1", "session:3"]);
  assert.deepEqual(keys([run("done", 10)], true), ["header:sessions", "empty:sessions"]);
  assert.deepEqual(keys([run("a", 1)], false), keys([run("a", 1)], true));
});

test("footer: collapsed is the header with the total count, an empty collapsed one has no placeholder", () => {
  assert.deepEqual(H.completeFooterItems(layoutOf([run("a", 1), run("b", 2)])), [{ kind: "header", group: "complete", count: 2 }]);
  assert.deepEqual(footerKeys([], false), ["header:complete"]);
});

test("footer: expanded puts the header last with the newest run directly above it", () => {
  assert.deepEqual(footerKeys([run("a", 1), run("b", 2)], true), ["complete:a", "complete:b", "header:complete"]);
  const runs = [{ ...run("old-beta", 1), repoRoot: "/w/beta" }, { ...run("mid-alpha", 2), repoRoot: "/w/alpha" }, { ...run("new-beta", 3), repoRoot: "/w/beta" }];
  assert.deepEqual(footerKeys(runs, true), ["repo:complete:/w/alpha", "complete:mid-alpha", "repo:complete:/w/beta", "complete:old-beta", "complete:new-beta", "header:complete"]);
});

test("footer: expanded shows only the five most recent runs but counts all, and an empty one shows its placeholder", () => {
  const runs = Array.from({ length: 8 }, (_, i) => run(`r${i + 1}`, i + 1));
  const items = H.completeFooterItems(layoutOf(runs, [], true));
  assert.deepEqual(items.map(H.panelItemKey), ["complete:r4", "complete:r5", "complete:r6", "complete:r7", "complete:r8", "header:complete"]);
  assert.deepEqual(items[items.length - 1], { kind: "header", group: "complete", count: 8 });
  assert.deepEqual(footerKeys([], true), ["empty:complete", "header:complete"]);
});

test("footer: expanded clusters the five most recent runs by repo, subheader above its rows", () => {
  const runs = [{ ...run("a", 5), repoRoot: "/w/beta" }, { ...run("b", 4), repoRoot: "/w/alpha" }, { ...run("c", 3), repoRoot: "/w/beta" }, run("d", 2)];
  assert.deepEqual(footerKeys(runs, true), ["repo:complete:", "complete:d", "repo:complete:/w/alpha", "complete:b", "repo:complete:/w/beta", "complete:c", "complete:a", "header:complete"]);
});

test("section titles and empty texts", () => {
  assert.deepEqual(["sessions", "complete"].map(H.groupTitle), ["Sessions", "Complete"]);
  assert.deepEqual(["sessions", "complete"].map(H.groupEmptyText), ["No sessions", "No runs finished in the last 12 hours"]);
});

test("items: clusters under repo subheaders ordered by their first row, regardless of state", () => {
  const rows = [live(1, "running", { repoRoot: "/w/zeta" }), live(2, "idle", { repoRoot: "/w/alpha" }), live(3, "running", { repoRoot: "/w/alpha" }), live(4, "running", { repoRoot: "/w/zeta" }), live(5, "running")];
  assert.deepEqual(keys(rows), ["header:sessions", "repo:sessions:/w/zeta", "session:1", "session:4", "repo:sessions:/w/alpha", "session:2", "session:3", "repo:sessions:", "session:5"]);
});

test("items: repo subheader carries the folder name and the full path", () => {
  assert.deepEqual(H.panelItems(layoutOf([live(1, "running", { repoRoot: "/w/alpha/" })]))[1], { kind: "repo", group: "sessions", repoRoot: "/w/alpha", label: "alpha" });
});

test("items: a lone No repo cluster has no subheader, a lone real repo keeps one, No repo gets one beside another cluster", () => {
  assert.deepEqual(keys([live(1, "running"), live(2, "idle", { repoRoot: "" })]).slice(0, 3), ["header:sessions", "session:1", "session:2"]);
  assert.deepEqual(keys([live(1, "running", { repoRoot: "/w/alpha" })]).slice(0, 3), ["header:sessions", "repo:sessions:/w/alpha", "session:1"]);
  assert.deepEqual(keys([live(1, "running"), live(2, "running", { repoRoot: "/w/a" })]).slice(0, 5), ["header:sessions", "repo:sessions:", "session:1", "repo:sessions:/w/a", "session:2"]);
});

test("items: same-repo rows under different trailing slashes share one subheader", () => {
  assert.deepEqual(keys([live(1, "running", { repoRoot: "/w/a/" }), live(2, "running", { repoRoot: "/w/a" })]).slice(0, 4), ["header:sessions", "repo:sessions:/w/a", "session:1", "session:2"]);
});

test("items: a session's key survives a group change", () => {
  assert.ok(keys([live(7, "running")]).includes("session:7"));
  assert.ok(keys([live(7, "idle")]).includes("session:7"));
});

test("items: pidless rows get distinct keys", () => {
  const pidless = (sessionId, chainRun) => ({ group: "running", label: "x", kind: "chain", sessionId, chainRun, waveBlockId: null });
  const ks = [pidless("a"), pidless("b"), pidless("c", "r1")].map((session) => H.panelItemKey({ kind: "session", session }));
  assert.equal(new Set(ks).size, 3);
  assert.ok(!ks.some((k) => k.includes("undefined")));
});

test("clusterByRepo: folder-name labels in first-row order, No repo with no forced position", () => {
  const at = (pid, repoRoot) => live(pid, "running", { repoRoot });
  assert.deepEqual(H.clusterByRepo([at(1, "/w/zeta"), at(2, "/w/Alpha"), at(3, "/w/beta"), at(4, "/w/zeta")]).map((c) => c.label), ["zeta", "Alpha", "beta"]);
  const clusters = H.clusterByRepo([at(1, null), at(2, "/w/zeta"), at(3, undefined), at(4, "")]);
  assert.deepEqual(clusters.map((c) => c.label), ["No repo", "zeta"]);
  assert.equal(clusters[0].repoRoot, null);
  assert.deepEqual(clusters[0].rows.map((r) => r.pid), [1, 3, 4]);
});

test("clusterByRepo: trailing slashes are stripped, same labels are disambiguated, a repo named No repo is told apart", () => {
  const at = (pid, repoRoot) => live(pid, "running", { repoRoot });
  const slashes = H.clusterByRepo([at(1, "/w/a/"), at(2, "/w/a//"), at(3, "/w/a"), at(4, "")]);
  assert.deepEqual(slashes.map((c) => c.repoRoot), ["/w/a", null]);
  assert.deepEqual(slashes[0].rows.map((r) => r.pid), [1, 2, 3]);
  assert.deepEqual(H.clusterByRepo([at(1, "/z/app"), at(2, "/a/app"), at(3, "/w/other")]).map((c) => c.label), ["z/app", "a/app", "other"]);
  assert.deepEqual(H.clusterByRepo([at(1, null), at(2, "/w/No repo")]).map((c) => c.label), ["No repo", "w/No repo"]);
  assert.deepEqual(H.clusterByRepo([at(3, "/w/a"), at(1, "/w/a"), at(2, "/w/a")])[0].rows.map((r) => r.pid), [3, 1, 2]);
  assert.deepEqual(H.clusterByRepo([]), []);
});

test("normalizeRepoRoot and rowBranch", () => {
  for (const [input, expected] of [[null, null], [undefined, null], ["", null], ["/w/a", "/w/a"], ["/w/a/", "/w/a"], ["/w/a///", "/w/a"]]) assert.equal(H.normalizeRepoRoot(input), expected);
  for (const [branch, expected] of [[null, null], [undefined, null], ["", null], ["main", "main"]]) assert.equal(H.rowBranch({ branch }), expected);
});

test("stable order: a running to idle to running flip keeps its index", () => {
  const replay = (snapshots) => {
    let firstSeen = H.emptyFirstSeen();
    return snapshots.map((rows) => { firstSeen = H.trackFirstSeen(firstSeen, rows); return H.panelItems(layoutOf(rows, [], false, firstSeen)).map(H.panelItemKey); });
  };
  const flips = (group) => [live(10, "running"), live(20, group), live(30, "idle")];
  const [first, ...rest] = replay([flips("running"), flips("idle"), flips("running"), flips("idle")]);
  assert.equal(first.filter((k) => k.startsWith("session:")).indexOf("session:20"), 1);
  for (const ks of rest) assert.deepEqual(ks, first);

  const withMiddle = (group) => [live(10, "running"), live(20, group), live(30, "idle")];
  const [before, needing, after] = replay([withMiddle("running"), withMiddle("needs-you"), withMiddle("idle")]);
  assert.deepEqual(needing, ["header:sessions", "session:20", "session:10", "session:30"]);
  assert.deepEqual(after, before);
});

test("stable order: new pids append, the first snapshot orders by pid, ages never reorder", () => {
  const sessionKeys = (snapshots) => {
    let firstSeen = H.emptyFirstSeen(), last;
    for (const rows of snapshots) { firstSeen = H.trackFirstSeen(firstSeen, rows); last = H.panelItems(layoutOf(rows, [], false, firstSeen)).map(H.panelItemKey).filter((k) => k.startsWith("session:")); }
    return last;
  };
  assert.deepEqual(sessionKeys([[live(30, "idle"), live(10, "running"), live(20, "idle")]]), ["session:10", "session:20", "session:30"]);
  assert.deepEqual(sessionKeys([[live(20, "idle"), live(30, "running")], [live(20, "idle"), live(10, "running"), live(30, "running")]]), ["session:20", "session:30", "session:10"]);
  const aged = (ages) => [10, 20, 30].map((pid, i) => live(pid, "running", { ageSeconds: ages[i] }));
  assert.deepEqual(sessionKeys([aged([5, 50, 500]), aged([900, 4, 40])]), sessionKeys([aged([5, 50, 500])]));
});

test("stable order: a missing pid keeps its slot for one snapshot and is forgotten after two", () => {
  const sessionKeys = (snapshots) => {
    let firstSeen = H.emptyFirstSeen(), last;
    for (const rows of snapshots) { firstSeen = H.trackFirstSeen(firstSeen, rows); last = H.panelItems(layoutOf(rows, [], false, firstSeen)).map(H.panelItemKey).filter((k) => k.startsWith("session:")); }
    return last;
  };
  const both = [live(10, "idle"), live(20, "idle")], only20 = [live(20, "idle")];
  assert.deepEqual(sessionKeys([both, only20, both]), ["session:10", "session:20"]);
  assert.deepEqual(sessionKeys([both, only20, only20, both]), ["session:20", "session:10"]);
  assert.deepEqual(sessionKeys([both, only20, both, only20, both]), ["session:10", "session:20"]);
  const full = [live(30, "idle"), live(10, "running"), live(20, "idle")];
  assert.deepEqual(sessionKeys([full, [], full]), sessionKeys([full]));

  const one = H.trackFirstSeen(H.emptyFirstSeen(), both);
  const missingOnce = H.trackFirstSeen(one, only20);
  assert.equal(missingOnce.order[10], 0);
  assert.deepEqual(Object.keys(missingOnce.missing), ["10"]);
  const missingTwice = H.trackFirstSeen(missingOnce, only20);
  assert.equal(10 in missingTwice.order, false);
  assert.equal(Object.keys(missingTwice.missing).length, 0);
});

test("stable order: needs-you clusters keep first-seen order when activity changes", () => {
  const rows = (ages) => [live(10, "needs-you", { repoRoot: "/w/zeta", ageSeconds: ages[0] }), live(20, "needs-you", { repoRoot: "/w/alpha", ageSeconds: ages[1] }), live(30, "needs-you", { repoRoot: "/w/zeta", ageSeconds: ages[2] })];
  let firstSeen = H.emptyFirstSeen();
  const render = (r) => { firstSeen = H.trackFirstSeen(firstSeen, r); return H.panelItems(layoutOf(r, [], false, firstSeen)).map(H.panelItemKey); };
  const first = render(rows([50, 40, 30]));
  assert.deepEqual(first, ["header:sessions", "repo:sessions:/w/zeta", "session:10", "session:30", "repo:sessions:/w/alpha", "session:20"]);
  assert.deepEqual(render(rows([1, 900, 500])), first);
});

test("stable order: complete rows and rows with a start time take no first-seen slot, an unchanged snapshot returns the same state", () => {
  assert.deepEqual(Object.keys(H.trackFirstSeen(H.emptyFirstSeen(), [live(1, "idle"), run("done", 5)]).order), ["1"]);
  assert.deepEqual(Object.keys(H.trackFirstSeen(H.emptyFirstSeen(), [live(1, "idle", { startedAtMs: 100 }), live(2, "idle")]).order), ["2"]);
  const rows = [live(1, "idle"), live(2, "running")];
  const once = H.trackFirstSeen(H.emptyFirstSeen(), rows);
  assert.equal(H.trackFirstSeen(once, rows), once);
});

test("startedAtMs order: start time ascending regardless of pid or backend order, ties by pid", () => {
  const started = (pid, startedAtMs, group = "idle", extra = {}) => live(pid, group, { startedAtMs, ...extra });
  const sessionPids = (rows, firstSeen) => layoutOf(rows, [], false, firstSeen).sections.find((s) => s.group === "sessions").sessions.map((s) => s.pid);
  assert.deepEqual(sessionPids([started(1, 300), started(9, 100, "running"), started(5, 200)]), [9, 5, 1]);
  const needs = [started(1, 300, "needs-you"), started(9, 100, "needs-you"), started(5, 200, "needs-you")];
  assert.deepEqual(layoutOf(needs).sections[0].sessions.map((s) => s.pid), [9, 5, 1]);
  assert.deepEqual(sessionPids([started(7, 100), started(3, 100), started(5, 100)]), [3, 5, 7]);
  const rows = [started(4, 400), started(1, 100), started(3, 300), started(2, 200)];
  assert.deepEqual(sessionPids([...rows].reverse()), sessionPids(rows));
  const flips = (group) => [started(1, 100), started(2, 200, group), started(3, 300)];
  assert.deepEqual(sessionPids(flips("running")), sessionPids(flips("idle")));
});

test("startedAtMs order: pidless rows tie-break by sessionId then chainRun and sort after pid rows, rows with a start time lead", () => {
  const pidless = (sessionId, chainRun, group = "running") => ({ group, label: "x", kind: "chain", startedAtMs: 100, sessionId, chainRun, waveBlockId: null });
  const ordered = layoutOf([pidless("b"), pidless("a", "2"), pidless("a", "1")]).sections[0].sessions;
  assert.deepEqual(ordered.map((r) => `${r.sessionId}${r.chainRun ?? ""}`), ["a1", "a2", "b"]);
  const sessionPids = (rows, firstSeen) => layoutOf(rows, [], false, firstSeen).sections.find((s) => s.group === "sessions").sessions.map((s) => s.pid);
  assert.deepEqual(sessionPids([pidless("a", undefined, "idle"), live(2, "idle", { startedAtMs: 100 })]), [2, undefined]);
  assert.deepEqual(sessionPids([live(1, "idle"), live(9, "idle", { startedAtMs: 500 })]), [9, 1]);
});

test("startedAtMs order: a null or non-finite start time falls back to first-seen order, even across a dropped snapshot", () => {
  const sessionPids = (rows, firstSeen) => layoutOf(rows, [], false, firstSeen).sections.find((s) => s.group === "sessions").sessions.map((s) => s.pid);
  const rows = [live(20, "idle", { startedAtMs: null }), live(10, "idle", { startedAtMs: null }), live(30, "idle", { startedAtMs: NaN })];
  assert.deepEqual(sessionPids(rows, H.trackFirstSeen(H.emptyFirstSeen(), rows)), [10, 20, 30]);
  const initial = [live(30, "idle"), live(10, "idle"), live(20, "idle")];
  let firstSeen = H.trackFirstSeen(H.emptyFirstSeen(), initial);
  const before = sessionPids(initial, firstSeen);
  firstSeen = H.trackFirstSeen(H.trackFirstSeen(firstSeen, []), initial);
  assert.deepEqual(sessionPids(initial, firstSeen), before);
});

test("row text: title falls back to folder then pid, treating - as missing", () => {
  assert.equal(H.rowTitle({ label: "named", cwd: "/a/b/proj", pid: 1 }), "named");
  assert.equal(H.rowTitle({ label: "-", cwd: "/a/b/proj", pid: 1 }), "proj");
  assert.equal(H.rowTitle({ label: "", cwd: "/a/b/proj", pid: 1 }), "proj");
  assert.equal(H.rowTitle({ label: "-", pid: 7 }), "pid 7");
  assert.equal(H.rowTitle({ label: "-", cwd: "", pid: 7 }), "pid 7");
});

test("row text: folder name handles trailing slashes and root, subtitles join project and kind", () => {
  assert.equal(H.folderName("/a/b/proj/"), "proj");
  assert.equal(H.folderName("/"), "/");
  assert.equal(H.folderName(null), null);
  assert.equal(H.rowSubtitle("/a/b/proj", "terminal"), "proj · terminal");
  assert.equal(H.rowSubtitle(undefined, "chain"), "chain");
});

test("row text: the live subtitle leads with the waiting reason", () => {
  assert.equal(H.liveRowSubtitle({ cwd: "/a/proj", kind: "terminal", waitingFor: "permission prompt" }), "permission prompt · proj · terminal");
  assert.equal(H.liveRowSubtitle({ cwd: "/a/proj", kind: "terminal" }), "proj · terminal");
  assert.equal(H.liveRowSubtitle({ cwd: "/a/proj", kind: "terminal", waitingFor: "" }), "proj · terminal");
});

test("row text: durations and ages", () => {
  const cases = [[0, "0s"], [59.9, "59s"], [65, "1m 05s"], [303, "5m 03s"], [3725, "1h 02m"], [-5, "0s"]];
  for (const [seconds, text] of cases) assert.equal(H.formatDuration(seconds), text);
  const row = live(1, "running", { ageSeconds: 60 });
  assert.equal(H.formatRowAge(row, 1_000_000, 1_000_000), "1m 00s");
  assert.equal(H.formatRowAge(row, 1_000_000, 1_005_000), "1m 05s");
  assert.equal(H.formatRowAge(live(2, "running"), 0, 5000), null);
  assert.equal(H.formatRowAge(run("a", 1000), 0, 1000_000 + 303_000), "5m 03s ago");
});

test("tool input summary: prefers command, then file_path, then url, skipping empty or non-string values", () => {
  assert.equal(H.summarizeToolInput({ command: "ls -la", file_path: "/x" }), "ls -la");
  assert.equal(H.summarizeToolInput({ file_path: "/tmp/a.txt", content: "zzz" }), "/tmp/a.txt");
  assert.equal(H.summarizeToolInput({ url: "https://example.com/a" }), "https://example.com/a");
  assert.equal(H.summarizeToolInput({ command: "", file_path: "/x" }), "/x");
  assert.equal(H.summarizeToolInput({ command: 5 }), '{"command":5}');
});

test("tool input summary: falls back to compact sorted JSON", () => {
  assert.equal(H.summarizeToolInput({ b: 2, a: "x/y" }), '{"a":"x/y","b":2}');
  assert.equal(H.summarizeToolInput({ z: { y: 1, x: 2 }, a: [{ d: 1, c: 2 }] }), '{"a":[{"c":2,"d":1}],"z":{"x":2,"y":1}}');
  assert.equal(H.summarizeToolInput({}), "");
});

test("tool input summary: truncates at 300 characters with an ellipsis, counting code points", () => {
  const summary = H.summarizeToolInput({ command: "a".repeat(1000) });
  assert.equal(Array.from(summary).length, H.TOOL_INPUT_SUMMARY_MAX_LENGTH + 1);
  assert.ok(summary.endsWith("…"));
  assert.equal(H.summarizeToolInput({ command: "a".repeat(300) }), "a".repeat(300));
  const emoji = H.summarizeToolInput({ command: "😀".repeat(400) });
  assert.equal(Array.from(emoji).length, 301);
  assert.equal(emoji, "😀".repeat(300) + "…");
});

test("tool input: parses the request's JSON, tolerating junk", () => {
  assert.deepEqual(H.parseToolInput('{"command":"ls"}'), { command: "ls" });
  assert.deepEqual(H.parseToolInput("[1]"), {});
  assert.deepEqual(H.parseToolInput("nope"), {});
});

const questionInput = (multiSelect = false) => ({
  questions: [
    { question: "Which library?", header: "Lib", multiSelect: false, options: [{ label: "A", description: "first" }, { label: "B", description: "second" }] },
    { question: "Which features?", header: "Feat", multiSelect, options: [{ label: "x" }, { label: "y, z" }, { label: 'q"r' }] },
  ],
});

test("question form: rejects input without usable questions", () => {
  for (const bad of [{}, { questions: [] }, { questions: [{ question: "Q", options: [] }] }, { questions: [{ options: [{ label: "a" }] }] }, { questions: ["Q"] }]) assert.equal(H.createQuestionForm(bad), null);
});

test("question form: answers stay null until every question has a pick", () => {
  let form = H.createQuestionForm(questionInput());
  assert.equal(H.questionAnswers(form), null);
  assert.equal(H.canSubmitQuestionForm(form), false);
  form = H.toggleOption(form, form.questions[0], "B");
  assert.equal(H.questionAnswers(form), null);
  form = H.toggleOption(form, form.questions[1], "x");
  assert.deepEqual(H.questionAnswers(form), { "Which library?": "B", "Which features?": "x" });
  assert.equal(H.canSubmitQuestionForm(form), true);
});

test("question form: single select replaces the previous pick, multi select toggles", () => {
  let form = H.createQuestionForm(questionInput());
  form = H.toggleOption(form, form.questions[0], "A");
  form = H.toggleOption(form, form.questions[0], "B");
  assert.equal(H.isOptionSelected(form, form.questions[0], "B"), true);
  assert.equal(H.isOptionSelected(form, form.questions[0], "A"), false);
  let multi = H.createQuestionForm(questionInput(true));
  multi = H.toggleOption(multi, multi.questions[1], "x");
  multi = H.toggleOption(multi, multi.questions[1], "x");
  assert.equal(H.isOptionSelected(multi, multi.questions[1], "x"), false);
});

test("question form: multi select joins labels in option order and JSON-quotes ones with a comma or a quote", () => {
  let form = H.createQuestionForm(questionInput(true));
  form = H.toggleOption(form, form.questions[0], "A");
  form = H.toggleOption(form, form.questions[1], 'q"r');
  form = H.toggleOption(form, form.questions[1], "x");
  form = H.toggleOption(form, form.questions[1], "y, z");
  assert.equal(H.questionAnswers(form)["Which features?"], 'x, "y, z", "q\\"r"');
  assert.equal(H.joinMultiSelect(["a", "b"]), "a, b");
  assert.equal(H.joinMultiSelect(["a/b, c"]), '"a/b, c"');
});

test("question form: toggling does not mutate the previous form", () => {
  const form = H.createQuestionForm(questionInput());
  H.toggleOption(form, form.questions[0], "A");
  assert.equal(H.isOptionSelected(form, form.questions[0], "A"), false);
});

test("answers payload carries the question-to-label map and waits for every pick", () => {
  let form = H.createQuestionForm({ questions: [{ question: "Which color?", options: [{ label: "Blue" }, { label: "Red" }] }] });
  assert.equal(H.answersPayload(form), null);
  form = H.toggleOption(form, form.questions[0], "Blue");
  assert.deepEqual(JSON.parse(JSON.stringify(H.answersPayload(form))), { kind: "answers", answers: { "Which color?": "Blue" } });
});

test("answers payload is accepted by the server's answer validator", async () => {
  const { validateAnswer } = await import("../lib/herd.mjs");
  let form = H.createQuestionForm(questionInput(true));
  form = H.toggleOption(form, form.questions[0], "A");
  form = H.toggleOption(form, form.questions[1], "y, z");
  assert.deepEqual(validateAnswer(H.answersPayload(form)).value, { kind: "answers", answers: { "Which library?": "A", "Which features?": '"y, z"' } });
});

test("permission answers: allow and deny match the bridge's decoder, and the AskUserQuestion tool name is fixed", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(H.ALLOW_ANSWER)), { kind: "allow" });
  assert.equal(JSON.stringify(H.denyAnswer()), '{"kind":"deny"}');
  assert.equal(JSON.stringify(H.denyAnswer(null)), '{"kind":"deny"}');
  assert.deepEqual(JSON.parse(JSON.stringify(H.denyAnswer("nope"))), { kind: "deny", message: "nope" });
  assert.equal(H.ASK_USER_QUESTION_TOOL, "AskUserQuestion");
});

test("every group but complete allows replies", () => {
  assert.deepEqual(["needs-you", "running", "idle", "complete"].filter(H.groupAllowsReply), ["needs-you", "running", "idle"]);
});

test("subagentLabel: null for main-agent requests, names the type when present, omits a missing one", () => {
  const base = { requestId: "r1", sessionId: "s1", toolName: "Bash", toolInputJSON: "{}", createdAt: 1 };
  assert.equal(H.subagentLabel(base), null);
  assert.equal(H.subagentLabel({ ...base, agentId: null, agentType: "Explore" }), null);
  assert.equal(H.subagentLabel({ ...base, agentId: "" }), null);
  assert.equal(H.subagentLabel({ ...base, agentId: "a1", agentType: "Explore" }), "Subagent: Explore — terminal shows this only after you answer here");
  assert.equal(H.subagentLabel({ ...base, agentId: "a1" }), "Subagent — terminal shows this only after you answer here");
  assert.equal(H.subagentLabel({ ...base, agentId: "a1", agentType: "" }), "Subagent — terminal shows this only after you answer here");
});

test("a __proto__ key is an ordinary key in every lookup table", () => {
  const answers = H.questionAnswers(H.toggleOption(H.createQuestionForm({ questions: [{ question: "__proto__", options: [{ label: "yes" }] }] }), { text: "__proto__", multiSelect: false }, "yes"));
  assert.equal(JSON.stringify(answers), '{"__proto__":"yes"}');
  assert.equal(JSON.stringify(H.answersPayload(H.toggleOption(H.createQuestionForm({ questions: [{ question: "__proto__", options: [{ label: "yes" }] }] }), { text: "__proto__", multiSelect: false }, "yes"))), '{"kind":"answers","answers":{"__proto__":"yes"}}');

  const target = live(1, "needs-you", { sessionId: "__proto__" });
  const layout = layoutOf([target], [request("r1", "__proto__"), request("r2", "other")]);
  assert.deepEqual(H.requestsForSession(layout, target).map((r) => r.requestId), ["r1"]);
  assert.deepEqual(layout.unmatchedRequests.map((r) => r.requestId), ["r2"]);
  assert.deepEqual(layoutOf([live(2, "idle", { sessionId: "__proto__" }), run("__proto__", 1)]).sections.pop().runs, []);

  const clusters = H.clusterByRepo([live(1, "running", { repoRoot: "/w/__proto__" }), live(2, "running", { repoRoot: "/x/__proto__" }), live(3, "running", { repoRoot: "/w/__proto__" })]);
  assert.deepEqual(clusters.map((c) => [c.label, c.rows.length]), [["w/__proto__", 2], ["x/__proto__", 1]]);
  assert.deepEqual(H.clusterByRepo([live(1, "running", { repoRoot: "__proto__" })]).map((c) => c.rows.length), [1]);

  assert.equal(H.summarizeToolInput(H.parseToolInput('{"b":1,"__proto__":{"y":1,"x":2}}')), '{"__proto__":{"x":2,"y":1},"b":1}');
});

test("picksOf reads only own picks: a plain {} picks and the question text toString yields no pick", () => {
  const question = { text: "toString", multiSelect: false, options: [{ label: "a" }] };
  const form = { questions: [question], picks: {} };
  assert.equal(H.isOptionSelected(form, question, "a"), false);
  assert.equal(H.questionAnswers(form), null);
  assert.equal(H.isOptionSelected(H.toggleOption(form, question, "a"), question, "a"), true);
});

test("the app page inlines the herd shared script and every script compiles", async () => {
  const { renderApp } = await import("../lib/webapp.mjs");
  const vm = await import("node:vm");
  const html = renderApp().html;
  assert.match(html, /root\.EngramHerd = /);
  for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new vm.Script(code));
});

test("lightTone lights only a known colour with a positive count, and ignores inherited names", () => {
  assert.equal(H.lightTone("orange", 2), "orange");
  assert.equal(H.lightTone("yellow", 1), "yellow");
  assert.equal(H.lightTone("green", 3), "green");
  assert.equal(H.lightTone("orange", 0), "none");
  assert.equal(H.lightTone("purple", 4), "none");
  assert.equal(H.lightTone("toString", 4), "none");
  assert.equal(H.lightTone(undefined, 4), "none");
  assert.equal(H.lightTone(null, undefined), "none");
});

test("the app page carries the live sessions panel on its own Sessions tab and wires its polling", async () => {
  const { renderApp } = await import("../lib/webapp.mjs");
  const html = renderApp().html;
  const at = (needle) => html.indexOf(needle);
  assert.ok(at('id="sessions"') >= 0 && at('id="sessions"') < at('id="herd"'));
  assert.ok(!(at('id="wb"') < at('id="herd"') && at('id="herd"') < at('id="bd-strip"')));
  for (const hook of ["/api/herd/sessions", "/api/herd/pending", "data-hdcomplete", "Herd unavailable: ", "Prompts unavailable: ", 'id="herd" aria-label="Live sessions" data-keep', "Permission requests without a session"]) {
    assert.ok(html.includes(hook), hook);
  }
  for (const hook of ["/api/herd/answer", "/api/herd/send", "/api/herd/jump", "data-hdact", "data-hdreply", "No messaging socket", "Submit answers", "Select all that apply"]) {
    assert.ok(html.includes(hook), hook);
  }
});

test("reply draft: send needs a socket, non-blank text and no send in flight", () => {
  const draft = (text, kind = "idle") => ({ text, status: { kind } });
  assert.equal(H.canSendReply(draft("hi"), true), true);
  assert.equal(H.canSendReply(draft("hi"), false), false);
  assert.equal(H.canSendReply(draft("   "), true), false);
  assert.equal(H.canSendReply(draft(""), true), false);
  assert.equal(H.canSendReply(draft("hi", "sending"), true), false);
  assert.equal(H.canSendReply(draft("hi", "failed"), true), true);
});

test("reply draft: editing resets a sent or failed status but not a sending one", () => {
  assert.deepEqual(H.editReply({ text: "a", status: { kind: "sent" } }, "ab"), { text: "ab", status: { kind: "idle" } });
  assert.deepEqual(H.editReply({ text: "a", status: { kind: "failed", message: "x" } }, "ab"), { text: "ab", status: { kind: "idle" } });
  assert.deepEqual(H.editReply({ text: "a", status: { kind: "sending" } }, "ab"), { text: "ab", status: { kind: "sending" } });
});

test("reply draft: begin marks sending and returns the text, or null when it cannot send", () => {
  assert.deepEqual(H.beginReplySend({ text: "go", status: { kind: "idle" } }, true), { draft: { text: "go", status: { kind: "sending" } }, text: "go" });
  assert.equal(H.beginReplySend({ text: "go", status: { kind: "idle" } }, false), null);
  assert.equal(H.beginReplySend({ text: "go", status: { kind: "sending" } }, true), null);
  assert.equal(H.beginReplySend(H.EMPTY_REPLY_DRAFT, true), null);
});

test("reply draft: success clears the text unless it was edited meanwhile, failure keeps it", () => {
  const sending = (text) => ({ text, status: { kind: "sending" } });
  assert.deepEqual(H.finishReplySend(sending("go"), "go", null), { text: "", status: { kind: "sent" } });
  assert.deepEqual(H.finishReplySend(sending("go on"), "go", null), { text: "go on", status: { kind: "sent" } });
  assert.deepEqual(H.finishReplySend(sending("go"), "go", "no socket"), { text: "go", status: { kind: "failed", message: "no socket" } });
});

test("canReceiveMessages needs a pid and an explicit true", () => {
  assert.equal(H.canReceiveMessages({ pid: 4, canReceiveMessages: true }), true);
  assert.equal(H.canReceiveMessages({ pid: 4, canReceiveMessages: false }), false);
  assert.equal(H.canReceiveMessages({ pid: 4 }), false);
  assert.equal(H.canReceiveMessages({ pid: null, canReceiveMessages: true }), false);
  for (const pid of [0, -3, 4.5, "4", NaN]) assert.equal(H.canReceiveMessages({ pid, canReceiveMessages: true }), false, String(pid));
});

test("isPid accepts only positive integers", () => {
  assert.equal(H.isPid(1), true);
  for (const v of [0, -1, 1.5, "1", null, undefined, NaN, Infinity]) assert.equal(H.isPid(v), false, String(v));
});

test("jumpTarget: a chain run opens in the dashboard, else the pid is jumped, else nothing", () => {
  assert.deepEqual(H.jumpTarget({ pid: 7, chainRun: "slug/run1" }), { kind: "run", run: "slug/run1", pid: 7 });
  assert.deepEqual(H.jumpTarget({ pid: null, chainRun: "slug/run1" }), { kind: "run", run: "slug/run1", pid: null });
  assert.deepEqual(H.jumpTarget({ pid: "7", chainRun: "slug/run1" }), { kind: "run", run: "slug/run1", pid: null });
  assert.equal(H.jumpTarget({ pid: 0, chainRun: null }), null);
  assert.equal(H.jumpTarget({ pid: 2.5, chainRun: null }), null);
  assert.equal(H.jumpTarget({ pid: "7", chainRun: null }), null);
  assert.deepEqual(H.jumpTarget({ pid: 7, chainRun: null }), { kind: "pid", pid: 7 });
  assert.deepEqual(H.jumpTarget({ pid: 7, chainRun: "" }), { kind: "pid", pid: 7 });
  assert.equal(H.jumpTarget({ pid: null, chainRun: null }), null);
});

test("peekSenderLabels labels a message only when the sender changes, counting tools as Claude", () => {
  const roles = ["user", "user", "assistant", "tool", "assistant", "user"];
  assert.deepEqual(H.peekSenderLabels(roles.map((role) => ({ role, text: "x" }))), ["You", null, "Claude", null, null, "You"]);
});

test("parsePeekResult returns messages oldest first as given, including an empty list", () => {
  const messages = [{ role: "user", text: "hi", at: "2026-11-18T10:00:00Z" }, { role: "assistant", text: "hello" }, { role: "tool", text: "Read foo.ts" }];
  assert.deepEqual(H.parsePeekResult({ ok: true, messages }), { messages, error: null });
  assert.deepEqual(H.parsePeekResult({ ok: true, messages: [] }), { messages: [], error: null });
});

test("parsePeekResult reports a malformed payload", () => {
  for (const payload of [null, undefined, "text", 5, [], {}, { ok: true }, { ok: true, messages: "nope" }, { ok: false, error: "x" }]) {
    assert.deepEqual(H.parsePeekResult(payload), { messages: [], error: "Malformed peek response" }, JSON.stringify(payload));
  }
});

test("parsePeekResult drops malformed entries and keeps the rest", () => {
  const result = H.parsePeekResult({
    ok: true,
    messages: [{ role: "user", text: "keep" }, { role: "system", text: "unknown role" }, { role: "toString", text: "inherited key" }, { role: "assistant", text: 5 }, null, "string", { role: "tool", text: "also keep" }],
  });
  assert.deepEqual(result, { messages: [{ role: "user", text: "keep" }, { role: "tool", text: "also keep" }], error: null });
});

test("peekTarget needs both a pid and a non-blank session id", () => {
  assert.deepEqual(H.peekTarget(live(7, "running")), { pid: 7, sessionId: "s7" });
  assert.equal(H.peekTarget(live(7, "running", { sessionId: undefined })), null);
  assert.equal(H.peekTarget(live(7, "running", { sessionId: "  " })), null);
  assert.equal(H.peekTarget(live(7, "running", { pid: undefined })), null);
});

test("peekActivity uses lastActivityMs exactly, else derives from ageSeconds, else has none", () => {
  assert.deepEqual(H.peekActivity(live(1, "running", { ageSeconds: 30, lastActivityMs: 1234 }), 100_000), { group: "running", lastActivityMs: 1234, derived: false });
  const derived = { group: "running", lastActivityMs: 70_000, derived: true };
  assert.deepEqual(H.peekActivity(live(1, "running", { ageSeconds: 30 }), 100_000), derived);
  assert.deepEqual(H.peekActivity(live(1, "running", { ageSeconds: 30, lastActivityMs: null }), 100_000), derived);
  assert.deepEqual(H.peekActivity(live(1, "idle"), 100_000), { group: "idle", lastActivityMs: null, derived: true });
});

test("shouldRefetchPeek", () => {
  const exact = (lastActivityMs, group = "running") => ({ group, lastActivityMs, derived: false });
  const derived = (lastActivityMs, group = "running") => ({ group, lastActivityMs, derived: true });
  const tol = H.PEEK_DERIVED_ACTIVITY_TOLERANCE_MS;
  assert.equal(H.shouldRefetchPeek(null, exact(1000)), true);
  const fetched = H.peekActivity(live(1, "idle", { lastActivityMs: 5000, ageSeconds: 30 }), 100_000);
  assert.equal(H.shouldRefetchPeek(fetched, H.peekActivity(live(1, "idle", { lastActivityMs: 5000, ageSeconds: 33 }), 103_700)), false);
  assert.equal(H.shouldRefetchPeek(exact(5000), exact(5001)), true);
  assert.equal(H.shouldRefetchPeek(exact(5000), exact(4999)), true);
  assert.equal(H.shouldRefetchPeek(exact(1000, "running"), exact(1000, "idle")), true);
  assert.equal(H.shouldRefetchPeek(derived(1000, "running"), derived(1000, "idle")), true);
  assert.equal(H.shouldRefetchPeek(exact(null), exact(5000)), true);
  assert.equal(H.shouldRefetchPeek(derived(null), derived(5000)), true);
  assert.equal(H.shouldRefetchPeek(exact(1000), exact(null)), false);
  assert.equal(H.shouldRefetchPeek(exact(null), exact(null)), false);
  assert.equal(H.shouldRefetchPeek(H.peekActivity(live(1, "idle", { ageSeconds: 30 }), 100_000), H.peekActivity(live(1, "idle", { ageSeconds: 32 }), 102_400)), false);
  assert.equal(H.shouldRefetchPeek(derived(1000), derived(1000 + tol)), false);
  assert.equal(H.shouldRefetchPeek(derived(1000), derived(1000 + tol + 1)), true);
  assert.equal(H.shouldRefetchPeek(derived(10_000), derived(1000)), false);
  assert.equal(H.shouldRefetchPeek(exact(1000), derived(1500)), false);
  assert.equal(H.shouldRefetchPeek(derived(1000), exact(1000 + tol + 1)), true);
});

test("peekRetryDelayMs backs off 5s, 15s, then caps at 30s", () => {
  assert.deepEqual([1, 2, 3, 4, 50].map(H.peekRetryDelayMs), [5000, 15000, 30000, 30000, 30000]);
  assert.equal(H.peekRetryDelayMs(0), 5000);
});

test("peekMessageKeys: identity survives the window shifting and repeats stay unique", () => {
  const msg = (role, text, at) => ({ role, text, at });
  const before = [msg("user", "a", "t1"), msg("assistant", "b", "t2"), msg("tool", "c", "t3")];
  const after = [before[1], before[2], msg("assistant", "d", "t4")];
  const keysBefore = H.peekMessageKeys(before), keysAfter = H.peekMessageKeys(after);
  assert.deepEqual(keysAfter.slice(0, 2), keysBefore.slice(1));
  assert.equal(new Set(keysAfter).size, 3);
  assert.equal(new Set(H.peekMessageKeys([msg("tool", "x", "t1"), msg("tool", "y", "t1")])).size, 2);
  const noStamps = H.peekMessageKeys([msg("user", "same"), msg("user", "same"), msg("user", "other")]);
  assert.equal(new Set(noStamps).size, 3);
  assert.equal(H.peekMessageKeys([msg("user", "same"), msg("user", "other")])[0], noStamps[0]);
  assert.equal(H.PEEK_MESSAGE_LIMIT, 6);
});

test("stalePeekPids lists known pids with no live session", () => {
  const sessions = [live(1, "running"), live(2, "idle"), run("done", 5)];
  assert.deepEqual(H.stalePeekPids([1, 2, 3, 4], sessions), [3, 4]);
  assert.deepEqual(H.stalePeekPids(new Set([1]), sessions), []);
  assert.deepEqual(H.stalePeekPids([1, 2], []), [1, 2]);
  assert.deepEqual(H.stalePeekPids(new Map([[1, "a"], [9, "b"]]).keys(), sessions), [9]);
});

test("stalePeekPids is not fooled by inherited object keys", () => {
  assert.deepEqual(H.stalePeekPids(["__proto__", "constructor", "toString"], [live(1, "running")]), ["__proto__", "constructor", "toString"]);
});

test("nextPeekPruning does not prune a pid on its first missing snapshot, but remembers it", () => {
  const sessions = [live(1, "running"), live(2, "idle")];
  assert.deepEqual(H.nextPeekPruning([1, 2, 3], sessions, new Set()), { prune: [], missing: new Set([3]) });
});

test("nextPeekPruning prunes a pid missing from two consecutive snapshots", () => {
  const sessions = [live(1, "running"), live(2, "idle")];
  assert.deepEqual(H.nextPeekPruning([1, 2, 3], sessions, new Set([3])), { prune: [3], missing: new Set() });
});

test("nextPeekPruning starts over for a pid that reappears between snapshots", () => {
  const first = H.nextPeekPruning([1, 3], [live(1, "running")], new Set());
  const reappeared = H.nextPeekPruning([1, 3], [live(1, "running"), live(3, "idle")], first.missing);
  assert.deepEqual(reappeared, { prune: [], missing: new Set() });
  assert.deepEqual(H.nextPeekPruning([1, 3], [live(1, "running")], reappeared.missing).prune, []);
});

test("nextPeekHoldPx grows with content and never shrinks while the width is stable", () => {
  assert.equal(H.nextPeekHoldPx(100, 150, false), 150);
  assert.equal(H.nextPeekHoldPx(150, 100, false), 150);
});

test("nextPeekHoldPx is capped at the max-h-80 height", () => {
  assert.equal(H.PEEK_MAX_HEIGHT_PX, 320);
  assert.equal(H.nextPeekHoldPx(0, 900, false), 320);
});

test("nextPeekHoldPx shrinks to the current content after the width changed", () => {
  assert.equal(H.nextPeekHoldPx(300, 120, true), 120);
  assert.equal(H.nextPeekHoldPx(100, 900, true), 320);
});

const sessionPids = (rows, requests = []) => {
  const firstSeen = H.trackFirstSeen(H.emptyFirstSeen(), rows);
  return H.panelItems(layoutOf(rows, requests, false, firstSeen)).filter((i) => i.kind === "session").map((i) => i.session.pid);
};

test("ghost: ghost rows sort after non-ghost rows within a section and keep relative order", () => {
  const rows = [
    live(1, "idle", { repoRoot: "/w/a", ghost: true }),
    live(2, "running", { repoRoot: "/w/a" }),
    live(3, "idle", { repoRoot: "/w/a", ghost: true }),
    live(4, "idle", { repoRoot: "/w/a" }),
  ];
  assert.deepEqual(sessionPids(rows), [2, 4, 1, 3]);
});

test("ghost: with no repo clusters, ghost rows sink to the bottom of the section", () => {
  const rows = [live(1, "idle", { ghost: true }), live(2, "idle"), live(3, "idle", { ghost: true })];
  assert.deepEqual(sessionPids(rows), [2, 1, 3]);
});

test("ghost: only the ghost field marks a ghost, and a pending request cancels it", () => {
  const untitled = live(1, "idle", { untitled: true });
  const ghost = live(2, "idle", { ghost: true });
  const layout = layoutOf([untitled, ghost], [request("r", "s2")]);
  assert.equal(H.isGhost(untitled, layout), false);
  assert.equal(H.isGhost(ghost, layoutOf([ghost])), true);
  assert.equal(H.isGhost(ghost, layout), false);
});

test("ghost: rows are partitioned before clustering, so cluster order follows the first non-ghost row", () => {
  const rows = [
    live(1, "idle", { repoRoot: "/w/alpha", ghost: true }),
    live(2, "idle", { repoRoot: "/w/beta" }),
    live(3, "idle", { repoRoot: "/w/alpha" }),
    live(4, "idle", { repoRoot: "/w/beta", ghost: true }),
  ];
  const firstSeen = H.trackFirstSeen(H.emptyFirstSeen(), rows);
  const items = H.panelItems(layoutOf(rows, [], false, firstSeen));
  assert.deepEqual(items.filter((i) => i.kind === "repo").map((i) => i.label), ["beta", "alpha"]);
  assert.deepEqual(items.filter((i) => i.kind === "session").map((i) => i.session.pid), [2, 4, 3, 1]);
});

test("ghost: all-ghost clusters land last in order of first appearance", () => {
  const rows = [
    live(1, "idle", { repoRoot: "/w/a", ghost: true }),
    live(2, "idle", { repoRoot: "/w/b", ghost: true }),
    live(3, "idle", { repoRoot: "/w/c" }),
    live(4, "idle", { repoRoot: "/w/d", ghost: true }),
    live(5, "idle", { repoRoot: "/w/d" }),
  ];
  const firstSeen = H.trackFirstSeen(H.emptyFirstSeen(), rows);
  const items = H.panelItems(layoutOf(rows, [], false, firstSeen));
  assert.deepEqual(items.filter((i) => i.kind === "repo").map((i) => i.label), ["c", "d", "a", "b"]);
  assert.deepEqual(items.filter((i) => i.kind === "session").map((i) => i.session.pid), [3, 5, 4, 1, 2]);
});

test("ghost: a ghost with a pending request is not demoted", () => {
  const rows = [live(1, "idle", { ghost: true }), live(2, "idle")];
  assert.deepEqual(sessionPids(rows, [request("r", "s1")]), [1, 2]);
});

test("needs-you rows lead Sessions, so a repo holding one leads and each repo appears once", () => {
  const rows = [
    live(1, "idle", { repoRoot: "/w/alpha" }),
    live(2, "running", { repoRoot: "/w/beta" }),
    live(3, "needs-you", { repoRoot: "/w/beta" }),
    live(4, "idle", { repoRoot: "/w/alpha", ghost: true }),
    live(5, "needs-you", { repoRoot: "/w/alpha" }),
  ];
  const firstSeen = H.trackFirstSeen(H.emptyFirstSeen(), rows);
  const items = H.panelItems(layoutOf(rows, [], false, firstSeen));
  assert.deepEqual(items.filter((i) => i.kind === "header").map((i) => i.group), ["sessions"]);
  assert.deepEqual(items.filter((i) => i.kind === "repo").map((i) => i.label), ["beta", "alpha"]);
  assert.deepEqual(items.filter((i) => i.kind === "session").map((i) => i.session.pid), [3, 2, 5, 1, 4]);
});

test("a needs-you ghost with no request sorts after the live rows", () => {
  const rows = [live(1, "needs-you", { ghost: true }), live(2, "idle")];
  assert.deepEqual(sessionPids(rows), [2, 1]);
});

test("items: unmatched requests follow the sessions header as a heading plus one item each, oldest first", () => {
  const layout = layoutOf([live(1, "running")], [request("b", "ghostly", 2), request("a", "gone", 1), request("m", "s1", 0)]);
  assert.deepEqual(H.panelItems(layout).map(H.panelItemKey), ["header:sessions", "unmatched-requests", "unmatched-request:a", "unmatched-request:b", "session:1"]);
  assert.equal(H.panelItems(layout)[2].request.requestId, "a");
});

test("items: no unmatched requests, no heading", () => {
  assert.deepEqual(H.panelItems(layoutOf([live(1, "running")], [request("m", "s1")])).map(H.panelItemKey), ["header:sessions", "session:1"]);
});

test("items: the empty item still follows the unmatched requests when no session is live", () => {
  assert.deepEqual(H.panelItems(layoutOf([run("done", 10)], [request("a", "done")])).map(H.panelItemKey), ["header:sessions", "unmatched-requests", "unmatched-request:a", "empty:sessions"]);
});
