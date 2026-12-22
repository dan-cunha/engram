// Chain reads and writes saved torches and prepare config by torch/SPEC.md; the torch CLI beside chain is the oracle. Run: node --test tests/torch-files.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, realpathSync } from "node:fs";
import { join, dirname, resolve, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { runChain, clearRun, inspectGeneration } from "../lib/chain-supervisor.mjs";
import { cutThreshold } from "../lib/chain-core.mjs";
import { listSavedTorches, saveTorch, preparedCut, torchFit } from "../lib/torch-files.mjs";
import { projectKey } from "../lib/project-key.mjs";
import { world, done, startRun, result, heredoc, call, harness } from "./chain-helpers.mjs";

const CHAIN_LIB = resolve(dirname(fileURLToPath(import.meta.url)), "..", "lib");
const TORCH_CLI = resolve(CHAIN_LIB, "..", "..", "torch", "lib", "cli.mjs");
const skip = !existsSync(TORCH_CLI) && "no torch sibling";

const torch = (w, args, input = "") => spawnSync(process.execPath, [TORCH_CLI, ...args], { cwd: w.proj, env: { ...process.env, TORCH_PROG: "torch", TORCH_CWD: w.proj }, input, encoding: "utf8" });
const torchJson = (w, args) => JSON.parse(torch(w, args).stdout);
const runKey = (dir) => `${basename(dirname(dir))}/${basename(dir)}`;

test("a torch saved by chain is listed and resumed by the torch CLI, run: and kind: intact", { skip }, () => {
  const w = world();
  const abs = saveTorch(w.proj, { name: "chain-done-thing", title: "chain done: thing", body: "# g\n\n## Next   none — chain done at generation 2\n", run: "proj/20260101-a", kind: "chain-done" });
  assert.match(readFileSync(abs, "utf8"), /^---\ntitle: chain done: thing\nname: chain-done-thing\nscope: project\nlast_verified: \d{4}-\d\d-\d\d\nttl: 30d\nproject: .+\nrun: proj\/20260101-a\nkind: chain-done\n---\n# g\n/);
  const listed = torchJson(w, ["stash", "ls", "--json"]);
  assert.deepEqual(listed.map((s) => s.name), ["chain-done-thing"]);
  assert.equal(listed[0].run, "proj/20260101-a");
  assert.match(torch(w, ["stash", "prune"]).stdout, /DRY-RUN: would remove 1 finished chain stash/);
  assert.equal(torchJson(w, ["stash", "ls", "--all", "--json"])[0].run, "proj/20260101-a");
  const resumed = torchJson(w, ["resume", "--json", "chain-done-thing"]);
  assert.equal(resumed.ok, true);
  assert.match(resumed.body, /^# g/);
  assert.equal(existsSync(abs), false);
  done(w);
});

test("a chain that ends writes a saved torch the torch CLI lists with the run key and kind", { skip }, async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.25)] });
  await runChain(runDir, { ...harness().opts, cut: 5000 });
  const [saved] = torchJson(w, ["stash", "ls", "--json"]);
  assert.match(saved.title, /^chain done: the thing exists/);
  assert.equal(saved.run, runKey(runDir));
  assert.match(readFileSync(saved.abs, "utf8"), /\nkind: chain-done\n/);
  done(w);
});

test("chain lists, and clearing a run drops, torches the torch CLI saved", { skip }, () => {
  const w = world();
  const dir = startRun(w);
  writeFileSync(join(dir, "STOP"), "");
  const key = runKey(dir);
  const saveWith = (name, ...flags) => assert.equal(torch(w, ["stash", "--yes", `--name=${name}`, `--title=${name} title`, ...flags], "# body\n\n## Next   go\n").status, 0);
  saveWith("tagged", `--run=${key}`, "--kind=chain-done");
  saveWith("plain");
  assert.deepEqual(listSavedTorches(w.proj).map((s) => [s.name, s.run, s.kind]), [["plain", null, null], ["tagged", key, "chain-done"]]);
  clearRun(dir);
  assert.deepEqual(torchJson(w, ["stash", "ls", "--json"]).map((s) => s.name), ["plain"]);
  done(w);
});

test("clearing a run keyed by its project folder drops a torch saved under the bare folder name", { skip }, () => {
  const w = world();
  const dir = startRun(w);
  writeFileSync(join(dir, "STOP"), "");
  const stamp = basename(dir);
  assert.notEqual(basename(dirname(dir)), basename(w.proj));
  const legacy = saveTorch(w.proj, { name: "legacy", title: "legacy", body: "# l\n", run: `${basename(w.proj)}/${stamp}` });
  const otherRun = saveTorch(w.proj, { name: "other-run", title: "other run", body: "# o\n", run: `${basename(w.proj)}/19990101-000000` });
  clearRun(dir);
  assert.equal(existsSync(legacy), false);
  assert.equal(existsSync(otherRun), true);
  done(w);
});

test("clearing a run drops a torch saved under an earlier project key of the same folder name, in the run's own saved folder", { skip }, () => {
  const w = world();
  const dir = startRun(w);
  writeFileSync(join(dir, "STOP"), "");
  const stamp = basename(dir);
  const earlier = saveTorch(w.proj, { name: "earlier", title: "earlier", body: "# e\n", run: `${basename(w.proj)}-aaaa1111/${stamp}` });
  clearRun(dir);
  assert.equal(existsSync(earlier), false);
  done(w);
});

test("clearing a run never drops another project's torch that only matches by project folder name", { skip }, () => {
  const w = world();
  const dir = startRun(w);
  writeFileSync(join(dir, "STOP"), "");
  const stamp = basename(dir);
  const other = join(w.base, "other", basename(w.proj));
  mkdirSync(join(other, ".git"), { recursive: true });
  const bare = saveTorch(other, { name: "bare", title: "bare", body: "# b\n", run: `${basename(w.proj)}/${stamp}` });
  const keyedElsewhere = saveTorch(other, { name: "keyed", title: "keyed", body: "# k\n", run: `${basename(w.proj)}-aaaa1111/${stamp}` });
  const exact = saveTorch(other, { name: "exact", title: "exact", body: "# x\n", run: runKey(dir) });
  clearRun(dir);
  assert.equal(existsSync(bare), true);
  assert.equal(existsSync(keyedElsewhere), true);
  assert.equal(existsSync(exact), false, "an exact key match is dropped wherever it is");
  done(w);
});

test("same-named projects save to separate folders, and chain writes where the torch CLI writes", { skip }, () => {
  const w = world();
  const other = join(w.base, "other", basename(w.proj));
  mkdirSync(join(other, ".git"), { recursive: true });
  const first = saveTorch(other, { name: "same", title: "same", body: "# other\n" });
  const second = saveTorch(w.proj, { name: "same", title: "same", body: "# mine\n" });
  const viaTorch = torch(w, ["stash", "--yes", "--name=same", "--title=same", "--json"], "# mine\n");
  assert.notEqual(dirname(first), dirname(second));
  assert.equal(basename(first), basename(second));
  assert.equal(JSON.parse(viaTorch.stdout).path, second);
  done(w);
});

test("the cut threshold follows torch's layering, engram config files as the per-layer fallback", { skip }, () => {
  const w = world();
  const cut = () => preparedCut(w.proj);
  const viaTorch = () => torchJson(w, ["config", "prepare", "--json"]).cut_threshold_tokens;
  const write = (file, value) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)); };
  const layers = [
    () => {},
    () => write(join(w.cfg, "engram", "config.json"), { prepare: { cut_threshold_tokens: 90000 } }),
    () => write(join(w.proj, ".engram", "config.json"), { prepare: { cut_threshold_tokens: 80000 } }),
    () => write(join(w.cfg, "torch", "config.json"), { prepare: { cut_threshold_tokens: 70000 } }),
    () => write(join(w.proj, ".torch", "config.json"), { prepare: { cut_threshold_tokens: 60000 } }),
    () => write(join(w.proj, ".torch", "config.json"), { prepare: {} }),
    () => write(join(w.proj, ".torch", "config.json"), { other: 1 }),
  ];
  const expected = [110000, 90000, 80000, 80000, 60000, 70000, 80000];
  layers.forEach((apply, i) => {
    apply();
    assert.equal(cut(), expected[i], `layer ${i}`);
    assert.equal(cut(), viaTorch(), `layer ${i} against torch`);
  });
  write(join(w.proj, ".torch", "config.json"), {});
  write(join(w.proj, ".engram", "config.json"), { chain: { cut: null }, prepare: { cut_threshold_tokens: 80000 } });
  assert.equal(cutThreshold(w.proj), 80000);
  done(w);
});

test("torchFit measures the trimmed body's string length against the cap", () => {
  assert.deepEqual(torchFit("  abcde\n", 3), { n: 5, cap: 3, lines: 1, lineCap: 15, charsOver: 2, linesOver: 0, over: 2 });
  assert.deepEqual(torchFit("ab", 3), { n: 2, cap: 3, lines: 1, lineCap: 15, charsOver: 0, linesOver: 0, over: 0 });
});

test("torchFit counts non-blank lines against the line cap and a null line cap is uncapped", () => {
  const body = "a\n\n  \nb\nc\n";
  assert.deepEqual(torchFit(body, 100, 2), { n: 9, cap: 100, lines: 3, lineCap: 2, charsOver: 0, linesOver: 1, over: 1 });
  assert.equal(torchFit(body, 100, 3).over, 0);
  assert.equal(torchFit(body, 100, null).over, 0);
});

test("a torch over the line cap is flagged overcap with the line overrun, and null caps are independent", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.torch.md"), Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n\n") + "\n");
  const over = inspectGeneration(runDir, 1, 3500, 15);
  assert.equal(over.overcap, true);
  assert.equal(over.fit.linesOver, 5);
  assert.equal(over.fit.charsOver, 0);
  assert.equal(inspectGeneration(runDir, 1, 3500).overcap, true, "an omitted line cap is the default 15");
  assert.equal(inspectGeneration(runDir, 1, 3500, 20).overcap, undefined);
  assert.equal(inspectGeneration(runDir, 1, 3500, null).overcap, undefined);
  assert.equal(inspectGeneration(runDir, 1, null, 15).overcap, true, "a null char cap leaves the line cap on");
  assert.equal(inspectGeneration(runDir, 1, null, null).overcap, undefined);
  for (const cap of [0, -1, 2.5, "15"]) {
    const seen = inspectGeneration(runDir, 1, 3500, cap);
    assert.equal(seen.kind, "fatal", String(cap));
    assert.match(seen.message, /^cannot measure the torch: chain\.torch_max_lines must be null or a positive whole number/);
  }
  done(w);
});

test("with no torch or engram command on PATH, chain saves, lists and drops saved torches", () => {
  const w = world();
  const dir = startRun(w);
  writeFileSync(join(dir, "STOP"), "");
  const script = `
    import { spawnSync } from "node:child_process";
    import { saveTorch, listSavedTorches } from ${JSON.stringify(pathToFileURL(join(CHAIN_LIB, "torch-files.mjs")).href)};
    import { clearRun } from ${JSON.stringify(pathToFileURL(join(CHAIN_LIB, "chain-supervisor.mjs")).href)};
    const found = (name) => spawnSync("sh", ["-c", "command -v " + name]).status === 0;
    if (found("engram") || found("torch")) throw new Error("engram or torch is on PATH");
    saveTorch(process.argv[1], { name: "a", title: "a", body: "# a\\n", run: process.argv[3] });
    if (listSavedTorches(process.argv[1]).length !== 1) throw new Error("saved torch not listed");
    clearRun(process.argv[2]);
    if (listSavedTorches(process.argv[1]).length !== 0) throw new Error("saved torch not dropped");
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script, w.proj, dir, runKey(dir)], {
    env: { PATH: "/usr/bin:/bin", HOME: w.base, CLAUDE_CONFIG_DIR: w.cfg }, encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(join(dir, "CLEARED")), true);
  done(w);
});

test("a .torch-only project (no git, no .engram) is rooted where the torch CLI roots it: saved folder, project: line and .torch/config.json", { skip }, () => {
  const w = world();
  const root = join(w.base, "torchonly");
  const sub = join(root, "src", "deep");
  mkdirSync(join(root, ".torch"), { recursive: true });
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(root, ".torch", "config.json"), JSON.stringify({ prepare: { cut_threshold_tokens: 65000 } }));
  const mine = saveTorch(sub, { name: "mine", title: "mine", body: "# mine\n" });
  const theirs = JSON.parse(spawnSync(process.execPath, [TORCH_CLI, "stash", "--yes", "--name=theirs", "--title=theirs", "--json"], { cwd: realpathSync(sub), env: { ...process.env, TORCH_PROG: "torch", TORCH_CWD: sub }, input: "# theirs\n", encoding: "utf8" }).stdout).path;
  assert.equal(dirname(mine), dirname(theirs));
  assert.equal(basename(dirname(mine)), projectKey(root));
  assert.match(readFileSync(mine, "utf8"), new RegExp(`\\nproject: ${root}\\n`));
  assert.deepEqual(listSavedTorches(sub).map((s) => s.name), ["mine", "theirs"]);
  assert.equal(preparedCut(sub), 65000);
  const viaTorch = JSON.parse(spawnSync(process.execPath, [TORCH_CLI, "config", "prepare", "--json"], { cwd: sub, env: { ...process.env, TORCH_PROG: "torch", TORCH_CWD: sub }, encoding: "utf8" }).stdout);
  assert.equal(viaTorch.cut_threshold_tokens, 65000);
  done(w);
});

const notRoot = process.getuid?.() === 0 && "root ignores file permissions";

test("a torch that cannot be deleted leaves the run uncleared, and clearing works once it can", { skip: notRoot }, () => {
  const w = world();
  const dir = startRun(w);
  writeFileSync(join(dir, "STOP"), "");
  const abs = saveTorch(w.proj, { name: "stuck", title: "stuck", body: "# s\n", run: runKey(dir) });
  chmodSync(dirname(abs), 0o555);
  try {
    assert.throws(() => clearRun(dir), /EACCES/);
    assert.equal(existsSync(join(dir, "CLEARED")), false);
    assert.equal(existsSync(abs), true);
  } finally {
    chmodSync(dirname(abs), 0o755);
  }
  clearRun(dir);
  assert.equal(existsSync(join(dir, "CLEARED")), true);
  assert.equal(existsSync(abs), false);
  done(w);
});

test("a saved folder that cannot be listed stops the drop instead of reading as empty", { skip: notRoot }, () => {
  const w = world();
  const dir = startRun(w);
  writeFileSync(join(dir, "STOP"), "");
  const abs = saveTorch(w.proj, { name: "hidden", title: "hidden", body: "# h\n", run: runKey(dir) });
  chmodSync(dirname(abs), 0o000);
  try {
    assert.throws(() => clearRun(dir), /EACCES/);
    assert.equal(existsSync(join(dir, "CLEARED")), false);
  } finally {
    chmodSync(dirname(abs), 0o755);
  }
  done(w);
});

test("saving over a same-name file that cannot be read treats its owner as unknown, as torch does", { skip: notRoot }, () => {
  const w = world();
  const first = saveTorch(w.proj, { name: "same", title: "old", body: "# old\n" });
  chmodSync(first, 0o200);
  const second = saveTorch(w.proj, { name: "same", title: "new", body: "# new\n" });
  chmodSync(second, 0o644);
  assert.equal(second, first);
  assert.match(readFileSync(second, "utf8"), /^---\ntitle: new\n/);
  done(w);
});

test("a chain.torch_max_chars that is not null or a positive whole number is a fatal inspection, never a pass or a fail-all", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.torch.md"), "# g\n## Next   go\n");
  for (const cap of [Number.NaN, 0, -5, 2.5, "3500", undefined]) {
    const seen = inspectGeneration(runDir, 1, cap);
    assert.equal(seen.kind, "fatal", String(cap));
    assert.match(seen.message, /^cannot measure the torch: chain\.torch_max_chars must be null or a positive whole number/);
  }
  assert.equal(inspectGeneration(runDir, 1, null).kind, "torch");
  assert.equal(inspectGeneration(runDir, 1, 3500).overcap, undefined);
  done(w);
});

test("a run whose chain.torch_max_chars is invalid stops fatal after the generation instead of handing off", async () => {
  const w = world();
  mkdirSync(join(w.cfg, "engram"), { recursive: true });
  writeFileSync(join(w.cfg, "engram", "config.json"), JSON.stringify({ chain: { torch_max_chars: 0 } }));
  const runDir = startRun(w);
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), "# g\n\n## Next   go\n"), out: [result(0.1)] });
  const h = harness();
  const r = await runChain(runDir, { ...h.opts, cut: 5000 });
  assert.deepEqual(r, { outcome: "fatal", generations: 1 });
  assert.match(h.tells.at(-1), /chain\.torch_max_chars must be null or a positive whole number/);
  done(w);
});
