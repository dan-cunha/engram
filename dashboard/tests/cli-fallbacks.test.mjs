import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runDirsIn } from "../../chain/lib/chain-runs.mjs";
import { cutThreshold, withCutMemo } from "../../chain/lib/chain-core.mjs";
import { legacySenderNames, unwrap } from "../../chain/lib/peer-names.mjs";
import { existingDir } from "../lib/engram-cli.mjs";
import { world, done } from "../../chain/tests/chain-helpers.mjs";

const writeConfig = (dir, config) => {
  mkdirSync(join(dir, ".engram"), { recursive: true });
  writeFileSync(join(dir, ".engram", "config.json"), JSON.stringify(config));
};

test("runDirsIn collects every run_dir at any depth", () => {
  assert.deepEqual(runDirsIn({ items: [{ runs: [{ run_dir: "/a" }], children: [{ runs: [{ run_dir: "/b" }] }] }], run_dir: "/c" }), ["/a", "/b", "/c"]);
});

test("cutThreshold reads the prepare config once per cwd within a scope, and afresh outside one", () => {
  const w = world();
  writeConfig(w.proj, { chain: { cut: null }, prepare: { cut_threshold_tokens: 91000 } });
  const scoped = withCutMemo(() => {
    const first = cutThreshold(w.proj);
    writeConfig(w.proj, { chain: { cut: null }, prepare: { cut_threshold_tokens: 92500 } });
    return [first, cutThreshold(w.proj), cutThreshold(w.proj)];
  });
  assert.deepEqual(scoped, [91000, 91000, 91000]);
  assert.equal(cutThreshold(w.proj), 92500);
  done(w);
});

test("a missing cwd reads the config of its nearest existing ancestor", () => {
  const w = world();
  const missing = join(w.proj, "gone", "deeper");
  assert.equal(existingDir(missing), w.proj);
  writeConfig(w.proj, { chain: { cut: null }, prepare: { cut_threshold_tokens: 91000 }, autofire: { user_name: "Dana (QA)" } });
  assert.equal(cutThreshold(missing), 91000);
  assert.deepEqual(legacySenderNames(missing), ["the user (engram dashboard)", "Dana (QA) (engram dashboard)"]);
  done(w);
});

test("a plain peer message never resolves the legacy sender names, and one in the legacy form does", () => {
  const w = world();
  const msg = (name) => `<cross-session-message from-name="${name}">\nhi\n</cross-session-message>`;
  let resolved = 0;
  const names = () => { resolved++; return legacySenderNames(w.proj); };
  assert.equal(unwrap(msg("other-repo-66"), names), null);
  assert.equal(resolved, 0);
  assert.equal(unwrap(msg("the user (engram dashboard)"), names), "hi");
  assert.equal(resolved, 1);
  done(w);
});
