// Dashboard chain board — pure placement, grouping, fading and drop logic. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { Board, RAW_BOARD, NOW, at, place } from "./board-helpers.mjs";

const board = () => Board.parseBoard(RAW_BOARD);
const card = (key, p, rows = []) => ({ key, place: p ? Board.placeOf(p) : null, rows });
const stoppedReview = [{ kind: "review", status: "blocked", at: 2 }, { kind: "review", status: "done", at: 1 }];

test("parseBoard: keeps stages, states, actions, capacity and the poller", () => {
  const b = board();
  assert.deepEqual(b.stages.map((s) => [s.key, s.states.map((x) => x.key)]), [["review", ["queued", "running", "sent-back", "human"]], ["qa", ["queued", "running", "verdict"]], ["release", ["ready"]]]);
  assert.deepEqual(b.stages[0].move, { action: "card-move", arg: "{key}=Code Reviewing" });
  assert.equal(b.stages[2].requeue, null);
  assert.deepEqual(b.vulnStages.map((s) => s.label), ["To claim", "Working", "MR open"]);
  assert.deepEqual([b.capacity.running, b.capacity.max, b.capacity.paused, b.capacity.holds[0].resource], [2, 3, false, "emulator"]);
  assert.equal(b.poller.pause.action, "pause");
});

test("parseBoard: a missing or empty board is null, bad stages and actions are dropped", () => {
  for (const v of [undefined, null, "x", [], {}, { stages: [] }, { stages: [{ key: "a", states: [] }] }]) assert.equal(Board.parseBoard(v), null);
  const b = Board.parseBoard({ stages: [{ key: "a", label: "A", states: [{ key: "x" }], move: { action: "m" } }, "junk"], capacity: "nope", poller: { pause: { action: "p", arg: "poller" } } });
  assert.equal(b.stages.length, 1);
  assert.equal(b.stages[0].move, null);
  assert.equal(b.stages[0].states[0].label, "x");
  assert.equal(b.capacity, null);
  assert.equal(b.poller.resume, null);
});

test("columns: stage order then state order, with the first state of each stage marked", () => {
  const cols = Board.columns(board());
  assert.deepEqual(cols.map((c) => c.key), ["review/queued", "review/running", "review/sent-back", "review/human", "qa/queued", "qa/running", "qa/verdict", "release/ready"]);
  assert.deepEqual(cols.filter((c) => c.first).map((c) => c.key), ["review/queued", "qa/queued", "release/ready"]);
});

test("layout: needs cards go to the Needs row under the column they stopped in, everything else to Flow", () => {
  const cards = [
    card("PROJ-1", place("review", "running")),
    card("PROJ-2", place("qa", "running", { needs: true, reason: "blocked on a question" })),
    card("PROJ-3", place("qa", "queued")),
    card("PROJ-4", place("review", "running", { needs: true })),
  ];
  const l = Board.layout(board(), cards, NOW);
  assert.deepEqual(Object.keys(l.needs).sort(), ["qa/running", "review/running"]);
  assert.deepEqual(l.flow["review/running"].map((c) => c.key), ["PROJ-1"]);
  assert.deepEqual(l.flow["qa/queued"].map((c) => c.key), ["PROJ-3"]);
  assert.deepEqual(l.other, []);
});

test("layout: cards with no place, an unknown stage or an unknown state land in other", () => {
  const cards = [card("PROJ-1", null), card("PROJ-2", place("nope", "running")), card("PROJ-3", place("review", "nope")), card("PROJ-4", place("release", "ready"))];
  const l = Board.layout(board(), cards, NOW);
  assert.deepEqual(l.other.map((c) => c.key), ["PROJ-1", "PROJ-2", "PROJ-3"]);
  assert.deepEqual(l.flow["release/ready"].map((c) => c.key), ["PROJ-4"]);
});

test("layout: within a cell the newest state change is first", () => {
  const cards = [card("PROJ-1", place("review", "running", {}, at(9))), card("PROJ-2", place("review", "running", {}, at(14))), card("PROJ-3", place("review", "running", {}, at(11)))];
  assert.deepEqual(Board.layout(board(), cards, NOW).flow["review/running"].map((c) => c.key), ["PROJ-2", "PROJ-3", "PROJ-1"]);
});

test("fadeOf: running and queued cards never fade", () => {
  for (const s of ["queued", "running"]) assert.deepEqual(Board.fadeOf(board(), Board.placeOf(place("review", s, {}, at(0, 5))), NOW), { show: true, opacity: 1 });
});

test("fadeOf: settled and verdict fade progressively over the day they settled", () => {
  const stageOf = { human: "review", verdict: "qa" };
  const op = (state, h) => Board.fadeOf(board(), Board.placeOf(place(stageOf[state], state, {}, at(h))), NOW).opacity;
  const justNow = Board.fadeOf(board(), Board.placeOf(place("review", "human", {}, new Date(NOW).toISOString())), NOW).opacity;
  assert.equal(justNow, 1);
  assert.ok(op("human", 14) > op("human", 9), "older settles are fainter");
  assert.ok(op("human", 9) > op("human", 1));
  assert.ok(op("verdict", 1) >= Board.MIN_OPACITY);
  assert.equal(op("verdict", 9), op("human", 9));
});

test("fadeOf: a finished card drops off the board once local midnight passes", () => {
  const yesterday = Board.placeOf(place("review", "human", {}, at(23, 59, -1)));
  assert.equal(Board.fadeOf(board(), yesterday, NOW).show, false);
  const justAfterMidnight = new Date(2026, 10, 13, 0, 0, 1).getTime();
  const settledToday = Board.placeOf(place("review", "human", {}, at(23, 0)));
  assert.equal(Board.fadeOf(board(), settledToday, NOW).show, true);
  assert.equal(Board.fadeOf(board(), settledToday, justAfterMidnight).show, false);
  const l = Board.layout(board(), [card("PROJ-1", place("qa", "verdict", {}, at(8, 0, -1))), card("PROJ-2", place("qa", "verdict", {}, at(8)))], NOW);
  assert.deepEqual(l.flow["qa/verdict"].map((c) => c.key), ["PROJ-2"]);
  assert.equal(l.dropped, 1);
});

test("fadeOf: a finished card that still needs you stays at full strength, and one with no timestamp drops off", () => {
  assert.deepEqual(Board.fadeOf(board(), Board.placeOf(place("qa", "verdict", { needs: true }, at(0, 5, -3))), NOW), { show: true, opacity: 1 });
  for (const [stage, state] of [["qa", "verdict"], ["review", "human"], ["release", "ready"]]) {
    const undated = Board.placeOf({ stage, state, needs: false, since: null });
    assert.deepEqual(Board.fadeOf(board(), undated, NOW), { show: false, opacity: 0 });
  }
  const running = Board.placeOf({ stage: "qa", state: "running", needs: false, since: null });
  assert.deepEqual(Board.fadeOf(board(), running, NOW), { show: true, opacity: 1 });
});

test("release/ready fades and drops like settled and verdict", () => {
  const b = board();
  const op = (h) => Board.fadeOf(b, Board.placeOf(place("release", "ready", {}, at(h))), NOW);
  assert.ok(op(14).opacity > op(9).opacity && op(9).opacity >= Board.MIN_OPACITY);
  assert.equal(Board.fadeOf(b, Board.placeOf(place("release", "ready", {}, at(23, 59, -1))), NOW).show, false);
  const l = Board.layout(b, [card("PROJ-1", place("release", "ready", {}, at(23, 59, -1))), card("PROJ-2", place("release", "ready", {}, at(8))), card("PROJ-3", place("release", "ready", { since: null }))], NOW);
  assert.deepEqual(l.flow["release/ready"].map((c) => c.key), ["PROJ-2"]);
  assert.equal(l.dropped, 2);
  assert.equal(Board.isFinished(b, Board.placeOf(place("release", "ready"))), true);
  assert.equal(Board.isFinished(b, Board.placeOf(place("review", "running"))), false);
});

test("a state is finished only when the board declares it", () => {
  const b = Board.parseBoard({ stages: [{ key: "a", states: [{ key: "x", finished: true }, { key: "y" }] }] });
  assert.deepEqual([Board.isFinished(b, { stage: "a", state: "x" }), Board.isFinished(b, { stage: "a", state: "y" }), Board.isFinished(b, { stage: "a", state: "x", needs: true })], [true, false, false]);
});

test("dayStart and nextDayStart bound the local day, DST included", () => {
  const t = new Date(2026, 10, 1, 12).getTime();
  assert.equal(new Date(Board.dayStart(t)).getHours(), 0);
  assert.equal(new Date(Board.nextDayStart(t)).getDate(), 2);
  assert.equal(new Date(Board.nextDayStart(t)).getHours(), 0);
});

test("dropPlan: a stage header runs the stage's move action with {key} filled in", () => {
  const p = Board.dropPlan(board(), card("PROJ-12", place("review", "running")), { stage: "qa" });
  assert.deepEqual(p, { ok: true, kind: "move", action: "card-move", arg: "PROJ-12=Ready For QA", text: "Move PROJ-12 to Ready For QA?" });
  assert.equal(Board.dropPlan(board(), card("PROJ-12", place("qa", "running")), { stage: "release" }).arg, "PROJ-12=Ready For Release");
});

test("dropPlan: a stage's first state column runs the requeue action", () => {
  const p = Board.dropPlan(board(), card("PROJ-12", place("review", "human"), stoppedReview), { col: "review/queued" });
  assert.deepEqual(p, { ok: true, kind: "requeue", action: "requeue", arg: "PROJ-12=review", text: "Requeue PROJ-12 for Review?" });
  assert.equal(Board.dropPlan(board(), card("PROJ-12", place("review", "human"), [{ kind: "qa", status: "dead", at: 1 }]), { col: "qa/queued" }).arg, "PROJ-12=qa");
});

test("dropPlan: every other drop is refused with a reason", () => {
  const c = card("PROJ-12", place("review", "running"));
  assert.equal(Board.dropPlan(board(), c, { col: "review/sent-back" }).ok, false);
  assert.equal(Board.dropPlan(board(), c, { col: "qa/running" }).ok, false);
  assert.equal(Board.dropPlan(board(), c, { col: "release/ready" }).kind, "move");
  assert.equal(Board.dropPlan(board(), c, { col: "nope/x" }).ok, false);
  assert.equal(Board.dropPlan(board(), c, { stage: "nope" }).ok, false);
  assert.equal(Board.dropPlan(board(), card("PROJ-12", null), { stage: "qa" }).ok, false);
});

test("dropPlan: a first column of another stage moves the card like its header when no requeue applies", () => {
  const header = Board.dropPlan(board(), card("PROJ-12", place("review", "running")), { stage: "qa" });
  const first = Board.dropPlan(board(), card("PROJ-12", place("review", "running")), { col: "qa/queued" });
  assert.deepEqual(first, header);
  assert.equal(first.kind, "move");
  const rows = [{ kind: "qa", status: "done", at: 1 }];
  assert.deepEqual(Board.dropPlan(board(), card("PROJ-12", place("review", "running"), rows), { col: "qa/queued" }), header);
  assert.equal(Board.dropPlan(board(), card("PROJ-12", place("review", "running"), [{ kind: "qa", status: "dead", at: 1 }]), { col: "qa/queued" }).kind, "requeue");
  assert.match(Board.dropPlan(board(), card("PROJ-12", place("review", "running")), { col: "qa/running" }).reason, /first column/);
});

const workBoard = () => Board.parseBoard({ stages: [
  { key: "work", label: "Work", states: [{ key: "work" }, { key: "rework" }, { key: "respond" }], move: { action: "respond", arg: "{key}", col: "respond", text: "Start respond on {key}?" }, requeue: { action: "requeue", arg: "{key}=work" } },
  { key: "plain", label: "Plain", states: [{ key: "a" }, { key: "b" }], move: { action: "respond", arg: "{key}", col: "b" } },
  { key: "other", label: "Other", states: [{ key: "a" }, { key: "b" }], move: { action: "card-move", arg: "{key}=Other" } },
] });

test("dropPlan: a stage's move.col accepts a drop as the move plan with the custom text", () => {
  const c = card("PROJ-12", place("work", "work"));
  const expected = { ok: true, kind: "move", action: "respond", arg: "PROJ-12", text: "Start respond on PROJ-12?" };
  assert.deepEqual(Board.dropPlan(workBoard(), c, { col: "work/respond" }), expected);
  assert.deepEqual(Board.dropPlan(workBoard(), c, { stage: "work" }), expected);
});

test("dropPlan: a move without text keeps the default confirm text", () => {
  const p = Board.dropPlan(workBoard(), card("PROJ-12", place("work", "work")), { col: "plain/b" });
  assert.equal(p.kind, "move");
  assert.equal(p.text, "Move PROJ-12 to Plain?");
});

test("dropPlan: a non-first column other than move.col is still refused, and a first-column requeue still works", () => {
  const c = card("PROJ-12", place("work", "work"), [{ kind: "work", status: "failed", at: 1 }]);
  assert.equal(Board.dropPlan(workBoard(), c, { col: "work/rework" }).ok, false);
  assert.match(Board.dropPlan(workBoard(), c, { col: "other/b" }).reason, /first column/);
  assert.equal(Board.dropPlan(workBoard(), card("PROJ-12", place("other", "a")), { col: "other/a" }).ok, false);
  assert.equal(Board.dropPlan(workBoard(), card("PROJ-12", place("work", "work")), { col: "plain/a" }).kind, "move");
});

test("parseBoard: a stage move keeps its col and text", () => {
  assert.deepEqual(workBoard().stages[0].move, { action: "respond", arg: "{key}", col: "respond", text: "Start respond on {key}?" });
});

test("dropPlan: a first-column drop within the same stage is never a move", () => {
  const drop = (p, rows) => Board.dropPlan(board(), card("PROJ-12", place("review", p), rows), { col: "review/queued" });
  assert.match(drop("running").reason, /no Review run/);
  assert.match(drop("running", [{ kind: "review", status: "done", at: 1 }]).reason, /latest is done/);
  assert.match(drop("queued").reason, /already in Review Queued/);
  assert.equal(drop("running", stoppedReview).kind, "requeue");
});

test("dropPlan: a closed run can be requeued like a stopped one", () => {
  const drop = (rows) => Board.dropPlan(board(), card("PROJ-12", place("review", "running"), rows), { col: "review/queued" });
  assert.equal(drop([{ kind: "review", status: "closed", at: 1 }]).kind, "requeue");
  assert.equal(drop([{ kind: "review", status: "running", chainState: "closed", at: 1 }]).kind, "requeue");
});

test("dropPlan: a requeue is refused unless the stage's latest run stopped without finishing", () => {
  const drop = (rows) => Board.dropPlan(board(), card("PROJ-12", place("review", "human"), rows), { col: "review/queued" });
  for (const status of ["blocked", "dead", "failed", "stopped"]) assert.equal(drop([{ kind: "review", status, at: 1 }]).ok, true, status);
  for (const status of ["done", "pass", "fail", "qa-review", "superseded", "no-mr"]) assert.equal(drop([{ kind: "review", status, at: 1 }]).ok, false, status);
  assert.equal(drop([{ kind: "review", status: "running", chainState: "dead", at: 1 }]).ok, true);
  assert.equal(drop([{ kind: "review", status: "done", chainState: "dead", at: 1 }]).ok, false);
  assert.equal(drop([{ kind: "review", status: "done", at: 1 }, { kind: "review", status: "blocked", at: 2 }]).ok, true, "the newest row decides");
  assert.equal(drop([{ kind: "review", status: "blocked", at: 1 }, { kind: "review", status: "done", at: 2 }]).ok, false);
  assert.match(drop([{ kind: "qa", status: "blocked", at: 1 }]).reason, /no Review run/);
  assert.match(drop([{ kind: "review", status: "done", at: 1 }]).reason, /latest is done/);
});

test("capacity holds show the resource name before the colon", () => {
  const b = Board.parseBoard({ ...RAW_BOARD, capacity: { ...RAW_BOARD.capacity, holds: [{ resource: "emulator:1", card: "PROJ-9" }] } });
  assert.deepEqual([b.capacity.holds[0].name, b.capacity.holds[0].card], ["emulator", "PROJ-9"]);
});

test("dropPlan: a stage with no move or requeue action refuses", () => {
  const b = Board.parseBoard({ stages: [{ key: "a", label: "A", states: [{ key: "q", label: "Q" }, { key: "r", label: "R" }] }] });
  const c = card("PROJ-1", place("a", "r"));
  assert.match(Board.dropPlan(b, c, { stage: "a" }).reason, /no move action/);
  assert.match(Board.dropPlan(b, c, { col: "a/q" }).reason, /cannot be requeued/);
});

test("vulnLayout: groups fill To claim, Working and MR open by their place, the rest go to other", () => {
  const groups = [
    { key: "a", place: Board.placeOf({ stage: "vuln", state: "claim", since: at(9) }) },
    { key: "b", place: Board.placeOf({ stage: "working", since: at(9) }) },
    { key: "c", place: Board.placeOf({ stage: "vuln", state: "mr", since: at(9) }) },
    { key: "d", place: null },
    { key: "e", place: Board.placeOf({ stage: "vuln", state: "elsewhere", since: at(9) }) },
  ];
  const l = Board.vulnLayout(board(), groups);
  assert.deepEqual(Object.keys(l.cols).sort(), ["claim", "mr", "working"]);
  assert.deepEqual(l.other.map((g) => g.key), ["d", "e"]);
});

test("pipClass: handed-off is muted, running pulses, blocked is amber, failures are red, done is green", () => {
  assert.equal(Board.pipClass("handed-off", "live", false), "past");
  assert.equal(Board.pipClass("running", "live", true), "run");
  assert.equal(Board.pipClass("blocked", "blocked", true), "block");
  assert.equal(Board.pipClass("done", "done", true), "done");
  for (const s of ["check-failed", "timed-out", "gave-up", "launch-error"]) assert.equal(Board.pipClass(s, "dead", true), "fail");
  assert.equal(Board.pipClass("ended", "dead", true), "fail");
  assert.equal(Board.pipClass("ended", "dead", false), "past");
  assert.equal(Board.pipClass("opener", "live", false), null);
});

test("edgeOf: failed beats needs beats running", () => {
  const p = (s, n) => Board.placeOf(place("qa", s, { needs: n }));
  assert.equal(Board.edgeOf(p("running", true), { failed: true }), "failed");
  assert.equal(Board.edgeOf(p("running", true), {}), "needs");
  assert.equal(Board.edgeOf(p("running", false), {}), "running");
  assert.equal(Board.edgeOf(p("queued", false), { running: true }), "running");
  assert.equal(Board.edgeOf(p("queued", false), {}), "");
});

test("passes: kind, mine, repo and the vitals filter the board", () => {
  const e = { kind: "review", mine: true, repo: "app", needs: true, running: false };
  assert.equal(Board.passes({ kind: "all" }, e), true);
  assert.equal(Board.passes({ kind: "qa" }, e), false);
  assert.equal(Board.passes({ mine: true }, { ...e, mine: false }), false);
  assert.equal(Board.passes({ repo: "other" }, e), false);
  assert.equal(Board.passes({ vital: "needs" }, e), true);
  assert.equal(Board.passes({ vital: "running" }, e), false);
});

test("card facts: mine, assignee names, repo and MR number come from the provider item", () => {
  const item = { people: [{ role: "Assignee", name: "Sam", me: true }, { role: "Reporter", name: "Pat" }], children: [{ key: "g/app!7", status: "merged" }, { key: "g/app!9", status: "open" }] };
  assert.equal(Board.mineOf(item), true);
  assert.equal(Board.mineOf({ people: [{ role: "Assignee", name: "Sam", me: false }] }), false);
  assert.deepEqual(Board.assigneeNames(item), ["Sam"]);
  assert.equal(Board.repoOf(item), "app");
  assert.equal(Board.mrIid(item), "!9");
  assert.equal(Board.mrIid({}), "");
});

test("age: short time-in-state", () => {
  const now = NOW;
  assert.equal(Board.age(now - 20000, now), "now");
  assert.equal(Board.age(now - 5 * 60000, now), "5m");
  assert.equal(Board.age(now - 3 * 3600000, now), "3h");
  assert.equal(Board.age(now - 50 * 3600000, now), "2d");
  assert.equal(Board.age(NaN, now), "");
});

test("pollerState: live or paused, with the poll times", () => {
  const b = board();
  assert.equal(Board.pollerState(b.capacity).label, "live");
  assert.equal(Board.pollerState({ ...b.capacity, paused: true }).label, "paused");
  assert.equal(Board.pollerState(null), null);
});

test("the app page inlines the board module and its script compiles", async () => {
  const { renderApp } = await import("../lib/webapp.mjs");
  const vm = await import("node:vm");
  const html = renderApp().html;
  assert.match(html, /root\.EngramBoard = /);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 4);
  for (const code of scripts) assert.doesNotThrow(() => new vm.Script(code));
});

test("the work tab renders only the board: the queue layout is gone from the script and styles, and a loading frame exists", async () => {
  const { readFileSync } = await import("node:fs");
  const dir = new URL("../lib/webapp/", import.meta.url);
  const { appSource } = await import("../lib/webapp.mjs");
  const app = appSource(), css = readFileSync(new URL("app.css", dir), "utf8");
  for (const gone of ['id="wq"', "queueHtml", "boardMode", "runTabsHtml", "QUEUE_GROUPS", "vulnsHtml", "q-tools"]) assert.ok(!app.includes(gone), gone);
  for (const gone of [/\.queue\b/, /\.q-tools\b/, /\.run-tabs\b/, /\.work-board\b/]) assert.doesNotMatch(css, gone);
  assert.match(app, /function skeletonLane/);
  assert.match(css, /\.bd-card\.sk\{/);
  assert.equal(existsSync(new URL("../scripts/dev-chain-board.sh", import.meta.url)), false);
});

test("placeOf keeps the Reviewer kinds a place carries and drops the rest", () => {
  assert.deepEqual(Board.placeOf(place("qa", "verdict", { reviewAgent: ["review", "bogus", "qa"] })).reviewAgent, ["review", "qa"]);
  assert.equal("reviewAgent" in Board.placeOf(place("qa", "verdict")), false);
  assert.equal("reviewAgent" in Board.placeOf(place("qa", "verdict", { reviewAgent: "review" })), false);
});

test("chipOf shows a phase's short chip text and keeps its full label and reason in the tooltip; the detail keeps the label", () => {
  const card = { reviewAgent: { qa: { phase: "waiting", label: "Waiting for Reviewer QA", chip: "Awaiting QA", tone: "muted", reason: "Approved; waiting for Reviewer QA" } } };
  const chip = Board.chipOf(card, Board.placeOf(place("qa", "queued", { owner: "reviewer" })));
  assert.deepEqual([chip.label, chip.title], ["Awaiting QA", "Waiting for Reviewer QA \u2014 Approved; waiting for Reviewer QA"]);
  assert.equal(Board.reviewAgentOf(card).phases.qa.label, "Waiting for Reviewer QA");
  assert.equal(Board.reviewAgentOf(card).phases.qa.chip, "Awaiting QA");
  assert.equal(Board.chipOf({ reviewAgent: { qa: { phase: "x", label: "Same" } } }, Board.placeOf(place("qa", "queued", { owner: "reviewer" }))).label, "Same", "no chip text falls back to the label");
});

test("faceReason: no reason box when a chip carries the state, the place's reason otherwise", () => {
  const face = (card, p) => Board.faceReason(card, Board.placeOf(p));
  const sh = { reviewAgent: { qa: { phase: "x", label: "Merged · no Reviewer QA", tone: "muted", reason: "MR merged" } } };
  assert.equal(face(sh, place("qa", "queued", { owner: "reviewer", reason: "MR merged" })), "");
  assert.equal(face({ key: "PROJ-1" }, place("qa", "verdict", { chip: { label: "QA pass", tone: "good" }, reason: "QA pass" })), "");
  assert.equal(face({ key: "PROJ-1" }, place("qa", "queued", { reason: "waits for port:23307 (held by PROJ-9)" })), "waits for port:23307 (held by PROJ-9)");
  assert.equal(face({ key: "PROJ-1" }, place("qa", "running", { owner: "local", reason: "QA running", handoff: { at: "2026-11-20T14:02:00.000Z" } })), "QA running", "a handoff chip is not an outcome chip");
  assert.equal(face({ key: "PROJ-1" }, place("release", "ready")), "");
});

const RA_CARD = {
  key: "PROJ-1001",
  reviewAgent: {
    review: { phase: "reviewed", label: "Reviewed", detail: "verdict rework, 2 findings", reason: "Reviewer verdict rework (2 findings)", needs: true, at: "2026-11-20T01:51:56.133Z", url: "https://gl/mr/7#note_1" },
    qa: { phase: "waiting-approval", label: "Waiting for approval", needs: true, reason: "Approve the MR to start Reviewer QA", at: "2026-11-20T12:55:49.847Z" },
    steps: [
      { key: "mr-opened", track: "review", label: "MR opened", at: "2026-11-20T01:49:54.423Z", url: "https://gl/mr/7", state: "done" },
      { key: "approved", track: "qa", label: "Approved", at: null, url: null, state: "todo" },
      { key: "x", track: "other", label: "Flagged", at: "bad", state: "flag" },
      { key: "y", label: "", state: "done" },
      "junk",
    ],
  },
};

test("reviewAgentOf tidies a card's phases and timeline, and is null without any", () => {
  const sh = Board.reviewAgentOf(RA_CARD);
  assert.deepEqual([sh.phases.review.phase, sh.phases.review.label, sh.phases.review.needs, sh.phases.review.at, sh.phases.review.url], ["reviewed", "Reviewed", true, Date.parse("2026-11-20T01:51:56.133Z"), "https://gl/mr/7#note_1"]);
  assert.deepEqual([sh.phases.qa.phase, sh.phases.qa.detail, sh.phases.qa.url, sh.phases.qa.reason], ["waiting-approval", null, null, "Approve the MR to start Reviewer QA"]);
  assert.deepEqual(sh.steps.map((s) => [s.key, s.track, s.state, isFinite(s.at)]), [["mr-opened", "review", "done", true], ["approved", "qa", "todo", false], ["x", "review", "flag", false]]);
  for (const v of [undefined, null, {}, { reviewAgent: "x" }, { reviewAgent: {} }, { reviewAgent: { review: { label: "no phase" }, steps: [] } }]) assert.equal(Board.reviewAgentOf(v), null);
  assert.equal(Board.reviewAgentOf({ reviewAgent: { qa: { phase: "running" } } }).phases.qa.label, "running");
});

test("reviewAgentPhase gives the phase of the stage the card sits in while Reviewer owns the step", () => {
  const phase = (p) => Board.reviewAgentPhase(RA_CARD, Board.placeOf(p));
  assert.equal(phase(place("qa", "queued", { owner: "reviewer" })).phase, "waiting-approval");
  assert.equal(phase(place("review", "running", { owner: "reviewer" })).phase, "reviewed");
  assert.equal(phase(place("qa", "verdict")), null);
  assert.equal(phase(place("release", "ready", { owner: "reviewer" })), null);
  assert.equal(Board.reviewAgentPhase({ key: "x" }, Board.placeOf(place("qa", "queued", { owner: "reviewer" }))), null);
  assert.equal(Board.reviewAgentPhase(RA_CARD, null), null);
});

test("chipOf: the Reviewer phase chip colored by its tone, else the place's own chip, else none", () => {
  const chip = (card, p) => Board.chipOf(card, Board.placeOf(p));
  const sh = (phase) => ({ reviewAgent: { qa: phase } });
  assert.deepEqual(chip(sh({ phase: "verdict", label: "QA pass", tone: "good", reason: "Reviewer QA pass" }), place("qa", "queued", { owner: "reviewer" })), { label: "QA pass", tone: "good", title: "QA pass \u2014 Reviewer QA pass" });
  assert.equal(chip(sh({ phase: "waiting", label: "Waiting for approval", tone: "muted", needs: true }), place("qa", "queued", { owner: "reviewer" })).tone, "warn", "a muted phase turns warn when it needs you");
  assert.equal(chip(sh({ phase: "waiting", label: "Waiting for approval" }), place("qa", "queued", { owner: "reviewer" })).tone, "muted");
  assert.equal(chip(sh({ phase: "x", label: "X", tone: "bogus" }), place("qa", "queued", { owner: "reviewer" })).tone, "muted");
  const local = place("qa", "verdict", { chip: { label: "QA fail", tone: "bad" }, reason: "QA fail" });
  assert.deepEqual(chip({ key: "PROJ-1" }, local), { label: "QA fail", tone: "bad", title: "QA fail" });
  assert.equal(chip({ key: "PROJ-1" }, place("qa", "verdict")), null);
  assert.equal(chip(sh({ phase: "x", label: "X" }), place("qa", "verdict")), null, "a phase shows only while Reviewer owns the step");
  assert.equal(Board.placeOf(place("qa", "verdict", { chip: { label: "" } })).chip, undefined);
  assert.equal(Board.placeOf(place("qa", "verdict", { chip: { label: "QA pass", tone: "odd" } })).chip.tone, "muted");
});

const OWNED = () => Board.parseBoard({ ...RAW_BOARD, owners: [{ key: "reviewer", label: "Reviewer" }, { key: "local" }, { key: "" }, "junk"] });

test("parseBoard keeps the declared owners and defaults a label to the key", () => {
  assert.deepEqual(OWNED().owners, [{ key: "reviewer", label: "Reviewer" }, { key: "local", label: "local" }]);
  assert.deepEqual(board().owners, []);
});

test("layout with owners: needs stays one row, the rest split into Reviewer and Local, unowned or unknown owners fall to flow", () => {
  const cards = [
    card("PROJ-1", place("review", "queued", { owner: "reviewer" })),
    card("PROJ-2", place("review", "queued", { owner: "local" })),
    card("PROJ-3", place("review", "human", { owner: "reviewer", needs: true })),
    card("PROJ-4", place("qa", "running", { owner: "local", needs: true })),
    card("PROJ-5", place("qa", "queued")),
    card("PROJ-6", place("qa", "queued", { owner: "mystery" })),
  ];
  const l = Board.layout(OWNED(), cards, NOW);
  assert.deepEqual(l.own.reviewer["review/queued"].map((c) => c.key), ["PROJ-1"]);
  assert.deepEqual(l.own.local["review/queued"].map((c) => c.key), ["PROJ-2"]);
  assert.deepEqual([l.needs["review/human"], l.needs["qa/running"]].map((c) => c.map((x) => x.key)), [["PROJ-3"], ["PROJ-4"]]);
  assert.deepEqual(l.flow["qa/queued"].map((c) => c.key).sort(), ["PROJ-5", "PROJ-6"]);
  const plain = Board.layout(board(), cards, NOW);
  assert.deepEqual(plain.own, {});
  assert.deepEqual(plain.flow["review/queued"].map((c) => c.key), ["PROJ-1", "PROJ-2"], "a board without owners keeps one flow row");
});

test("placeOf keeps the owner and a dated handoff, and drops a bad handoff", () => {
  const p = Board.placeOf(place("qa", "queued", { owner: "local", handoff: { at: "2026-11-20T14:02:00.000Z", url: "https://j/x" } }));
  assert.deepEqual([p.owner, p.handoff.at, p.handoff.url], ["local", Date.parse("2026-11-20T14:02:00.000Z"), "https://j/x"]);
  assert.equal("handoff" in Board.placeOf(place("qa", "queued", { handoff: { at: "nope" } })), false);
  assert.equal("owner" in Board.placeOf(place("qa", "queued")), false);
});

test("handoffOf: the Local row's From Reviewer marker on QA places only, with the local time", () => {
  const handoff = { at: "2026-11-20T14:02:00.000Z" };
  const of = (p, fmt) => Board.handoffOf(Board.placeOf(p), fmt);
  assert.equal(of(place("qa", "verdict", { owner: "local", handoff }), () => "2:02 PM").label, "From Reviewer \u00b7 2:02 PM");
  assert.equal(of(place("qa", "verdict", { owner: "local", handoff }), () => "2:02 PM").short, "\u21b3 2:02 PM", "the short form the face always shows");
  assert.match(of(place("qa", "running", { owner: "local", handoff })).label, /^From Reviewer \u00b7 /);
  assert.equal(of(place("qa", "running", { owner: "reviewer", handoff })), null);
  assert.equal(of(place("review", "running", { owner: "local", handoff })), null);
  assert.equal(of(place("qa", "running", { owner: "local" })), null);
});

test("parseBoard passes a declared cards variant through and leaves other boards without one", () => {
  assert.equal(board().cards, null);
  assert.equal(Board.parseBoard({ ...RAW_BOARD, cards: "runs" }).cards, "runs");
  assert.equal(Board.parseBoard({ ...RAW_BOARD, cards: 7 }).cards, null);
  assert.equal(Board.runCards(Board.parseBoard({ ...RAW_BOARD, cards: "runs" })), true);
  assert.equal(Board.runCards(board()), false);
  assert.equal(Board.runCards(null), false);
});

test("pipWindow: a short run keeps every pip, a long one keeps the newest and counts the rest", () => {
  const pips = (n) => Array.from({ length: n }, (_, i) => ({ cls: "past", i }));
  assert.deepEqual(Board.pipWindow(pips(3)), { hidden: 0, shown: pips(3) });
  assert.deepEqual(Board.pipWindow([]), { hidden: 0, shown: [] });
  const w = Board.pipWindow(pips(20));
  assert.equal(w.shown.length, 8);
  assert.equal(w.hidden, 12);
  assert.deepEqual(w.shown.map((p) => p.i), [12, 13, 14, 15, 16, 17, 18, 19]);
  assert.deepEqual(Board.pipWindow(pips(5), 2), { hidden: 3, shown: pips(5).slice(3) });
  assert.equal(Board.pipWindow(pips(9), 9).hidden, 0);
});

test("projectHue: the same slug always gets the same hue, in range, and slugs spread out", () => {
  assert.equal(Board.projectHue("alpha"), Board.projectHue("alpha"));
  const slugs = ["alpha", "beta", "gamma", "api", "web", "recall", "lane", "docs"];
  const hues = slugs.map(Board.projectHue);
  for (const h of hues) assert.ok(Number.isInteger(h) && h >= 0 && h < 360);
  assert.ok(new Set(hues).size >= slugs.length - 1);
  assert.equal(Board.projectHue(""), Board.projectHue(null));
});

test("canDrop: a board is a drop target only when some stage declares move or requeue", () => {
  assert.equal(Board.canDrop(board()), true);
  assert.equal(Board.canDrop(Board.parseBoard({ stages: [{ key: "a", states: [{ key: "x" }], requeue: { action: "r", arg: "{key}" } }] })), true);
  assert.equal(Board.canDrop(Board.parseBoard({ stages: [{ key: "a", states: [{ key: "x" }] }] })), false);
  assert.equal(Board.canDrop(null), false);
});

test("visible: a card is on the board only when its place is a column and it has not been dropped as finished before today", () => {
  const b = Board.parseBoard({ stages: [{ key: "c", states: [{ key: "run" }, { key: "done", finished: true }] }] });
  const p = (state, extra = {}, since = at(10)) => Board.placeOf({ stage: "c", state, needs: false, since, reason: null, ...extra });
  assert.equal(Board.visible(b, p("run", {}, at(10, 0, -3)), NOW), true);
  assert.equal(Board.visible(b, p("done"), NOW), true);
  assert.equal(Board.visible(b, p("done", {}, at(10, 0, -1)), NOW), false);
  assert.equal(Board.visible(b, p("done", {}, null), NOW), false);
  assert.equal(Board.visible(b, p("done", { needs: true }, at(10, 0, -1)), NOW), true);
  assert.equal(Board.visible(b, p("elsewhere"), NOW), false);
  assert.equal(Board.visible(b, null, NOW), false);
});

test("running: a run-card board counts a card waiting on a person as needs-you only; other boards keep the state's word", () => {
  const stage = { key: "c", states: [{ key: "running" }, { key: "queued" }] };
  const runs = Board.parseBoard({ cards: "runs", stages: [stage] }), plain = Board.parseBoard({ stages: [stage] });
  const placed = (state, needs) => Board.placeOf({ stage: "c", state, needs, since: at(10), reason: null });
  assert.equal(Board.running(runs, placed("running", false), false), true);
  assert.equal(Board.running(runs, placed("running", true), false), false);
  assert.equal(Board.running(runs, placed("running", true), true), false);
  assert.equal(Board.running(plain, placed("running", true), false), true);
  assert.equal(Board.running(plain, placed("queued", false), false), false);
  assert.equal(Board.running(plain, placed("queued", false), true), true);
});

test("dropPlan: a Work stage that declares a move action takes a card from another stage on its header or first column, never as a requeue", () => {
  const work = { key: "work", label: "Work", states: [{ key: "work", label: "Work" }, { key: "rework", label: "Rework" }, { key: "respond", label: "Respond" }], move: { action: "respond", arg: "{key}" } };
  const b = Board.parseBoard({ ...RAW_BOARD, stages: [work, ...RAW_BOARD.stages] });
  const c = card("PROJ-12", place("review", "human"), stoppedReview);
  const header = Board.dropPlan(b, c, { stage: "work" });
  assert.deepEqual(header, { ok: true, kind: "move", action: "respond", arg: "PROJ-12", text: "Move PROJ-12 to Work?" });
  assert.deepEqual(Board.dropPlan(b, c, { col: "work/work" }), header);
  assert.equal(Board.dropPlan(b, c, { col: "work/respond" }).ok, false);
  assert.equal(Board.canDrop(Board.parseBoard({ stages: [work] })), true);
  assert.deepEqual(Board.parseBoard({ stages: [work] }).stages[0].move, { action: "respond", arg: "{key}" });
});
