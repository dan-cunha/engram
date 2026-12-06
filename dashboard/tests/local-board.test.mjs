// Built-in "Local chains" work provider — pure placement of chain runs and handoffs. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { Board, NOW, at } from "./board-helpers.mjs";
import { localProvider, LOCAL_BOARD, LOCAL_PROVIDER_NAME } from "../lib/local-board.mjs";

const run = (state, extra = {}) => ({
  slug: "proj", run: "20261112-090000", dir: "/cfg/chain/proj/20261112-090000", goal: "Done when: it works\nmore", name: null,
  state, started: at(9), active: at(13), enteredAt: at(12), ...extra,
});
const handoff = (extra = {}) => ({ abs: "/r/app/.engram/stash/wip.md", name: "wip", title: "work in progress", store: "/r/app/.engram/stash", last_verified: "2026-11-12", ...extra });
const only = (r) => localProvider({ runs: [r] }).items[0];
const cards = (p) => p.items.map((it) => ({ key: it.key, place: Board.placeOf(it.place) }));

test("the provider is named Local chains with one stage of four states and no actions", () => {
  const p = localProvider();
  assert.equal(p.name, LOCAL_PROVIDER_NAME);
  assert.equal(p.title, "Local chains");
  assert.deepEqual(p.actions, []);
  const b = Board.parseBoard(p.board);
  assert.deepEqual(b.stages.map((s) => [s.key, s.label, s.states.map((x) => [x.key, x.label])]), [["chains", "Chains", [["up-next", "Up next"], ["running", "Running"], ["stopped", "Stopped"], ["done", "Done today"]]]]);
  assert.deepEqual([b.stages[0].move, b.stages[0].requeue, b.vulnStages, b.capacity, b.poller], [null, null, [], null, null]);
  assert.deepEqual(p.board, LOCAL_BOARD);
  assert.equal(b.cards, "runs");
  assert.equal(Board.canDrop(b), false);
});

test("each run state lands in its column", () => {
  const cases = [
    ["live", "running", false, null],
    ["blocked", "running", true, "Blocked"],
    ["dead", "stopped", true, "Driver died"],
    ["stopped", "stopped", false, null],
    ["done", "done", false, null],
  ];
  for (const [state, col, needs, reason] of cases) {
    const it = only(run(state));
    assert.deepEqual([it.place.stage, it.place.state, it.place.needs, it.place.reason], ["chains", col, needs, reason], state);
    assert.equal(it.place.since, at(12));
  }
});

test("a blocked run carries its question as the reason", () => {
  assert.equal(only(run("blocked", { question: "which branch?" })).place.reason, "Blocked: which branch?");
});

test("since falls back from the state's timestamp to last activity to start", () => {
  assert.equal(only(run("done", { enteredAt: undefined })).place.since, at(13));
  assert.equal(only(run("done", { enteredAt: undefined, active: undefined })).place.since, at(9));
  assert.equal(only(run("done", { enteredAt: Date.parse(at(11)) })).place.since, at(11));
});

test("a run card links its run, names its project, and has a stable unique key", () => {
  const a = only(run("live", { name: "Fix it" }));
  assert.deepEqual(a, {
    key: "proj/20261112-090000", title: "Fix it", project: "proj", status: "live",
    place: { stage: "chains", state: "running", needs: false, since: at(12), reason: null },
    runs: [{ label: "20261112-090000", status: "live", updated: at(13), run_dir: "/cfg/chain/proj/20261112-090000" }],
  });
  const link = { key: "proj/20261112-090000", state: "live", latestGen: 1, cost: 0, cleared: false };
  assert.deepEqual(only(run("live", { chain: link })).runs[0].chain, link);
  const p = localProvider({ runs: [run("live"), run("done", { slug: "other" }), run("done", { run: "20261112-100000" })] });
  assert.equal(new Set(p.items.map((i) => i.key)).size, 3);
});

test("the title is the one the run rows use: name, else heading, else goal, cleaned, else the run directory name", () => {
  assert.equal(only(run("live", { name: "Fix it", heading: "opener" })).title, "Fix it");
  assert.equal(only(run("live", { heading: "opener" })).title, "opener");
  assert.equal(only(run("live")).title, "it works\nmore");
  assert.equal(only(run("live", { goal: "Done when: ship https://gitlab.example.com/grp/app/-/merge_requests/42 now" })).title, "ship app!42 now");
  assert.equal(only(run("live", { goal: "" })).title, "20261112-090000");
});

test("handoffs not tied to a run are up-next cards with no runs", () => {
  const p = localProvider({ handoffs: [handoff()] });
  assert.deepEqual(p.items, [{
    key: "handoff:/r/app/.engram/stash/wip.md", title: "work in progress", project: "app", status: "handoff",
    place: { stage: "chains", state: "up-next", needs: false, since: new Date(2026, 10, 12).toISOString(), reason: null },
    runs: [],
  }]);
});

test("handoffs tied to a run are not up-next", () => {
  const tied = handoff({ abs: "/r/app/.engram/stash/a.md", run: "app/20261112-090000" });
  const byTitle = handoff({ abs: "/r/app/.engram/stash/b.md", title: "chain blocked: it works" });
  const finished = handoff({ abs: "/r/app/.engram/stash/c.md", title: "chain done: other thing" });
  const loose = handoff({ abs: "/r/app/.engram/stash/d.md" });
  const p = localProvider({ runs: [run("live", { slug: "app" })], handoffs: [tied, byTitle, finished, loose] });
  assert.deepEqual(p.items.map((i) => i.key), ["handoff:/r/app/.engram/stash/d.md", "app/20261112-090000"]);
});

test("a handoff naming a run that is not in the list is loose, as the dashboard lists it", () => {
  const gone = handoff({ abs: "/r/app/.engram/stash/a.md", run: "app/20990101-000000" });
  const elsewhere = handoff({ abs: "/r/app/.engram/stash/b.md", title: "chain blocked: it works" });
  const p = localProvider({ runs: [run("live", { slug: "other" })], handoffs: [gone, elsewhere] });
  assert.deepEqual(p.items.filter((i) => i.status === "handoff").map((i) => i.key), ["handoff:/r/app/.engram/stash/a.md", "handoff:/r/app/.engram/stash/b.md"]);
});

test("a loose handoff's card is titled with the handoff's title, never its key", () => {
  const [card] = localProvider({ handoffs: [handoff({ title: "chain blocked: it works", abs: "/r/app/.engram/stash/x.md" })] }).items;
  assert.equal(card.key, "handoff:/r/app/.engram/stash/x.md");
  assert.equal(card.title, "it works");
});

test("needs cards stay visible at any age; plain stopped and done cards fade then drop", () => {
  const board = Board.parseBoard(LOCAL_BOARD);
  const old = at(10, 0, -3);
  const p = localProvider({ runs: [
    run("blocked", { run: "r-blocked", enteredAt: old }),
    run("dead", { run: "r-dead", enteredAt: old }),
    run("stopped", { run: "r-stopped-old", enteredAt: old }),
    run("done", { run: "r-done-old", enteredAt: old }),
    run("stopped", { run: "r-stopped-today", enteredAt: at(8) }),
    run("done", { run: "r-done-today", enteredAt: at(8) }),
    run("live", { run: "r-live", enteredAt: old }),
  ], handoffs: [handoff({ last_verified: "2026-11-01" })] });
  const out = Board.layout(board, cards(p), NOW);
  const shown = (lane) => Object.values(lane).flat().map((c) => c.key.split("/").pop()).sort();
  assert.deepEqual(shown(out.needs), ["r-blocked", "r-dead"]);
  assert.deepEqual(shown(out.flow), ["r-done-today", "r-live", "r-stopped-today", "wip.md"]);
  assert.equal(out.dropped, 2);
  assert.deepEqual(out.other, []);
  assert.ok(out.opacity["proj/r-done-today"] < 1 && out.opacity["proj/r-done-today"] >= Board.MIN_OPACITY);
  assert.equal(out.opacity["proj/r-live"], 1);
  assert.equal(out.needs["chains/stopped"][0].key, "proj/r-dead");
  assert.equal(out.needs["chains/running"][0].key, "proj/r-blocked");
});

test("a run in a keyed folder shows the project's plain name and keeps the full key", () => {
  const it = only(run("live", { slug: "proj-1a2b3c4d" }));
  assert.equal(it.project, "proj");
  assert.equal(it.key, "proj-1a2b3c4d/20261112-090000");
});
