import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as pane from "../lib/pane-pending.mjs";
import * as pending from "../lib/pending.mjs";

const ENV = { TMUX_PANE: "%4" };

function inConfigDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "torch-pane-pending-"));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  try { return fn(dir); } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("peekPending sees the record writePending parked, and leaves it in place for the one claim", () => {
  inConfigDir((dir) => {
    const path = pending.writePending("# t\n## Next\nGo.\n", { env: ENV, auto: true, recap: "r" });
    const found = pane.peekPending({ env: ENV });
    assert.equal(found.path, path);
    assert.deepEqual([found.rec.body, found.rec.auto, found.rec.recap], ["# t\n## Next\nGo.\n", true, "r"]);
    assert.deepEqual(readdirSync(join(dir, "engram-torch-pending")), [path.split("/").pop()]);
    assert.equal(pending.claimPending({ env: ENV }).body, "# t\n## Next\nGo.\n");
    assert.equal(pane.peekPending({ env: ENV }), null);
  });
});

test("peekPending is null with no pane id, no file, or a record past its lifetime", () => {
  inConfigDir(() => {
    const now = Date.now();
    assert.equal(pane.peekPending({ env: {} }), null);
    assert.equal(pane.peekPending({ env: ENV }), null);
    pending.writePending("# t\n", { env: ENV, now });
    assert.notEqual(pane.peekPending({ env: ENV, now: now + pane.PENDING_MAX_AGE_MS - 1 }), null);
    assert.equal(pane.peekPending({ env: ENV, now: now + pane.PENDING_MAX_AGE_MS }), null);
  });
});

test("holdsWaitingTorch finds the record parked, mid-claim, or already claimed, and only for its own ts", () => {
  inConfigDir(() => {
    const now = Date.now();
    const path = pending.writePending("# t\n", { env: ENV, now });
    assert.equal(pane.holdsWaitingTorch(now, { env: ENV }), true);
    assert.equal(pane.holdsWaitingTorch(now + 1, { env: ENV }), false);
    renameSync(path, `${path}.claim-1-aa`);
    assert.equal(pane.holdsWaitingTorch(now, { env: ENV }), true);
    assert.equal(pane.holdsWaitingTorch(now + 1, { env: ENV }), false);
    rmSync(`${path}.claim-1-aa`);
    assert.equal(pane.holdsWaitingTorch(now, { env: ENV }), false);
    assert.equal(pane.holdsWaitingTorch(now, { env: {} }), false);
  });
});
