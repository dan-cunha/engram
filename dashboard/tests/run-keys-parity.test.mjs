import { test } from "node:test";
import assert from "node:assert/strict";
import "../lib/shared/runs.js";
import * as chainKeys from "../../chain/lib/run-keys.mjs";

const { runKey, sameRunKey, generationFile, generationIndex } = globalThis.EngramRuns;
const KINDS = ["torch", "log", "err", "session", "cutTold", "nextRepeated", "review", "triage"];

test("chain's run-key helpers name runs and generation files exactly as the dashboard's shared/runs.js does", () => {
  assert.equal(chainKeys.runKey({ slug: "app", run: "20261104-140000" }), runKey({ slug: "app", run: "20261104-140000" }));
  for (const kind of KINDS) {
    for (const n of [0, 1, 12]) {
      const file = generationFile(n, kind);
      assert.equal(chainKeys.generationFile(n, kind), file, kind);
      assert.equal(chainKeys.generationIndex(file, kind), generationIndex(file, kind), kind);
      assert.equal(chainKeys.generationIndex(file, kind), n, kind);
    }
  }
});

test("both copies refuse an unknown kind and read non-matching names as no index", () => {
  assert.throws(() => generationFile(1, "nope"), /unknown generation file kind/);
  assert.throws(() => chainKeys.generationFile(1, "nope"), /unknown generation file kind/);
  for (const [file, kind] of [["gen-x.torch.md", "torch"], ["gen-1.jsonl", "torch"], ["other-1.jsonl", "log"], ["gen-.jsonl", "log"]]) {
    assert.equal(chainKeys.generationIndex(file, kind), generationIndex(file, kind), file);
    assert.equal(chainKeys.generationIndex(file, kind), null, file);
  }
});

test("both sameRunKey copies agree on equal, legacy-vs-keyed, and unrelated keys", () => {
  const cases = [
    ["site/20261201-090000", "site/20261201-090000"],
    ["site/20261201-090000", "site-1a2b3c4d/20261201-090000"],
    ["site/20261201-090000", "site-1a2b3c4d/20261201-090001"],
    ["other/20261201-090000", "site-1a2b3c4d/20261201-090000"],
    ["site-1a2b3c4d/20261201-090000", "site/20261201-090000"],
    ["build-deadbeef/20261201-090000", "build-deadbeef-1a2b3c4d/20261201-090000"],
    ["build/20261201-090000", "build-deadbeef-1a2b3c4d/20261201-090000"],
    ["site-1a2b3c4d/20261201-090000", "site-5e6f7a8b/20261201-090000"],
    ["site-1a2b3c4d/20261201-090000", "other-5e6f7a8b/20261201-090000"],
    [undefined, "site-1a2b3c4d/20261201-090000"],
    ["site-1a2b3c4d/20261201-090000", "no-slash"],
  ];
  for (const [stored, current] of cases) assert.equal(chainKeys.sameRunKey(stored, current), sameRunKey(stored, current), `${stored} ~ ${current}`);
});
