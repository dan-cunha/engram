// dashboard chain status --json is the same door as chain status --json. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { BIN as ENGRAM_BIN } from "./cli-helpers.mjs";
import { world, done, startRun, BIN as CHAIN_BIN } from "../../chain/tests/chain-helpers.mjs";

const run = (bin, w, args) => spawnSync(bin, args, { cwd: w.proj, env: process.env, encoding: "utf8" });

test("dashboard chain status --json prints the same JSON as chain status --json", () => {
  const w = world();
  const runDir = startRun(w);
  for (const args of [["status", "--json"], ["status", "--json", runDir]]) {
    const direct = run(CHAIN_BIN, w, args);
    const viaEngram = run(ENGRAM_BIN, w, ["chain", ...args]);
    assert.equal(viaEngram.status, 0, viaEngram.stderr);
    assert.equal(viaEngram.stdout, direct.stdout);
  }
  done(w);
});

test("dashboard chain status --json <unknown> prints nothing on stdout and exits 1", () => {
  const w = world();
  const out = run(ENGRAM_BIN, w, ["chain", "status", "--json", "no-such-run"]);
  assert.equal(out.status, 1);
  assert.equal(out.stdout, "");
  assert.match(out.stderr, /dashboard chain: no chain run "no-such-run"/);
  done(w);
});
