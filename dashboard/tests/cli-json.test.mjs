// engram stash / resume / fit / state / config --json: one JSON line, exit codes unchanged. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { env, BIN, savedDir } from "./cli-helpers.mjs";
import { PREPARE_DEFAULTS } from "../../torch/lib/prepare-config.mjs";
import { AUTOFIRE_DEFAULTS } from "../../chain/lib/autotorch.mjs";
import { FRESH_STATE, statePathForKey, writeState } from "../../chain/lib/autotorch-state.mjs";

function engJson(e, args, input = "", extraEnv = {}) {
  const r = spawnSync(BIN, args, { cwd: e.proj, input, encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: e.cfg, ENGRAM_SERVER_CWD: e.proj, ...extraEnv } });
  return { code: r.status, stderr: r.stderr, json: r.stdout.trim() ? JSON.parse(r.stdout) : null };
}

test("ENGRAM_SERVER_CWD makes the CLI act on that directory's project", () => {
  const e = env();
  engJson(e, ["stash", "--json", "--yes", "--name=wip"], "# wip");
  const elsewhere = { proj: join(e.base, "elsewhere"), cfg: e.cfg };
  mkdirSync(elsewhere.proj, { recursive: true });
  const r = engJson(elsewhere, ["state", "--json"], "", { ENGRAM_SERVER_CWD: e.proj });
  assert.deepEqual(r.json.stashes.map((x) => x.name), ["wip"]);
  rmSync(e.base, { recursive: true, force: true });
});

test("state --json gives the absolute global store beside the absolute project store, and only the fields the dashboard reads", () => {
  const e = env();
  const r = engJson(e, ["state", "--json"], "", { HOME: e.base, CLAUDE_CONFIG_DIR: "" });
  assert.equal(r.json.globalStore, join(e.base, ".claude", "engram"));
  assert.equal(r.json.store, join(e.proj, ".engram"));
  assert.deepEqual(Object.keys(r.json).sort(), ["globalStore", "root", "stashIndex", "stashes", "store"]);
  rmSync(e.base, { recursive: true, force: true });
});

function stashFixture() {
  const e = env();
  const dir = savedDir(e);
  const written = engJson(e, ["stash", "--json", "--yes", "--name=wip", "--title=work in progress", "--run=proj/20261012-100000", "--kind=chain-blocked"], "# wip\n\n## Next   step one\n");
  return { e, dir, written };
}

test("stash --json reports the written stash, body from stdin, with the run and kind it was given", () => {
  const { e, dir, written } = stashFixture();
  assert.equal(written.code, 0);
  assert.deepEqual(written.json, { ok: true, path: join(dir, "wip.md"), name: "wip", title: "work in progress" });
  assert.match(readFileSync(join(dir, "wip.md"), "utf8").replace(`project: ${e.proj}\n`, "project: ROOT\n"), /^---\ntitle: work in progress\nname: wip\nscope: project\nlast_verified: [\d-]+\nttl: 30d\nproject: ROOT\nrun: proj\/20261012-100000\nkind: chain-blocked\n---\n# wip\n\n## Next {3}step one\n$/);
  rmSync(e.base, { recursive: true, force: true });
});

test("stash --json refusals are {ok:false, error} with exit 1: no body, no --yes, over the cap", () => {
  const { e } = stashFixture();
  const noBody = engJson(e, ["stash", "--json", "--yes"], "");
  assert.equal(noBody.code, 1);
  assert.deepEqual(noBody.json, { ok: false, error: "engram stash: no torch body (pass text or pipe via stdin)" });
  const noYes = engJson(e, ["stash", "--json"], "a torch");
  assert.equal(noYes.code, 1);
  assert.match(noYes.json.error, /refusing to stash/);
  const over = engJson(e, ["stash", "--json", "--yes", "--max=5"], "a torch longer than five");
  assert.equal(over.code, 1);
  assert.match(over.json.error, /OVER by 19/);
  assert.equal(engJson(e, ["stash", "--json", "--yes", "--max=24", "--name=fits"], "a torch longer than five").json.ok, true);
  rmSync(e.base, { recursive: true, force: true });
});

test("stash ls --json prints every stash of this repo with its body; --stash-dir picks another store; --all prints the index rows", () => {
  const { e, dir } = stashFixture();
  const local = engJson(e, ["stash", "ls", "--json"]);
  assert.equal(local.code, 0);
  assert.equal(local.json.length, 1);
  assert.deepEqual(
    { ...local.json[0], last_verified: "d" },
    { abs: join(dir, "wip.md"), name: "wip", title: "work in progress", scope: "project", last_verified: "d", project: e.proj, run: "proj/20261012-100000", kind: "chain-blocked", body: "# wip\n\n## Next   step one" },
  );
  assert.deepEqual(engJson(e, ["stash", "ls", "--json", `--stash-dir=${join(e.base, "nowhere")}`]).json, []);
  const elsewhere = join(e.base, "other-store");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, "far.md"), "---\ntitle: far\nname: far\n---\nfar body\n");
  assert.deepEqual(engJson(e, ["stash", "ls", "--json", `--stash-dir=${elsewhere}`]).json.map((s) => [s.name, s.body]), [["far", "far body"]]);
  const all = engJson(e, ["stash", "ls", "--all", "--json"]).json;
  assert.deepEqual(all.map((r) => ({ abs: r.abs, name: r.name, title: r.title, store: r.store, project: r.project, run: r.run })), [
    { abs: join(dir, "wip.md"), name: "wip", title: "work in progress", store: dir, project: e.proj, run: "proj/20261012-100000" },
  ]);
  rmSync(e.base, { recursive: true, force: true });
});

test("stash rename --json retitles in place and reports {ok, name, title}; --stash-dir picks the store; no match is {ok:false} exit 1", () => {
  const { e, dir } = stashFixture();
  const r = engJson(e, ["stash", "rename", "--json", "--title=--odd = title", "wip"]);
  assert.equal(r.code, 0);
  assert.deepEqual(r.json, { ok: true, name: "wip", title: "--odd = title" });
  assert.match(readFileSync(join(dir, "wip.md"), "utf8"), /title: --odd = title\n/);
  const miss = engJson(e, ["stash", "rename", "--json", "--title=x", "nope"]);
  assert.equal(miss.code, 1);
  assert.deepEqual(miss.json, { ok: false, error: 'no stashed torch matching "nope"' });
  const elsewhere = join(e.base, "other-store");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, "far.md"), "---\ntitle: far\nname: far\n---\nfar body\n");
  engJson(e, ["stash", "--json", "--yes", "--name=wip-followup"], "# followup");
  const partial = engJson(e, ["stash", "rename", "--json", "--title=x", "wi"]);
  assert.equal(partial.code, 1);
  assert.equal(partial.json.ok, false);
  assert.match(readFileSync(join(dir, "wip-followup.md"), "utf8"), /title: followup\n/);
  assert.equal(engJson(e, ["stash", "rename", "--json", `--stash-dir=${elsewhere}`, "--title=far two", "far"]).json.title, "far two");
  assert.match(readFileSync(join(elsewhere, "far.md"), "utf8"), /title: far two\n/);
  rmSync(e.base, { recursive: true, force: true });
});

test("resume --json pops without injecting and reports {ok, name, title, body}; --stash-dir pops from another store; a miss is {ok:false} exit 1", () => {
  const { e, dir } = stashFixture();
  const elsewhere = join(e.base, "other-store");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, "far.md"), "---\ntitle: far\nname: far\n---\nfar body\n");
  const far = engJson(e, ["resume", "--json", `--stash-dir=${elsewhere}`, "far"]);
  assert.deepEqual(far.json, { ok: true, name: "far", title: "far", body: "far body" });
  assert.equal(existsSync(join(elsewhere, "far.md")), false);
  assert.equal(far.stderr, "");
  const r = engJson(e, ["resume", "--json", "wip"]);
  assert.equal(r.code, 0);
  assert.deepEqual(r.json, { ok: true, name: "wip", title: "work in progress", body: "# wip\n\n## Next   step one" });
  assert.equal(existsSync(join(dir, "wip.md")), false);
  const miss = engJson(e, ["resume", "--json", "wip"]);
  assert.equal(miss.code, 1);
  assert.deepEqual(miss.json, { ok: false, error: 'no stashed torch matching "wip"' });
  assert.equal(engJson(e, ["resume", "--json"]).code, 1);
  rmSync(e.base, { recursive: true, force: true });
});

test("resume --json matches the slug exactly: chain-done-x never pops chain-done-x-followup", () => {
  const e = env();
  engJson(e, ["stash", "--json", "--yes", "--name=chain-done-x-followup"], "# followup");
  const miss = engJson(e, ["resume", "--json", "chain-done-x"]);
  assert.equal(miss.code, 1);
  assert.deepEqual(miss.json, { ok: false, error: 'no stashed torch matching "chain-done-x"' });
  assert.equal(existsSync(join(savedDir(e), "chain-done-x-followup.md")), true);
  engJson(e, ["stash", "--json", "--yes", "--name=chain-done-x"], "# x");
  assert.equal(engJson(e, ["resume", "--json", "chain-done-x"]).json.body, "# x");
  assert.equal(existsSync(join(savedDir(e), "chain-done-x-followup.md")), true);
  rmSync(e.base, { recursive: true, force: true });
});

test("every stash --json and resume --json failure is one {ok:false, error} line with exit 1", () => {
  const { e } = stashFixture();
  for (const args of [["resume", "--json"], ["stash", "rename", "--json", "wip"], ["stash", "--json", "--yes", "--max=abc", "--name=z"]]) {
    const r = engJson(e, args, "body");
    assert.equal(r.code, 1, args.join(" "));
    assert.equal(r.json.ok, false, args.join(" "));
    assert.equal(typeof r.json.error, "string");
  }
  rmSync(e.base, { recursive: true, force: true });
});

test("fit --json prints {ok, n, cap, lines, lineCap, charsOver, linesOver, over}: over the cap exits 1, an empty body measures 0, --max defaults to prepare.max_torch_chars, a bad --max is {ok:false}", () => {
  const e = env();
  mkdirSync(join(e.proj, ".engram"), { recursive: true });
  const fits = engJson(e, ["fit", "--json", "--max=10"], "short\n");
  assert.deepEqual([fits.code, fits.json], [0, { ok: true, n: 5, cap: 10, lines: 1, lineCap: 15, charsOver: 0, linesOver: 0, over: 0 }]);
  const over = engJson(e, ["fit", "--json", "--max=3"], "abcdef");
  assert.deepEqual([over.code, over.json], [1, { ok: true, n: 6, cap: 3, lines: 1, lineCap: 15, charsOver: 3, linesOver: 0, over: 3 }]);
  assert.deepEqual(engJson(e, ["fit", "--json", "--max=3"], "").json, { ok: true, n: 0, cap: 3, lines: 0, lineCap: 15, charsOver: 0, linesOver: 0, over: 0 });
  assert.equal(engJson(e, ["fit", "--json"], "x").json.cap, 1800);
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ prepare: { max_torch_chars: 20 } }));
  assert.equal(engJson(e, ["fit", "--json"], "x").json.cap, 20);
  const bad = engJson(e, ["fit", "--json", "--max=0"], "x");
  assert.deepEqual([bad.code, bad.json.ok], [1, false]);
  assert.match(bad.json.error, /--max must be a positive integer/);
  rmSync(e.base, { recursive: true, force: true });
});

test("the 1,800-char torch cap is enforced through the engram CLI: stash takes a body at the cap and refuses one char over", () => {
  const e = env();
  const atCap = engJson(e, ["stash", "--json", "--yes", "--name=at-cap"], "x".repeat(1800));
  assert.deepEqual([atCap.code, atCap.json.ok], [0, true]);
  const over = engJson(e, ["stash", "--json", "--yes", "--name=over-cap"], "x".repeat(1801));
  assert.equal(over.code, 1);
  assert.deepEqual(over.json, { ok: false, error: "engram stash: 1801/1800 chars — OVER by 1; recompress, never truncate" });
  rmSync(e.base, { recursive: true, force: true });
});

test("config <section> --json prints the merged section; a blank autofire user_name falls back to the default; anything else is the usage, exit 1", () => {
  const e = env();
  mkdirSync(join(e.proj, ".engram"), { recursive: true });
  assert.deepEqual(engJson(e, ["config", "prepare", "--json"]).json, PREPARE_DEFAULTS);
  assert.equal(engJson(e, ["config", "autofire", "--json"]).json.user_name, AUTOFIRE_DEFAULTS.user_name);
  mkdirSync(join(e.cfg, "engram"), { recursive: true });
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ prepare: { cut_threshold_tokens: 90000 }, autofire: { user_name: "Dana (QA)" } }));
  assert.deepEqual(engJson(e, ["config", "prepare", "--json"]).json, { ...PREPARE_DEFAULTS, cut_threshold_tokens: 90000 });
  assert.deepEqual(engJson(e, ["config", "autofire", "--json"]).json, { ...AUTOFIRE_DEFAULTS, user_name: "Dana (QA)" });
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ prepare: { cut_threshold_tokens: 70000 }, autofire: { user_name: "   " } }));
  assert.equal(engJson(e, ["config", "prepare", "--json"]).json.cut_threshold_tokens, 70000);
  assert.equal(engJson(e, ["config", "autofire", "--json"]).json.user_name, AUTOFIRE_DEFAULTS.user_name);
  for (const args of [["config", "prepare"], ["config", "bogus", "--json"], ["config", "--json"]]) {
    const r = engJson(e, args);
    assert.deepEqual([r.code, r.json], [1, null], args.join(" "));
    assert.match(r.stderr, /dashboard config <prepare\|autofire> --json/);
  }
  rmSync(e.base, { recursive: true, force: true });
});

test("autotorch-state --json prints each pane key's state, a pane with no state file as fresh, and needs --json", () => {
  const e = env();
  const [armed, unknown] = ["WAVETERM_BLOCKID=blk-1", "TMUX_PANE=%9"];
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = e.cfg;
  try { writeState(statePathForKey(armed), { ...FRESH_STATE, count: 2, run: "/runs/a", gen: 3, parked: [{ text: "Next: merge it.", ts: 7 }] }); }
  finally { if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous; }
  const r = engJson(e, ["autotorch-state", "--json", armed, unknown]);
  assert.equal(r.code, 0);
  assert.deepEqual(Object.keys(r.json), [armed, unknown]);
  assert.deepEqual([r.json[armed].count, r.json[armed].run, r.json[armed].gen, r.json[armed].parked], [2, "/runs/a", 3, [{ text: "Next: merge it.", ts: 7 }]]);
  assert.deepEqual(r.json[unknown], FRESH_STATE);
  assert.deepEqual(engJson(e, ["autotorch-state", "--json"]).json, {});
  const bare = engJson(e, ["autotorch-state", armed]);
  assert.deepEqual([bare.code, bare.json], [1, null]);
  assert.match(bare.stderr, /dashboard autotorch-state --json/);
  rmSync(e.base, { recursive: true, force: true });
});

test("autotorch-root --json prints the auto-torch root under the config dir, and needs --json", () => {
  const e = env();
  const r = engJson(e, ["autotorch-root", "--json"]);
  assert.equal(r.code, 0);
  assert.deepEqual(r.json, { root: join(e.cfg, "autotorch") });
  const bare = engJson(e, ["autotorch-root"]);
  assert.deepEqual([bare.code, bare.json], [1, null]);
  assert.match(bare.stderr, /dashboard autotorch-root --json/);
  rmSync(e.base, { recursive: true, force: true });
});
