// The built-in Local chains read path: it never throws, and one unreadable run does not take out the rest. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { localState } from "../lib/work-read.mjs";
import { blockedQuestion } from "../../chain/lib/chain-torch.mjs";
import { listRuns } from "../../chain/lib/chain-runs.mjs";

async function withChainRoot(setup, body) {
  const cfg = mkdtempSync(join(tmpdir(), "engram-wr-"));
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  try { setup(cfg); return await body(cfg); } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
    rmSync(cfg, { recursive: true, force: true });
  }
}

const seedRun = (cfg, slug, run, extra = {}) => {
  const dir = join(cfg, "chain", slug, run);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "run.json"), JSON.stringify({ goal: "Done when: it works", cwd: "/x", started: "2026-10-12T10:00:00Z", ...extra }));
  writeFileSync(join(dir, "gen-0.torch.md"), "# opener\n\n## Next   step one\n");
  return dir;
};

test("a failing read gives the built-in provider entry an error, the shape a failed command provider has", async () => {
  const out = await localState({ runs: () => { throw new Error("disk went away"); } });
  assert.deepEqual(out, { name: "Local chains", command: "", error: "disk went away" });
  assert.deepEqual(await localState({ handoffs: () => { throw new Error("no index"); } }), { name: "Local chains", command: "", error: "no index" });
});

test("a run that cannot be read is left out and the other cards stay", async () => {
  await withChainRoot((cfg) => {
    seedRun(cfg, "proj", "20261012-100000");
    const bad = seedRun(cfg, "proj", "20261012-110000");
    writeFileSync(join(bad, "gen-1.jsonl"), "x\n");
    chmodSync(join(bad, "gen-1.jsonl"), 0o000);
  }, async () => {
    assert.throws(() => listRuns({ all: true }), /EACCES/);
    const out = await localState({ handoffs: () => [] });
    assert.equal(out.error, undefined);
    assert.deepEqual(out.items.map((i) => i.key), ["proj/20261012-100000"]);
  });
});

test("a run card carries its chain link built from the summary the list already read", async () => {
  await withChainRoot((cfg) => { seedRun(cfg, "proj", "20261012-100000"); }, async () => {
    const [card] = (await localState({ handoffs: () => [] })).items;
    assert.deepEqual(card.runs[0].chain, { key: "proj/20261012-100000", state: "dead", latestGen: null, cost: 0, cleared: false });
  });
});

test("blockedQuestion reads the BLOCKED line and nothing else", () => {
  assert.equal(blockedQuestion("# g\n\n## Next   BLOCKED: which branch?\n"), "which branch?");
  assert.equal(blockedQuestion("# g\n\n## Next   step one\n"), null);
  assert.equal(blockedQuestion("# g\n"), null);
});
