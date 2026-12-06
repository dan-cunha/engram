// stash prune --blocked: the retirement rule. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { whereSection, evaluateBlockedStash } from "../lib/stash.mjs";

const MR = "https://gitlab.example/grp/sub/proj/-/merge_requests";
const REASONS = { live: "still live", settled: "all settled" };
const answer = (refs, extra = {}) => ({ missing: [], refs, reasons: REASONS, ...extra });
const ok = (label, state = "done") => ({ label, state, settled: true });
const verdict = (a) => evaluateBlockedStash({ name: "chain-blocked-x", abs: "/x" }, a);

test("whereSection reads only the ## Where section", () => {
  const body = `## Next BLOCKED: card PROJ-1 ${MR}/9\n## Where  card PROJ-1000 · MRs ${MR}/1\n  continued ${MR}/2\n## Beliefs\n- card PROJ-2 ${MR}/8\n`;
  assert.equal(whereSection(body), `  card PROJ-1000 · MRs ${MR}/1\n  continued ${MR}/2\n`);
  assert.equal(whereSection("# t\n## Next x\n"), "");
  assert.equal(whereSection(undefined), "");
});

test("engram retires only when the tracker names no gap and every ref is settled", () => {
  const r = verdict(answer([ok("a"), ok("b")]));
  assert.equal(r.retire, true);
  assert.equal(r.reason, "all settled");
  assert.deepEqual(r.evidence, ["a: done", "b: done"]);
  const live = verdict(answer([ok("a"), { label: "b", state: "wip", settled: false }]));
  assert.equal(live.retire, false);
  assert.equal(live.reason, "still live");
  assert.deepEqual(live.evidence, ["a: done", "b: wip"]);
});

test("a gap the tracker names, a failed query, or a failed tracker never retires", () => {
  const gap = verdict(answer([], { missing: ["names no X", "names no Y"] }));
  assert.equal(gap.retire, false);
  assert.equal(gap.reason, "names no X; names no Y");
  assert.deepEqual(gap.evidence, []);
  const bad = verdict(answer([ok("a"), { label: "b", error: "it broke" }]));
  assert.equal(bad.retire, false);
  assert.equal(bad.reason, "a live query failed; unknown never retires");
  assert.deepEqual(bad.evidence, ["a: done", "b: unknown (it broke)"]);
  const down = verdict({ failure: "tracker-bin exited 3: nope" });
  assert.equal(down.retire, false);
  assert.equal(down.reason, "a live query failed; unknown never retires");
  assert.deepEqual(down.evidence, ["tracker: unknown (tracker-bin exited 3: nope)"]);
});

test("a reply that names no refs never retires, whether or not it names a gap", () => {
  const r = verdict(answer([]));
  assert.equal(r.retire, false);
  assert.equal(r.reason, "the tracker named nothing to check");
  assert.deepEqual(r.evidence, []);
});
