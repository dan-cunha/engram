// engram chain tests — engram chain CLI. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync, execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { world, done, startRun, result, say, call, promptOf, chain, BIN } from "./chain-helpers.mjs";

const CLI_PATH = fileURLToPath(new URL("../lib/cli.mjs", import.meta.url));

test("CLI: new, status (last 20 assistant lines, cost, generation count), and stop", () => {
  const w = world();
  const torchFile = join(w.base, "t.md");
  writeFileSync(torchFile, "# g\n\n## Next   go\n");
  const runDir = chain(w, ["new", "--goal", "Done when: it works", "--check", "true", "--torch", torchFile]).trim();
  assert.ok(existsSync(join(runDir, "run.json")));
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
  writeFileSync(join(runDir, "gen-1.jsonl"), [say(lines), result(2.5)].map((e) => JSON.stringify(e)).join("\n") + "\n");
  const status = chain(w, ["status"]);
  assert.match(status, /goal {8}Done when: it works/);
  assert.match(status, /cost {8}\$2\.50/);
  assert.match(status, /generations 1/);
  assert.match(status, /line 30/);
  assert.match(status, /line 11\n/);
  assert.doesNotMatch(status, /line 10\n/);
  assert.match(chain(w, ["stop"]), /STOP written; no live generation/);
  assert.ok(existsSync(join(runDir, "STOP")));
  done(w);
});

test("CLI: start --max-gens and --max-cost record a new cap and budget on the run before the driver starts, and bad values are usage errors", () => {
  const w = world();
  const runDir = startRun(w, { budgets: { max_gens: 1 } });
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  for (const bad of [["--max-gens", "0"], ["--max-gens", "2.5"], ["--max-gens", "many"], ["--max-gens"], ["--max-cost", "0"], ["--max-cost", "free"], ["--max-cost"]]) {
    assert.throws(() => chain(w, ["start", runDir, ...bad]), /--max-(gens|cost) must be a positive/);
  }
  assert.equal(JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")).budgets.max_gens, 1);
  chain(w, ["start", runDir, "--max-gens", "5", "--max-cost", "2.5"]);
  const budgets = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")).budgets;
  assert.equal(budgets.max_gens, 5);
  assert.equal(budgets.max_cost_usd, 2.5);
  const status = chain(w, ["status", runDir]);
  assert.match(status, /generations capped at 5 · cost budget \$2\.5 \(\$0\.10 spent\)/);
  done(w);
});

test("CLI: chain rejects unknown subcommands and flags", () => {
  const w = world();
  assert.throws(() => chain(w, ["new", "--goal", "Done when: x", "--detach"]), /unknown flag --detach/);
  assert.throws(() => chain(w, ["bogus"]), /unknown command bogus/);
  assert.throws(() => chain(w, ["new"]), /--goal/);
  done(w);
});

test("CLI: start --detach runs the driver under caffeinate -d, logging to driver.log, and returns at once", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  const out = chain(w, ["start", runDir, "--detach"]);
  assert.match(out, /detached driver pid \d+/);
  const logFile = join(runDir, "driver.log");
  for (let i = 0; i < 100 && !(existsSync(logFile) && /DONE/.test(readFileSync(logFile, "utf8"))); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(readFileSync(logFile, "utf8"), /generation 1 DONE/);
  assert.match(readFileSync(join(w.fake, "caffeinate.log"), "utf8"), /^-d .*node.*cli\.mjs start /);
  done(w);
});

test("CLI: start --detach runs the driver directly when caffeinate is not on PATH", async (t) => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  rmSync(join(w.bin, "caffeinate"));
  for (const tool of ["dirname", "git", "env", "touch"]) symlinkSync(execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim(), join(w.bin, tool));
  process.env.PATH = [w.bin, dirname(process.execPath), "/bin"].join(":");
  if (process.env.PATH.split(":").some((dir) => existsSync(join(dir, "caffeinate")))) {
    done(w);
    t.skip("caffeinate is reachable on the minimal test PATH");
    return;
  }
  const out = chain(w, ["start", runDir, "--detach"]);
  assert.match(out, /detached driver pid \d+; log /);
  assert.doesNotMatch(out, /caffeinate/);
  const logFile = join(runDir, "driver.log");
  for (let i = 0; i < 100 && !(existsSync(logFile) && /DONE/.test(readFileSync(logFile, "utf8"))); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(readFileSync(logFile, "utf8"), /generation 1 DONE/);
  assert.equal(existsSync(join(w.fake, "caffeinate.log")), false);
  done(w);
});

test("CLI: answer appends under BLOCKED and resumes the loop in the foreground", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.torch.md"), "# g\n\n## Next   BLOCKED: which branch?\n## Where  /proj\n");
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'` });
  const out = chain(w, ["answer", "use", "main"]);
  assert.match(out, /answered gen-1\.torch\.md/);
  assert.match(readFileSync(join(runDir, "gen-1.torch.md"), "utf8"), /BLOCKED: which branch\?\nAnswer: use main\n/);
  assert.match(promptOf(w, 1), /Answer: use main/);
  assert.match(out, /generation 2 DONE/);
  done(w);
});

test("CLI: answer on a run whose driver is alive is refused before it touches the torch, the answer file or the pending list", () => {
  const w = world();
  const runDir = startRun(w);
  const blocked = "# g\n\n## Next   BLOCKED: which branch?\n## Where  /proj\n";
  writeFileSync(join(runDir, "gen-1.torch.md"), blocked);
  const first = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", CLI_PATH, "start", runDir], { stdio: "ignore" });
  try {
    writeFileSync(join(runDir, "driver.pid"), `${first.pid}\n`);
    const r = spawnSync(BIN, ["answer", "use", "main"], { cwd: w.proj, env: process.env, encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`live driver, pid ${first.pid}`));
    assert.equal(readFileSync(join(runDir, "gen-1.torch.md"), "utf8"), blocked);
    assert.equal(existsSync(join(runDir, "ANSWER")), false);
  } finally {
    first.kill();
  }
  done(w);
});

test("CLI: chain treats JavaScript prototype property names as unknown subcommands, never as an answer", () => {
  const w = world();
  const runDir = startRun(w);
  const torchFile = join(runDir, "gen-1.torch.md");
  const blockedTorch = "# g\n\n## Next   BLOCKED: which branch?\n## Where  /proj\n";
  writeFileSync(torchFile, blockedTorch);
  for (const name of ["toString", "constructor", "hasOwnProperty", "__proto__", "valueOf"]) {
    const r = spawnSync(BIN, [name, "some", "text"], { cwd: w.proj, env: process.env, encoding: "utf8", timeout: 15000 });
    assert.equal(r.status, 1, name);
    assert.match(r.stderr, new RegExp(`^chain: unknown command ${name}\\n`), name);
    assert.equal(r.stdout, "", name);
    assert.equal(readFileSync(torchFile, "utf8"), blockedTorch, name);
  }
  const bare = spawnSync(BIN, ["constructor"], { cwd: w.proj, env: process.env, encoding: "utf8", timeout: 15000 });
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /unknown command constructor/);
  done(w);
});

test("CLI: an error rewrites its own engram chain prefix and command references but not a run name that contains the words", () => {
  const w = world();
  const r = spawnSync(BIN, ["status", "engram chain gone"], { cwd: w.proj, env: process.env, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^chain: no chain run "engram chain gone"/);
  done(w);
});

test("CLI: run as chain, help and errors name chain, not engram chain", () => {
  const w = world();
  const help = spawnSync(BIN, ["start", "--help"], { cwd: w.proj, env: process.env, encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^ {2}chain start <run>/m);
  assert.doesNotMatch(help.stdout, /engram chain/);
  const bad = spawnSync(BIN, ["new", "--goal", "Done when: x", "--bogus"], { cwd: w.proj, env: process.env, encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^chain new: unknown flag --bogus/);
  assert.doesNotMatch(bad.stderr, /engram chain/);
  done(w);
});

test("CLI: start and start --detach on a run whose driver is alive are refused naming its pid, and change nothing", () => {
  const w = world();
  const runDir = startRun(w, { budgets: { max_gens: 1 } });
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'` });
  const first = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", CLI_PATH, "start", runDir], { stdio: "ignore" });
  try {
    writeFileSync(join(runDir, "driver.pid"), `${first.pid}\n`);
    for (const extra of [[], ["--detach"]]) {
      const r = spawnSync(BIN, ["start", runDir, "--max-gens", "9", ...extra], { cwd: w.proj, env: process.env, encoding: "utf8" });
      assert.equal(r.status, 1);
      assert.match(r.stderr, new RegExp(`live driver, pid ${first.pid}.*stop`));
    }
    assert.equal(JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")).budgets.max_gens, 1);
    assert.equal(readFileSync(join(runDir, "driver.pid"), "utf8").trim(), String(first.pid));
    assert.equal(existsSync(join(runDir, "driver.log")), false);
    assert.equal(existsSync(join(w.fake, "count")), false);
  } finally {
    first.kill();
  }
  done(w);
});
