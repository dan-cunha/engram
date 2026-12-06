// Chain reads the waiting torch by torch/SPEC.md: pane-key order, file naming, one-hour expiry. Run: node --test tests/pane-pending.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paneKey, peekPending, holdsWaitingTorch, PENDING_MAX_AGE_MS } from "../lib/pane-pending.mjs";

const sha16 = (key) => createHash("sha256").update(key).digest("hex").slice(0, 16);

function parked(t, key, record) {
  const base = mkdtempSync(join(tmpdir(), "chain-pane-pending-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = base;
  t.after(() => { if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved; });
  mkdirSync(join(base, "engram-torch-pending"), { recursive: true });
  writeFileSync(join(base, "engram-torch-pending", `${sha16(key)}.json`), JSON.stringify(record));
  return base;
}

test("the pane key is the first set variable in the SPEC's order, as NAME=value", () => {
  const all = { TMUX_PANE: "%3", WAVETERM_BLOCKID: "b", TERM_SESSION_ID: "t", ITERM_SESSION_ID: "i" };
  assert.equal(paneKey(all), "TMUX_PANE=%3");
  assert.equal(paneKey({ ...all, TMUX_PANE: "" }), "WAVETERM_BLOCKID=b");
  assert.equal(paneKey({ TERM_SESSION_ID: "t", ITERM_SESSION_ID: "i" }), "TERM_SESSION_ID=t");
  assert.equal(paneKey({ ITERM_SESSION_ID: "i" }), "ITERM_SESSION_ID=i");
  assert.equal(paneKey({}), null);
});

test("peekPending finds the record under sha256(key)[0..16] and reads it without claiming it", (t) => {
  const now = Date.now();
  parked(t, "TMUX_PANE=%3", { key: "TMUX_PANE=%3", cwd: "/p", ts: now - 1000, body: "# t\n## Next   go" });
  const first = peekPending({ env: { TMUX_PANE: "%3" }, now });
  assert.equal(first.rec.body, "# t\n## Next   go");
  assert.ok(peekPending({ env: { TMUX_PANE: "%3" }, now }));
  assert.equal(peekPending({ env: { TMUX_PANE: "%4" }, now }), null);
  assert.equal(holdsWaitingTorch(now - 1000, { env: { TMUX_PANE: "%3" } }), true);
  assert.equal(holdsWaitingTorch(now, { env: { TMUX_PANE: "%3" } }), false);
});

test("a waiting torch is seen only by a session in its project: the same folder, a folder inside it, or one that holds it; a record with no cwd is seen by all", (t) => {
  const now = Date.now();
  const env = { TMUX_PANE: "%3" };
  const dir = mkdtempSync(join(tmpdir(), "chain-pane-project-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const proj = realpathSync(dir);
  parked(t, "TMUX_PANE=%3", { key: "TMUX_PANE=%3", cwd: join(proj, "a"), ts: now - 1000, body: "x" });
  for (const cwd of [join(proj, "a"), join(proj, "a", "src"), proj]) {
    assert.ok(peekPending({ env, now, cwd }), cwd);
    assert.equal(holdsWaitingTorch(now - 1000, { env, cwd }), true, cwd);
  }
  const other = join(proj, "b");
  assert.equal(peekPending({ env, now, cwd: other }), null);
  assert.equal(holdsWaitingTorch(now - 1000, { env, cwd: other }), false);
  parked(t, "TMUX_PANE=%3", { key: "TMUX_PANE=%3", ts: now - 1000, body: "x" });
  assert.ok(peekPending({ env, now, cwd: other }));
});

test("a waiting torch older than one hour is not read", (t) => {
  const now = Date.now();
  parked(t, "TMUX_PANE=%3", { key: "TMUX_PANE=%3", cwd: "/p", ts: now - PENDING_MAX_AGE_MS - 1, body: "x" });
  assert.equal(peekPending({ env: { TMUX_PANE: "%3" }, now }), null);
});
