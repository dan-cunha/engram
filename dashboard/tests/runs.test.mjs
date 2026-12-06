// Run and handoff naming shared by the dashboard and the built-in Local chains board. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import "../lib/shared/vocabulary.js";
import "../lib/shared/runs.js";

const Runs = globalThis.EngramRuns;
const run = (extra = {}) => ({ slug: "app", run: "20261112-090000", goal: "Done when: the login page works\nmore", started: "2026-11-12T09:00:00Z", ...extra });
const handoff = (extra = {}) => ({ abs: "/r/app/.engram/stash/a.md", name: "a", title: "chain blocked: the login page works", store: "/r/app/.engram/stash", ...extra });

test("projectOf is the project directory's name", () => {
  assert.equal(Runs.projectOf("/r/app/.engram/stash"), "app");
  assert.equal(Runs.projectOf("/r/app"), "app");
  assert.equal(Runs.projectOf("/cfg/torch/saved/app-1a2b3c4d"), "app");
});

test("plainTitle drops the Done when label and shortens MR links", () => {
  assert.equal(Runs.plainTitle("Done when: fix it"), "fix it");
  assert.equal(Runs.plainTitle("see https://gitlab.example.com/grp/app/-/merge_requests/42?x=1 now"), "see app!42 now");
  assert.equal(Runs.plainTitle(null), "");
});

test("runTitle prefers the name, then the heading, then the goal, each cleaned", () => {
  assert.equal(Runs.runTitle(run({ name: "Fix it", heading: "opener" })), "Fix it");
  assert.equal(Runs.runTitle(run({ heading: "Done when: opener" })), "opener");
  assert.equal(Runs.runTitle(run()), "the login page works\nmore");
});

test("handoffTitle drops the chain state prefix and falls back to the name", () => {
  assert.equal(Runs.handoffTitle(handoff()), "the login page works");
  assert.equal(Runs.handoffTitle(handoff({ title: "plain note" })), "plain note");
  assert.equal(Runs.handoffTitle(handoff({ title: undefined })), "a");
  assert.equal(Runs.handoffTitle(handoff({ title: "chain done: ship https://gitlab.example.com/g/app/-/merge_requests/7" })), "ship app!7");
});

test("isFinishedChain is a chain done handoff", () => {
  assert.equal(Runs.isFinishedChain(handoff({ title: "chain done: x" })), true);
  assert.equal(Runs.isFinishedChain(handoff()), false);
  assert.equal(Runs.isFinishedChain({}), false);
});

test("handoffRunKey: a run field counts only when that run is in the list", () => {
  assert.equal(Runs.handoffRunKey(handoff({ run: "app/20261112-090000" }), [run()]), "app/20261112-090000");
  assert.equal(Runs.handoffRunKey(handoff({ run: "app/20261112-090000" }), []), null);
  assert.equal(Runs.handoffRunKey(handoff({ run: "app/20261112-090000" }), undefined), null);
});

test("handoffRunKey: a run field saved before the run moved to its keyed folder still finds that run and answers its current key", () => {
  const moved = run({ slug: "app-1a2b3c4d" });
  assert.equal(Runs.handoffRunKey(handoff({ run: "app/20261112-090000" }), [moved]), "app-1a2b3c4d/20261112-090000");
  assert.equal(Runs.handoffRunKey(handoff({ run: "app/20261112-090001" }), [moved]), null);
});

test("handoffRunKey: an older handoff finds a run whose slug carries the project key by the project's plain name", () => {
  assert.equal(Runs.handoffRunKey(handoff(), [run({ slug: "app-1a2b3c4d" })]), "app-1a2b3c4d/20261112-090000");
});

test("projectName drops the project key suffix and leaves plain names alone", () => {
  assert.equal(Runs.projectName("app-1a2b3c4d"), "app");
  assert.equal(Runs.projectName("app"), "app");
  assert.equal(Runs.projectName("build-deadbeef-1a2b3c4d"), "build-deadbeef");
});

test("handoffRunKey: an older handoff finds its run by project and the start of the goal, newest first", () => {
  const older = run({ run: "20261111-090000", started: "2026-11-11T09:00:00Z" });
  assert.equal(Runs.handoffRunKey(handoff(), [older, run()]), "app/20261112-090000");
  assert.equal(Runs.handoffRunKey(handoff({ title: "chain blocked: the login pa…" }), [run()]), "app/20261112-090000");
  assert.equal(Runs.handoffRunKey(handoff(), [run({ slug: "other" })]), null);
  assert.equal(Runs.handoffRunKey(handoff({ title: "chain blocked: something else" }), [run()]), null);
  assert.equal(Runs.handoffRunKey(handoff({ title: "a note" }), [run()]), null);
  assert.equal(Runs.handoffRunKey(handoff({ title: "chain blocked: " }), [run()]), null);
});

test("generationFile names each known kind", () => {
  const expected = {
    torch: "gen-3.torch.md", log: "gen-3.jsonl", err: "gen-3.err", session: "gen-3.session.json",
    cutTold: "gen-3.cut-told", nextRepeated: "gen-3.next-repeated", review: "gen-3.review", triage: "gen-3.triage",
  };
  for (const [kind, file] of Object.entries(expected)) assert.equal(Runs.generationFile(3, kind), file);
});

test("generationFile throws on an unknown kind", () => {
  assert.throws(() => Runs.generationFile(3, "bogus"), /unknown generation file kind: bogus/);
  assert.throws(() => Runs.generationFile(3), /unknown generation file kind/);
  assert.throws(() => Runs.generationFile(3, "constructor"), /unknown generation file kind/);
});
