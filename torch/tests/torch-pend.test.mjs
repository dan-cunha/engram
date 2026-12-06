// torch --pend and the SessionStart pickup. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync, realpathSync, symlinkSync, utimesSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { holdsWaitingTorch } from "../lib/pane-pending.mjs";
import { paneKey, sweepPending, peekPending, writePending, claimPending, markPendingFired, unmarkPendingFired, pendingFired, markPendingNoticed, pendingNoticed, PENDING_MAX_AGE_MS } from "../lib/pending.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin", "torch");
const HANDOFF = join(ROOT, "hooks", "session-handoff.mjs");
const TORCH = "# t\n## Next\nSay hi.\n";
const PANE_VARS = ["WAVETERM_BLOCKID", "TMUX_PANE", "TERM_SESSION_ID", "ITERM_SESSION_ID"];

function scaffold() {
  const base = mkdtempSync(join(tmpdir(), "engram-pend-"));
  const cfg = join(base, "cfg");
  const proj = realpathSync(base) + "/proj";
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(cfg, "engram"), { recursive: true });
  return { base, cfg, proj };
}

function paneEnv(s, pane = {}) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: s.cfg };
  for (const v of PANE_VARS) delete env[v];
  return { ...env, ...pane };
}

function pend(s, pane, body = TORCH, extraArgs = []) {
  return spawnSync(BIN, ["pend", ...extraArgs], { cwd: s.proj, input: body, env: paneEnv(s, pane), encoding: "utf8" });
}

function pickup(s, pane, source = "clear", cwd = s.proj) {
  const out = pickupOutput(s, pane, source, cwd);
  return out ? out.hookSpecificOutput.additionalContext : "";
}

function pickupOutput(s, pane, source = "clear", cwd = s.proj) {
  return hookOutput(HANDOFF, s, pane, source, cwd);
}

function hookOutput(script, s, pane, source, cwd) {
  const r = spawnSync("node", [script], {
    input: JSON.stringify({ hook_event_name: "SessionStart", source, cwd }),
    env: paneEnv(s, pane), encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

function withConfigDir(s, fn) {
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = s.cfg;
  try { return fn(); } finally { if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prev; }
}

const pendingFiles = (s) => {
  try { return readdirSync(join(s.cfg, "engram-torch-pending")); } catch { return []; }
};

test("paneKey prefers tmux, then Wave, then Terminal.app, then iTerm, else null", () => {
  const all = { WAVETERM_BLOCKID: "w", TMUX_PANE: "%1", TERM_SESSION_ID: "t", ITERM_SESSION_ID: "i" };
  assert.equal(paneKey(all), "TMUX_PANE=%1");
  delete all.TMUX_PANE;
  assert.equal(paneKey(all), "WAVETERM_BLOCKID=w");
  delete all.WAVETERM_BLOCKID;
  assert.equal(paneKey(all), "TERM_SESSION_ID=t");
  delete all.TERM_SESSION_ID;
  assert.equal(paneKey(all), "ITERM_SESSION_ID=i");
  delete all.ITERM_SESSION_ID;
  assert.equal(paneKey(all), null);
});

test("--pend writes one file under the config dir, keyed by pane, with cwd + timestamp + body", () => {
  const s = scaffold();
  const r = pend(s, { WAVETERM_BLOCKID: "blk-1" });
  assert.equal(r.status, 0, r.stderr);
  const files = pendingFiles(s);
  assert.equal(files.length, 1);
  assert.ok(r.stdout.includes(join(s.cfg, "engram-torch-pending", files[0])), r.stdout);
  const rec = JSON.parse(readFileSync(join(s.cfg, "engram-torch-pending", files[0]), "utf8"));
  assert.equal(rec.key, "WAVETERM_BLOCKID=blk-1");
  assert.equal(rec.cwd, s.proj);
  assert.equal(rec.body, TORCH.trim());
  assert.ok(Math.abs(Date.now() - rec.ts) < 60000);
  assert.deepEqual(readdirSync(join(s.proj, ".git")), [], "nothing written into the project");
  assert.equal(readdirSync(s.proj).includes(".engram"), false);
  pend(s, { WAVETERM_BLOCKID: "blk-1" }, "# second\n## Next\nx");
  assert.equal(pendingFiles(s).length, 1, "same pane overwrites");
  pend(s, { WAVETERM_BLOCKID: "blk-2" });
  assert.equal(pendingFiles(s).length, 2, "another pane is another file");
  rmSync(s.base, { recursive: true, force: true });
});

test("--pend with no pane id writes nothing, says to paste after /clear, exits 0", () => {
  const s = scaffold();
  const r = pend(s, {});
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no terminal pane id/);
  assert.match(r.stdout, /paste the torch after \/clear/);
  assert.equal(r.stdout.trim().split("\n").length, 1);
  assert.deepEqual(pendingFiles(s), []);
  assert.equal(pickup(s, {}), "");
  rmSync(s.base, { recursive: true, force: true });
});

test("--pend and --auto are booleans: the word after them stays a positional", () => {
  const s = scaffold();
  const r = pend(s, { TMUX_PANE: "%7" }, TORCH, ["x"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /pended torch/);
  assert.equal(pendingFiles(s).length, 1);
  const auto = spawnSync(BIN, ["pend", "--auto", "x"], { cwd: s.proj, input: TORCH, env: paneEnv(s, { TMUX_PANE: "%8" }), encoding: "utf8" });
  assert.equal(auto.status, 0, auto.stderr);
  assert.match(auto.stdout, /pended torch/);
  rmSync(s.base, { recursive: true, force: true });
});

test("the flag forms `torch --pend` and `torch --draft` behave as `torch pend` and `torch draft`", () => {
  const s = scaffold();
  const flagFirst = spawnSync(BIN, ["--recap", "did it", "--pend", "--auto"], { cwd: s.proj, input: TORCH, env: paneEnv(s, { TMUX_PANE: "%3" }), encoding: "utf8" });
  assert.equal(flagFirst.status, 0, flagFirst.stderr);
  assert.match(flagFirst.stdout, /pended torch/);
  const pane = { TMUX_PANE: "%3" };
  const { rec } = withConfigDir(s, () => peekPending({ env: pane }));
  assert.deepEqual([rec.auto, rec.recap, rec.body], [true, "did it", TORCH.trim()]);
  const empty = spawnSync(BIN, ["--pend"], { cwd: s.proj, input: "", env: paneEnv(s, pane), encoding: "utf8" });
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /torch pend: no torch body/);
  const draft = spawnSync(BIN, ["--draft", "--max", "x"], { cwd: s.proj, env: paneEnv(s, pane), encoding: "utf8" });
  assert.equal(draft.status, 1);
  assert.match(draft.stderr, /--max must be a positive integer/);
  const help = spawnSync(BIN, ["--draft", "--help"], { cwd: s.proj, env: paneEnv(s, pane), encoding: "utf8" });
  assert.match(help.stdout, /torch draft/);
  rmSync(s.base, { recursive: true, force: true });
});

test("--pend with empty stdin fails", () => {
  const s = scaffold();
  const empty = pend(s, { TMUX_PANE: "%7" }, "  \n");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /no torch body/);
  rmSync(s.base, { recursive: true, force: true });
});

test("the handoff hook still emits the torch when its plugin root is reached through a symlink", () => {
  const s = scaffold();
  const linkedRoot = join(s.base, "linked-root");
  symlinkSync(ROOT, linkedRoot);
  pend(s, { TMUX_PANE: "%7" });
  const r = spawnSync("node", [join(linkedRoot, "hooks", "session-handoff.mjs")], {
    input: JSON.stringify({ hook_event_name: "SessionStart", source: "clear", cwd: s.proj }),
    env: paneEnv(s, { TMUX_PANE: "%7" }), encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(JSON.parse(r.stdout).hookSpecificOutput.additionalContext.includes("## Next\nSay hi."));
  rmSync(s.base, { recursive: true, force: true });
});

test("clear pickup injects the torch once with a header; a second clear gets nothing", () => {
  const s = scaffold();
  pend(s, { TMUX_PANE: "%7" });
  const first = pickup(s, { TMUX_PANE: "%7" });
  assert.match(first, /carried from the previous session/);
  assert.match(first, /`## Next` runs on the first turn/);
  assert.ok(first.includes("## Next\nSay hi."));
  assert.equal(pickup(s, { TMUX_PANE: "%7" }), "");
  assert.deepEqual(pendingFiles(s).map((f) => f.replace(/^[0-9a-f]+/, "")), [".json.claimed"]);
  rmSync(s.base, { recursive: true, force: true });
});

test("another pane's clear does not take the torch", () => {
  const s = scaffold();
  pend(s, { TMUX_PANE: "%7" });
  assert.equal(pickup(s, { TMUX_PANE: "%8" }), "");
  assert.ok(pickup(s, { TMUX_PANE: "%7" }).includes("Say hi."));
  rmSync(s.base, { recursive: true, force: true });
});

test("startup, resume and compact leave the torch pending", () => {
  const s = scaffold();
  pend(s, { TMUX_PANE: "%7" });
  for (const source of ["startup", "resume", "compact"]) {
    assert.ok(!pickup(s, { TMUX_PANE: "%7" }, source).includes("Say hi."), source);
    assert.equal(pendingFiles(s).length, 1, `${source} must not consume`);
  }
  assert.ok(pickup(s, { TMUX_PANE: "%7" }).includes("Say hi."));
  rmSync(s.base, { recursive: true, force: true });
});

test("a torch older than 60 minutes is dropped, not injected", () => {
  const s = scaffold();
  pend(s, { TMUX_PANE: "%7" });
  const file = join(s.cfg, "engram-torch-pending", pendingFiles(s)[0]);
  const rec = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...rec, ts: Date.now() - 61 * 60 * 1000 }));
  assert.equal(pickup(s, { TMUX_PANE: "%7" }), "");
  assert.deepEqual(pendingFiles(s), []);
  rmSync(s.base, { recursive: true, force: true });
});

test("sweep removes expired entries and old tmp/claim strays, spares fresh ones", () => {
  const s = scaffold();
  pend(s, { TMUX_PANE: "%old" });
  pend(s, { TMUX_PANE: "%fresh" });
  const dir = join(s.cfg, "engram-torch-pending");
  const byPane = (pane) => pendingFiles(s).find((f) => JSON.parse(readFileSync(join(dir, f), "utf8")).key === `TMUX_PANE=${pane}`);
  const oldFile = join(dir, byPane("%old"));
  const rec = JSON.parse(readFileSync(oldFile, "utf8"));
  writeFileSync(oldFile, JSON.stringify({ ...rec, ts: Date.now() - PENDING_MAX_AGE_MS - 1000 }));
  const longAgo = new Date(Date.now() - 10 * 60 * 1000);
  for (const name of ["abc.json.tmp-1-aa", "abc.json.claim-2-bb"]) {
    writeFileSync(join(dir, name), "{}");
    utimesSync(join(dir, name), longAgo, longAgo);
  }
  writeFileSync(join(dir, "young.json.claim-3-cc"), "{}");
  withConfigDir(s, () => sweepPending());
  assert.deepEqual(pendingFiles(s).sort(), [byPane("%fresh"), "young.json.claim-3-cc"].sort());
  rmSync(s.base, { recursive: true, force: true });
});

test("marking a pending torch noticed after the loader claimed it does not bring the torch back", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  pend(s, pane);
  const found = withConfigDir(s, () => peekPending({ env: pane }));
  assert.ok(pickup(s, pane).includes("Say hi."));
  withConfigDir(s, () => markPendingNoticed(found.path, found.rec));
  assert.equal(existsSync(found.path), false);
  assert.equal(pickup(s, pane), "");
  rmSync(s.base, { recursive: true, force: true });
});

test("the noticed mark belongs to one pending record; a re-pended torch is not noticed, and a stale mark is swept", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  pend(s, pane);
  const first = withConfigDir(s, () => peekPending({ env: pane }));
  withConfigDir(s, () => markPendingNoticed(first.path, first.rec));
  assert.equal(withConfigDir(s, () => pendingNoticed(first.path, first.rec)), true);
  assert.equal(withConfigDir(s, () => pendingNoticed(first.path, { ...first.rec, ts: first.rec.ts + 1 })), false);
  const stale = new Date(Date.now() - PENDING_MAX_AGE_MS - 1000);
  utimesSync(`${first.path}.noticed`, stale, stale);
  withConfigDir(s, () => sweepPending());
  assert.equal(existsSync(`${first.path}.noticed`), false);
  assert.equal(existsSync(first.path), true);
  rmSync(s.base, { recursive: true, force: true });
});

test("marking a pending torch fired after the loader claimed it does not bring the torch back", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  pend(s, pane, TORCH, ["--auto"]);
  const found = withConfigDir(s, () => peekPending({ env: pane }));
  assert.ok(pickup(s, pane).includes("Say hi."));
  withConfigDir(s, () => markPendingFired(found.path, found.rec));
  assert.equal(existsSync(found.path), false);
  assert.equal(pickup(s, pane), "");
  rmSync(s.base, { recursive: true, force: true });
});

test("torch --pend --auto writes only the torch and its recap, and the claim hands back just those", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  pend(s, pane, TORCH, ["--auto", "--recap", "did it"]);
  const { rec } = withConfigDir(s, () => peekPending({ env: pane }));
  assert.deepEqual(Object.keys(rec).sort(), ["auto", "body", "cwd", "key", "recap", "ts"]);
  const claimed = withConfigDir(s, () => claimPending({ env: pane, cwd: s.proj }));
  assert.deepEqual(claimed, { body: TORCH.trim(), recap: "did it" });
  rmSync(s.base, { recursive: true, force: true });
});

test("a session in another project leaves the waiting torch for the project it was parked in", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  const other = join(s.base, "other");
  mkdirSync(join(other, ".git"), { recursive: true });
  pend(s, pane);
  assert.equal(pickup(s, pane, "clear", other), "");
  assert.equal(pendingFiles(s).length, 1);
  const sub = join(s.proj, "src");
  mkdirSync(sub);
  assert.match(pickup(s, pane, "clear", sub), /Next/);
  assert.deepEqual(pendingFiles(s).filter((f) => f.endsWith(".json")), []);
  rmSync(s.base, { recursive: true, force: true });
});

test("a session at an ancestor of the pended folder takes the torch", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  const deep = join(s.proj, "packages", "app");
  mkdirSync(deep, { recursive: true });
  withConfigDir(s, () => writePending(TORCH, { env: pane, cwd: deep }));
  assert.match(pickup(s, pane, "clear", s.proj), /Next/);
  assert.deepEqual(pendingFiles(s).filter((f) => f.endsWith(".json")), []);
  rmSync(s.base, { recursive: true, force: true });
});

test("a record with no stored cwd is claimed by a session in any project", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  pend(s, pane);
  const file = join(s.cfg, "engram-torch-pending", pendingFiles(s).find((f) => f.endsWith(".json")));
  const { cwd, ...rec } = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify(rec));
  const other = join(s.base, "other");
  mkdirSync(join(other, ".git"), { recursive: true });
  assert.match(pickup(s, pane, "clear", other), /Next/);
  rmSync(s.base, { recursive: true, force: true });
});

test("pend records the session's project, not the folder the Bash call ran in", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  const other = join(s.base, "other");
  const transcripts = join(s.base, "transcripts", "proj-dir");
  mkdirSync(other, { recursive: true });
  mkdirSync(transcripts, { recursive: true });
  writeFileSync(join(transcripts, "sess-123.jsonl"), `${JSON.stringify({ type: "mode" })}\n${JSON.stringify({ cwd: s.proj })}\n`);
  const env = { ...paneEnv(s, pane), CLAUDE_CODE_SESSION_ID: "sess-123", ENGRAM_TRANSCRIPT_ROOT: join(s.base, "transcripts") };
  const r = spawnSync(BIN, ["pend"], { cwd: other, input: TORCH, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(withConfigDir(s, () => peekPending({ env: pane })).rec.cwd, s.proj);
  assert.match(pickup(s, pane, "clear", s.proj), /Next/);
  rmSync(s.base, { recursive: true, force: true });
});

test("a sidecar for an older record does not affect a newer one", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  withConfigDir(s, () => {
    const now = Date.now();
    const path = writePending(TORCH, { env: pane, auto: true, now: now - 1000 });
    const older = peekPending({ env: pane, now }).rec;
    markPendingFired(path, older);
    writePending(TORCH, { env: pane, auto: true, now });
    const newer = peekPending({ env: pane, now });
    assert.equal(pendingFired(path, older), true);
    assert.equal(pendingFired(path, newer.rec), false);
    assert.equal(claimPending({ env: pane, now }).body, TORCH);
  });
  rmSync(s.base, { recursive: true, force: true });
});

test("unmarkPendingFired removes a .fired carrying the record's ts and leaves one carrying another", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  withConfigDir(s, () => {
    const path = writePending(TORCH, { env: pane, auto: true });
    const rec = peekPending({ env: pane }).rec;
    markPendingFired(path, rec);
    unmarkPendingFired(path, rec);
    assert.equal(pendingFired(path, rec), false);
    assert.equal(existsSync(`${path}.fired`), false);
    const other = { ...rec, ts: rec.ts + 1 };
    markPendingFired(path, other);
    unmarkPendingFired(path, rec);
    assert.equal(pendingFired(path, other), true);
    unmarkPendingFired(`${path}.missing`, rec);
  });
  rmSync(s.base, { recursive: true, force: true });
});

test("a claim leaves a .claimed mark carrying the record's ts, which the sweep removes once stale", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  withConfigDir(s, () => {
    const now = Date.now();
    const path = writePending(TORCH, { env: pane, now });
    assert.equal(holdsWaitingTorch(now, { env: pane }), true);
    claimPending({ env: pane, now });
    assert.equal(readFileSync(`${path}.claimed`, "utf8"), String(now));
    assert.equal(holdsWaitingTorch(now, { env: pane }), true);
    assert.equal(holdsWaitingTorch(now + 1, { env: pane }), false);
    const stale = new Date(Date.now() - PENDING_MAX_AGE_MS - 1000);
    utimesSync(`${path}.claimed`, stale, stale);
    sweepPending();
    assert.deepEqual(pendingFiles(s), []);
  });
  rmSync(s.base, { recursive: true, force: true });
});

test("a claim removes the sidecars for its path, and the sweep removes stale ones", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  withConfigDir(s, () => {
    const path = writePending(TORCH, { env: pane, auto: true });
    const rec = peekPending({ env: pane }).rec;
    markPendingFired(path, rec);
    assert.deepEqual(pendingFiles(s).sort(), [path, `${path}.fired`].map((f) => f.split("/").pop()).sort());
    const stale = new Date(Date.now() - PENDING_MAX_AGE_MS - 1000);
    utimesSync(`${path}.fired`, stale, stale);
    sweepPending();
    assert.deepEqual(pendingFiles(s), [path.split("/").pop()]);
    markPendingFired(path, rec);
    claimPending({ env: pane });
    assert.deepEqual(pendingFiles(s), [`${path.split("/").pop()}.claimed`]);
  });
  rmSync(s.base, { recursive: true, force: true });
});

test("a claim removes the sidecars carrying its record's ts", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  withConfigDir(s, () => {
    const path = writePending(TORCH, { env: pane, auto: true });
    const rec = peekPending({ env: pane }).rec;
    markPendingFired(path, rec);
    markPendingNoticed(path, rec);
    claimPending({ env: pane });
    assert.deepEqual(pendingFiles(s), [`${path.split("/").pop()}.claimed`]);
  });
  rmSync(s.base, { recursive: true, force: true });
});

test("a sidecar carrying another record's ts survives the claim", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  withConfigDir(s, () => {
    const now = Date.now();
    const path = writePending(TORCH, { env: pane, auto: true, now });
    const rec = peekPending({ env: pane, now }).rec;
    const newer = { ...rec, ts: now + 1 };
    markPendingFired(path, rec);
    markPendingNoticed(path, newer);
    claimPending({ env: pane, now });
    assert.deepEqual(pendingFiles(s).sort(), [`${path.split("/").pop()}.claimed`, `${path.split("/").pop()}.noticed`]);
    assert.equal(pendingNoticed(path, newer), true);
  });
  rmSync(s.base, { recursive: true, force: true });
});

test("a sidecar write leaves no tmp file behind and the sidecar still matches", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  withConfigDir(s, () => {
    const path = writePending(TORCH, { env: pane });
    const rec = peekPending({ env: pane }).rec;
    markPendingFired(path, rec);
    markPendingNoticed(path, rec);
    assert.deepEqual(pendingFiles(s).sort(), [path, `${path}.fired`, `${path}.noticed`].map((f) => f.split("/").pop()).sort());
    assert.equal(pendingFired(path, rec), true);
    assert.equal(pendingNoticed(path, rec), true);
  });
  rmSync(s.base, { recursive: true, force: true });
});

test("a write and a claim both sweep; a missing dir never throws", () => {
  const s = scaffold();
  const dir = join(s.cfg, "engram-torch-pending");
  assert.doesNotThrow(() => withConfigDir(s, () => sweepPending()));
  pend(s, { TMUX_PANE: "%7" });
  const stray = join(dir, "x.json.tmp-9-zz");
  writeFileSync(stray, "{}");
  const longAgo = new Date(Date.now() - 10 * 60 * 1000);
  utimesSync(stray, longAgo, longAgo);
  pend(s, { TMUX_PANE: "%8" });
  assert.equal(pendingFiles(s).includes("x.json.tmp-9-zz"), false, "write sweeps");
  writeFileSync(stray, "{}");
  utimesSync(stray, longAgo, longAgo);
  pickup(s, { TMUX_PANE: "%7" });
  assert.equal(pendingFiles(s).includes("x.json.tmp-9-zz"), false, "claim sweeps");
  rmSync(s.base, { recursive: true, force: true });
});

test("an empty store still injects the pending torch; with no torch it stays silent", () => {
  const s = scaffold();
  assert.equal(pickup(s, { TMUX_PANE: "%7" }), "");
  pend(s, { TMUX_PANE: "%7" });
  const out = pickup(s, { TMUX_PANE: "%7" });
  assert.ok(out.includes("Say hi."));
  assert.ok(!out.includes("store:"), "no store payload, only the torch");
  rmSync(s.base, { recursive: true, force: true });
});

const RECAP = "Built the recap flag. Stopped before tests.";

test("--recap is stored on the pending record, apart from the body; blank or absent is omitted", () => {
  const s = scaffold();
  const rec = (pane) => JSON.parse(readFileSync(join(s.cfg, "engram-torch-pending", pendingFiles(s).find((f) => JSON.parse(readFileSync(join(s.cfg, "engram-torch-pending", f), "utf8")).key === `TMUX_PANE=${pane}`)), "utf8"));
  assert.equal(pend(s, { TMUX_PANE: "%1" }, TORCH, ["--recap", RECAP]).status, 0);
  assert.equal(rec("%1").recap, RECAP);
  assert.equal(rec("%1").body, TORCH.trim());
  pend(s, { TMUX_PANE: "%2" }, TORCH, ["--recap", "   "]);
  assert.equal("recap" in rec("%2"), false);
  pend(s, { TMUX_PANE: "%3" });
  assert.equal("recap" in rec("%3"), false);
  rmSync(s.base, { recursive: true, force: true });
});

test("clear pickup with a recap sets systemMessage to recap then torch; additionalContext has no recap", () => {
  const s = scaffold();
  pend(s, { TMUX_PANE: "%7" }, TORCH, ["--recap", RECAP]);
  const out = pickupOutput(s, { TMUX_PANE: "%7" });
  assert.equal(out.systemMessage, `Last session: ${RECAP}\n\nTorch:\n${TORCH.trim()}`);
  assert.equal(out.hookSpecificOutput.additionalContext, `Torch carried from the previous session (via /torch then /clear). Its \`## Next\` runs on the first turn:\n${TORCH.trim()}`);
  assert.ok(!out.hookSpecificOutput.additionalContext.includes(RECAP));
  rmSync(s.base, { recursive: true, force: true });
});

test("clear pickup without a recap sets systemMessage to the torch part only", () => {
  const s = scaffold();
  pend(s, { TMUX_PANE: "%7" });
  const out = pickupOutput(s, { TMUX_PANE: "%7" });
  assert.equal(out.systemMessage, `Torch:\n${TORCH.trim()}`);
  rmSync(s.base, { recursive: true, force: true });
});

test("no systemMessage when nothing is pending or the source is not clear", () => {
  const s = scaffold();
  writeFileSync(join(s.cfg, "engram", "core-identity.md"), `---\nname: core-identity\ntype: identity\nscope: global\nttl: live\n---\nSam — terse.\n`);
  assert.equal(pickupOutput(s, { TMUX_PANE: "%7" }), null);
  pend(s, { TMUX_PANE: "%7" }, TORCH, ["--recap", RECAP]);
  assert.equal(pickupOutput(s, { TMUX_PANE: "%7" }, "startup"), null);
  rmSync(s.base, { recursive: true, force: true });
});
